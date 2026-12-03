/**
 * 饮食 · 记录组的路由清单。
 *
 * OWNER: nutrition-log 队友（只改这个文件 + `src/pages/nutrition-log/`）
 *
 * 覆盖：
 *   /nutrition/diary   饮食历史
 *   /nutrition/targets 热量目标
 *   /dishes            点菜
 *   /mealplan          备餐计划
 *
 * 四个页面的共同搬法：产品页（服务端组件）的「取数 + 计算」原样搬到
 * `apps/web/src/app/api/mobile/nutrition-log/*`（内部复用网页用的同一批服务端函数），
 * 本地页面只 fetch 该接口、渲染产品里**同一个客户端组件**。
 * 组件内部的相对路径 `/api/*` 请求由 App 级补丁 `src/lib/install-fetch-base.ts`
 * （`main.tsx` 启动时装一次）翻译成数据服务器的绝对地址。
 *
 * `sub: true` 的依据（与网页信息层级一致）：
 *   · `/nutrition/diary`、`/nutrition/targets` 不在二级导航 `SECTIONS['/nutrition']` 里，
 *     是从饮食首页 / 历史页点进来的二级页（网页上也有返回上一层的入口）；
 *   · `/dishes`、`/mealplan` 就在二级导航里（顶栏能直接切），属于该域的一级页。
 *
 * 具体路径排在通配前（本组没有通配，但保持与总表一致的书写习惯）。
 */

import type { RouteEntry } from './types';
import { DiaryPage } from '../pages/nutrition-log/diary';
import { DishesPage } from '../pages/nutrition-log/dishes';
import { MealplanPage } from '../pages/nutrition-log/mealplan';
import { TargetsPage } from '../pages/nutrition-log/targets';

export const nutritionLogRoutes: RouteEntry[] = [
  { pattern: '/nutrition/diary', Page: DiaryPage, sub: true },
  { pattern: '/nutrition/targets', Page: TargetsPage, sub: true },
  { pattern: '/dishes', Page: DishesPage },
  { pattern: '/mealplan', Page: MealplanPage },
];