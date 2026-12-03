/**
 * 自适应代谢引擎（AME）· 每日快照的惰性计算
 *
 * ## 触发策略：惰性计算 + 按日快照
 *
 * 用户选择的是「每天获取数据算一次」。落地上刻意**不引入定时任务**：
 * 本项目跑在 2C2G 的自托管服务器上，本来就没有常驻调度进程；
 * 为了一天一个计算任务引入 pg-boss / node-cron，等于凭空多一套要监控的故障面。
 *
 * 做法：
 *  - 快照按 (userId, date) 幂等持久化在 `metabolic_snapshot`；
 *  - 需要时调 `ensureMetabolicSnapshot`：**当天已有就只读**，没有才算一次并写库。
 *    "每天算一次"靠数据本身保证，不需要谁来触发；
 *  - 补录了新数据想立刻看新结论 → `recomputeMetabolicSnapshot` 强制重算；
 *  - 计算窗口以**昨天**结尾，不含今天——今天的晚餐还没吃、体重还没称，
 *    把不完整的一天算进去会系统性低估摄入。
 *
 * ## 为什么跑两遍
 *
 * 引擎里"实测运动消耗"依赖 BMR（运动模型要用 BMR 算净消耗），
 * 而"个性化 BMR"的标定又依赖运动消耗——鸡生蛋问题。
 * 解法：第一遍用公式 BMR 补出运动消耗并标定，第二遍用标定出的个性化 BMR
 * 重算运动消耗。公式 BMR 与个性化 BMR 通常只差 5% 左右，所以两遍即可收敛，
 * 到不了需要迭代修复的程度。
 */

import type { Prisma, PrismaClient } from '@ash/db';
import { addDays, toIsoDate } from '@ash/core/format/index';
import { buildMetabolicSnapshot, estimateExerciseEnergy, learnPersonalFactor } from '@ash/core/metabolism/index';
import { calcAge } from '@ash/core/body/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import type { ExerciseEnergyInput } from '@ash/core/metabolism/index';
import type {
  ExerciseEnergyRequest,
  MetabolicInputDay,
  MetabolicSnapshot,
  StrengthLiftSnapshot,
} from '@ash/ai';

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

/** 标定窗口（天）。28 天能覆盖一个完整的月经周期，信噪比与响应速度平衡得最好 */
export const CALIBRATION_WINDOW_DAYS = 28;

/** 学习个人校正系数时回看的运动场次上限 */
const PERSONAL_FACTOR_SAMPLE_LIMIT = 40;

/** 力量分档时回看的历史场次上限（够覆盖一个训练周期） */
const STRENGTH_SESSION_LIMIT = 200;

/* ------------------------------------------------------------------ */
/* 公开入口                                                            */
/* ------------------------------------------------------------------ */

/** 惰性取 Prisma 客户端（不生成过就不 import，开发早期不会崩） */
async function client(): Promise<PrismaClient> {
  const mod = await import('@ash/db');
  return mod.prisma;
}

/**
 * 取指定日期的代谢快照；没有则算一次并落库。
 * 幂等：同一天重复调用只写一行、返回同一份结论。
 */
export async function ensureMetabolicSnapshot(
  userId: number,
  date: string,
): Promise<MetabolicSnapshot> {
  const prisma = await client();
  const existing = await readSnapshot(prisma, userId, date);
  if (existing) return existing;
  return recomputeMetabolicSnapshot(userId, date);
}

/** 强制重算并写库。补录新数据、或 AI 工具显式要求时调用。 */
export async function recomputeMetabolicSnapshot(
  userId: number,
  date: string,
): Promise<MetabolicSnapshot> {
  const prisma = await client();
  const snapshot = await computeSnapshot(prisma, userId, date);
  await writeSnapshot(prisma, userId, date, snapshot);
  return snapshot;
}

/** 只读，不计算；找不到返回 null */
export async function readMetabolicSnapshot(
  userId: number,
  date: string,
): Promise<MetabolicSnapshot | null> {
  const prisma = await client();
  return readSnapshot(prisma, userId, date);
}

/* ------------------------------------------------------------------ */
/* 计算                                                                */
/* ------------------------------------------------------------------ */

