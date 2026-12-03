/**
 * 我的 · 档案组的路由清单。
 *
 * OWNER: me-profile 队友（只改这个文件 + `src/pages/me-profile/`）
 *
 * 覆盖：
 *   /body                身体
 *   /body/profile        个人档案
 *   /cycle               周期
 *   /me/household        家庭组
 *   /me/notifications    通知
 *
 * ## 顺序
 *
 * **不需要人工排序**：`routes/index.ts` 汇总时会按"具体度"自动排（静态段多者优先、
 * 同等具体度时段数多者优先，稳定排序）。所以这里 `/body/profile` 与 `/body`
 * 谁先写都不影响匹配结果 —— 下面仍然把二级页写在前面，只是读起来更顺。
 * ⚠️ 不要在本组里加通配路由（任何 `:param`）去覆盖二级页，那会让"具体度"退化成
 *    "看谁先写"，又回到人工排序的坑里。
 *
 * ## 二级页判定
 *
 * `/body/profile`、`/me/household`、`/me/notifications` 都是二级页（`sub: true`）：
 * 它们从「身体」「我的」进去，顶栏该给「‹ 返回」而不是四 Tab 的选中态。
 * `/body`、`/cycle` 是「我的」域的一级入口（二级导航里就有它们），不标 sub。
 */

import { BodyPage } from '../pages/me-profile/body';
import { BodyProfilePage } from '../pages/me-profile/profile';
import { CyclePage } from '../pages/me-profile/cycle';
import { HouseholdPage } from '../pages/me-profile/household';
import { NotificationsPage } from '../pages/me-profile/notifications';
import type { RouteEntry } from './types';

export const meProfileRoutes: RouteEntry[] = [
  { pattern: '/body/profile', Page: BodyProfilePage, sub: true },
  { pattern: '/me/household', Page: HouseholdPage, sub: true },
  { pattern: '/me/notifications', Page: NotificationsPage, sub: true },
  { pattern: '/body', Page: BodyPage },
  { pattern: '/cycle', Page: CyclePage },
];