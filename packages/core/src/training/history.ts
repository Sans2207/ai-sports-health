/**
 * 运动历史聚合（周 / 月 / 年 / 总）
 *
 * 「运动记录」页要按 周 / 月 / 年 / 总 四个口径看同一批记录：既看区间合计，
 * 也看区间**内部**的时间分布（周→按天、月→按天、年→按月、总→按年）。
 * 这段逻辑放在 core 的原因和别处一致：口径只写一份，界面与 AI 用同一套数，
 * 而且纯函数可以直接单测——分桶最容易在「边界日算哪一桶」上悄悄出错。
 *
 * 时间口径：一律按**本地时区的自然日**（与 format/dates.ts 一致），
 * 记录时间取 `startAt` 的前 10 位（YYYY-MM-DD）。
 */

import {
  addDays,
  dateRange,
  monthStart,
  toIsoDate,
  weekStart,
  weekdayLabel,
} from '../format/dates.ts';

/** 聚合口径 */
export type WorkoutPeriod = 'week' | 'month' | 'year' | 'all';

export const WORKOUT_PERIODS: WorkoutPeriod[] = ['week', 'month', 'year', 'all'];

export const WORKOUT_PERIOD_LABELS: Record<WorkoutPeriod, string> = {
  week: '周',
  month: '月',
  year: '年',
  all: '总',
};

/** 聚合所需的最小字段集（WorkoutSnapshot / WorkoutForStats 都能传进来） */
export interface WorkoutLike {
  startAt: string;
  durationS?: number | null;
  calories?: number | null;
  distanceKm?: number | null;
  trainLoad?: number | null;
  volumeKg?: number | null;
  avgHr?: number | null;
  /**
   * 运动类型码（`strength_training` / `outdoor_run` / …）。
   *
   * 可选：只做纯时间聚合的调用方（例如只画柱状图）不必提供。
   * 需要「按运动类型分类统计」时必须给，否则所有记录会归到同一个"未分类"桶里
   * ——见 `groupWorkoutsBySportType` 里对缺失类型码的处理。
   */
  sportType?: string;
}

export interface WorkoutTotals {
  count: number;
  /** 总时长（秒） */
  durationS: number;
  /** 主动消耗（千卡） */
  calories: number;
  /** 距离（公里） */
  distanceKm: number;
  /** 训练负荷 */
  trainLoad: number;
  /** 容量（公斤） */
  volumeKg: number;
  /** 有平均心率的记录的平均值；一条都没有时为 null */
  avgHr: number | null;
}

export const EMPTY_TOTALS: WorkoutTotals = {
  count: 0,
  durationS: 0,
  calories: 0,
  distanceKm: 0,
  trainLoad: 0,
  volumeKg: 0,
  avgHr: null,
};

/** 汇总一批记录 */
export function summarizeWorkouts(workouts: readonly WorkoutLike[]): WorkoutTotals {
  let durationS = 0;
  let calories = 0;
  let distanceKm = 0;
  let trainLoad = 0;
  let volumeKg = 0;
  let hrSum = 0;
  let hrCount = 0;

  for (const w of workouts) {
    durationS += w.durationS ?? 0;
    calories += w.calories ?? 0;
    distanceKm += w.distanceKm ?? 0;
    trainLoad += w.trainLoad ?? 0;
    volumeKg += w.volumeKg ?? 0;
    if (w.avgHr != null && w.avgHr > 0) {
      hrSum += w.avgHr;
      hrCount += 1;
    }
  }

  return {
    count: workouts.length,
    durationS,
    calories,
    distanceKm,
    trainLoad,
    volumeKg,
    avgHr: hrCount > 0 ? hrSum / hrCount : null,
  };
}

/** 区间（含首尾，ISO 日期） */
export interface DateRange {
  from: string;
  to: string;
}

/** 记录落在哪一天：取 startAt 的日期部分 */
export function workoutDate(workout: WorkoutLike): string {
  return workout.startAt.slice(0, 10);
}

