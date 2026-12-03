'use client';

/**
 * 长按拖拽排序（方案 E70）——「长按后滑动」的那一半
 *
 * ── 为什么不用 HTML5 draggable ───────────────────────────────────
 *
 * 仓库里已经有两处用 `draggable` + `onDragStart`（`mealplan-planner.tsx:242`、
 * `import-photo.tsx:321`）。桌面上能用，但**手机上一次都不触发**：
 * HTML5 拖放在触屏上要浏览器自己接管长按，Android WebView 默认不开。
 * 这就是"电脑上好好的、装到手机上没反应"最典型的那种分叉。
 *
 * 所以这里改成 pointer 事件：一套代码，鼠标长按与手指长按都走同一条通路。
 *
 * ── 三个难点与各自的解 ───────────────────────────────────────────
 *
 * ① **长按之后浏览器还想滚页面**，一旦它开始平移就会 `pointercancel`，拖动直接死。
 *    解：激活瞬间往 `window` 的 `touchmove` 挂一个**非 passive** 监听并
 *    `preventDefault()`。前 260ms 手指是静止的、浏览器还没开始平移，
 *    第一下 touchmove 被拦掉它就放弃这次滚动。
 *    这是唯一可靠的做法 —— `touch-action` 在 pointerdown 时已定型，中途改无效；
 *    而给整行 `touch-action: none` 会让"从行上往下滑"变成滚不动列表，更糟。
 *
 * ② **拖起来要像"我在搬它"，而不是整行跳走**。
 *    解：**克隆一个替身**跟手（`position: fixed` + `scale 1.03` + 阴影升档），
 *    原位那行降到 6% α 当占位（方案 E70 的原文）。不直接位移原元素：它一动，
 *    兄弟节点就要重排，滚动容器会抖。
 *
 * ③ **其它行要让位，而且得滑过去**。
 *    解：算目标下标 → 给受影响的行写 `--fx-shift-y`，由 CSS 过渡 180ms；
 *    提交后调用方重排数据，下一帧统一清掉 transform（DOM 顺序已经对了，
 *    残留 transform 会让行视觉错位）。
 *
 * ── 无障碍（方案 §9.1 硬要求）────────────────────────────────────
 *
 * 不能只有"长按拖动"一条路。这里同时实现键盘路径：
 *   `Space/Enter` 拾起 → `↑/↓` 移动 → `Space/Enter` 落定 → `Esc` 取消
 * 每步都往 `aria-live` 播报「已移到第 3 位，共 8 项」。
 *
 * ── 用法 ────────────────────────────────────────────────────────
 *
 * ```tsx
 * const sortable = useDragReorder({ onReorder: (from, to) => move(from, to) });
 * <ul {...sortable.containerProps}>
 *   {items.map((it) => (
 *     <li key={it.id} data-sortable-item={it.id} className="fx-sortable-item" tabIndex={0}>…</li>
 *   ))}
 * </ul>
 * ```
 *
 * 约定：**DOM 顺序 = 数组顺序**，`data-sortable-item` 的值只用来做稳定标识。
 */

import * as React from 'react';
import { GESTURE } from './constants.ts';
import { haptic } from '../press.tsx';
import { usePointerSession } from './session.ts';

export interface DragReorderOptions {
  /** 提交新顺序（调用方负责重排数据源，然后信任 React 重渲染） */
  onReorder: (from: number, to: number) => void;
  /** 长按起手时间，默认 GESTURE.longPressMs */
  longPressMs?: number;
  /** 关掉（多选模式 / 只读） */
  disabled?: boolean;
  /** 靠近视口上下边缘时自动滚动，默认开 */
  autoScroll?: boolean;
  /** 播报用单位，默认「项」 */
  unitLabel?: string;
}

interface LiftState {
  source: HTMLElement | null;
  clone: HTMLElement | null;
  /** 起手时的行矩形快照（拖动中绝不读布局，避免强制同步重排） */
  rects: DOMRect[];
  fromIndex: number;
  toIndex: number;
  /** 起手时的指针 Y（client 坐标） */
  startY: number;
  /** 已经加了位移的行 → 位移值（结束时按这个清） */
  shifted: Map<HTMLElement, number>;
  touchBlock: ((event: TouchEvent) => void) | null;
  scrollRaf: number;
  lastPointerY: number;
}

