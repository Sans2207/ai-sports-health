/**
 * /api/profile —— 个人档案（规格 §3.2 B1 / §8.7 端点总表）
 *
 * GET  取档案 + 最新体重 + BMR / TDEE / 每日目标 / 宏量预览
 * PUT  保存档案；保存后**重算并返回 TDEE 目标**（规格 §B2 实现要点）
 *
 * 所有能量与宏量计算一律调用 packages/core，接口不重写公式（规格 §4 计算口径约定）。
 */

import { z } from 'zod';
import { calcAge, calcBmr, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
  readJson,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

/** 活动水平（与 domain/constants 的 ACTIVITY_FACTORS 键一致） */
const ACTIVITY_LEVELS = ['sedentary', 'light', 'moderate', 'high', 'extreme'] as const;
const GENDERS = ['male', 'female'] as const;
const GOAL_TYPES = ['cut', 'maintain', 'bulk'] as const;

/* ----------------------------- GET ----------------------------- */

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { profile, weightKg } = await loadProfile(auth.userId);
    if (!profile) {
      // 还没建过档案：返回空档案 + 最新体重，让前端用默认值初始化表单
      return ok({ profile: null, weightKg, preview: null, dataSource: currentDataSource() });
    }

    const preview = buildPreview({
      weightKg,
      heightCm: profile.heightCm,
      ageYears: calcAge(profile.birthdate),
      gender: profile.gender as Gender,
      bodyFatPct: profile.bodyFatPct,
      activityLevel: profile.activityLevel as ActivityLevel,
      goalType: profile.goalType as GoalType,
    });

    return ok({
      profile: {
        heightCm: profile.heightCm,
        birthdate: profile.birthdate.toISOString().slice(0, 10),
        gender: profile.gender,
        bodyFatPct: profile.bodyFatPct,
        activityLevel: profile.activityLevel,
        goalType: profile.goalType,
        targetWeightKg: profile.targetWeightKg,
        unitPrefs: (profile.unitPrefs as Record<string, unknown>) ?? {},
      },
      weightKg,
      preview,
      dataSource: currentDataSource(),
    });
  });
}

/* ----------------------------- PUT ----------------------------- */

const profileSchema = z.object({
  heightCm: z.number().min(80).max(260),
  birthdate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '生日格式应为 YYYY-MM-DD'),
  gender: z.enum(GENDERS),
  bodyFatPct: z.number().min(3).max(70).nullable().optional(),
  activityLevel: z.enum(ACTIVITY_LEVELS),
  goalType: z.enum(GOAL_TYPES),
  targetWeightKg: z.number().min(20).max(400).nullable().optional(),
  /** 当前体重：档案本身不存体重，这里顺手写一条今天的体测（规格 §B1 体重来自 body_measurement） */
  weightKg: z.number().min(20).max(400).optional(),
  unitPrefs: z
    .object({
      weight: z.enum(['kg', 'lb']),
      length: z.enum(['cm', 'in']),
      energy: z.enum(['kcal', 'kJ']),
      distance: z.enum(['km', 'mi']),
    })
    .partial()
    .optional(),
});

export async function PUT(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存档案', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(profileSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    // @db.Date 存的是"哪一天"，用日期字符串构造（UTC 零点），避免本地时区把日期挪一天
    const birthdate = new Date(input.birthdate);
    if (Number.isNaN(birthdate.getTime())) return fail('invalid_args', '生日不是一个有效日期', 400);

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');

    const row = await prisma.profile.upsert({
      where: { userId: BigInt(auth.userId) },
      create: {
        userId: BigInt(auth.userId),
        heightCm: input.heightCm,
        birthdate,
        gender: input.gender,
        activityLevel: input.activityLevel,
        bodyFatPct: input.bodyFatPct ?? null,
        goalType: input.goalType,
        targetWeightKg: input.targetWeightKg ?? null,
        unitPrefs: input.unitPrefs ?? {},
      },
      update: {
        heightCm: input.heightCm,
        birthdate,
        gender: input.gender,
        activityLevel: input.activityLevel,
        goalType: input.goalType,
        ...(input.bodyFatPct !== undefined ? { bodyFatPct: input.bodyFatPct } : {}),
        ...(input.targetWeightKg !== undefined ? { targetWeightKg: input.targetWeightKg } : {}),
        ...(input.unitPrefs !== undefined ? { unitPrefs: input.unitPrefs } : {}),
      },
    });

    // 当前体重：写一条今天的体测（同日 upsert，天然幂等）
    if (input.weightKg != null) {
      const today = startOfToday();
      await prisma.bodyMeasurement.upsert({
        where: { userId_date: { userId: BigInt(auth.userId), date: today } },
        create: { userId: BigInt(auth.userId), date: today, weightKg: input.weightKg, source: 'manual' },
        update: { weightKg: input.weightKg },
      });
    }

    const latest = await prisma.bodyMeasurement.findFirst({
      where: { userId: BigInt(auth.userId) },
      orderBy: { date: 'desc' },
    });
    const weightKg = latest?.weightKg ?? input.weightKg ?? null;

    const preview = buildPreview({
      weightKg,
      heightCm: row.heightCm,
      ageYears: calcAge(row.birthdate),
      gender: row.gender as Gender,
      bodyFatPct: row.bodyFatPct,
      activityLevel: row.activityLevel as ActivityLevel,
      goalType: row.goalType as GoalType,
    });

    const data = {
      profile: {
        heightCm: row.heightCm,
        birthdate: row.birthdate.toISOString().slice(0, 10),
        gender: row.gender,
        bodyFatPct: row.bodyFatPct,
        activityLevel: row.activityLevel,
        goalType: row.goalType,
        targetWeightKg: row.targetWeightKg,
        unitPrefs: (row.unitPrefs as Record<string, unknown>) ?? {},
      },
      weightKg,
      preview,
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

async function loadProfile(userId: number) {
  const { prisma } = await import('@ash/db');
  const [profile, latest] = await Promise.all([
    prisma.profile.findUnique({ where: { userId: BigInt(userId) } }),
    prisma.bodyMeasurement.findFirst({
      where: { userId: BigInt(userId) },
      orderBy: { date: 'desc' },
    }),
  ]);
  return { profile, weightKg: latest?.weightKg ?? null };
}

interface PreviewInput {
  weightKg: number | null;
  heightCm: number;
  ageYears: number;
  gender: Gender;
  bodyFatPct: number | null;
  activityLevel: ActivityLevel;
  goalType: GoalType;
}

/** BMR → TDEE → 每日目标 → 宏量，全部走 core */
function buildPreview(input: PreviewInput) {
  if (!input.weightKg || input.weightKg <= 0) return null;

  const bmr = calcBmr({
    weightKg: input.weightKg,
    heightCm: input.heightCm,
    ageYears: input.ageYears,
    gender: input.gender,
    bodyFatPct: input.bodyFatPct,
  });
  const energy = calcTdee({ bmr: bmr.value, activityLevel: input.activityLevel });
  const target = calcDailyTarget({ tdee: energy.tdee, goalType: input.goalType });
  const macros = calcMacroTargets({
    weightKg: input.weightKg,
    targetKcal: target.targetKcal,
    goalType: input.goalType,
  });

  return { bmr, energy, target, macros };
}

function startOfToday(): Date {
  const now = new Date();
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // @db.Date：日期字符串按 UTC 零点解析，避免时区把日期挪一天
  return new Date(iso);
}
