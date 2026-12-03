/**
 * /api/mealplan —— 备餐计划（规格 §8.7 / §3.3 C4）
 *
 * GET  ?week=YYYY-Www：按 ISO 周返回该周所有「某天某餐」的安排
 * POST 新增/覆盖一条安排（同一周同一天同一餐次 upsert）
 */

import { z } from 'zod';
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

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const week = url.searchParams.get('week')?.trim() || toIsoWeek(new Date());
    const range = isoWeekRange(week);
    if (!range) return fail('invalid_args', '周次格式应为 YYYY-Www，例如 2026-W42', 400);

    if (currentDataSource() === 'demo') {
      return ok({ week, startDate: iso(range.start), endDate: iso(range.endExclusive), entries: [] });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const plan = await prisma.mealPlan.findFirst({ where: { householdId: BigInt(householdId) } });
    if (!plan) {
      return ok({ week, startDate: iso(range.start), endDate: iso(range.endExclusive), entries: [] });
    }

    const entries = await prisma.mealPlanEntry.findMany({
      where: { planId: plan.id, date: { gte: range.start, lt: range.endExclusive } },
      orderBy: [{ date: 'asc' }, { mealType: 'asc' }],
    });

    const recipeIds = [...new Set(entries.map((e) => e.recipeId).filter((id): id is bigint => id != null))];
    const recipes = recipeIds.length
      ? await prisma.recipe.findMany({ where: { id: { in: recipeIds } }, select: { id: true, name: true, slug: true } })
      : [];
    const recipeMap = new Map(recipes.map((r) => [Number(r.id), r]));

    return ok({
      week,
      startDate: iso(range.start),
      endDate: iso(range.endExclusive),
      planId: Number(plan.id),
      entries: entries.map((entry) => ({
        id: Number(entry.id),
        date: entry.date.toISOString().slice(0, 10),
        mealType: entry.mealType,
        recipeId: entry.recipeId ? Number(entry.recipeId) : null,
        recipeName: entry.recipeId ? (recipeMap.get(Number(entry.recipeId))?.name ?? null) : null,
        servings: entry.servings,
        note: entry.note,
      })),
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const entrySchema = z.object({
  date: z.string().trim().min(1, '请提供日期'),
  mealType: z.enum(MEAL_TYPES),
  recipeId: z.number().int().positive().optional().nullable(),
  servings: z.number().positive().max(50).optional().nullable(),
  note: z.string().trim().max(200).optional().nullable(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存备餐计划', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(entrySchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const date = new Date(input.date);
    if (Number.isNaN(date.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const plan =
      (await prisma.mealPlan.findFirst({ where: { householdId: BigInt(householdId) } })) ??
      (await prisma.mealPlan.create({ data: { householdId: BigInt(householdId), name: '备餐计划' } }));

    const entry = await prisma.mealPlanEntry.upsert({
      where: { planId_date_mealType: { planId: plan.id, date, mealType: input.mealType } },
      update: { recipeId: input.recipeId ? BigInt(input.recipeId) : null, servings: input.servings ?? null, note: input.note ?? null },
      create: {
        planId: plan.id,
        date,
        mealType: input.mealType,
        recipeId: input.recipeId ? BigInt(input.recipeId) : null,
        servings: input.servings ?? null,
        note: input.note ?? null,
      },
    });

    const data = {
      id: Number(entry.id),
      planId: Number(plan.id),
      date: input.date,
      mealType: entry.mealType,
      recipeId: entry.recipeId ? Number(entry.recipeId) : null,
      servings: entry.servings,
      note: entry.note,
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}

/** 解析 YYYY-Www → [周一, 下周一) */
function isoWeekRange(week: string): { start: Date; endExclusive: Date } | null {
  const match = /^(\d{4})-W(\d{1,2})$/.exec(week);
  if (!match) return null;
  const year = Number(match[1]);
  const weekNo = Number(match[2]);
  if (weekNo < 1 || weekNo > 53) return null;

  const jan4 = new Date(year, 0, 4);
  const jan4Day = jan4.getDay() || 7; // Mon=1..Sun=7
  const week1Monday = new Date(year, 0, 4 - jan4Day + 1);
  week1Monday.setHours(0, 0, 0, 0);

  const start = new Date(week1Monday);
  start.setDate(week1Monday.getDate() + (weekNo - 1) * 7);

  const endExclusive = new Date(start);
  endExclusive.setDate(start.getDate() + 7);
  return { start, endExclusive };
}

/** 日期 → ISO 周字符串（YYYY-Www） */
function toIsoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum); // 移到本周四
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function iso(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
