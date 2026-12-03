'use client';

/**
 * 下拉刷新（方案 E20 手势回弹 + E64 下拉刷新）
 *
 * ── 判决：为什么"内容跟手位移"，而不是只画一个指示器 ──────────────────
 *
 * 只画指示器（内容不动）是假的：手指往下拖，屏幕上什么都没有移动，
 * 大脑会判定"这个手势没被接收"，于是继续更用力地拖。所以内容必须跟手。
 *
 * 位移公式严格照方案：`translateY = min(delta * 0.35, 64)`。
 * 0.35 的阻尼让"拖到底"需要手指走约 183px，刚好是拇指舒适行程；
 * 64px 封顶是因为再往下走，首屏第一张卡就被推没了。
 *
 * ── ⚠️ 又是"必须用原生 touch"的那件事（与 use-swipe-nav 同因）──────
 *
 * 第一版用 pointer 会话，实测完全不动（_tools/gesture-debug.mjs 可复现）：
 * 在页面顶部往下拖，浏览器会把它解释成「平移/过度滚动」，第一次有效位移
 * 就发 `pointercancel` 把指针流掐掉。这和横滑切页是同一个病根。
 *
 * 解法同样是在 `touchmove` 里 `preventDefault()`（非 passive），
 * 但这里的门槛更高：**只有确认"在顶部 + 向下 + 纵向占优"才拦**。
 * 因此把页面向下滚动（手指向上）永远不受影响 —— 这是这条手势唯一可能
 * 造成"页面滚不动"的地方，必须守死。
 *
 * ── ⚠️ 内容位移用 transform 的已知风险 ────────────────────────────
 *
 * 按规范 transform **不**新建 backdrop root，理论上不影响 `backdrop-filter`。
 * 但 Chromium 在个别合成层组合下会让玻璃采样跳一下。
 * 真机验收必须**在下拉过程中**看一次玻璃卡是否还在采背景；
 * 若塌了，把 `--fx-pull-y` 从 transform 改成 `padding-top`
 * （代价是一次重排，但玻璃必然正确）。
 *
 * ── 无障碍 ──────────────────────────────────────────────────────
 *
 * 下拉刷新不是"获取新数据的唯一途径"：任何导航、切换筛选、页面重新聚焦
 * 都会拿到新数据（`useApi` 每次挂载都重新取）。所以这里只补一条
 * `aria-live` 播报说明刷新结果，不额外造一个按钮占版面。
 */

import * as React from 'react';
import { cn } from '../lib/cn.ts';
import { haptic } from '../press.tsx';
import { GESTURE } from './constants.ts';

export interface PullToRefreshProps {
  /** 刷新动作。可以返回 Promise —— 期间指示器转圈，完成后自动收回 */
  onRefresh: () => void | Promise<void>;
  children: React.ReactNode;
  /** 关掉（例如错误态页不该能刷） */
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  /** 刷新中的无障碍播报文案 */
  refreshingLabel?: string;
}

/** 是否在页面顶部（window 滚动 / 内层滚动容器都覆盖） */
function atTop(el: Element | null): boolean {
  if (typeof window === 'undefined') return false;
  const scroller = document.scrollingElement ?? document.documentElement;
  if ((scroller?.scrollTop ?? 0) > 0) return false;
  let node: Element | null = el;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight
    ) {
      return node.scrollTop <= 0;
    }
    node = node.parentElement;
  }
  return true;
}

/** 纵向 / 横向占优判定用的偏置：纵向必须明显大于横向 */
const AXIS_BIAS = 1.2;
/** 方向判定前的最小位移 */
const MIN_DY_PX = 4;

