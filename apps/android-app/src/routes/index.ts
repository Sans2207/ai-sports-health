/**
 * 路由总表（**只有 Lead 改这个文件**）。
 *
 * ## 为什么按"页面组"拆成这么多清单文件
 *
 * 产品有 37 个页面，多人并行搬。如果大家都往一个文件里加路由，必然互相覆盖。
 * 所以每个清单文件**只有一个负责人**：
 *
 *   today.routes.tsx             今日 + 手环            （Lead）
 *   workout-records.routes.tsx   /workouts/all|new|:id
 *   workout-plans.routes.tsx     /workouts/plans|import、/stats、/map
 *   nutrition-log.routes.tsx     /nutrition/diary|targets、/dishes、/mealplan
 *   nutrition-lib.routes.tsx     /recipes*、/foods*、/pantry、/shopping
 *   me-profile.routes.tsx        /body*、/cycle、/me/household|notifications
 *   me-tools.routes.tsx          /tools*、/settings*
 *   app.routes.tsx               /ai
 *
 * ## 顺序问题：不再靠"人工把具体路径放前面"
 *
 * 匹配按顺序取第一个命中，所以 `/workouts/:id` 会吃掉 `/workouts/plans`。
 * 一开始我靠"清单里人工排序"解决，实测立刻踩了：`/workouts/plans` 和
 * `/workouts/import` 被当成记录详情（id=plans / id=import），导入面板根本渲染不出来。
 *
 * 人工排序的毛病是**脆弱**：以后任何人往任何清单里加一条带 `:param` 的路由，
 * 都可能悄悄吃掉别的页面，而且症状是"页面打不开"而不是"报错"，极难定位。
 *
 * 所以改成在汇总时**按具体度自动排序**（见 `sortBySpecificity`）：
 *   ① 静态段多的优先（`/recipes/import/url` 打赢 `/recipes/:slug`）
 *   ② 同等具体度时，段数多的优先（更长的模式更具体）
 *   ③ 再相同则保持清单里的原始顺序（让各清单自己仍有最终决定权）
 *
 * 这样"具体路径优先"是**结构保证**的，不依赖谁记得去调整数组顺序。
 */

import { marchAppRoutes } from './app.routes';
import { meProfileRoutes } from './me-profile.routes';
import { meToolsRoutes } from './me-tools.routes';
import { nutritionLibRoutes } from './nutrition-lib.routes';
import { nutritionLogRoutes } from './nutrition-log.routes';
import { entryRoutes } from './entry.routes';
import { workoutPlansRoutes } from './workout-plans.routes';
import { workoutRecordsRoutes } from './workout-records.routes';
import type { RouteEntry } from './types';

export type { PageProps, RouteEntry } from './types';

/**
 * 具体度评分：静态段越多越具体；动态段（`:x`）算"不具体"。
 *
 * 注意不是简单的"字符串越长越好" —— `/workouts/:id` 比 `/workouts/all` 长，
 * 但它更不具体，必须排在后面。
 */
function specificity(entry: RouteEntry): { staticSegments: number; segments: number } {
  const segments = entry.pattern.split('/').filter(Boolean);
  const staticSegments = segments.filter((s) => !s.startsWith(':') && s !== '*').length;
  return { staticSegments, segments: segments.length };
}

/**
 * 按具体度排序（稳定排序：相同分数保持原顺序）。
 *
 * `Array.prototype.sort` 在 V8 上是稳定的，所以并列时清单内部顺序被保留。
 */
function sortBySpecificity(entries: RouteEntry[]): RouteEntry[] {
  return [...entries].sort((a, b) => {
    const sa = specificity(a);
    const sb = specificity(b);
    /* ① 静态段多的优先 */
    if (sa.staticSegments !== sb.staticSegments) return sb.staticSegments - sa.staticSegments;
    /* ② 段数多的优先（更具体的深层路径） */
    if (sa.segments !== sb.segments) return sb.segments - sa.segments;
    /* ③ 并列：保持清单里的原始顺序 */
    return 0;
  });
}

/** 各域清单的原始顺序（这里只决定"并列时谁先"，不决定具体度） */
const ALL: RouteEntry[] = [
  ...workoutRecordsRoutes,
  ...workoutPlansRoutes,
  ...nutritionLogRoutes,
  ...nutritionLibRoutes,
  ...meProfileRoutes,
  ...meToolsRoutes,
  ...marchAppRoutes,
  ...entryRoutes,
];

export const ROUTES: RouteEntry[] = sortBySpecificity(ALL);

export { matchPath, isUnder } from '../lib/router';
export { titleOf, TABS, SECTIONS, isSectionActive, tabOf } from '@/lib/nav';