/** 一次运动的最小信息（补算缺消耗字段的记录用） */
interface SessionForEnergy {
  date: string;
  sportType: string;
  durationS: number;
  avgHr: number | null;
  maxHr: number | null;
  distanceKm: number | null;
  volumeKg: number;
  hrZones: Record<string, number> | null;
  calories: number | null;
}

/** 计算当日快照（纯读，不落库） */
async function computeSnapshot(
  prisma: PrismaClient,
  userId: number,
  date: string,
): Promise<MetabolicSnapshot> {
  /* ---- 1. 档案与身体基准 ---- */
  const profileRow = await prisma.profile.findUnique({ where: { userId: BigInt(userId) } });
  const latestWeight = await prisma.bodyMeasurement.findFirst({
    where: { userId: BigInt(userId), weightKg: { not: null } },
    orderBy: { date: 'desc' },
  });
  const weightKg = latestWeight?.weightKg ?? null;

  const profile = {
    heightCm: Number(profileRow?.heightCm ?? 170),
    ageYears: profileRow?.birthdate ? calcAge(profileRow.birthdate) : 30,
    gender: (profileRow?.gender as Gender | undefined) ?? 'male',
    bodyFatPct: (profileRow?.bodyFatPct as number | null | undefined) ?? null,
    declaredActivityLevel: (profileRow?.activityLevel as ActivityLevel | undefined) ?? 'sedentary',
    goalType: (profileRow?.goalType as GoalType | undefined) ?? 'maintain',
    targetWeightKg: (profileRow?.targetWeightKg as number | null | undefined) ?? null,
  };

  // 连体重都没有 → 只能告诉用户缺什么，不算
  if (weightKg == null || weightKg <= 0) {
    return buildMetabolicSnapshot({
      profile,
      days: [],
      latestWeightKg: weightKg,
    });
  }

  /* ---- 2. 心率基准（设备实测优先，比人口学公式准得多） ---- */
  const restingHrRow = await prisma.dailySummary.findFirst({
    where: { userId: BigInt(userId), restingHr: { not: null } },
    orderBy: { date: 'desc' },
  });
  const restingHr = restingHrRow?.restingHr ?? null;

  const maxHrRow = await prisma.workoutSession.findFirst({
    where: { userId: BigInt(userId), deletedAt: null, maxHr: { not: null } },
    orderBy: { maxHr: 'desc' },
    select: { maxHr: true },
  });
  const maxHrRef = maxHrRow?.maxHr ?? null;

  /* ---- 3. 标定窗口的每日输入 ---- */
  const windowEnd = addDays(new Date(date), -1); // 以昨天结尾
  const windowStart = addDays(windowEnd, -(CALIBRATION_WINDOW_DAYS - 1));
  const fromIso = toIsoDate(windowStart);
  const toIso = toIsoDate(windowEnd);

  const rawInputs = await fetchMetabolicInputs(prisma, userId, fromIso, toIso);
  const sessions = await fetchSessionsForEnergy(prisma, userId, fromIso, toIso);

  const deviceByDate = new Map<string, number>();
  const needsEstimate: SessionForEnergy[] = [];
  for (const s of sessions) {
    if (s.calories != null && s.calories > 0) {
      deviceByDate.set(s.date, (deviceByDate.get(s.date) ?? 0) + s.calories);
    } else if (s.durationS > 0) {
      needsEstimate.push(s);
    }
  }

  /* ---- 4. 个人校正系数（从历史「设备报告 vs 模型估算」学来） ---- */
  const personalFactor = await computePersonalFactor(prisma, userId, {
    weightKg,
    ageYears: profile.ageYears,
    gender: profile.gender,
    bmrKcal: formulaBmrFor(weightKg, profile),
    restingHr,
    maxHrRef,
  });

  const lifts = await fetchStrengthLifts(prisma, userId);

  /* ---- 5. 两遍计算 ---- */
  // 第一遍：公式 BMR 补运动消耗
  const exercise1 = estimateMissingExercise(needsEstimate, deviceByDate, {
    weightKg,
    ageYears: profile.ageYears,
    gender: profile.gender,
    bmrKcal: formulaBmrFor(weightKg, profile),
    restingHr,
    maxHrRef,
  });

  const pass1 = buildMetabolicSnapshot({
    profile,
    days: mergeInputs(rawInputs, exercise1),
    latestWeightKg: weightKg,
    restingHr,
    maxHrRef,
    lifts,
    personalFactor,
    windowDays: CALIBRATION_WINDOW_DAYS,
  });

  // 第二遍：标定成功了才值得用个性化 BMR 重算
  if (!pass1.calibrated || needsEstimate.length === 0) return pass1;

  const exercise2 = estimateMissingExercise(needsEstimate, deviceByDate, {
    weightKg,
    ageYears: profile.ageYears,
    gender: profile.gender,
    bmrKcal: pass1.adaptedBmrKcal,
    restingHr,
    maxHrRef,
  });

  return buildMetabolicSnapshot({
    profile,
    days: mergeInputs(rawInputs, exercise2),
    latestWeightKg: weightKg,
    restingHr,
    maxHrRef,
    lifts,
    personalFactor,
    windowDays: CALIBRATION_WINDOW_DAYS,
  });
}

