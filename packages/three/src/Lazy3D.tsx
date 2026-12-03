'use client';

/**
 * `<Lazy3D>` —— E48 的统一门控外壳（**零 three.js 依赖**）
 * ============================================================================
 * 规格 §19 第 940 行：
 *   「一页一个 3D 主角，且必须**进入视口 + idle 后**才加载；每个 3D 必须有静态替身（E49）」
 *
 * 为什么需要这一层（而不是每个宿主自己写一遍 IntersectionObserver）：
 *   ① `next/dynamic` 只保证"**渲染**才请求 chunk"。它管不了"什么时候渲染" ——
 *      宿主一挂载就 `<Orb />` 的话，光核在页面首屏最顶上，等于首屏立刻拉 three.js
 *      （three + @react-three/fiber ≈ 600 KB，是首屏预算的 3 倍）。
 *   ② 光"进视口就加载"还不够：进视口那一刻往往正好是浏览器在抢 LCP 的时候，
 *      此时插一个 600 KB 的 chunk 解析，LCP 会被推后。所以还要等一次 **requestIdleCallback**。
 *   ③ 替身必须**占住同样的盒子**，否则三维版顶上来的一瞬间会把下面的内容顶走（CLS）。
 *
 * 三道闸，缺一不可：
 *   `IntersectionObserver`（进视口/进预热区） → `requestIdleCallback`（等主线程喘气） → 渲染
 *
 * 降级（按顺序兜底，任何一步不可用都不影响"能用"）：
 *   · 没有 `IntersectionObserver` → 直接放行（功能优先于体积，老浏览器不该白屏）
 *   · 没有 `requestIdleCallback` → `setTimeout(1)` 排到下一宏任务
 *   · rIC 一直不回调（后台标签页会被节流到分钟级）→ `idleTimeout` 到点强制放行
 *
 * 注意：本文件**不许** import three / @react-three/fiber / 任何场景组件。
 * 它会被静态打进宿主的 chunk 里，一旦带了 three，门控本身就变成"首屏付 600 KB"。
 */

import * as React from 'react';

export interface Lazy3DProps {
  /** 真正要渲染的三维场景（通常是一个 `dynamic()` 组件） */
  children: React.ReactNode;
  /** E49 静态替身：加载完成前显示。**必须与三维版同尺寸**，否则会 CLS */
  placeholder?: React.ReactNode;
  /** 预留盒子的宽（数字=px）。不给就不约束宽度，只约束高度 */
  width?: number | string;
  /** 预留盒子的高（数字=px）。强烈建议给：这是 CLS 的唯一保障 */
  height?: number | string;
  className?: string;
  /**
   * 预热距离。默认 240px：离视口还有 240px 就开始热身，
   * 滚到跟前时三维版已经画好，用户不会看到"先静态、后跳成三维"的二次渲染。
   */
  rootMargin?: string;
  /** rIC 的等待上限（ms）。到点无论是否 idle 都放行——后台标签页不会被卡住 */
  idleTimeout?: number;
  /** 绕过全部门控，立刻渲染（只给"必须首屏出帧"的极少数场景用，会在代码评审里被问） */
  eager?: boolean;
}

export function Lazy3D({
  children,
  placeholder,
  width,
  height,
  className,
  rootMargin = '240px 0px',
  idleTimeout = 1200,
  eager = false,
}: Lazy3DProps) {
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  /** 闸一：是否进入预热区 */
  const [inRange, setInRange] = React.useState(eager);
  /** 闸二：是否等到空闲（false 时不渲染 children → chunk 不会请求） */
  const [ready, setReady] = React.useState(eager);

  React.useEffect(() => {
    if (inRange) return;
    const el = hostRef.current;
    if (el == null) return;
    // 极老的浏览器没有 IO：直接放行，不要为了省体积把功能弄没了
    if (typeof IntersectionObserver === 'undefined') {
      setInRange(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInRange(true);
          io.disconnect();
        }
      },
      { rootMargin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inRange, rootMargin]);

  React.useEffect(() => {
    if (!inRange || ready) return;
    const idle = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let idleHandle: number | undefined;
    let fallbackTimer: number | undefined;
    let guardTimer: number | undefined;
    const pass = () => setReady(true);

    if (typeof idle.requestIdleCallback === 'function') {
      idleHandle = idle.requestIdleCallback(pass, { timeout: idleTimeout });
    } else {
      fallbackTimer = window.setTimeout(pass, 1);
    }
    // 双保险：rIC 在后台标签页里可能被节流到几十秒后，不能让三维永远不出现
    guardTimer = window.setTimeout(pass, idleTimeout);

    return () => {
      if (idleHandle !== undefined && typeof idle.cancelIdleCallback === 'function') {
        idle.cancelIdleCallback(idleHandle);
      }
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      if (guardTimer !== undefined) window.clearTimeout(guardTimer);
    };
  }, [inRange, ready, idleTimeout]);

  return (
    <div ref={hostRef} className={className} style={width != null || height != null ? { width, height } : undefined}>
      {ready ? children : placeholder}
    </div>
  );
}

export default Lazy3D;