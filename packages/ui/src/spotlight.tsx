'use client';

/**
 * Spotlight —— 跟随指针的品牌色柔光
 *
 * 用途：让"大块面"的容器（叙事卡、可点卡片、空状态）在鼠标经过时有反应，
 * 而不是一块死面板。这是不建 WebGL、不加 rAF 就能拿到的"高科技感"。
 *
 * ── 为什么不逐帧写 CSS 变量 ────────────────────────────────────────
 * 逐帧（rAF）写 `--mx/--my` 会强制每帧的样式重算，即使只是两个自定义属性。
 * 这里改成**指针事件节流到 ~60fps 的 rAF 单次调度**：
 * 移动时只记录坐标并申请一帧，真正写变量在 rAF 里做一次 —— 
 * 停止移动后不再有任何调度（不是"节流定时器常驻"）。
 *
 * ── 降级 ─────────────────────────────────────────────────────────
 *  · 触屏 / 粗指针（`pointer: coarse`）→ **不挂任何监听**（省电，也避免
 *    手指按住时出现一块固定光斑）
 *  · prefers-reduced-motion → 不挂监听
 *  · 光斑本身对信息零贡献，所以"没有它"不构成降级差异
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export interface SpotlightProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 光斑半径（CSS 长度），写入 --spot-size */
  radius?: string;
  /** 光斑强度 0~1 */
  intensity?: number;
  /** 渐变颜色（默认品牌主色） */
  color?: string;
  as?: 'div' | 'section';
}

export function Spotlight({
  className,
  children,
  radius = '340px',
  intensity = 0.12,
  color = 'var(--c-brand-1)',
  as = 'div',
  ...props
}: SpotlightProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  const frame = React.useRef<number | null>(null);
  const coords = React.useRef({ x: 0, y: 0 });

  React.useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const coarse = window.matchMedia?.('(pointer: coarse)').matches === true;
    if (reduce || coarse || typeof window.matchMedia !== 'function') return;

    const flush = () => {
      frame.current = null;
      const el = ref.current;
      if (!el) return;
      el.style.setProperty('--mx', `${coords.current.x}px`);
      el.style.setProperty('--my', `${coords.current.y}px`);
    };

    const onMove = (event: PointerEvent) => {
      const rect = node.getBoundingClientRect();
      coords.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // 一帧只写一次；已经有待处理帧就不再排
      if (frame.current == null) frame.current = requestAnimationFrame(flush);
    };

    node.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      node.removeEventListener('pointermove', onMove);
      if (frame.current != null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, []);

  const Tag = as;

  return (
    <Tag
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ref={ref as any}
      className={cn('spotlight', className)}
      style={{
        // 光斑参数交给 CSS 变量，组件本身不认识"怎么画"
        ['--spot-radius' as string]: radius,
        ['--spot-intensity' as string]: String(intensity),
        ['--spot-color' as string]: color,
      }}
      {...props}
    >
      {children}
    </Tag>
  );
}