/** 设备已报「主动消耗」的按日合计 */
function deviceExerciseByDate(sessions: SessionForEnergy[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) {
    if (s.calories == null || s.calories <= 0) continue;
    out.set(s.date, (out.get(s.date) ?? 0) + s.calories);
  }
  return out;
}

/** 为缺消耗字段的运动补算，并与设备值合并 */
function estimateMissingExercise(
  needsEstimate: SessionForEnergy[],
  deviceByDate: Map<string, number>,
  cfg: {
    weightKg: number;
    ageYears: number;
    gender: Gender;
    bmrKcal: number;
    restingHr: number | null;
    maxHrRef: number | null;
  },
): Map<string, number> {
  const out = new Map(deviceByDate);
  for (const s of needsEstimate) {
    const input: ExerciseEnergyInput = {
      sportCode: s.sportType,
      durationS: s.durationS,
      avgHr: s.avgHr,
      maxHr: s.maxHr,
      hrZones: s.hrZones as ExerciseEnergyInput['hrZones'],
      distanceKm: s.distanceKm,
      volumeLoadKg: s.volumeKg > 0 ? s.volumeKg : null,
      weightKg: cfg.weightKg,
      ageYears: cfg.ageYears,
      gender: cfg.gender,
      bmrKcal: cfg.bmrKcal,
      restingHr: cfg.restingHr,
      maxHrRef: cfg.maxHrRef,
      // 标定必须用模型**原值**：一旦套上个人系数，设备与模型之间的偏差
      // 会被"校正"掉，自我学习就永远学不到东西了。
      personalFactor: 1,
    };
    out.set(s.date, (out.get(s.date) ?? 0) + estimateExerciseEnergy(input).netKcal);
  }
  return out;
}

/** SQL 取回的每日输入 + 运动消耗 → 引擎的 `EnergyBalanceDay[]` */
function mergeInputs(
  rows: MetabolicInputDay[],
  exerciseByDate: Map<string, number>,
): MetabolicInputDay[] {
  return rows.map((r) => ({
    ...r,
    exerciseNetKcal: exerciseByDate.get(r.date) ?? 0,
  }));
}

/** 公式 BMR（用一份最小快照拿值，避免在 web 层重写公式） */
function formulaBmrFor(
  weightKg: number,
  profile: { heightCm: number; ageYears: number; gender: Gender; bodyFatPct: number | null },
): number {
  return buildMetabolicSnapshot({
    profile: { ...profile, declaredActivityLevel: 'sedentary', goalType: 'maintain' },
    days: [],
    latestWeightKg: weightKg,
  }).formulaBmrKcal;
}

/* ------------------------------------------------------------------ */
/* 快照读写                                                            */
/* ------------------------------------------------------------------ */

async function readSnapshot(
  prisma: PrismaClient,
  userId: number,
  date: string,
): Promise<MetabolicSnapshot | null> {
  const row = await prisma.metabolicSnapshot.findUnique({
    where: { userId_date: { userId: BigInt(userId), date: new Date(date) } },
  });
  if (!row) return null;

  // payload 里存的是完整结论，直接还原；
  // 万一 payload 是旧版本结构不完整，宁可按列重建，也不要把错值扔给上层。
  const payload = row.payload as Partial<MetabolicSnapshot> | null;
  if (payload && typeof payload === 'object' && 'adaptedBmrKcal' in payload) {
    return payload as MetabolicSnapshot;
  }
  return rowToSnapshot(row);
}

