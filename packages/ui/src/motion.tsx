'use client';

/**
 * 滚动进场（Reveal / RevealGroup）
 *
 * ── 为什么不用动画库 ────────────────────────────────────────────────
 * 仓库里的 `motion` 依赖是**全仓零引用**且 lockfile 锁死（见
 * docs/effects-manifest.md §2）。而这一个效果只需要：
 *   ① IntersectionObserver 打一个 class
 *   ② CSS 负责过渡（globals.css 的 .reveal）
 * 用 60 行换掉一个 30KB 的库，对首屏预算是划算的。
 *
 * ── 三条降级（都不需要 JS 判断）────────────────────────────────────
 *  · JS 没跑（禁用/报错）→ `.reveal` 初始就是可见的（globals.css 里
 *    把初始态裹在 `@media (scripting: enabled)` 内）
 *  · prefers-reduced-motion → 同上，初始即可见，无位移
 *  · 老浏览器没有 IntersectionObserver → 兜底直接标成已进场
 *
 * ── 性能纪律 ──────────────────────────────────────────────────────
 *  · 进场后立刻 `unobserve`，一个元素只观察一次（滚动时不保留任何监听）
 *  · 不读 `getBoundingClientRect`（那是强制同步布局的最大来源），
 *    位置判断全交给 IntersectionObserver
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export interface RevealProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 延迟（ms）：同屏多个元素用手工错帧，比"随机延迟"可控 */
  delay?: number;
  /** 只进一次（默认 true）。false = 每次进出视口都重播（慎用，会一直动） */
  once?: boolean;
  as?: 'div' | 'section' | 'li' | 'article';
}

export function Reveal({ className, children, delay = 0, once = true, as = 'div', style, ...props }: RevealProps) {
  const ref = React.useRef<HTMLElement | null>(null);
  const [shown, setShown] = React.useState(false);

  React.useEffect(() => {
    const node = ref.current;
    if (!node) return;

    // 兜底：没有 IntersectionObserver 就直接显示（内容优先）
    if (typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShown(true);
            if (once) observer.unobserve(entry.target);
          } else if (!once) {
            setShown(false);
          }
        }
      },
      // 提前 8% 触发：等到元素完全进入视口才动就"迟了"，读作卡顿
      { rootMargin: '0px 0px -8% 0px', threshold: 0.01 },
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [once]);

  /**
   * ⚠️ 类型处理：`as` 会让标签在 div/section/li/article 之间切换，
   * 而各标签的事件处理器泛型互相不兼容（ClipboardEventHandler<HTMLLIElement> 等）。
   * 用 `React.createElement` + 宽化的 props 是这里唯一干净的办法：
   * 组件对外仍是强类型（RevealProps），对内只是渲染一个标签。
   */
  return React.createElement(
    as,
    {
      ref,
      className: cn('reveal', shown && 'is-in', className),
      style: { ...style, ['--reveal-delay' as string]: `${delay}ms` },
      ...props,
    } as React.HTMLAttributes<HTMLElement> & { ref: React.Ref<HTMLElement> },
    children,
  );
}

/**
 * 一组错帧进场的子元素。
 *
 * 与 `Reveal` 的区别：这里**只观察容器一次**，子项靠 CSS 的 `--i` 自动排延迟
 * （.stagger 规则）。列表有 20 项时，这份实现只有 1 个 observer，
 * 而不是 20 个 —— 这是长列表能用的前提。
 *
 * ── 2026-10-30（E19 收尾）补的一条：阶梯**封顶 6 项** ──────────────────────
 * 方案 §3.4 第 1 条："stagger 55ms，**最多 6 项**；累计不得超过 400ms
 * （超过就是慢）"。改前这里是 `--i = index`，20 项的列表第 20 项要等
 * 20 × 55 = **1100ms** 才开始动 —— 用户早滚过去了，读作"下面那几项是死的"。
 * 现在把下标夹在 `maxStagger`（默认 6）以内：第 7 项之后全部同时在 330ms 起跑。
 * 累计 330ms ≤ 400ms ✅，而且**不影响已经进场过的那 6 项的观感**。
 *
 * ⚠️ 为什么不是"只渲染前 6 项"：那会让第 7 项之后**永远不动**（停在不透明/
 * 不位移的初始态）。封顶的是**延迟**，不是参与资格 —— 降级后信息不能丢。
 */
export function RevealGroup({
  children,
  className,
  /** 子项的基础延迟（ms） */
  step = 55,
  /** 阶梯封顶：第几项之后不再继续加延迟（方案 §3.4 第 1 条：最多 6 项） */
  maxStagger = 6,
  /** 是否包一层 ol/ul（列表语义） */
  as = 'div',
}: {
  children: React.ReactNode;
  className?: string;
  step?: number;
  maxStagger?: number;
  as?: 'div' | 'ul' | 'ol';
}) {
  const ref = React.useRef<HTMLElement | null>(null);
  const [shown, setShown] = React.useState(false);

  React.useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setShown(true);
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: '0px 0px -6% 0px', threshold: 0.01 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const mapped = React.Children.map(children, (child, index) => {
    if (!React.isValidElement(child)) return child;
    const props = child.props as { style?: React.CSSProperties };
    return React.cloneElement(child as React.ReactElement<{ style?: React.CSSProperties }>, {
      // 封顶：第 7 项起共用同一个延迟（见上方"阶梯封顶 6 项"）
      style: { ['--i' as string]: Math.min(index, maxStagger), ...(props.style ?? {}) },
    });
  });

  return React.createElement(
    as,
    {
      ref,
      className: cn(shown ? 'stagger' : 'stagger-pending', className),
      style: { ['--stagger-step' as string]: `${step}ms` },
    } as React.HTMLAttributes<HTMLElement> & { ref: React.Ref<HTMLElement> },
    mapped,
  );
}
