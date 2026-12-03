/**
 * GET /api/mobile/me-profile/body —— 本地 App「身体」页（`/body`）的取数接口。
 *
 * ## 为什么是"把页面的 server block 搬过来"，而不是重写一遍
 *
 * 产品页 `app/(app)/body/page.tsx` 是**服务端组件**：取数、算序列、跑热量缺口回归
 * 全写在页面里（没有导出成 lib 函数）。APK 里没有 Node / Postgres，页面本身打不进去，
 * 所以这里把那段 server block **逐行搬进路由**，返回一模一样的 props：
 *
 *   页面第 108–243 行（`await getDashboardData()` → 四条 Prisma 查询 → 曲线/摘要/回归）
 *   ≈ 本文件 `GET()` 内部。
 *
 * 搬运时**没有写任何新公式**：
 *   · 加权/派生计算只调 `@ash/core/body` 的 `calcAge / calcBmi / calcTdee / analyzeDeficitVsWeight`；
 *   · 快照（演示模式下的体重序列、档案兜底）走 `getDashboardData()` 同一个函数；
 *   · 查询语句与页面逐字相同（`take: 400`、`orderBy: date asc`、`from = 今天-119`）。
 *
 * ⚠️ **页面改了这里必须跟着改**：两者是"同一段代码的两个副本"，不是抽象关系。
 *    之所以能接受这个副本，是因为页面里那段逻辑拿不到（未导出），
 *    而在 App 侧重算一遍的代价更大（会真的出现"两个界面两个数"）。
 *
 * ## 返回形状（= 页面传给组件的 props，一个字段都不多）
 *
 *   weightSeries / bodyFatSeries / girthSeries      → <WeightTrendCard> / <CompositionCard>
 *   profile.targetWeightKg                          → <WeightTrendCard targetWeightKg>
 *   latestWeight / latestFat / latestWaist          → 摘要卡 + <BodyLogForm defaultWeightKg>
 *   weightDelta / fatDelta / waistDelta / bmi / bmiDelta → 摘要卡的「N 天」差值
 *   deficit.* / deficitPoints                       → 「热量缺口」卡 + <DeficitScatter>
 *
 * 字段名与产品页里的局部变量名**逐个对齐**，本地页因此能逐字照抄 JSX（配方 §1）。
 * 日期一律 `YYYY-MM-DD`（`toIsoDate`），与图表组件的字符串日期比较方式一致。
 */

import { addDays, dateRange, toIsoDate } from '@ash/core/format/index';
import { analyzeDeficitVsWeight, calcAge, calcBmi, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, Gender } from '@ash/core/domain/index';
import type { DeficitWeightDay } from '@ash/core/body/index';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
/* 每次都按当前用户、当前时刻现算：不允许任何缓存或构建期预渲染 */
export const dynamic = 'force-dynamic';

/** 曲线与回归分析的时间窗口（天）—— 与页面 ANALYSIS_DAYS 一致 */
const ANALYSIS_DAYS = 120;

/** 摘要卡差值基准天数 —— 与页面 DELTA_DAYS 一致 */
const DELTA_DAYS = 7;

/** 围度字段（键名与 body-log-form 的 `girths` 一致，页面 GIRTH_FIELDS 逐字搬过来） */
const GIRTH_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'chest', label: '胸围' },
  { key: 'waist', label: '腰围' },
  { key: 'hip', label: '臀围' },
  { key: 'arm', label: '臂围' },
  { key: 'thigh', label: '腿围' },
];

interface SeriesPoint {
  date: string;
  value: number;
}

interface MeasurementRow {
  date: Date;
  weightKg: number | null;
  bodyFatPct: number | null;
  girths: unknown;
}

