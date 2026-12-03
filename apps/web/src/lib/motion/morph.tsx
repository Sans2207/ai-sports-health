'use client';

/**
 * E16 共享元素转场（V03 Morph）—— 全站唯一的一对原语
 *
 * ── 它解决的问题 ─────────────────────────────────────────────────────
 * 列表行点进详情页，改版前是"这一屏消失、那一屏出现"，两者之间没有任何视觉
 * 联系。用户必须在详情页里重新找一遍"我刚才点的是哪条"。Morph 让**同一个东西**
 * 从行里的位置/尺寸连续地挪到详情页的位置/尺寸 —— 这是"大厂感"的主要来源
 * （方案 §6B：全站只允许一个哇时刻，就是它）。
 *
 * ── 为什么用 React 的 `<ViewTransition>` 而不是 GSAP Flip ─────────────
 * 跨路由的两个 DOM 节点在导航那一刻是**互斥**的（旧的卸载、新的挂载），
 * 任何 JS 动画都拿不到"同时存在的两帧"。只有浏览器的 View Transitions API
 * 能把旧页快照下来与新页做插值。React 19.3 的 `<ViewTransition>` 是它的
 * 声明式封装（Next 16 开箱可用，无需 `experimental.viewTransition`）。
 *
 * ── 三条硬约束（违反任一条，morph 会"静默不播"，不报错）───────────────
 * ① **两端必须同名**。`row-1` 与 `hero-1` 是**两个不同的名字，永远配不上**。
 *    这里统一用 `hero-${id}`；"不同的配对之间"才需要换名字
 *    （比如 E17 主题揭示用 `theme-wipe`）。
 * ② **目标路由必须在同一次 commit 里渲染出来**。Next 原文：
 *    "The morph plays when the destination content renders in the same commit as
 *    the navigation, which is the case with prefetched (cached) pages. If the
 *    destination suspends into a fallback first, no pair forms."
 *    本仓的坑有两层：
 *      · `app/(app)/loading.tsx` 在 (app) 分组根上，被全部 38 个路由**继承**；
 *      · 默认 `prefetch="auto"` 对**动态路由只预取到最近的 loading 边界**，
 *        而 `/workouts/[id]` 是 `force-dynamic`。
 *    两件事叠加 → 点进去先落骨架 → 没有配对 → 不播。
 *    所以源端在"要点了"的时候（悬停/聚焦/按下）把 `prefetch` 打开成 **full prefetch**
 *    （Next: `true` = "full route is prefetched for both static and dynamic routes"）。
 * ③ **不能包玻璃**。带 `view-transition-name` 的元素会**新建 backdrop root**，
 *    它内部任何 `backdrop-filter` 只能采样自己、背后一片空白（这就是顶栏/底栏
 *    那段"玻璃必须做成兄弟节点"的同一个物理）。所以 morph 的落点是**图标瓦片**，
 *    不是 `.ash-card`（`(app)` 分组下卡片全是玻璃）。
 *
 * ── 关于 `default="none"`（省流量的关键）──────────────────────────────
 * 列表一屏可能有 300 行，每行都挂着 `<Morph>`。如果默认参与，每次路由切换
 * 就会产生 300 份快照。`default="none"` 让 React 只在 share（两端配对）/
 * 显式 enter / exit 时才给它命名 —— 实测 react-dom 源码：className 解析成
 * "none" 时**根本不给节点写 `view-transition-name`**
 * （`applyViewTransitionToHostInstances` 直接跳过），所以"挂 300 个组件"的
 * 运行时成本只是 300 个 fiber，零快照、零合成层。
 * → 于是本仓真正被命名的元素在任一时刻 **≤ 1 对**，满足方案"每页 ≤2 个"。
 *
 * ── 性能纪律：子树里只放**一个**宿主元素 ──────────────────────────────
 * React 是遍历子树给每个宿主元素挂名字的：第 1 个拿到 `hero-12`，第 2 个
 * 拿到 `hero-12_1`，依此类推。所以传进去的 children 应当**恰好是一个**元素
 * （图标 / 瓦片 / 缩略图），否则会凭空多出十几个命名元素 —— 每一个都要快照。
 * 用法上请把 `<Morph>` 放在包裹元素**内部**，不要包住整行。
 *
 * ── 降级（信息不丢）───────────────────────────────────────────────────
 * · 浏览器不支持 VT（Chromium < 125 / 旧 Safari、Firefox）→ 不改 DOM 结构，
 *   页面照常整页切换，只是不形变；
 * · `prefers-reduced-motion: reduce` → `motion.css` 把 `::view-transition-*`
 *   全部 `animation-duration: 0s`，等于瞬时切换（功能完全可用）；
 * · JS 没跑 → 源端就是普通 `<Link>`，目标端就是一个 `<span>`。
 */

