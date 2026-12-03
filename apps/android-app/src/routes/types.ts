/**
 * 本地路由表的类型约定。
 *
 * ## 为什么要拆成"每个页面组一个清单"
 *
 * 产品有 37 个页面。如果所有人都往同一个大表里加路由，
 * 并行改同一个文件必然互相覆盖。所以：
 *
 *   src/routes/index.ts            汇总 + 按具体度自动排序（只有 Lead 改）
 *   src/routes/entry.routes.tsx    四个 Tab 的入口页 + 手环
 *   src/routes/workout-*.routes.tsx   运动域
 *   src/routes/nutrition-*.routes.tsx 饮食域
 *   src/routes/me-*.routes.tsx        我的域
 *   src/routes/app.routes.tsx         全局（/ai）
 *
 * 每个清单只 `import` 自己组的页面组件，互不相干。
 *
 * ## 顺序：不用你操心
 *
 * `index.ts` 在汇总时按**具体度**排序（静态段多的优先），
 * 所以 `/recipes/new` 一定会打赢 `/recipes/:slug`，不需要清单内部刻意把具体路径往前放。
 */

import type { ComponentType } from 'react';

/** 页面组件拿到的 props（动态段从路径里解析出来） */
export interface PageProps {
  params: Record<string, string>;
}

export interface RouteEntry {
  /** 路径模式，支持 `:param` 动态段，例如 `/workouts/:id` */
  pattern: string;
  /** 页面组件 */
  Page: ComponentType<PageProps>;
  /**
   * 二级页：顶部显示「‹ 返回」（返回所属 Tab 的入口页）。
   *
   * ⚠️ **它不影响底栏** —— 底栏（今日/运动/饮食/我的）在 App 里**始终显示**。
   * 这是有意的：手机 App 的底栏是常驻的，二级页也保留，用户随时能切域。
   * 早期版本的注释写成"不显示底栏"，与实现不符，已按实现改正（2026-11-02）。
   */
  sub?: boolean;
}