export function PullToRefresh({
  onRefresh,
  children,
  disabled = false,
  className,
  contentClassName,
  refreshingLabel = '正在刷新',
}: PullToRefreshProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const indicatorRef = React.useRef<HTMLDivElement | null>(null);
  const progressRef = React.useRef<SVGCircleElement | null>(null);

  const [refreshing, setRefreshing] = React.useState(false);
  const refreshingRef = React.useRef(false);
  const [announce, setAnnounce] = React.useState('');
  const offsetRef = React.useRef(0);
  const disabledRef = React.useRef(disabled);
  disabledRef.current = disabled;

  const writeOffset = React.useCallback((y: number) => {
    offsetRef.current = y;
    /*
     * 变量写在**根节点**上而不是内容层：内容层和指示器是兄弟，
     * 指示器要读同一个值才能跟着手指下来（写在内容层它读不到）。
     */
    const root = rootRef.current;
    const indicator = indicatorRef.current;
    const progress = progressRef.current;
    if (root) root.style.setProperty('--fx-pull-y', `${y.toFixed(2)}px`);
    if (indicator) indicator.dataset.pull = y > 0 ? 'active' : 'idle';
    if (progress) {
      const p = Math.min(1, y / GESTURE.pullTriggerPx);
      // 周长按 r=9 算：2πr ≈ 56.5。dashoffset 从满到 0 就是"描出弧线"
      progress.style.strokeDashoffset = `${(1 - p) * 56.5}`;
      progress.style.opacity = p > 0.02 ? '1' : '0';
    }
  }, []);

  const settle = React.useCallback(
    (target: number) => {
      const content = contentRef.current;
      if (content) content.dataset.pullState = 'settling';
      // 双 rAF：先让 transition 规则生效，再写目标值（同帧写会被合成掉）
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          writeOffset(target);
          if (target === 0 && content) {
            window.setTimeout(() => {
              if (contentRef.current) contentRef.current.dataset.pullState = 'idle';
            }, 320);
          }
        });
      });
    },
    [writeOffset],
  );

  const run = React.useCallback(async () => {
    if (refreshingRef.current || disabledRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setAnnounce(refreshingLabel);
    haptic('medium');
    settle(GESTURE.pullMaxPx);
    try {
      await onRefresh();
    } catch {
      // 刷新失败不在这里提示：各页面自己用 toast / 错误态表达。
      // 这里只负责"把圈收回去"，不能让指示器永远转。
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      setAnnounce('已刷新');
      settle(0);
      window.setTimeout(() => setAnnounce(''), 1200);
    }
  }, [onRefresh, refreshingLabel, settle]);

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;

    let tracking = false;
    let active = false;
    let blocked = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let lastT = 0;
    let vy = 0;

    const reset = () => {
      tracking = false;
      active = false;
      blocked = false;
      vy = 0;
      const content = contentRef.current;
      if (content) content.dataset.pullState = 'idle';
      writeOffset(0);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (disabledRef.current || refreshingRef.current) {
        blocked = true;
        return;
      }
      if (event.touches.length !== 1) {
        blocked = true;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      // 不在顶部 → 这一次触摸整体放行给浏览器（滚动优先）
      if (!atTop(el)) {
        blocked = true;
        return;
      }
      blocked = false;
      tracking = true;
      active = false;
      startX = touch.clientX;
      startY = touch.clientY;
      lastY = touch.clientY;
      lastT = performance.now();
      vy = 0;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || blocked) return;
      const touch = event.touches[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const now = performance.now();
      const dt = now - lastT;
      if (dt > 0) vy = (touch.clientY - lastY) / dt;
      lastY = touch.clientY;
      lastT = now;

      // 手指向上 = 想往下看内容 → 交给浏览器滚动，绝不拦
      if (dy <= 0) {
        if (active) {
          active = false;
          writeOffset(0);
        }
        return;
      }
      if (!active) {
        // 横向占优 → 那是切页手势，不关我们的事
        if (Math.abs(dx) > Math.abs(dy) * AXIS_BIAS) {
          tracking = false;
          blocked = true;
          writeOffset(0);
          return;
        }
        if (dy < MIN_DY_PX) return;
        active = true;
        const content = contentRef.current;
        if (content) content.dataset.pullState = 'dragging';
      }
      // 接管：拦住浏览器的过度滚动/平移
      if (event.cancelable) event.preventDefault();
      writeOffset(Math.min(dy * GESTURE.pullResistance, GESTURE.pullMaxPx));
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const wasActive = active;
      const offset = offsetRef.current;
      const isBlocked = blocked;
      tracking = false;
      active = false;
      blocked = false;
      const content = contentRef.current;
      if (content) content.dataset.pullState = 'settling';
      if (!wasActive || isBlocked) {
        writeOffset(0);
        return;
      }
      // 阈值 + 速度双判据：快速轻拉（甩）也算，慢速长拉也算
      const byDistance = offset >= GESTURE.pullTriggerPx;
      const byVelocity = vy > 0.4 && offset > 16;
      if (byDistance || byVelocity) void run();
      else settle(0);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    // ⚠️ 必须非 passive：见文件头「必须用原生 touch」
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', reset, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', reset);
    };
  }, [run, settle, writeOffset]);

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      {/*
        指示器：**不用玻璃**。它是在内容之上短暂存在的东西，
        玻璃会去采样"正在被它自己推开的页面"，视觉上会脏。
        一个实色圆点 + 弧线就够了。
      */}
      <div
        ref={indicatorRef}
        data-pull="idle"
        aria-hidden
        className="fx-pull-indicator pointer-events-none absolute inset-x-0 top-0 z-[1] flex justify-center"
      >
        <span className="mt-1 flex h-9 w-9 items-center justify-center rounded-full bg-card shadow-2">
          <svg
            viewBox="0 0 24 24"
            className={cn('h-5 w-5', refreshing && 'fx-pull-spin')}
            aria-hidden
          >
            <circle
              cx="12"
              cy="12"
              r="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="fx-pull-arc"
              ref={progressRef}
              style={{
                strokeDasharray: 56.5,
                strokeDashoffset: 56.5,
                opacity: 0,
                color: 'var(--c-ink-3)',
              }}
            />
          </svg>
        </span>
      </div>

      <div
        ref={contentRef}
        data-pull-state="idle"
        className={cn('fx-pull-content', contentClassName)}
      >
        {children}
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
    </div>
  );
}
