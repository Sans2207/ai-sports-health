'use client';

/**
 * 统计页交互面板（规格 §3.1 A4 / A5、§11.9 `/stats`）
 *
 * ── 2026-10-30 批次 B（预算收口）：聚合搬到 RSC，本文件退化成纯展示 ──────────
 * 改前：页面把 400 条 session（含每个动作每一组）交给本组件，再由本组件把
 * `@ash/core` 的 `weeklyVolume` / `buildStrengthCurve` / `buildLoadSeries` /
 * `calcAcwr` / `sessionVolume` / `dateRange` / `addDays` 拉到**浏览器**里重算一遍。
 * 那些函数一行都不碰 DOM，它们只是被写在了客户端组件里 —— 代价是 `/stats`
 * 背一块 12.2 KB gz 的独有 chunk（`19w_42pueezelw.js`，实测）。
 *
 * 改后：
 *   · 页面（Server Component）用 `stats-aggregate.ts` 一次算完 3 个时间窗；
 *   · 本组件只收**画图要用的行**（每个窗 7 + 26 + 180 个点 + ≤12 条力量曲线），
 *     不再 import 任何 `@ash/core` —— 那块 chunk 随之消失；
 *   · 时间窗 / 动作切换仍是纯前端状态，切换零请求（3 个窗的数据都在手里）。
 *
 * ⚠️ 本文件**不许**再 import `@ash/core` 或 `stats-aggregate.ts` 的运行时代码。
 * `StatsPeriodPayload` 只能以 `import type` 形式进来（编译后整行消失）。
 * 一旦违反，刚搬走的那块会原样回来。
 *
 * ── E35 幽灵线（上一周期对比）──────────────────────────────────────────
 * 上一周期的数据也由 RSC 一起算好传下来：`weeklyPrevious` / `weekdayPrevious` /
 * `acwrPrevious` 都是与当前序列**等长逐点对齐**的 `(number | null)[]`。
 * 覆盖不足时上游给 `null`（判据见 `stats-aggregate.ts` 的 `ghostSeries`：
 * 至少半数点位有值且不少于 3 点）—— 宁可这条线不出现，也不画一段悬空残段。
 * 力量曲线**没有**幽灵线：它的横轴是"第几次训练"而非"第几天"，
 * 按下标对齐会把两次不同间隔的训练当成同一时刻（详见交付报告）。
 */

import * as React from 'react';
import { BeadSegmented } from '@/features/controls/bead-segmented';
import {
  AcwrTrendChart,
  StrengthCurveChart,
  WeekdayDistributionChart,
  WeeklyVolumeChart,
} from '@/features/workouts/stats-charts';
import type { StatsPeriodPayload } from '@/features/workouts/stats-aggregate';
import {
  STATS_DEFAULT_PERIOD,
  STATS_PERIOD_OPTIONS,
  type StatsPeriod,
} from '@/features/workouts/stats-constants';

/** 动作下拉的候选（RSC 里已按非热身组数降序排好并截断） */
export interface StatsExerciseOption {
  id: number;
  name: string;
  sets: number;
}

export function StatsPanel({
  periods,
  exercises,
}: {
  /** 3 个时间窗的全部图表数据（服务端算好，顺序与 STATS_PERIODS 一致） */
  periods: StatsPeriodPayload[];
  exercises: StatsExerciseOption[];
}) {
  const [period, setPeriod] = React.useState<StatsPeriod>(STATS_DEFAULT_PERIOD);

  /** 当前时间窗那一份。payload 一定存在（页面按 STATS_PERIODS 生成），兜底取第一份。 */
  const payload = React.useMemo(
    () => periods.find((item) => item.period === period) ?? periods[0],
    [periods, period],
  );

  const [exerciseId, setExerciseId] = React.useState<number | null>(null);
  const activeExerciseId = exerciseId ?? exercises[0]?.id ?? null;
  const activeExerciseName = exercises.find((item) => item.id === activeExerciseId)?.name ?? null;

  const strengthCurve = React.useMemo(() => {
    if (activeExerciseId == null || !payload) return [];
    return payload.strengthByExercise[String(activeExerciseId)] ?? [];
  }, [payload, activeExerciseId]);

  /* 没有任何数据可画时不留一张空白卡阵：直接说明"还没有可统计的训练"。
     注意判据是"当前时间窗没有任何行"，不是"会话为 0" —— 页面已挡掉后者。 */
  if (!payload) return null;

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 时间窗（E51 珠滑动；标签宽度不等 → width="fit" 走实测落位） ---------- */}
      <BeadSegmented
        options={STATS_PERIOD_OPTIONS}
        value={period}
        onChange={(next) => setPeriod(next as StatsPeriod)}
        ariaLabel="统计时间范围"
        width="fit"
      />

      {/* ---------- 力量曲线（动作下拉） ---------- */}
      <StrengthCurveChart
        data={strengthCurve}
        exerciseName={activeExerciseName}
        action={
          exercises.length === 0 ? undefined : (
            <select
              aria-label="选择动作"
              value={activeExerciseId ?? ''}
              onChange={(event) => setExerciseId(Number(event.target.value))}
              className="h-9 max-w-[52vw] truncate rounded-pill border border-line bg-card px-3 text-100 text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {exercises.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name || `动作 #${item.id}`}（{item.sets} 组）
                </option>
              ))}
            </select>
          )
        }
      />

      {/* ---------- 容量 + 周内分布 ---------- */}
      <div className="grid gap-4 lg:grid-cols-2">
        <WeeklyVolumeChart data={payload.weekly} previous={payload.weeklyPrevious} />
        <WeekdayDistributionChart data={payload.weekday} previous={payload.weekdayPrevious} />
      </div>

      {/* ---------- ACWR 趋势 ---------- */}
      <AcwrTrendChart data={payload.acwr} previous={payload.acwrPrevious} />
    </div>
  );
}
