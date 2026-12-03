/**
 * `/stats` 的服务端聚合（RSC 专用）
 *
 * ── 为什么这个文件存在（批次 B · 预算收口）──────────────────────────────
 * 之前四张图的数据全在 `stats-panel.tsx`（client）里算：`weeklyVolume` /
 * `buildStrengthCurve` / `buildLoadSeries` / `calcAcwr` 都从 `@ash/core` 进包，
 * `/stats` 因此背了一块 **12.2 KB gz 的独有 chunk**（`19w_42pueezelw.js`，
 * 其中大头就是这些纯函数）。
 * 这些函数没有一行需要 DOM —— 它们只是被写在了客户端组件里。
 *
 * 现在：页面（Server Component）一次算完，只把**画图要用的行**交给客户端。
 * 客户端组件退化成纯展示 + 两个开关（时间窗 / 动作）。
 * 顺带把 400 条 session（含每个动作每组）从 RSC 载荷里拿掉了 —— 那些原来
 * 只是为了在浏览器里重算同一个结果。
 *
 * ⚠️ 这个文件**只允许被 Server Component 导入**。它 import 了 `@ash/core`，
 * 一旦被客户端组件导入，刚才省下的那块 chunk 会原样回来（`stats-panel.tsx`
 * 只以 `import type` 的形式引用本文件的类型，编译后整行消失）。
 *
 * ── 同时产出「上一周期」（E35 幽灵线的数据源）─────────────────────────
 * 每个时间窗都多算一份**紧邻其前的等长窗口**，并对齐成与当前序列同长的
 * `(number|null)[]`：
 *   · 周内分布：7 天一一对应（天然对齐）
 *   · 周容量：按"从最近一周往回数"对齐（两个窗口正好差一个时间窗，
 *     最近一周 ↔ 上一周期最近一周；周界可能差一天，这是近似）
 *   · ACWR：逐日序列，两侧都是等长连续日期 → 按下标即按"窗口内第 N 天"对齐
 *   · 力量曲线：**不产出**。它的横轴是"第几次训练"而不是"第几天"，
 *     按下标对齐会把两次不同间隔的训练当成同一时刻（详见交付报告）。
 */

import { addDays, dateRange } from '@ash/core/format/index';
import {
  buildLoadSeries,
  buildStrengthCurve,
  calcAcwr,
  sessionVolume,
  weeklyVolume,
} from '@ash/core/training/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import type {
  AcwrTrendView,
  StrengthPointView,
  WeekdayVolumeView,
  WeeklyVolumeView,
} from './stats-charts';
import { STATS_PERIODS } from './stats-constants';

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

/**
 * 动作下拉最多收录多少个。
 *
 * 原来是"会话里出现过的全部动作"（无上限）。现在每个动作都要在服务端预先
 * 算好 3 个时间窗的曲线并下发，300 个动作会变成几百 KB 的载荷 + 一个
 * 300 项的 `<select>`（后者本来就不可用）。取按组数排序的前 12 个，
 * 覆盖的是"真正在练的动作"；实测演示数据全部动作都在这 12 个以内。
 */
const MAX_EXERCISES = 12;

export interface StatsExerciseSummary {
  id: number;
  name: string;
  /** 非热身组数（下拉里显示"（78 组）"，同时是排序依据） */
  sets: number;
}

export interface StatsPeriodPayload {
  period: number;
  /** key 是动作 id 的字符串形式（JSON 的键只能是字符串） */
  strengthByExercise: Record<string, StrengthPointView[]>;
  weekly: WeeklyVolumeView[];
  weeklyPrevious: Array<number | null> | null;
  weekday: WeekdayVolumeView[];
  weekdayPrevious: Array<number | null> | null;
  acwr: AcwrTrendView[];
  acwrPrevious: Array<number | null> | null;
}

/* ------------------------------- 窗口切分 ------------------------------- */

/** 当前窗口：最近 `period` 天（含今天） */
function currentWindow(sessions: WorkoutForStats[], period: number): WorkoutForStats[] {
  const from = addDays(new Date(), -(period - 1));
  return sessions.filter((session) => new Date(session.startAt) >= from);
}

/** 上一周期：紧邻当前窗口之前的等长窗口（不含边界那一天） */
function previousWindow(sessions: WorkoutForStats[], period: number): WorkoutForStats[] {
  const from = addDays(new Date(), -(period * 2 - 1));
  const until = addDays(new Date(), -(period - 1));
  return sessions.filter((session) => {
    const at = new Date(session.startAt);
    return at >= from && at < until;
  });
}

/* ------------------------------- 四个视图 ------------------------------- */

function weekdayRows(sessions: WorkoutForStats[]): WeekdayVolumeView[] {
  const rows: WeekdayVolumeView[] = Array.from({ length: 7 }, (_, index) => ({
    weekday: index + 1,
    label: WEEKDAY_LABELS[index]!,
    volumeKg: 0,
    sessions: 0,
  }));
  for (const session of sessions) {
    const jsDay = new Date(session.startAt).getDay();
    const isoDay = jsDay === 0 ? 7 : jsDay;
    const row = rows[isoDay - 1]!;
    row.sessions += 1;
    row.volumeKg += sessionVolume(session);
  }
  return rows.map((row) => ({ ...row, volumeKg: Math.round(row.volumeKg) }));
}

