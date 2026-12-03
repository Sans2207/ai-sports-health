/**
 * 身体（2026-10-29 改版 · 模板 A）
 *
 * 页面结构（自上而下）：
 *  1. 头部行：左 `身体`，右文本按钮 `档案` → /body/profile
 *  2. 摘要卡：体重 / 体脂 / BMI / 腰围 + 与 7 天前差值
 *  3. 体重卡：7 / 30 / 90 / 365 天 + 移动平均
 *  4. 体脂 / 围度卡：分段切换
 *  5. 热量缺口卡：四个数字 + 散点
 *  6. `记录` 主按钮 → 行内展开录入表单
 *
 * Server Component 只负责取数与计算；3D 水晶柱卡已删除（低端机降档后是空块）。
 * 口径：热量缺口 = 档案 TDEE + 当日运动净消耗 − 当日饮食摄入；
 * 只把「当天有饮食记录」的日子送进回归，是否有体重由回归函数内部再筛。
 */

import Link from 'next/link';
import { addDays, dateRange, toIsoDate } from '@ash/core/format/index';
import { analyzeDeficitVsWeight, calcAge, calcBmi, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, Gender } from '@ash/core/domain/index';
import type { DeficitWeightDay } from '@ash/core/body/index';
import { Card, CardHeader, InlineNote, Reveal, cn } from '@ash/ui';
import { CompositionCard, WeightTrendCard, type GirthSeries, type SeriesPoint } from '@/features/body/body-charts';
import { DeficitScatter, type DeficitPoint } from '@/features/body/deficit-chart';
import { BodyLogForm } from '@/features/body/body-log-form';
import { getDashboardData } from '@/lib/data';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

/** 曲线与回归分析的时间窗口（天） */
const ANALYSIS_DAYS = 120;

/** 摘要卡差值基准天数 */
const DELTA_DAYS = 7;

/** 围度字段（与 body-log-form 的键名保持一致） */
const GIRTH_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'chest', label: '胸围' },
  { key: 'waist', label: '腰围' },
  { key: 'hip', label: '臀围' },
  { key: 'arm', label: '臂围' },
  { key: 'thigh', label: '腿围' },
];

interface MeasurementRow {
  date: Date;
  weightKg: number | null;
  bodyFatPct: number | null;
  girths: unknown;
}

/** 序列末尾值与「至少 N 天前那个点」的差；不足两个点或跨度不够时返回 null */
function deltaOverDays(series: SeriesPoint[], days: number): number | null {
  if (series.length < 2) return null;
  const last = series[series.length - 1]!;
  const cutoff = toIsoDate(addDays(new Date(`${last.date}T00:00:00`), -days));
  const base = [...series].reverse().find((point) => point.date <= cutoff);
  if (!base) return null;
  return last.value - base.value;
}

/** 一个摘要数字：值 + 单位；给了 delta 才显示「与 N 天前差值」（降 = intake，升 = burn） */
function Metric({
  label,
  value,
  unit,
  digits = 1,
  delta,
}: {
  label: string;
  value: number | null;
  unit?: string;
  digits?: number;
  delta?: number | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-100 font-medium text-ink-2">{label}</span>
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="tnum text-num font-semibold leading-none tracking-tight text-ink">
          {value == null ? '--' : value.toFixed(digits)}
        </span>
        {unit ? <span className="text-100 text-ink-3">{unit}</span> : null}
      </span>
      {delta === undefined ? null : (
        <span
          className={cn(
            'tnum text-100 font-medium',
            delta == null ? 'text-ink-3' : delta > 0 ? 'text-burn' : delta < 0 ? 'text-intake' : 'text-ink-3',
          )}
        >
          {delta == null ? (
            '—'
          ) : (
            <>
              <span className="font-normal text-ink-3">{DELTA_DAYS} 天 </span>
              {delta > 0 ? '+' : delta < 0 ? '−' : ''}
              {Math.abs(delta).toFixed(digits)}
            </>
          )}
        </span>
      )}
    </div>
  );
}