/** 序列末尾值与「至少 N 天前那个点」的差；不足两个点或跨度不够时返回 null（页面同款） */
function deltaOverDays(series: SeriesPoint[], days: number): number | null {
  if (series.length < 2) return null;
  const last = series[series.length - 1]!;
  const cutoff = toIsoDate(addDays(new Date(`${last.date}T00:00:00`), -days));
  const base = [...series].reverse().find((point) => point.date <= cutoff);
  if (!base) return null;
  return last.value - base.value;
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /* ── 1. 快照（演示模式即走 demo 数据；数据库模式给档案兜底与序列兜底）── */
    const dashboard = await getDashboardData();
    const dataSource = dashboard.dataSource;
    const demoWeightSeries = dashboard.weightSeries;
    let profile = dashboard.profile;

    const userId = await resolveUserId();
    const useDb = dataSource === 'database' && userId != null;

    const from = addDays(new Date(), -(ANALYSIS_DAYS - 1));

    let measurements: MeasurementRow[] = [];
    let dailies: Array<{ date: Date; activeCalories: number | null }> = [];
    let meals: Array<{ date: Date; kcal: number | null }> = [];

    /* ── 2. 四条查询：与页面逐字相同（含 take / orderBy / 日期下界）── */
    if (useDb) {
      const { prisma } = await import('@ash/db');
      const [profileRow, measurementRows, dailyRows, mealRows] = await Promise.all([
        prisma.profile.findUnique({ where: { userId: BigInt(userId) } }),
        prisma.bodyMeasurement.findMany({
          where: { userId: BigInt(userId) },
          orderBy: { date: 'asc' },
          take: 400,
        }),
        prisma.dailySummary.findMany({
          where: { userId: BigInt(userId), date: { gte: from } },
          orderBy: { date: 'asc' },
        }),
        prisma.mealLog.findMany({
          where: { userId: BigInt(userId), date: { gte: from }, deletedAt: null },
          select: { date: true, kcal: true },
        }),
      ]);
      measurements = measurementRows;
      dailies = dailyRows;
      meals = mealRows;
      /* 让档案口径与当前登录用户一致（数据层快照取的是库里第一个用户） */
      if (profileRow) {
        profile = {
          ...profile,
          gender: profileRow.gender,
          heightCm: profileRow.heightCm,
          bodyFatPct: profileRow.bodyFatPct,
          ageYears: calcAge(profileRow.birthdate),
          activityLevel: profileRow.activityLevel,
          goalType: profileRow.goalType,
          targetWeightKg: profileRow.targetWeightKg,
        };
      }
    }

    /* ── 3. 曲线数据 ── */
    const weightSeries: SeriesPoint[] = measurements.some((row) => row.weightKg != null)
      ? measurements
          .filter((row) => row.weightKg != null)
          .map((row) => ({ date: toIsoDate(row.date), value: row.weightKg as number }))
      : demoWeightSeries.map((point) => ({ date: point.date, value: point.value }));

    const bodyFatSeries: SeriesPoint[] = measurements
      .filter((row) => row.bodyFatPct != null)
      .map((row) => ({ date: toIsoDate(row.date), value: row.bodyFatPct as number }));

    const girthSeries = GIRTH_FIELDS.map((field) => ({
      key: field.key,
      label: field.label,
      points: measurements
        .filter((row) => {
          const g = row.girths as Record<string, number> | null;
          return g != null && typeof g[field.key] === 'number';
        })
        .map((row) => ({
          date: toIsoDate(row.date),
          value: (row.girths as Record<string, number>)[field.key]!,
        })),
    }));

    /* ── 4. 摘要 ── */
    const latestWeight = weightSeries[weightSeries.length - 1] ?? null;
    const latestFat = bodyFatSeries[bodyFatSeries.length - 1] ?? null;
    const waistSeries = girthSeries.find((item) => item.key === 'waist')?.points ?? [];
    const latestWaist = waistSeries[waistSeries.length - 1] ?? null;

    const weightDelta = deltaOverDays(weightSeries, DELTA_DAYS);
    const fatDelta = deltaOverDays(bodyFatSeries, DELTA_DAYS);
    const waistDelta = deltaOverDays(waistSeries, DELTA_DAYS);

    const bmi = latestWeight ? calcBmi(latestWeight.value, profile.heightCm) : null;
    /* BMI 的 7 天差值：用同样两个时间点的体重换算，而不是对 BMI 报销数 */
    const bmiDelta =
      weightDelta != null && latestWeight
        ? calcBmi(latestWeight.value, profile.heightCm)! -
          calcBmi(latestWeight.value - weightDelta, profile.heightCm)!
        : null;

    /* ── 5. 热量缺口回归（口径：档案 TDEE + 当日运动净消耗 − 当日饮食摄入）── */
    const energy = calcTdee({
      profile: {
        weightKg: latestWeight?.value ?? profile.weightKg ?? 0,
        heightCm: profile.heightCm,
        ageYears: profile.ageYears,
        gender: profile.gender as Gender,
        bodyFatPct: profile.bodyFatPct,
      },
      activityLevel: profile.activityLevel as ActivityLevel,
    });

    const weightByDate = new Map(weightSeries.map((point) => [point.date, point.value]));

    const intakeByDate = new Map<string, number>();
    for (const meal of meals) {
      const key = toIsoDate(meal.date);
      intakeByDate.set(key, (intakeByDate.get(key) ?? 0) + (meal.kcal ?? 0));
    }

    const extraBurnByDate = new Map<string, number>();
    for (const day of dailies) {
      extraBurnByDate.set(toIsoDate(day.date), day.activeCalories ?? 0);
    }

    /* 只有「当天有饮食记录」的日期才进入样本；是否有体重由回归函数内部再筛 */
    const candidateDays: DeficitWeightDay[] = dateRange(from, new Date())
      .filter((date) => intakeByDate.has(date))
      .map((date) => ({
        date,
        deficitKcal: Math.round(
          energy.tdee + (extraBurnByDate.get(date) ?? 0) - (intakeByDate.get(date) ?? 0),
        ),
        weightKg: weightByDate.get(date) ?? null,
      }));

    const deficit = analyzeDeficitVsWeight(candidateDays);

    const deficitPoints = candidateDays
      .map((day, index) => ({
        index,
        date: day.date,
        deficitKcal: day.deficitKcal,
        weightKg: day.weightKg,
      }))
      .filter((point): point is typeof point & { weightKg: number } => point.weightKg != null);

    /*
     * 字段名与产品页里的**局部变量名逐个对齐**：这样本地页可以把
     * `return (...)` 之后那段 JSX 一字不改地照抄过来（配方 §1 第 2 步），
     * 只把 `const xxx = ...` 那几行换成这里的解构。
     */
    return ok({
      dataSource,

      /* 档案里页面真正用到的：目标体重（画目标带） */
      profile: {
        targetWeightKg: profile.targetWeightKg,
      },

      weightSeries,
      bodyFatSeries,
      girthSeries,

      latestWeight,
      latestFat,
      latestWaist,
      weightDelta,
      fatDelta,
      waistDelta,
      bmi,
      bmiDelta,

      deficit: {
        avgDeficitKcal: deficit.avgDeficitKcal,
        actualWeeklyChangeKg: deficit.actualWeeklyChangeKg,
        theoreticalWeeklyChangeKg: deficit.theoreticalWeeklyChangeKg,
        sampleDays: deficit.sampleDays,
        enoughData: deficit.enoughData,
        r2: deficit.r2,
        deviationPct: deficit.deviationPct,
        fitLine: deficit.fitLine,
      },
      deficitPoints,
    });
  });
}