export function useDragReorder({
  onReorder,
  longPressMs = GESTURE.longPressMs,
  disabled = false,
  autoScroll = true,
  unitLabel = '项',
}: DragReorderOptions): {
  containerProps: {
    onPointerDown: React.PointerEventHandler<HTMLElement>;
    onPointerMove: React.PointerEventHandler<HTMLElement>;
    onPointerUp: React.PointerEventHandler<HTMLElement>;
    onPointerCancel: React.PointerEventHandler<HTMLElement>;
    onPointerLeave: React.PointerEventHandler<HTMLElement>;
    onContextMenu: React.MouseEventHandler<HTMLElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLElement>;
    onKeyDown: React.KeyboardEventHandler<HTMLElement>;
  };
  /** 正在拖/键盘拾起的行下标（-1 = 没有）。给外部做视觉提示用 */
  draggingIndex: number;
  /** 给 `aria-live` 的播报文本 */
  announce: string;
} {
  const [draggingIndex, setDraggingIndex] = React.useState(-1);
  const [announce, setAnnounce] = React.useState('');
  const containerRef = React.useRef<HTMLElement | null>(null);
  const liftRef = React.useRef<LiftState | null>(null);
  /** 键盘拾起状态 */
  const keyboardRef = React.useRef<{ index: number } | null>(null);

  const itemsOf = React.useCallback(
    (container: HTMLElement): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-sortable-item]')),
    [],
  );

  const clearVisuals = React.useCallback(() => {
    const lift = liftRef.current;
    if (!lift) return;
    lift.clone?.remove();
    if (lift.source) {
      delete lift.source.dataset.sortableSource;
    }
    for (const el of lift.shifted.keys()) {
      el.style.removeProperty('--fx-shift-y');
      delete el.dataset.sortableShifted;
    }
    if (lift.touchBlock) {
      window.removeEventListener('touchmove', lift.touchBlock);
      lift.touchBlock = null;
    }
    if (lift.scrollRaf) cancelAnimationFrame(lift.scrollRaf);
    liftRef.current = null;
    setDraggingIndex(-1);
  }, []);

  /** 让位：给区间内的行写位移。用快照里被拖行的高度，保证"一格一格" */
  const applyShifts = React.useCallback(
    (lift: LiftState, toIndex: number) => {
      const container = containerRef.current;
      if (!container) return;
      const items = itemsOf(container);
      const liftedHeight = lift.rects[lift.fromIndex]?.height ?? 0;
      for (let i = 0; i < items.length; i += 1) {
        const el = items[i];
        if (!el || el === lift.source) continue;
        let delta = 0;
        if (lift.fromIndex < toIndex && i > lift.fromIndex && i <= toIndex) delta = -liftedHeight;
        else if (lift.fromIndex > toIndex && i >= toIndex && i < lift.fromIndex)
          delta = liftedHeight;
        const previous = lift.shifted.get(el) ?? 0;
        if (delta === previous) continue;
        lift.shifted.set(el, delta);
        el.dataset.sortableShifted = 'true';
        el.style.setProperty('--fx-shift-y', `${delta}px`);
      }
    },
    [itemsOf],
  );

  /** 指针中心落在哪一行的下半区 → 目标下标 */
  const targetIndexAt = React.useCallback((lift: LiftState, pointerCenterY: number): number => {
    let index = 0;
    for (let i = 0; i < lift.rects.length; i += 1) {
      const rect = lift.rects[i];
      if (rect && pointerCenterY > rect.top + rect.height / 2) index = i;
    }
    return Math.max(0, Math.min(lift.rects.length - 1, index));
  }, []);

  const beginLift = React.useCallback(
    (container: HTMLElement, index: number, startY: number) => {
      const items = itemsOf(container);
      const source = items[index];
      if (!source) return;
      const rects = items.map((el) => el.getBoundingClientRect());
      const rect = rects[index];
      if (!rect) return;

      // ① 替身：跟手的那一份
      const clone = source.cloneNode(true) as HTMLElement;
      clone.setAttribute('aria-hidden', 'true');
      delete (clone as HTMLElement).dataset.sortableSource;
      clone.dataset.sortableClone = 'true';
      clone.style.position = 'fixed';
      clone.style.left = `${rect.left}px`;
      clone.style.top = `${rect.top}px`;
      clone.style.width = `${rect.width}px`;
      clone.style.height = `${rect.height}px`;
      clone.style.margin = '0';
      clone.style.pointerEvents = 'none';
      clone.style.zIndex = 'var(--z-modal)';
      document.body.appendChild(clone);

      // ② 原位降成 6% α 占位
      source.dataset.sortableSource = 'true';

      // ③ 拦掉浏览器这次触摸的滚动（见文件头难点①）
      const block = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
      };
      window.addEventListener('touchmove', block, { passive: false });

      liftRef.current = {
        source,
        clone,
        rects,
        fromIndex: index,
        toIndex: index,
        startY,
        shifted: new Map(),
        touchBlock: block,
        scrollRaf: 0,
        lastPointerY: startY,
      };
      setDraggingIndex(index);
      haptic('medium');
      setAnnounce(`已拾起第 ${index + 1} 项，共 ${items.length} ${unitLabel}`);
    },
    [itemsOf, unitLabel],
  );

  const commit = React.useCallback(() => {
    const lift = liftRef.current;
    if (!lift) return;
    const { fromIndex: from, toIndex: to } = lift;
    const total = lift.rects.length;
    clearVisuals();
    if (to !== from) {
      onReorder(from, to);
      setAnnounce(`已移到第 ${to + 1} 位，共 ${total} ${unitLabel}`);
    } else {
      setAnnounce(`已放回第 ${from + 1} 位`);
    }
  }, [clearVisuals, onReorder, unitLabel]);

  const { handlers } = usePointerSession({
    axis: 'any',
    longPressMs,
    slopPx: GESTURE.longPressSlopPx,
    enabled: () => !disabled,
    onDown: (s) => {
      const container = s.el;
      containerRef.current = container;
      const target = s.target;
      if (!(target instanceof Element)) return;
      const item = target.closest<HTMLElement>('[data-sortable-item]');
      if (!item || !container.contains(item)) return;
      // 输入类 / 显式豁免：让它们保持原样（拖数字输入框是改数值，不是排序）
      if (target.closest('input, textarea, select, [contenteditable], [data-no-drag]')) return;
      container.dataset.sortablePending = String(itemsOf(container).indexOf(item));
    },
    onLongPress: (s) => {
      const container = s.el;
      const pending = container.dataset.sortablePending;
      delete container.dataset.sortablePending;
      if (pending == null) return;
      const index = Number(pending);
      if (!Number.isFinite(index) || index < 0) return;
      beginLift(container, index, s.startY);
    },
    onDrag: (s) => {
      const lift = liftRef.current;
      if (!lift) return;
      lift.lastPointerY = s.y;
      const dy = s.y - lift.startY;
      if (lift.clone) lift.clone.style.transform = `translateY(${dy}px) scale(1.03)`;

      const size = lift.rects[lift.fromIndex]?.height ?? 0;
      const pointerCenterY = s.y + size / 2;
      const to = targetIndexAt(lift, pointerCenterY);
      if (to !== lift.toIndex) {
        lift.toIndex = to;
        applyShifts(lift, to);
      }

      // 边缘自动滚动：按住不动也能把远处的行滚过来
      if (autoScroll && !lift.scrollRaf) {
        const step = () => {
          const live = liftRef.current;
          if (!live) return;
          const edge = 88;
          const height = window.innerHeight;
          const y = live.lastPointerY;
          let delta = 0;
          if (y < edge) delta = -Math.ceil((edge - y) / 6);
          else if (y > height - edge) delta = Math.ceil((y - (height - edge)) / 6);
          if (delta !== 0) {
            window.scrollBy(0, delta);
            // 视口滚了，行也跟着上移 → 快照整体平移，否则目标位判定会漂
            live.rects = live.rects.map((r) => new DOMRect(r.x, r.y - delta, r.width, r.height));
          }
          live.scrollRaf = requestAnimationFrame(step);
        };
        lift.scrollRaf = requestAnimationFrame(step);
      }
    },
    onUp: (_s, cancelled) => {
      const container = containerRef.current;
      if (container) delete container.dataset.sortablePending;
      if (!liftRef.current) return;
      if (cancelled) clearVisuals();
      else commit();
    },
  });

  /* ── 键盘通路（方案 §9.1）：Space 拾起 → ↑↓ 移动 → Space 落定 → Esc 取消 ── */
  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (disabled) return;
      const container = event.currentTarget;
      containerRef.current = container;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const item = target.closest<HTMLElement>('[data-sortable-item]');
      if (!item) return;
      const items = itemsOf(container);
      const index = items.indexOf(item);
      if (index < 0) return;

      const picked = keyboardRef.current;
      const isPickKey = event.key === ' ' || event.key === 'Enter';

      if (isPickKey) {
        event.preventDefault();
        if (!picked) {
          keyboardRef.current = { index };
          item.dataset.sortableSource = 'true';
          setDraggingIndex(index);
          haptic('medium');
          setAnnounce(
            `已拾起第 ${index + 1} 项，共 ${items.length} ${unitLabel}；上下方向键移动，空格落定`,
          );
          return;
        }
        const original = items[picked.index];
        if (original) delete original.dataset.sortableSource;
        keyboardRef.current = null;
        setDraggingIndex(-1);
        if (picked.index !== index) {
          onReorder(picked.index, index);
          setAnnounce(`已移到第 ${index + 1} 位，共 ${items.length} ${unitLabel}`);
        } else {
          setAnnounce(`已放回第 ${index + 1} 位`);
        }
        return;
      }

      if (!picked) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        const original = items[picked.index];
        if (original) delete original.dataset.sortableSource;
        keyboardRef.current = null;
        setDraggingIndex(-1);
        setAnnounce('已取消移动');
        return;
      }

      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        const dir = event.key === 'ArrowUp' ? -1 : 1;
        const nextIndex = Math.max(0, Math.min(items.length - 1, index + dir));
        if (nextIndex === index) return;
        const nextItem = items[nextIndex];
        if (!nextItem) return;
        const original = items[picked.index];
        if (original) delete original.dataset.sortableSource;
        nextItem.dataset.sortableSource = 'true';
        keyboardRef.current = { index: nextIndex };
        setDraggingIndex(nextIndex);
        // 焦点跟着走：读屏会念出新位置，视觉上也有焦点环
        nextItem.focus();
        setAnnounce(`第 ${nextIndex + 1} 位，共 ${items.length} ${unitLabel}`);
      }
    },
    [disabled, itemsOf, onReorder, unitLabel],
  );

  React.useEffect(() => () => clearVisuals(), [clearVisuals]);

  return {
    containerProps: { ...handlers, onKeyDown },
    draggingIndex,
    announce,
  };
}
