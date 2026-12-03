/**
 * `<Morph>` / `<MorphLink>` / `useMorphPrefetch` 的本地实现。
 *
 * ## 为什么不能用产品那份 `@/lib/motion/morph`
 *
 * 产品用的是 React 的 `<ViewTransition>`，它要求**框架**在路由切换时调用
 * `document.startViewTransition()`（网页端由 Next 16 负责）。
 * 这个 hash 路由壳里没有那层集成，直接用会：能渲染、不报错，但动画**永远不播**
 * —— 产品自己的注释把这称为头号误判源（"看起来加了但其实没播"）。
 *
 * 所以这里用同一套 CSS 钩子自己实现：
 *   · 命名 `hero-<id>`（`NS` 不能改，改了两端就配不上）
 *   · 分组钩子 `morph`（`styles.css` 里 `::view-transition-group(.morph)` 定时长）
 *   · 由 `lib/router.ts` 的导航去调 `document.startViewTransition`
 *
 * ## 关键实现选择：**同步地**挂名字
 *
 * `view-transition-name` 必须在浏览器**抓旧快照之前**就挂好。如果靠 React 状态
 * （`setState` → 重渲染）来挂，时序上大概率来不及 —— React 的更新是异步批处理的，
 * 而 `pointerdown → click → startViewTransition` 之间只有同一帧。
 * 所以这里用 **ref 直接把样式写上去**，确保同步生效。
 *
 * ## 另一个差异（有意的）
 *
 * 只有**手指底下那一个**元素会被命名。列表可能有 300 行，给 300 个元素各建一套
 * 快照会让低端机卡死；而用户真正要形变的永远只有一个。
 * 详情端只有一个元素，用 `always` 常驻命名，省掉一次握手。
 */

import * as React from 'react';
import { Link } from '../components/link';
import { armMorph, disarmMorph } from '../lib/view-transition';

/** 命名空间：两端必须用同一个（与产品 `morph.tsx` 的 NS 一致，别改） */
const NS = 'hero';
/** 共享元素的 CSS 钩子：`::view-transition-group(.morph)` 在 styles.css 里定时长 */
const SHARE = 'morph';

/** 配对用的 name（两端必须传同一个 id） */
export function morphName(id: string | number): string {
  return `${NS}-${id}`;
}

/**
 * 共享元素本体。列表端与详情端都用它（两端唯一区别是包里那个元素长什么样）。
 *
 * `always` = 常驻命名（详情端用；同一时刻页面上只有这一个，不存在成本问题）。
 */
export function Morph({
  id,
  children,
  always = false,
}: {
  id: string | number;
  children: React.ReactNode;
  /** 详情端用：始终命名，不需要等手指碰 */
  always?: boolean;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const name = morphName(id);
  const key = String(id);

  const apply = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    /* 同步挂名字：必须赶在浏览器抓旧快照之前 */
    el.style.viewTransitionName = name;
    el.classList.add(SHARE);
    armMorph(key);
  }, [name, key]);

  const clear = React.useCallback(() => {
    if (always) return;
    const el = ref.current;
    if (!el) return;
    el.style.viewTransitionName = '';
    el.classList.remove(SHARE);
    disarmMorph(key);
  }, [always, key]);

  /* 详情端：挂载即命名 */
  React.useEffect(() => {
    if (always) apply();
  }, [always, apply]);

  return (
    <div
      ref={ref}
      /* 全局武装（`installMorphArming`）靠这个属性找元素，值就是配对用的 id */
      data-morph={key}
      onPointerEnter={always ? undefined : apply}
      onPointerDown={always ? undefined : apply}
      onFocus={always ? undefined : apply}
      onPointerLeave={always ? undefined : clear}
    >
      {children}
    </div>
  );
}

/** `useMorphPrefetch()` 的返回值（本地没有 Next 预取，只保留接口形状） */
export interface MorphPrefetchProps {
  prefetch?: boolean;
  onPointerEnter?: () => void;
  onPointerDown?: () => void;
  onFocus?: () => void;
}

/**
 * 产品里叫 `useMorphPrefetch()`：靠"即将点击就预取"来提高形变命中率。
 * 本地页面组件都在包里、不需要预取，所以只返回空对象占位，
 * 保持调用方零改写。
 */
export function useMorphPrefetch(): MorphPrefetchProps {
  return React.useMemo(() => ({}), []);
}

/**
 * 源端链接：产品里它是 `<Link>` 的薄壳（负责预取开关）。
 * 本地只需等价于 `<Link>`；命名为形变由里面的 `<Morph>` 自己负责。
 */
export function MorphLink({
  href,
  children,
  ...rest
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
  'aria-label'?: string;
}) {
  return (
    <Link {...rest} href={href}>
      {children}
    </Link>
  );
}