export default async function BodyPage() {
  const dashboard = await getDashboardData();
  const dataSource = dashboard.dataSource;
  const demoWeightSeries = dashboard.weightSeries;
  // 默认用数据层快照里的档案（演示模式即走这里）
  let profile = dashboard.profile;

  const userId = await resolveUserId();
  const useDb = dataSource === 'database' && userId != null;

  const from = addDays(new Date(), -(ANALYSIS_DAYS - 1));

  let measurements: MeasurementRow[] = [];
  let dailies: Array<{ date: Date; activeCalories: number | null }> = [];
  let meals: Array<{ date: Date; kcal: number | null }> = [];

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
    // 让档案口径与当前登录用户一致（数据层的快照取的是库里第一个用户）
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

  /* ------------------------- 曲线数据 ------------------------- */

  const weightSeries: SeriesPoint[] = measurements.some((row) => row.weightKg != null)
    ? measurements
        .filter((row) => row.weightKg != null)
        .map((row) => ({ date: toIsoDate(row.date), value: row.weightKg as number }))
    : demoWeightSeries.map((point) => ({ date: point.date, value: point.value }));

  const bodyFatSeries: SeriesPoint[] = measurements
    .filter((row) => row.bodyFatPct != null)
    .map((row) => ({ date: toIsoDate(row.date), value: row.bodyFatPct as number }));

  const girthSeries: GirthSeries[] = GIRTH_FIELDS.map((field) => ({
    key: field.key,
    label: field.label,
    points: measurements
      .filter((row) => {
        const g = row.girths as Record<string, number> | null;
        return g != null && typeof g[field.key] === 'number';
      })
      .map((row) => ({ date: toIsoDate(row.date), value: (row.girths as Record<string, number>)[field.key]! })),
  }));

  /* ------------------------- 摘要 ------------------------- */

  const latestWeight = weightSeries[weightSeries.length - 1] ?? null;
  const latestFat = bodyFatSeries[bodyFatSeries.length - 1] ?? null;
  const waistSeries = girthSeries.find((item) => item.key === 'waist')?.points ?? [];
  const latestWaist = waistSeries[waistSeries.length - 1] ?? null;

  const weightDelta = deltaOverDays(weightSeries, DELTA_DAYS);
  const fatDelta = deltaOverDays(bodyFatSeries, DELTA_DAYS);
  const waistDelta = deltaOverDays(waistSeries, DELTA_DAYS);

  const bmi = latestWeight ? calcBmi(latestWeight.value, profile.heightCm) : null;
  // BMI 的 7 天差值：用同样两个时间点的体重换算，而不是对 BMI 报销数
  const bmiDelta =
    weightDelta != null && latestWeight ? calcBmi(latestWeight.value, profile.heightCm)! - calcBmi(latestWeight.value - weightDelta, profile.heightCm)! : null;

  /* ------------------------- 热量缺口回归 ------------------------- */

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

  // 只有「当天有饮食记录」的日期才进入样本；是否有体重由回归函数内部再筛
  const candidateDays: DeficitWeightDay[] = dateRange(from, new Date())
    .filter((date) => intakeByDate.has(date))
    .map((date) => ({
      date,
      deficitKcal: Math.round(energy.tdee + (extraBurnByDate.get(date) ?? 0) - (intakeByDate.get(date) ?? 0)),
      weightKg: weightByDate.get(date) ?? null,
    }));

  const deficit = analyzeDeficitVsWeight(candidateDays);

  const deficitPoints: DeficitPoint[] = candidateDays
    .map((day, index) => ({
      index,
      date: day.date,
      deficitKcal: day.deficitKcal,
      weightKg: day.weightKg,
    }))
    .filter((point): point is DeficitPoint => point.weightKg != null);

  return (
    <Reveal className="space-y-3 lg:space-y-4">
      {/* 1. 头部行：页面标题由顶栏负责，这里只放次要入口。
          ⚠️ 链接要给 min-h-[24px]：纯文字只有 26×21，达不到 WCAG 2.5.8 AA 的 24×24。 */}
      <div className="flex items-center justify-end">
        <Link
          href="/body/profile"
          className="inline-flex min-h-[24px] items-center text-100 font-medium text-accent"
        >
          档案
        </Link>
      </div>

      {/* 2. 摘要卡
          2026-10-31 重构：原来**四个数字全是 `text-num`（28px）平铺**，评审第 2 条实测
          「`69.7 / 17.3 / 22.8 / 74.7` 同字号同级，**看不出哪个是主角**」。
          这页的主角只有一个 —— **体重**（其它三项都是派生指标），所以：
            · 体重升到 `text-hero`（44px 起），独占一行；
            · 体脂率 / BMI / 腰围降为次级，三列一行，加一条细分隔线。
          没有砍任何信息，只是把"谁最重要"画出来了。 */}
      <Card>
        <div className="flex items-baseline gap-2">
          <span className="text-100 font-medium text-ink-2">体重</span>
          {weightDelta === undefined ? null : (
            <span
              className={cn(
                'tnum text-100 font-medium',
                weightDelta == null || weightDelta === 0
                  ? 'text-ink-3'
                  : weightDelta > 0
                    ? 'text-burn'
                    : 'text-intake',
              )}
            >
              {weightDelta == null || weightDelta === 0
                ? '—'
                : `${weightDelta > 0 ? '+' : ''}${weightDelta.toFixed(1)}`}
            </span>
          )}
        </div>
        <div className="mt-1 flex items-baseline gap-1.5">
          <span className="tnum text-hero font-semibold leading-none tracking-tight text-ink">
            {latestWeight?.value == null ? '--' : latestWeight.value.toFixed(1)}
          </span>
          <span className="text-200 font-medium text-ink-3">kg</span>
        </div>

        <div className="mt-4 grid grid-cols-3 gap-x-3 border-t border-line-soft pt-3">
          <Metric label="体脂率" value={latestFat?.value ?? null} unit="%" delta={fatDelta} />
          <Metric label="BMI" value={bmi} digits={1} delta={bmiDelta} />
          <Metric label="腰围" value={latestWaist?.value ?? null} unit="cm" delta={waistDelta} />
        </div>
      </Card>

      {/* 3. 记录（行内展开）—— 紧贴摘要卡：先看数字，再改数字 */}
      <BodyLogForm defaultWeightKg={latestWeight?.value ?? null} />

      {/* 4. 体重（E36 目标带：目标体重来自档案 Profile.targetWeightKg，没填就不画） */}
      <WeightTrendCard series={weightSeries} targetWeightKg={profile.targetWeightKg} />

      {/* 5. 体脂 / 围度 */}
      <CompositionCard bodyFat={bodyFatSeries} girths={girthSeries} />

      {/* 6. 热量缺口 vs 体重 */}
      <Card>
        <CardHeader title="热量缺口" />
        <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
          <Metric label="日均缺口" value={deficit.avgDeficitKcal} unit="千卡" digits={0} />
          <Metric label="实际周变化" value={deficit.actualWeeklyChangeKg} unit="kg" digits={2} />
          <Metric label="理论周变化" value={deficit.theoreticalWeeklyChangeKg} unit="kg" digits={2} />
          <Metric label="样本" value={deficit.sampleDays} unit="天" digits={0} />
        </div>
        {deficit.enoughData ? null : (
          <InlineNote className="mt-3" tone="warning">
            至少需要 7 天「有体重 + 有饮食记录」
          </InlineNote>
        )}
        <div className="mt-3">
          <DeficitScatter points={deficitPoints} fitLine={deficit.fitLine} />
        </div>
        {deficit.enoughData ? (
          <p className="mt-2 text-nano text-ink-3">
            R² {deficit.r2.toFixed(2)}
            {deficit.deviationPct != null ? ` · 偏差 ${deficit.deviationPct}%` : ''}
          </p>
        ) : null}
      </Card>
    </Reveal>
  );
}