/** 旧结构降级：只映射列，缺失字段给中性默认值 */
function rowToSnapshot(row: {
  modelVersion: string;
  calibrated: boolean;
  calibrationReason: string | null;
  referenceWeightKg: number;
  formulaBmrKcal: number;
  declaredActivityLevel: string;
  adaptedBmrKcal: number;
  measuredExpenditureKcal: number | null;
  adaptationFactor: number;
  activityFactor: number;
  activityFactorSource: string;
  trendKgPerWeek: number;
  predictedWeightKg: number | null;
  predictedBmrKcal: number | null;
  predictedTdeeKcal: number | null;
  dailyTargetKcal: number;
  formulaBasedTargetKcal: number;
  goalType: string;
  confidence: number;
  confidenceLevel: string;
  dataDays: number;
  weightPoints: number;
  intakeCoverage: number;
}): MetabolicSnapshot {
  const activitySource = row.activityFactorSource === 'steps' ? 'steps' : 'declared';
  const confidenceLevel =
    row.confidenceLevel === 'high' || row.confidenceLevel === 'medium' ? row.confidenceLevel : 'low';

  return {
    modelVersion: row.modelVersion,
    calibrated: row.calibrated,
    calibrationReason: row.calibrationReason,
    gender: 'male',
    ageYears: 30,
    heightCm: 170,
    bodyFatPct: null,
    referenceWeightKg: row.referenceWeightKg,
    restingHr: null,
    maxHrRef: null,
    formulaBmrKcal: row.formulaBmrKcal,
    adaptedBmrKcal: row.adaptedBmrKcal,
    bmrSource: row.calibrated ? 'calibrated' : 'formula',
    measuredExpenditureKcal: row.measuredExpenditureKcal,
    adaptationFactor: row.adaptationFactor,
    activityFactor: row.activityFactor,
    activityFactorSource: activitySource,
    avgExerciseNetKcal: 0,
    declaredActivityLevel: row.declaredActivityLevel as ActivityLevel,
    declaredActivityLabel: row.declaredActivityLevel,
    trendKgPerWeek: row.trendKgPerWeek,
    weightNoiseKg: 0,
    tomorrow:
      row.predictedBmrKcal != null
        ? {
            predictedWeightKg: row.predictedWeightKg ?? row.referenceWeightKg,
            predictedFormulaBmrKcal: row.formulaBmrKcal,
            predictedBmrKcal: row.predictedBmrKcal,
            bmrDeltaKcal: 0,
            bmrDeltaFromWeightKcal: 0,
            bmrDeltaFromAdaptationKcal: 0,
            predictedTdeeKcal: row.predictedTdeeKcal ?? 0,
            predictedTdeeWithExerciseKcal: row.predictedTdeeKcal ?? 0,
            expectedExerciseNetKcal: 0,
            confidence: row.confidence,
            summary: '历史快照',
            notes: [],
          }
        : null,
    dailyTargetKcal: row.dailyTargetKcal,
    formulaBasedTargetKcal: row.formulaBasedTargetKcal,
    targetDeltaKcal: row.dailyTargetKcal - row.formulaBasedTargetKcal,
    goalType: row.goalType as GoalType,
    goalLabel: row.goalType,
    strength: null,
    exercisePersonalFactor: null,
    confidence: row.confidence,
    confidenceLevel,
    dataDays: row.dataDays,
    weightPoints: row.weightPoints,
    intakeDays: 0,
    intakeCoverage: row.intakeCoverage,
    avgSteps: null,
    summary: '历史快照（结论字段已按新版结构重建）',
    warnings: [],
    facts: [],
  };
}

