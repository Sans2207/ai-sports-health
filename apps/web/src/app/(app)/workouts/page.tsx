/**
 * 运动概览（`/workouts`）—— 2026-11 改版 v3
 *
 * ## 这一页现在有多薄
 *
 * 整页只做三件事：**查数据 → 调共享派生 → 渲染共享视图**。
 * 所有界面都在 `features/workouts/workouts-overview-view.tsx`（`'use client'`），
 * 界面里没有任何数据计算；所有派生都在 `features/workouts/overview-props.ts`。
 *
 * 这个分层不是洁癖，是被"两端必须同步"这条约束逼出来的：
 * 手机端（`apps/android-app`）没有数据库，只能走 `/api/mobile/workouts-view`，
 * 然后渲染**同一个** `WorkoutsOverviewView`。如果派生逻辑写在这两个地方各一份，
 * 同一周的数据会在两个屏幕上显示两个答案 —— 改版过程中真的发生过
 * （按组数 → 腿 80%，按容量 → 腿 94%）。
 *
 * ## 改版前的页面（保留记录，方便对照）
 *
 *   标题行（概览 + 本周日期区间 + 记录按钮）
 *   → 今日三环卡（热量 / 运动 / 步数）
 *   → 本周概览四格（训练负荷 / 时长 / 次数 / 容量）
 *   → 本周肌肉图（3D 人形，桌面右栏）
 *   → 恢复与疲劳（ACWR）
 *   → 心率区间（本周五次合计）
 *   → 最近记录（前 5 条）
 *   → 手环一行
 *
 * ### 心率区间为什么整块删掉
 *
 * 它读的是"本周所有力量训练的心率区间合计"。实测库里最新一条记录是 10 月 29 日，
 * 本周（11/3 起）零训练 → 这块永远是「本周还没有心率区间数据 + 记录 →」。
 * 一张常驻的空卡不是信息，是噪音。单次训练的心率区间在记录详情页，
 * 那一份是真的有数据才显示。
 *
 * ### 三环为什么变成"一环 + 两行"
 *
 * 今日真实数据里，步数 1,001 / 8,000 是**唯一非零**的环；热量 0 / 2,032、
 * 运动 0 / 35 分钟。三个等大的环里两个是空的，第一眼读作"坏了"。
 * 现在最大的环留给唯一有数的那一项，另外两项降级为右侧的两行数字。
 */

import { weekStartOf } from '@ash/core/training/index';
import { Reveal } from '@ash/ui';
import { getDashboardData, getLatestBandHeartRate, getLiveMoveToday, getMuscleLoad } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';
import { MuscleMapCardLazy } from '@/features/workouts/muscle-map-lazy';
import { WorkoutsOverviewView } from '@/features/workouts/workouts-overview-view';
import { loadTodayPlan } from '@/features/workouts/today-plan';
import { bandSnapshot } from '@/features/band/band-snapshot-data';
import { getBandToday } from '@/features/band/band-today';
import { groupMuscleLoad, normalizeTodayPlan } from '@/features/workouts/overview-props';

export const dynamic = 'force-dynamic';

export default async function WorkoutsPage() {
  const data = await getDashboardData();
  const { today } = data;

  /*
   * 并行取这几块（彼此无依赖）：
   *  · view       —— 今日环 + 环统计 + 体重
   *  · muscleLoad —— 与「今日」页共用同一个数据源，桌面右栏 3D 图直接吃原始形状
   *  · liveMove   —— 手环今日步数（没连手环时为 null）
   *  · latestHr   —— 手环最近一次心率（SSE 没开时的服务端兜底）
   *  · todayPlan  —— 训练计划里"今天"那一天
   *  · bandToday  —— 静息心率 / 睡眠 / 电量（来自 daily_summary）
   */
  const [view, muscleLoad, liveMove, latestHr, todayPlan, bandToday] = await Promise.all([
    buildTodayView(data),
    getMuscleLoad(7),
    getLiveMoveToday(),
    getLatestBandHeartRate(),
    loadTodayPlan(today),
    getBandToday(),
  ]);

  return (
    <Reveal>
      <WorkoutsOverviewView
        rings={view.rings}
        ringStats={view.ringStats}
        weight={view.weight}
        workouts={data.workouts}
        today={today}
        weekStart={weekStartOf(today)}
        /* 6 个大区、按组数算的百分比（与手机端同一函数，见 overview-props.ts） */
        muscle={groupMuscleLoad(muscleLoad)}
        todayPlan={normalizeTodayPlan(todayPlan)}
        plannedDays={todayPlan?.plannedWeekdays ?? []}
        band={bandSnapshot({ latestHr, liveMove, today: bandToday })}
        aside={
          /* 桌面右栏：3D 人形图仍然是最好的"练到哪儿"；移动端用上面的肌群条替代 */
          <aside className="space-y-3" aria-label="本周肌肉负荷">
            <MuscleMapCardLazy loads={muscleLoad} />
          </aside>
        }
      />
    </Reveal>
  );
}
