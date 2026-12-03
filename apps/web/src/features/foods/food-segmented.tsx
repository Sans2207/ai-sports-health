'use client';

/**
 * 食材域分段控件：`食材库 / 冰箱库存`（两个 pill，互为入口）
 *
 * 用途：`/foods` 与 `/pantry` 共用同一个控件，active 各自一处。
 * 不用 `aria-current` —— 全站的 aria-current 只留给底栏 4 Tab（每个路由有且仅有一个）。
 *
 * ── 2026-10-30 · 视觉特效方案 v3.4（批次 C / E51）───────────────────────
 * 选中态从"各自一块底色"换成**一颗会滑过去的珠**（`BeadSegmented`，珠的物理在
 * `packages/ui/src/bead.tsx`，样式在 `styles/controls.css`）。
 * 判据是方案 §4B.1 + §12#13：选中必须**滑过去**，不能是换色/瞬移。
 *
 * 两个刻意的取舍：
 *  · `width="full"`（等宽轨道）+ `lg:max-w-[22rem]`，而不是原来的 `lg:w-fit`：
 *    珠的几何在等宽轨道上是纯 CSS 百分比（零布局读取、SSR 首帧就落位正确）；
 *    贴合内容的 `w-fit` 需要实测像素，标签一换字体会先错一帧。
 *  · 链接型分段仍然渲染 `<Link>`（换路由必须保留中键 / Ctrl+点击 / SEO），
 *    所以这里用的是"外观相同的锚点槽位"，不是 `<button>`。
 */

import { Refrigerator, UtensilsCrossed } from 'lucide-react';
import { BeadSegmented } from '@/features/controls/bead-segmented';

const TABS = [
  { key: 'foods', href: '/foods', label: '食材库', icon: UtensilsCrossed },
  { key: 'pantry', href: '/pantry', label: '冰箱库存', icon: Refrigerator },
] as const;

export type FoodSegmentKey = (typeof TABS)[number]['key'];

export function FoodSegmented({ active }: { active: FoodSegmentKey }) {
  return (
    <BeadSegmented
      ariaLabel="食材域"
      /* 2026-10-30 · 批次 D：原为 role="tablist"。
         这两格换的是**整页路由**（/foods ↔ /pantry），没有、也不该有 tabpanel，
         读屏会念"tab 1/2"却指向空面板 —— "看着像 tablist、行为不是"。
         改成 group + 当前项 `aria-current="page"`（链接槽位由 bead-segmented 自动写入）。 */
      role="group"
      width="full"
      className="lg:max-w-[22rem]"
      value={active}
      options={TABS.map(({ key, href, label, icon }) => ({ value: key, href, label, icon }))}
    />
  );
}