async function writeSnapshot(
  prisma: PrismaClient,
  userId: number,
  date: string,
  s: MetabolicSnapshot,
): Promise<void> {
  // Prisma 的 create/update 输入是严格的判别联合（Checked / Unchecked 两套），
  // 手写对象字面量无法直接满足。这里显式断言到 Unchecked 分支：
  // 我们已经自己填好了 userId 标量，不依赖关系型写法，Unchecked 正是这一套语义。
  const row = {
    userId: BigInt(userId),
    date: new Date(date),
    referenceWeightKg: s.referenceWeightKg,
    formulaBmrKcal: s.formulaBmrKcal,
    declaredActivityLevel: s.declaredActivityLevel,
    calibrated: s.calibrated,
    calibrationReason: s.calibrationReason,
    adaptedBmrKcal: s.adaptedBmrKcal,
    measuredExpenditureKcal: s.measuredExpenditureKcal,
    adaptationFactor: s.adaptationFactor,
    activityFactor: s.activityFactor,
    activityFactorSource: s.activityFactorSource,
    trendKgPerWeek: s.trendKgPerWeek,
    predictedWeightKg: s.tomorrow?.predictedWeightKg ?? null,
    predictedBmrKcal: s.tomorrow?.predictedBmrKcal ?? null,
    predictedTdeeKcal: s.tomorrow?.predictedTdeeKcal ?? null,
    dailyTargetKcal: s.dailyTargetKcal,
    formulaBasedTargetKcal: s.formulaBasedTargetKcal,
    goalType: s.goalType,
    confidence: s.confidence,
    confidenceLevel: s.confidenceLevel,
    dataDays: s.dataDays,
    weightPoints: s.weightPoints,
    intakeCoverage: s.intakeCoverage,
    exercisePersonalFactor: s.exercisePersonalFactor,
    payload: s as unknown as Record<string, unknown>,
    modelVersion: s.modelVersion,
  } as unknown as Prisma.MetabolicSnapshotUncheckedCreateInput;

  await prisma.metabolicSnapshot.upsert({
    where: { userId_date: { userId: BigInt(userId), date: new Date(date) } },
    create: row,
    update: row,
  });
}

/* ------------------------------------------------------------------ */
/* AI 端口用的取数辅助                                                 */
/* ------------------------------------------------------------------ */

/**
 * 标定窗口的每日输入。
 *
 * 走 SQL 函数 `fn_metabolic_inputs` 一次聚合完四张表（摄入 / 体重 / 运动 / 步数），
 * 而不是逐天查 28×4 次。更重要的是「**没有记录**」与「**记录为 0**」
 * 在 SQL 里能精确区分（NULL vs 0）——把没记饮食当成 0 会低估平均摄入，
 * 进而反推出偏低的 TDEE，用户会越吃越少却越不掉秤。
 */
export async function fetchMetabolicInputs(
  prisma: PrismaClient,
  userId: number,
  from: string,
  to: string,
  /** IANA 时区，决定 timestamptz 的运动记录归到哪一天。必须显式传，别赌数据库时区 */
  timezone?: string,
): Promise<MetabolicInputDay[]> {
  const tz = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const rows = await prisma.$queryRaw<
    Array<{
      day: Date;
      intake_kcal: number | null;
      weight_kg: number | null;
      exercise_net_kcal: number | null;
      sessions_missing_calories: number | null;
      steps: number | null;
    }>
  >`SELECT * FROM fn_metabolic_inputs(${BigInt(userId)}, ${new Date(from)}::date, ${new Date(to)}::date, ${tz}::text)`;

  return rows.map((r) => ({
    date: toIsoDate(r.day),
    intakeKcal: r.intake_kcal,
    weightKg: r.weight_kg,
    exerciseNetKcal: r.exercise_net_kcal ?? 0,
    steps: r.steps,
  }));
}

