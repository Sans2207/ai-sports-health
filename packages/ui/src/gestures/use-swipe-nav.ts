'use client';

/**
 * 页面级左右滑（同级页切换）—— 方案 E76「Tab 切换方向感」的手势通路
 *
 * ── 为什么是"切同级页"而不是"边缘返回" ────────────────────────────
 *
 * 方案 E80 写的是左缘 20px 起手的边缘返回。但 Android 系统手势**本来就占了
 * 左缘**（返回手势），WebView 里拿不到那段触摸；真做出来会和系统打架，
 * 表现为"有时候返回了两次"。所以这一层改成更实用的一手：
 *
 *   **在页面上左右滑 = 换到本域的上一个/下一个二级页**
 *   （饮食域 6 项：今日 / 菜谱 / 食材 / 备餐 / 采购 / 点菜）
 *
 * 这也是用户明确点名要的那个交互。它天然有方向感（左滑去右边那一格），
 * 而且与二级导航的 6 个 Tab 顺序一一对应 —— 滑两次就能背下地图。
 *
 * ── ⚠️ 为什么这里用原生 `touch` 事件而不是 pointer（重要，别改回去）──
 *
 * 第一版用的是 pointer 会话 + `touch-action`，实测**一次都没触发**。
 * 原因值得记下来：
 *
 *   · pointer 事件的流会被浏览器"接管"打断。实测事件序列是
 *     `pointerdown → pointermove → pointercancel`（_tools/gesture-debug.mjs
 *     可以复现）。浏览器在第一次有效位移时就判定"这是一次平移"，
 *     于是发出 pointercancel 去滚页面，我们的会话当场作废。
 *   · 能阻止它接管的手段只有两种：
 *       ① 事先在元素上写 `touch-action: pan-y`（排掉横向平移）。
 *          但 `touch-action` 的效果是**沿祖先链求交**：一旦给整个内容区写了
 *          `pan-y`，内容里那些本来就该横向滑的条（筛选 pill、二级导航）
 *          就永远滑不动了 —— 拿一个功能换另一个功能。
 *       ② 在 `touchmove` 里 `preventDefault()`（非 passive）。
 *          默认行为发生在事件派发之后，所以在"第一次判定为横滑"的那一帧
 *          拦住它，浏览器就不会开始平移，pointer 流也不会被 cancel。
 *          而且我们**可以只在决定接管时才 preventDefault** —— 落在横滑条上
 *          就不拦，原生滚动照旧。
 *
 * 结论：只有 ② 能同时满足"页面能横滑切页"和"横滑条还能滑"。
 * 代价是必须用原生 `addEventListener('touchmove', ..., { passive: false })` ——
 * React 的 `onTouchMove` 是 **passive** 的（React 17 起），在里面
 * preventDefault 会被忽略并报 warning。
 *
 * 触屏/手写笔才接管；桌面鼠标拖动是"选文字"，不接管。
 *
 * ── 与其它横滑手势的边界（三条，缺一条就会互相抢）───────────────
 *
 * ① 落在**已经声明自己要横滑的行**上（`[data-fx-swipe-row]`）→ 不接管。
 * ② 落在**本来就横向可滚的条**上（筛选 pill、二级导航）→ 不接管。
 * ③ 落在输入类元素上 → 不接管，否则拖选文字会变成切页。
 *
 * ── 不做的事：内容跟手位移 ───────────────────────────────────────
 *
 * `use-swipe-nav.ts` 这一层只给方向提示（边缘箭头）。理由：`<main>` 里
 * 有 `.glass-scope` 的液态玻璃卡，给祖先加 transform 有让玻璃采样跳变的风险，
 * 为 30px 的跟手位移去冒这个险不值；切页本来就要整页重绘。
 */

import * as React from 'react';
import { GESTURE } from './constants.ts';
import { haptic } from '../press.tsx';

export interface SwipeNavItem {
  href: string;
  label: string;
}

export interface SwipeNavOptions {
  /** 同级页（按视觉顺序） */
  items: SwipeNavItem[];
  /** 当前路径（用来定位下标） */
  currentPath: string;
  /** 真的跳过去。web 传 router.push，本地 App 传同一个 shim */
  navigate: (href: string) => void;
  /** 关掉（例如编辑页/批量导入这类"半途"页面） */
  enabled?: boolean;
}

/** 位移门槛：视口宽度的 22%（390 上约 86px）。整页切页代价高，不能太敏感 */
const COMMIT_RATIO = 0.22;
/** 速度门槛：px/ms。轻甩比慢拖更该生效 */
const COMMIT_VELOCITY = 0.5;
/** 判定"这是横滑不是竖滑"的比率：横向位移必须明显大于纵向 */
const AXIS_BIAS = 1.2;
/** 方向判定前的最小位移 */
const MIN_DX_PX = 12;