/**
 * 口径对应的日历区间。
 *
 * 「总」不是无限区间，而是**数据自身的跨度**（最早一条 ~ 最新一条）；
 * 没有数据时退化为今天，避免调用方拿到空区间还要另做判断。
 */
export function periodRange(
  period: WorkoutPeriod,
  today: Date | string = new Date(),
  workouts: readonly WorkoutLike[] = [],
): DateRange {
  if (period === 'week') {
    const start = weekStart(today);
    return { from: toIsoDate(start), to: toIsoDate(addDays(start, 6)) };
  }
  if (period === 'month') {
    const start = monthStart(today);
    const end = new Date(start);
    end.setMonth(end.getMonth() + 1);
    end.setDate(0);
    return { from: toIsoDate(start), to: toIsoDate(end) };
  }
  if (period === 'year') {
    const y = new Date(today).getFullYear();
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }

  const dates = workouts.map(workoutDate).filter((d) => d.length === 10).sort();
  const todayIso = toIsoDate(today);
  return {
    from: dates[0] ?? todayIso,
    to: dates[dates.length - 1] ?? todayIso,
  };
}

/** 区间文案：`10月13日 – 10月19日` / `2026年10月` / `2026年` / `2025-11 – 2026-10` */
export function periodRangeLabel(period: WorkoutPeriod, range: DateRange): string {
  const short = (iso: string): string => {
    const [y, m, d] = iso.split('-');
    return `${Number(m)}月${Number(d)}日`;
  };
  if (period === 'week') return `${short(range.from)} – ${short(range.to)}`;
  if (period === 'month') return `${range.from.slice(0, 4)}年${Number(range.from.slice(5, 7))}月`;
  if (period === 'year') return `${range.from.slice(0, 4)}年`;
  return `${range.from.slice(0, 7)} – ${range.to.slice(0, 7)}`;
}

/**
 * 挑出落在区间内的记录（含首尾）。
 * 泛型是为了**保留调用方的元素类型**：传 WorkoutSnapshot[] 进去，拿回来还是
 * WorkoutSnapshot[]，不会退化成 WorkoutLike[] 而在界面层丢掉 id / sportType。
 */
export function filterByRange<T extends WorkoutLike>(workouts: readonly T[], range: DateRange): T[] {
  return workouts.filter((w) => {
    const d = workoutDate(w);
    return d >= range.from && d <= range.to;
  });
}

/** 按口径取区间内的记录（同样保留元素类型） */
export function workoutsInPeriod<T extends WorkoutLike>(
  workouts: readonly T[],
  period: WorkoutPeriod,
  today: Date | string = new Date(),
): T[] {
  return filterByRange(workouts, periodRange(period, today, workouts));
}

/** 图表里的一根柱子 */
export interface WorkoutBucket {
  /** 稳定键：`2026-10-16` / `2026-10` / `2026` */
  key: string;
  /** 轴标签：`五` / `16` / `10月` / `2026年` */
  label: string;
  /** 更完整的说明（提示框用）：`10月16日 周五` 等 */
  detail: string;
  from: string;
  to: string;
  totals: WorkoutTotals;
}

interface BucketSpec extends DateRange {
  key: string;
  label: string;
  detail: string;
}

function specForDay(iso: string): BucketSpec {
  const [, m, d] = iso.split('-');
  return {
    key: iso,
    label: weekdayLabel(iso),
    detail: `${Number(m)}月${Number(d)}日 周${weekdayLabel(iso)}`,
    from: iso,
    to: iso,
  };
}

function specForMonth(year: number, monthIndex: number): BucketSpec {
  const mm = String(monthIndex + 1).padStart(2, '0');
  const start = `${year}-${mm}-01`;
  const end = new Date(year, monthIndex + 1, 0);
  return {
    key: `${year}-${mm}`,
    label: `${monthIndex + 1}月`,
    detail: `${year}年${monthIndex + 1}月`,
    from: start,
    to: toIsoDate(end),
  };
}

