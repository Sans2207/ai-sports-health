/**
 * 运动 · 记录组的路由清单。
 *
 * OWNER: workout-records 队友（只改这个文件 + `src/pages/workouts-records/`）
 *
 * 覆盖：
 *   /workouts/all   全部记录
 *   /workouts/new   记录运动（表单/向导）
 *   /workouts/:id   记录详情
 *
 * `/workouts/all`、`/workouts/new` 与通配 `/workouts/:id` 的先后**不需要**人工维护：
 * `routes/index.ts` 汇总时按「静态段多者优先」重排（`sortBySpecificity`），
 * 所以 `:id` 不会吃掉 `all` / `new`。这里仍按「具体在前」书写只是为了好读。
 *
 * 三页都标 `sub: true`：它们是运动域（`/workouts`）下的二级页，
 * 顶部因此显示「‹ 返回」（App.tsx 里 `sub` 目前只控制这个箭头；
 * `routes/types.ts` 的注释还写着"不显示底栏"，与实现不一致，已反馈给 Lead）。
 */

import { AllWorkoutsPage } from '../pages/workout-records/all';
import { NewWorkoutPage } from '../pages/workout-records/new';
import { WorkoutDetailPage } from '../pages/workout-records/detail';
import type { RouteEntry } from './types';

export const workoutRecordsRoutes: RouteEntry[] = [
  /* 具体路径必须在前（见文件头⚠️） */
  { pattern: '/workouts/all', Page: AllWorkoutsPage, sub: true },
  { pattern: '/workouts/new', Page: NewWorkoutPage, sub: true },
  /* 通配放最后 */
  { pattern: '/workouts/:id', Page: WorkoutDetailPage, sub: true },
];