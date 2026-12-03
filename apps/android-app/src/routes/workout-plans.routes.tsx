/**
 * 运动 · 计划与统计组的路由清单。
 *
 * OWNER: workout-plans 队友（只改这个文件 + `src/pages/workout-plans/`）
 *
 * 覆盖：
 *   /workouts/plans  训练计划      ← `workouts/plans/page.tsx`（RSC + <PlanBoard>）
 *   /workouts/import 导入数据      ← `workouts/import/page.tsx`（只有 <ImportPanel>）
 *   /stats           统计          ← `stats/page.tsx`（RSC 聚合 + <StatsPanel>）
 *   /map             轨迹地图      ← `map/page.tsx`（RSC 取轨迹 + <HeatmapPanel>）
 *
 * ## 顺序
 *
 * 本清单内四个都是**具体路径**，没有动态段，所以彼此之间顺序无所谓。
 * 但要注意：`/workouts/plans` 和 `/workouts/import` 都是 `/workouts/<something>`，
 * 如果记录组的 `/workouts/:id`（通配）被排在**本清单之前**，这两个页面会被
 * 当成"某条记录的 id"。汇总顺序在 `routes/index.ts`（Lead 维护），
 * 需要保证 `workoutPlansRoutes` 排在含 `/workouts/:id` 的清单之前。
 *
 * ## sub（二级页）
 *
 * 计划与导入在网页端属于「运动」域的二级页（顶栏有返回、底栏高亮"运动"），
 * 所以标 `sub: true`；统计与地图同理也是运动域页面，但按任务约定不标 `sub`。
 */

import type { RouteEntry } from './types';
import { WorkoutImportPage } from '../pages/workout-import';
import { MapPage } from '../pages/workout-plans/map';
import { PlansPage } from '../pages/workout-plans/plans';
import { StatsPage } from '../pages/workout-plans/stats';

export const workoutPlansRoutes: RouteEntry[] = [
  { pattern: '/workouts/plans', Page: PlansPage, sub: true },
  { pattern: '/workouts/import', Page: WorkoutImportPage, sub: true },
  { pattern: '/stats', Page: StatsPage },
  { pattern: '/map', Page: MapPage },
];