/** 窗口内的运动会话（补算缺消耗字段用） */
export async function fetchSessionsForEnergy(
  prisma: PrismaClient,
  userId: number,
  from: string,
  to: string,
): Promise<SessionForEnergy[]> {
  // 用**服务端本地日界**，与 lib/data/prisma.ts 的 dayRange、以及
  // SQL 侧 fn_metabolic_inputs 的时区口径保持一致——三处必须同一套，
  // 否则同一次运动会被算进不同的天。
  const range = localDayRange(from, to);

  const rows = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      startAt: { gte: range.gte, lt: range.lt },
    },
    include: { entries: { include: { sets: true } } },
    orderBy: { startAt: 'asc' },
  });

  return rows.map((row) => ({
    // toIsoDate 取服务端本地时区的自然日，与 dayRange 的边界同源
    date: toIsoDate(row.startAt),
    sportType: row.sportType,
    durationS: row.durationS ?? 0,
    avgHr: row.avgHr,
    maxHr: row.maxHr,
    distanceKm: row.distanceKm,
    volumeKg: sumVolume(row.entries),
    hrZones: (row.hrZones as Record<string, number> | null) ?? null,
    calories: row.calories,
  }));
}

/** [from, to] 的本地日界（含 to 当天整天） */
function localDayRange(from: string, to: string): { gte: Date; lt: Date } {
  const parse = (iso: string): Date => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y!, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
  };
  const gte = parse(from);
  const lt = parse(to);
  lt.setDate(lt.getDate() + 1); // 含 to 当天
  return { gte, lt };
}

/** Σ(重量×次数)，跳过热热组——与 core 的 sessionVolume 同一口径 */
function sumVolume(entries: Array<{ sets: Array<{ weightKg: number | null; reps: number | null; isWarmup: boolean | null }> }>): number {
  return entries.reduce(
    (sum, e) => sum + e.sets.reduce((s, set) => s + (set.isWarmup ? 0 : (set.weightKg ?? 0) * (set.reps ?? 0)), 0),
    0,
  );
}

/** 力量记录（同一动作取历史最好 1RM，按 Epley 估） */
export async function fetchStrengthLifts(
  prisma: PrismaClient,
  userId: number,
): Promise<StrengthLiftSnapshot[]> {
  const rows = await prisma.workoutSession.findMany({
    where: { userId: BigInt(userId), deletedAt: null },
    orderBy: { startAt: 'desc' },
    take: STRENGTH_SESSION_LIMIT,
    // 只 include `sets`：ExerciseEntry 的 exerciseId 是**标量**而不是关联
    // （schema 里没有 exercise 关系），动作名要另外按 id 批量查，见下。
    include: { entries: { include: { sets: true } } },
  });

  // 批量取动作名（一次查询，避免 N+1）
  const exerciseIds = [
    ...new Set(
      rows
        .flatMap((r) => r.entries)
        .map((e) => e.exerciseId)
        .filter((id): id is bigint => id != null)
        .map((id) => id.toString()),
    ),
  ];
  const nameById = new Map<string, string>();
  if (exerciseIds.length > 0) {
    const exercises = await prisma.exercise.findMany({
      where: { id: { in: exerciseIds.map((v) => BigInt(v)) } },
      select: { id: true, name: true },
    });
    for (const e of exercises) nameById.set(e.id.toString(), e.name);
  }

  const best = new Map<string, { exerciseName: string | null; standardKey: null; oneRmKg: number }>();

  for (const row of rows) {
    for (const entry of row.entries) {
      let oneRm = 0;
      for (const set of entry.sets) {
        if (set.isWarmup) continue;
        const w = set.weightKg ?? 0;
        const r = set.reps ?? 0;
        if (w <= 0 || r <= 0) continue;
        // Epley：r=1 时公式会高估 3.3%，特判回原值
        const e = r === 1 ? w : w * (1 + r / 30);
        if (e > oneRm) oneRm = e;
      }
      if (oneRm <= 0) continue;

      const name = entry.exerciseId != null ? nameById.get(entry.exerciseId.toString()) ?? null : null;
      const key = name ?? `__id_${entry.id}`;
      const prev = best.get(key);
      if (!prev || oneRm > prev.oneRmKg) {
        best.set(key, { exerciseName: name, standardKey: null, oneRmKg: oneRm });
      }
    }
  }

  return [...best.values()];
}

/**
 * 从历史「设备报告 vs 模型估算」学习个人校正系数。
 *
 * 只用**设备有主动消耗且有心率**的场次：没有设备值就没得学；
 * 没有心率则模型本身就在兜底口径上，比值学不到真东西。
 */
