/**
 * /api/mobile/workouts-view —— 运动页（`/workouts`）需要的**整页服务端组合结果**。
 *
 * ## 为什么是这个形状（与 `mobile/today-view/route.ts` 同一套做法）
 *
 * 产品 `apps/web/src/app/(app)/workouts/page.tsx` 是**服务端组件**，页面里直接调用
 * `getDashboardData()` / `buildTodayView()` / `getMuscleLoad(7)` / `loadTodayPlan()`
 * / `getBandToday()`，把结果摊平成 `<WorkoutsOverviewView>` 的 props。
 *
 * 本地 App 里没有数据库，只能把这些**同一个函数**的调用搬到接口这边来：
 * 一次返回 `{ view, muscle, workouts, today, weekStart, todayPlan, plannedDays, band }`。
 *
 * ## 2026-11 改版：为什么现在把"派生"也放到接口里
 *
 * 改版前这里只返回原始数据（`muscleLoad` 22 个细粒度肌群 + 原始 workouts），
 * 让客户端自己调 `@ash/core` 的纯函数算周统计 / ACWR / 心率区间。
 * 那在旧版是对的 —— 旧版手机页是**逐行照抄**桌面页的 JSX。
 *
 * 新版桌面页不再是"页面里写满 JSX"，而是渲染一个共享组件：
 *
 *     <WorkoutsOverviewView rings={…} muscle={…} band={…} … />
 *
 * 于是手机端**不需要再照抄 JSX**，只要给同一个组件喂同样的 props。
 * 那么"肌群归并成 6 个大区并归一成百分比"这种派生，就必须**只写一份**，
 * 否则桌面与手机对同一份数据会算出不同的百分比（改版过程中真的踩到过：
 * 桌面按组数、手机若按容量，同一周会显示 80/10/10 与 94/6 两种结果）。
 *
 * 所以：**凡是只在视图里用、且不是"页面级交互状态"的派生，都收敛到这里。**
 * 客户端保留的只有真正属于"渲染期"的东西（环的选择、日期格式化等）。
 *
 * ## 与产品页共用同一份实现
 *
 * 肌群归并 + 「今天该练」+ 手环快照都抽在 `features/workouts/overview-props.ts`，
 * 桌面页与这个路由都调它。改一处两端同时变 —— 这是"两端必须同步"的硬约束下
 * 唯一可持续的写法。
 */

import { guarded, ok } from '@/lib/api';
import { getDashboardData, getLatestBandHeartRate, getLiveMoveToday, getMuscleLoad } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';
import { loadTodayPlan } from '@/features/workouts/today-plan';
import { bandSnapshot } from '@/features/band/band-snapshot-data';
import { getBandToday } from '@/features/band/band-today';
import { groupMuscleLoad, normalizeTodayPlan } from '@/features/workouts/overview-props';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /* ① 与产品 page.tsx 同一行 */
    const data = await getDashboardData();
    const { today } = data;

    /* ② 与产品 page.tsx 同一批调用（原本是顺序 await，这里并行不影响结果） */
    const [view, muscleLoad, liveMove, latestHr, todayPlan, bandToday] = await Promise.all([
      buildTodayView(data),
      getMuscleLoad(7),
      getLiveMoveToday(),
      getLatestBandHeartRate(),
      loadTodayPlan(today),
      getBandToday(),
    ]);

    return ok({
      view,
      /** 已归并成 6 个大区、已按组数算好百分比（与桌面页同一函数） */
      muscle: groupMuscleLoad(muscleLoad),
      /* 页面里解构出来的两个字段 */
      workouts: data.workouts,
      today,
      dataSource: data.dataSource,
      /* 以下三项是新版概览新增的 props */
      todayPlan: normalizeTodayPlan(todayPlan),
      plannedDays: todayPlan?.plannedWeekdays ?? [],
      band: bandSnapshot({ latestHr, liveMove, today: bandToday }),
    });
  });
}