/** 逐日 ACWR。滚动 28 天的输入必须用**全量**会话，否则窗口开头的比值会失真 */
function acwrRows(allSessions: WorkoutForStats[], days: string[]): AcwrTrendView[] {
  return days.map((date) => {
    const day = new Date(`${date}T00:00:00`);
    const series = buildLoadSeries(allSessions, day, 28);
    const acwr = calcAcwr(series, day);
    /**
     * 2026-10-31（写手 D · 图表视觉）：**数据不足的日子给 null，不画**。
     *
     * `calcAcwr` 早就把判断算好了（`enoughData` = 慢性窗口满 28 天 且 慢性负荷 > 0
     * 且窗口内 ≥4 次训练），但它此前被丢掉了 —— 于是窗口刚开头那几天，
     * 急性/慢性比是拿"半截慢性窗口"算出来的，比值会冲到 2 甚至更高。
     * 图又是固定 Y 域 [0,2]，结果就是**曲线的两头从卡片上沿直上直下地穿出去**，
     * 读起来就是"渲染坏了"。
     *
     * 只改这一行：比值本身没错，错在它不该在数据不足时被当作读数展示。
     */
    return { date, ratio: acwr.enoughData ? acwr.ratio : null };
  });
}

/** 上一周期的日期序列：与当前窗口等长、紧邻其前 */
function previousDates(period: number): string[] {
  const until = addDays(new Date(), -(period - 1));
  return dateRange(addDays(until, -period), addDays(until, -1));
}

/* ------------------------------- 幽灵线对齐 ------------------------------- */

/**
 * 覆盖率不足就不画（与 `/body` 体重卡同一条判据）。
 * 宁可没有，也不要一段"谁也不代表"的虚线。
 */
function ghostSeries(values: Array<number | null> | null): Array<number | null> | null {
  if (!values) return null;
  const filled = values.filter((value) => value != null).length;
  if (filled < Math.max(3, Math.ceil(values.length * 0.5))) return null;
  return values;
}

/** 周容量按"最近一周 ↔ 上一周期最近一周"往回对齐，不足的左侧留空 */
function alignWeekly(
  current: WeeklyVolumeView[],
  previous: WeeklyVolumeView[],
): Array<number | null> | null {
  if (current.length === 0 || previous.length === 0) return null;
  const total = current.length;
  const tail = previous.slice(-total);
  const values: Array<number | null> = new Array<number | null>(total).fill(null);
  const offset = total - tail.length;
  tail.forEach((row, index) => {
    values[offset + index] = row.volumeKg;
  });
  return ghostSeries(values);
}

/* ------------------------------- 入口 ------------------------------- */

/**
 * 动作下拉的候选：按非热身组数降序，最多 `MAX_EXERCISES` 个。
 * 与聚合共用一次遍历，避免页面里再算一遍。
 */
export function summarizeExercises(
  sessions: WorkoutForStats[],
  max = MAX_EXERCISES,
): StatsExerciseSummary[] {
  const map = new Map<number, StatsExerciseSummary>();
  for (const session of sessions) {
    for (const entry of session.entries ?? []) {
      if (entry.exerciseId == null) continue;
      const row = map.get(entry.exerciseId) ?? {
        id: entry.exerciseId,
        name: entry.exerciseName ?? '',
        sets: 0,
      };
      row.sets += (entry.sets ?? []).filter((set) => !set.isWarmup).length;
      map.set(entry.exerciseId, row);
    }
  }
  return [...map.values()].sort((a, b) => b.sets - a.sets).slice(0, max);
}

/**
 * 一次性算好 3 个时间窗的全部图表数据。
 *
 * `sessions` 必须是**整段查询窗口**（当前 180 天 + 再往前 180 天），
 * 否则 180 天档的"上一周期"没有数据可对齐。
 */
export function buildStatsPeriods(
  sessions: WorkoutForStats[],
  exercises: StatsExerciseSummary[],
): StatsPeriodPayload[] {
  return STATS_PERIODS.map((period) => {
    const current = currentWindow(sessions, period);
    const previous = previousWindow(sessions, period);

    /* 力量曲线：当前窗口逐动作 */
    const strengthByExercise: Record<string, StrengthPointView[]> = {};
    for (const exercise of exercises) {
      strengthByExercise[String(exercise.id)] = buildStrengthCurve(current, exercise.id);
    }

    /* 周容量 */
    const weekly = weeklyVolume(current);
    const weeklyPrevious = alignWeekly(weekly, weeklyVolume(previous));

    /* 周内分布：7 天天然一一对应 */
    const weekday = weekdayRows(current);
    const weekdayPrevRows = weekdayRows(previous);
    const weekdayPrevious = ghostSeries(
      weekdayPrevRows.some((row) => row.volumeKg > 0)
        ? weekdayPrevRows.map((row) => row.volumeKg)
        : null,
    );

    /* ACWR：逐日，两侧等长 → 按下标即按"窗口内第 N 天"对齐 */
    const acwr = acwrRows(sessions, dateRange(addDays(new Date(), -(period - 1)), new Date()));
    const acwrPrevious = ghostSeries(
      acwrRows(sessions, previousDates(period)).map((row) => row.ratio),
    );

    return {
      period,
      strengthByExercise,
      weekly,
      weeklyPrevious,
      weekday,
      weekdayPrevious,
      acwr,
      acwrPrevious,
    };
  });
}