function specForYear(year: number): BucketSpec {
  return {
    key: String(year),
    label: `${year}年`,
    detail: `${year}年`,
    from: `${year}-01-01`,
    to: `${year}-12-31`,
  };
}

/**
 * 区间**内部**的分桶序列，用于画柱状图。
 *
 *  - 周 / 月 → 按天（会补齐没有训练的那些天，柱子不能缺格）
 *  - 年      → 按月（12 根）
 *  - 总      → 按年（数据跨度里的每一年）
 *
 * 返回顺序一律**时间升序**（左旧右新），交给图表直接用。
 */
export function bucketByPeriod(
  workouts: readonly WorkoutLike[],
  period: WorkoutPeriod,
  today: Date | string = new Date(),
): WorkoutBucket[] {
  const range = periodRange(period, today, workouts);

  let specs: BucketSpec[];
  if (period === 'week' || period === 'month') {
    specs = dateRange(range.from, range.to).map(specForDay);
  } else if (period === 'year') {
    const year = Number(range.from.slice(0, 4));
    specs = Array.from({ length: 12 }, (_, m) => specForMonth(year, m));
  } else {
    const firstYear = Number(range.from.slice(0, 4));
    const lastYear = Number(range.to.slice(0, 4));
    specs = [];
    // 上限保护：跨 100 年的数据本来就不该出现在这里
    for (let y = firstYear; y <= lastYear && specs.length < 100; y++) specs.push(specForYear(y));
  }

  const buckets = specs.map((spec) => ({ ...spec, totals: { ...EMPTY_TOTALS } }));
  const index = new Map(buckets.map((b) => [b.key, b]));
  // 平均心率不可加：累计和与条数，最后再取平均
  const hrSums = new Map<string, { sum: number; count: number }>();

  for (const workout of filterByRange(workouts, range)) {
    const date = workoutDate(workout);
    const key = period === 'year' ? date.slice(0, 7) : period === 'all' ? date.slice(0, 4) : date;
    const bucket = index.get(key);
    if (!bucket) continue;

    bucket.totals.count += 1;
    bucket.totals.durationS += workout.durationS ?? 0;
    bucket.totals.calories += workout.calories ?? 0;
    bucket.totals.distanceKm += workout.distanceKm ?? 0;
    bucket.totals.trainLoad += workout.trainLoad ?? 0;
    bucket.totals.volumeKg += workout.volumeKg ?? 0;

    if (workout.avgHr != null && workout.avgHr > 0) {
      const acc = hrSums.get(key) ?? { sum: 0, count: 0 };
      acc.sum += workout.avgHr;
      acc.count += 1;
      hrSums.set(key, acc);
    }
  }

  for (const bucket of buckets) {
    const acc = hrSums.get(bucket.key);
    bucket.totals.avgHr = acc && acc.count > 0 ? acc.sum / acc.count : null;
  }

  return buckets;
}

/** 列表用：按月分组，组内保持传入顺序（调用方一般按时间倒序给） */
export interface WorkoutGroup<T extends WorkoutLike = WorkoutLike> {
  /** `2026-10` */
  key: string;
  /** `2026年10月` */
  label: string;
  totals: WorkoutTotals;
  items: T[];
}