async function computePersonalFactor(
  prisma: PrismaClient,
  userId: number,
  cfg: {
    weightKg: number;
    ageYears: number;
    gender: Gender;
    bmrKcal: number;
    restingHr: number | null;
    maxHrRef: number | null;
  },
): Promise<number | null> {
  const rows = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      calories: { not: null, gt: 0 },
      avgHr: { not: null },
    },
    orderBy: { startAt: 'desc' },
    take: PERSONAL_FACTOR_SAMPLE_LIMIT,
    include: { entries: { include: { sets: true } } },
  });

  const samples = rows.map((row) => {
    const input: ExerciseEnergyInput = {
      sportCode: row.sportType,
      durationS: row.durationS ?? 0,
      avgHr: row.avgHr,
      maxHr: row.maxHr,
      hrZones: (row.hrZones as Record<string, number> | null) as ExerciseEnergyInput['hrZones'],
      distanceKm: row.distanceKm,
      volumeLoadKg: sumVolume(row.entries) || null,
      weightKg: cfg.weightKg,
      ageYears: cfg.ageYears,
      gender: cfg.gender,
      bmrKcal: cfg.bmrKcal,
      restingHr: cfg.restingHr,
      maxHrRef: cfg.maxHrRef,
      personalFactor: 1,
    };
    return {
      estimatedNetKcal: estimateExerciseEnergy(input).netKcal,
      reportedNetKcal: row.calories as number,
    };
  });

  return learnPersonalFactor(samples).factor;
}

/** 组装某次运动的能量估算输入（AI 工具 `explain_exercise_burn` 用） */
export async function fetchExerciseEnergyRequest(
  prisma: PrismaClient,
  userId: number,
  workoutId: number,
): Promise<ExerciseEnergyRequest | null> {
  const row = await prisma.workoutSession.findFirst({
    where: { id: BigInt(workoutId), userId: BigInt(userId), deletedAt: null },
    include: { entries: { include: { sets: true } } },
  });
  if (!row) return null;

  const profileRow = await prisma.profile.findUnique({ where: { userId: BigInt(userId) } });
  const latestWeight = await prisma.bodyMeasurement.findFirst({
    where: { userId: BigInt(userId), weightKg: { not: null } },
    orderBy: { date: 'desc' },
  });
  // 体重只存在 BodyMeasurement 上，Profile 没有 weightKg 字段
  const weightKg = latestWeight?.weightKg ?? 0;
  if (weightKg <= 0) return null;

  const restingHrRow = await prisma.dailySummary.findFirst({
    where: { userId: BigInt(userId), restingHr: { not: null } },
    orderBy: { date: 'desc' },
  });

  const snapshot = await prisma.metabolicSnapshot.findFirst({
    where: { userId: BigInt(userId) },
    orderBy: { date: 'desc' },
  });

  return {
    weightKg,
    workout: {
      id: Number(row.id),
      sportType: row.sportType,
      startAt: row.startAt.toISOString(),
      durationS: row.durationS,
      avgHr: row.avgHr,
      maxHr: row.maxHr,
      distanceKm: row.distanceKm,
      calories: row.calories,
      hrZones: (row.hrZones as ExerciseEnergyRequest['workout']['hrZones']) ?? null,
      volumeKg: sumVolume(row.entries),
      source: row.source,
    },
    profile: {
      name: '我',
      gender: (profileRow?.gender as Gender | undefined) ?? 'male',
      heightCm: Number(profileRow?.heightCm ?? 170),
      weightKg,
      bodyFatPct: (profileRow?.bodyFatPct as number | null | undefined) ?? null,
      ageYears: profileRow?.birthdate ? calcAge(profileRow.birthdate) : 30,
      activityLevel: (profileRow?.activityLevel as ActivityLevel | undefined) ?? 'sedentary',
      goalType: (profileRow?.goalType as GoalType | undefined) ?? 'maintain',
      targetWeightKg: (profileRow?.targetWeightKg as number | null | undefined) ?? null,
      aiMemory: {},
    },
    adaptedBmrKcal: snapshot?.adaptedBmrKcal ?? null,
    restingHr: restingHrRow?.restingHr ?? null,
    maxHrRef: row.maxHr,
    personalFactor: snapshot?.exercisePersonalFactor ?? null,
  };
}