import * as React from 'react';
import Link from 'next/link';
import { ViewTransition } from 'react';

/** 命名空间：两端必须用同一个（改这里等于改全部配对，别改） */
const NS = 'hero';
/** 共享元素的 CSS 钩子：`::view-transition-group(.morph)` 在 motion.css 里定时长 */
const SHARE = 'morph' as const;

/** 配对用的 name（两端必须传同一个 id） */
export function morphName(id: string | number): string {
  return `${NS}-${id}`;
}

/**
 * 共享元素本体。**列表端与详情端都用它**（两端唯一区别是包住的那个元素长什么样）。
 */
export function Morph({ id, children }: { id: string | number; children: React.ReactNode }) {
  return (
    <ViewTransition name={morphName(id)} share={SHARE} default="none">
      {children}
    </ViewTransition>
  );
}

/** `useMorphPrefetch()` 的返回值，直接摊到 `<Link>` 上 */
export type MorphPrefetchProps = Pick<
  React.ComponentPropsWithoutRef<typeof Link>,
  'prefetch' | 'onPointerEnter' | 'onPointerDown' | 'onFocus'
>;

/**
 * 源端的"即将点击就全量预取"。
 *
 * 为什么不能一刀切 `prefetch={true}`：一屏 300 行会变成 300 个详情页的全量
 * 预取（每个都查库）。为什么不能只用默认 `auto`：动态路由只预取到 loading
 * 边界，配对必然失败（见文件头 ②）。
 * 折中：悬停 / 聚焦 / 按下任一发生才打开 —— 人与点击之间还有 100~300ms，
 * 本地库通常够。**够不够取决于机器**，这也是"morph 到底播不播"的真实变量，
 * 报告里如实记录，不假装稳定。
 *
 * ⚠️ **prefetch 只在 production 生效**（next/dist/docs：`link.md`
 * "Prefetching is only enabled in production"）。所以在 `next dev` 里
 * 无论怎么写都不会 morph —— 这是本仓"看起来加了但其实没播"的头号误判源，
 * 验证必须用 production 构建。
 */
export function useMorphPrefetch(): MorphPrefetchProps {
  const [armed, setArmed] = React.useState(false);
  const arm = React.useCallback(() => setArmed(true), []);
  return React.useMemo(
    () => ({ prefetch: armed, onPointerEnter: arm, onPointerDown: arm, onFocus: arm }),
    [armed, arm],
  );
}

/**
 * 源端链接：把 `useMorphPrefetch()` 的三件事（预取 + 三个 arm 时机）打成一个组件。
 *
 * 存在的理由：列表行是**服务端组件**（`workout-row.tsx` 直出 300 行，不能整份
 * 变成客户端组件吃 bundle）。而 `prefetch` 的开关必须活在客户端状态里。
 * 于是这个薄壳放在客户端、children 由服务端渲染好后塞进来 —— 两边都拿到自己要的。
 */
export function MorphLink({
  href,
  children,
  ...rest
}: Omit<React.ComponentPropsWithoutRef<typeof Link>, 'href' | 'children' | 'prefetch'> & {
  href: string;
  children: React.ReactNode;
}) {
  const prefetchProps = useMorphPrefetch();
  return (
    <Link {...rest} {...prefetchProps} href={href}>
      {children}
    </Link>
  );
}