const INPUT_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/** 判定这一按是否该被页面级横滑接管（不接管 = 完全放行给浏览器） */
function shouldIgnore(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest('[data-fx-swipe-row]')) return true;
  if (target.closest(INPUT_SELECTOR)) return true;
  if (target.closest('[data-no-swipe-nav]')) return true;
  let node: Element | null = target;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    const canScrollX =
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      node.scrollWidth > node.clientWidth + 1;
    if (canScrollX) return true;
    if (node.hasAttribute('data-section-nav') || node.classList.contains('no-scrollbar'))
      return true;
    node = node.parentElement;
  }
  return false;
}

export function useSwipeNav({ items, currentPath, navigate, enabled = true }: SwipeNavOptions): {
  /** 挂到接收横滑的容器上（必须有它，否则不会生效） */
  ref: React.RefObject<HTMLDivElement | null>;
  /** 当前可去的上/下一页（null 表示到头了）。给播报与视觉提示用 */
  prev: SwipeNavItem | null;
  next: SwipeNavItem | null;
} {
  const ref = React.useRef<HTMLDivElement | null>(null);

  /**
   * 当前页在列表里的下标。静态路由直接相等；动态路由（`/recipes/abc`）
   * 算在「以某项 href 为前缀」的那一项上 —— 与 `isSectionActive` 口径一致。
   */
  const index = React.useMemo(() => {
    const exact = items.findIndex((item) => item.href === currentPath);
    if (exact >= 0) return exact;
    return items.findIndex((item) => item.href !== '/' && currentPath.startsWith(`${item.href}/`));
  }, [currentPath, items]);

  const prev = index > 0 ? (items[index - 1] ?? null) : null;
  const next = index >= 0 && index < items.length - 1 ? (items[index + 1] ?? null) : null;

  // 事件回调里要读最新的 prev/next，但监听器只挂一次 → 用 ref 传递
  const navRef = React.useRef({ prev, next, navigate });
  navRef.current = { prev, next, navigate };
  const enabledRef = React.useRef(enabled);
  enabledRef.current = enabled;

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let tracking = false;
    let active = false;
    let blocked = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastT = 0;
    let vx = 0;

    const reset = () => {
      tracking = false;
      active = false;
      blocked = false;
      vx = 0;
      delete el.dataset.navHint;
    };

    const onTouchStart = (event: TouchEvent) => {
      if (!enabledRef.current) return;
      // 两指 = 缩放，不接管
      if (event.touches.length !== 1) {
        blocked = true;
        return;
      }
      const touch = event.touches[0];
      if (!touch) return;
      if (shouldIgnore(event.target)) {
        blocked = true;
        return;
      }
      blocked = false;
      tracking = true;
      active = false;
      startX = touch.clientX;
      startY = touch.clientY;
      lastX = touch.clientX;
      lastT = performance.now();
      vx = 0;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || blocked) return;
      const touch = event.touches[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      const now = performance.now();
      const dt = now - lastT;
      if (dt > 0) vx = (touch.clientX - lastX) / dt;
      lastX = touch.clientX;
      lastT = now;

      if (!active) {
        // 竖向占优 → 这是滚动，放行（绝不 preventDefault）
        if (Math.abs(dy) > GESTURE.swipeSlopPx && Math.abs(dy) > Math.abs(dx) * AXIS_BIAS) {
          reset();
          return;
        }
        if (Math.abs(dx) < MIN_DX_PX || Math.abs(dx) < Math.abs(dy) * AXIS_BIAS) return;
        active = true;
        // 判定为横滑的那一帧立刻拦默认行为，浏览器才不会开始平移
        if (event.cancelable) event.preventDefault();
        el.dataset.navHint = dx < 0 ? 'next' : 'prev';
        haptic('light');
        return;
      }

      // 已接管：每一帧都要拦，否则浏览器会"插进来"滚一下
      if (event.cancelable) event.preventDefault();
      const target = dx < 0 ? navRef.current.next : navRef.current.prev;
      el.dataset.navHint = target ? (dx < 0 ? 'next' : 'prev') : 'none';
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const dx = lastX - startX;
      const wasActive = active;
      reset();
      if (!wasActive || blocked) return;
      if (Math.abs(dx) < MIN_DX_PX) return;
      const threshold = Math.min(140, Math.max(60, (window.innerWidth || 390) * COMMIT_RATIO));
      const isFling = Math.abs(vx) >= COMMIT_VELOCITY;
      const isLong = Math.abs(dx) >= threshold;
      if (!isFling && !isLong) return;
      const target = dx < 0 ? navRef.current.next : navRef.current.prev;
      if (!target) return;
      haptic('light');
      navRef.current.navigate(target.href);
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    // ⚠️ 必须非 passive：见文件头「为什么用原生 touch 事件」
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', reset, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', reset);
      delete el.dataset.navHint;
    };
  }, []);

  return { ref, prev, next };
}