export function groupWorkoutsByMonth<T extends WorkoutLike>(workouts: readonly T[]): Array<WorkoutGroup<T>> {
  const groups = new Map<string, WorkoutGroup<T>>();

  for (const workout of workouts) {
    const date = workoutDate(workout);
    const key = date.slice(0, 7);
    let group = groups.get(key);
    if (!group) {
      const [y, m] = key.split('-');
      group = { key, label: `${y}年${Number(m)}月`, totals: { ...EMPTY_TOTALS }, items: [] };
      groups.set(key, group);
    }
    group.items.push(workout);
  }

  for (const group of groups.values()) {
    group.totals = summarizeWorkouts(group.items);
  }

  return [...groups.values()].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

/** 柱子可选的口径（图表切换用） */
export type WorkoutMetric = 'durationS' | 'calories' | 'count' | 'trainLoad';

export const WORKOUT_METRIC_LABELS: Record<WorkoutMetric, string> = {
  durationS: '时长',
  calories: '消耗',
  count: '次数',
  trainLoad: '负荷',
};

/** 取某个口径下柱子的数值 */
export function bucketMetricValue(bucket: WorkoutBucket, metric: WorkoutMetric): number {
  return bucket.totals[metric];
}

/* ------------------------------------------------------------------ */
/* 按运动类型分类统计                                                    */
/* ------------------------------------------------------------------ */

/** 缺 sportType 时的兜底桶名（不猜类型，如实标成未分类） */
export const UNKNOWN_SPORT_TYPE = '__unknown__';

export interface SportTypeGroup<T extends WorkoutLike = WorkoutLike> {
  /** 运动类型码；缺类型码的记录这里是 `UNKNOWN_SPORT_TYPE` */
  sportType: string;
  totals: WorkoutTotals;
  /** 该类型占本批记录的时长比例 0~1（总时长为 0 时返回 0，不产生 NaN） */
  durationShare: number;
  /** 该类型占本批记录的次数比例 0~1 */
  countShare: number;
  /** 最近一次该类型记录的时间（ISO），没有则为 null */
  lastAt: string | null;
  /** 该类型的第一条记录时间（ISO），用于"从什么时候开始练这个" */
  firstAt: string | null;
  items: T[];
}

/**
 * 按运动类型分组并汇总。
 *
 * 为什么放在 core 而不是页面里：分类统计是**口径问题**（占比按什么算、
 * 缺失类型怎么归并），和「周/月/年/总」是同一类事，口径只能有一份。
 * 放 core 还能直接单测边界（总时长为 0、只记录次数不记时长、缺 sportType）。
 *
 * 排序：按总时长降序，时长相同再按次数降序 —— 用户关心的是"时间花在哪种运动上"。
 * 只有次数没有时长的类型（例如没记时长的记录）不会因为 durationS 都是 0 而乱序。
 */
export function groupWorkoutsBySportType<T extends WorkoutLike>(
  workouts: readonly T[],
): Array<SportTypeGroup<T>> {
  const groups = new Map<string, T[]>();

  for (const workout of workouts) {
    // 空字符串也按"未分类"处理：库里偶有 sportType='' 的脏数据，
    // 让它单独成一个"未分类"桶，比悄悄混进别的类型更诚实。
    const key = workout.sportType && workout.sportType.length > 0 ? workout.sportType : UNKNOWN_SPORT_TYPE;
    const list = groups.get(key);
    if (list) list.push(workout);
    else groups.set(key, [workout]);
  }

  const allTotals = summarizeWorkouts(workouts);
  const totalDuration = allTotals.durationS;
  const totalCount = allTotals.count;

  const result = [...groups.entries()].map(([sportType, items]) => {
    const totals = summarizeWorkouts(items);
    // 时间升序排一下，firstAt / lastAt 才有意义（调用方的顺序不保证）
    const sorted = [...items].sort((a, b) => (a.startAt < b.startAt ? -1 : a.startAt > b.startAt ? 1 : 0));
    return {
      sportType,
      totals,
      durationShare: totalDuration > 0 ? totals.durationS / totalDuration : 0,
      countShare: totalCount > 0 ? totals.count / totalCount : 0,
      lastAt: sorted.length > 0 ? sorted[sorted.length - 1]!.startAt : null,
      firstAt: sorted.length > 0 ? sorted[0]!.startAt : null,
      items: sorted,
    } satisfies SportTypeGroup<T>;
  });

  return result.sort(
    (a, b) => b.totals.durationS - a.totals.durationS || b.totals.count - a.totals.count,
  );
}
