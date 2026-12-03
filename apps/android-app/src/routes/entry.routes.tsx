/**
 * 四个 Tab 的**入口页** + 手环页。
 *
 * OWNER: Lead。
 *
 * 单独成文件的原因：这些是"域首页"（`/workouts`、`/nutrition`、`/me`），
 * 而各页组清单负责的是**子页面**。之前把它们混在 `today.routes.tsx` 里，
 * 重构时漏注册了 `/me`、`/workouts`、`/nutrition`，真机表现为
 * 「这个页面还没接进来 · 路径：/me」。
 *
 * 把"入口页"和"子页面"分成两个文件，这个漏注册的坑就不容易再踩：
 * 看文件名就知道哪个文件负责底栏那四个 Tab。
 */

import { BandPage } from '../pages/band';
import { LoginPage, RegisterPage } from '../pages/auth';
import { MePage } from '../pages/me';
import { NutritionPage } from '../pages/nutrition';
import { TodayPage } from '../pages/today';
import { WorkoutsPage } from '../pages/workouts';
import type { RouteEntry } from './types';

export const entryRoutes: RouteEntry[] = [
  /* 今日（底栏第 1 个） */
  { pattern: '/', Page: TodayPage },
  /* 运动 / 饮食 / 我的（底栏第 2~4 个） */
  { pattern: '/workouts', Page: WorkoutsPage },
  { pattern: '/nutrition', Page: NutritionPage },
  { pattern: '/me', Page: MePage },
  /* 手环：属「我的」域（`lib/nav.ts` 的 TAB_RULES 把 /band 归 /me），二级页 */
  { pattern: '/band', Page: BandPage, sub: true },
  /*
   * 认证两页：产品挂在 `(auth)` 分组，**没有顶栏底栏**，用另一套壳
   * （见 `shells/auth-shell.tsx`，App.tsx 按路径切壳）。
   * 设置页有「登录 / 注册」两行真实入口，之前点进去是「这个页面还没接进来」。
   */
  { pattern: '/login', Page: LoginPage, sub: true },
  { pattern: '/register', Page: RegisterPage, sub: true },
];