'use client';

/**
 * 弹层下拉关闭（方案 E66）
 *
 * ── 它修的是"手机上关不掉"这个经典毛病 ─────────────────────────────
 *
 * 底部弹层（记一餐、筛选、选择器）在手机上必须能**往下拽关掉**：
 * 这是全球用户被 iOS 训练出来的肌肉记忆。没有它，用户会一直往下拽面板、
 * 面板纹丝不动，然后得出"这页面卡住了"的结论。
 *
 * ── 参数照方案：跟手 1:1，速度 >0.5 或位移 >35% 关闭，否则回弹 ──────
 *
 * 另外补一条方案没写但必须有的：**内层列表滚到一半时不能关**。
 * 只在 `scrollTop === 0` 时接管，否则"滚动列表"会变成"关掉面板"。
 *
 * ── 只做纵向 ────────────────────────────────────────────────────
 *
 * 横向留给弹层内部的横滑内容（日期条、卡组），不抢。
 */

import * as React from 'react';
import { GESTURE } from './constants.ts';
import { haptic } from '../press.tsx';
import { usePointerSession } from './session.ts';

export interface SheetDragOptions {
  /** 判定关闭后调用（调用方负责卸载弹层） */
  onDismiss: () => void;
  enabled?: boolean;
  /** 关掉手势的拖拽（例如表单正在提交） */
  disabled?: boolean;
}

/** 内层滚动容器是否已经在顶部（不在顶部就不接管，见文件头） */
function innerAtTop(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  let node: Element | null = target;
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

export function useSheetDrag({ onDismiss, enabled = true, disabled = false }: SheetDragOptions): {
  handlers: {
    onPointerDown: React.PointerEventHandler<HTMLElement>;
    onPointerMove: React.PointerEventHandler<HTMLElement>;
    onPointerUp: React.PointerEventHandler<HTMLElement>;
    onPointerCancel: React.PointerEventHandler<HTMLElement>;
    onPointerLeave: React.PointerEventHandler<HTMLElement>;
    onContextMenu: React.MouseEventHandler<HTMLElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLElement>;
  };
  /** 当前下拉了多少 px（**不触发重渲染**：拖动中每帧 setState 会拖垮面板） */
  getOffset: () => number;
} {
  const sheetRef = React.useRef<HTMLElement | null>(null);
  const blockedRef = React.useRef(false);
  const offsetRef = React.useRef(0);

  /**
   * 位移只写 CSS 变量，不走 state。
   * 弹层里通常有输入框/列表，每帧重渲染会让输入法候选框闪烁 ——
   * 这是"手势很跟手、但一打字就抖"的真实来源。
   */
  const write = React.useCallback((y: number) => {
    offsetRef.current = y;
    const el = sheetRef.current;
    if (el) el.style.setProperty('--fx-sheet-y', `${y.toFixed(2)}px`);
  }, []);

  const settle = React.useCallback(
    (target: number) => {
      const el = sheetRef.current;
      if (el) el.dataset.sheetDrag = 'settling';
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          write(target);
          if (target === 0 && el) {
            window.setTimeout(() => {
              if (sheetRef.current) sheetRef.current.dataset.sheetDrag = 'idle';
            }, 320);
          }
        });
      });
    },
    [write],
  );

  const { handlers } = usePointerSession({
    axis: 'y',
    slopPx: 6,
    enabled: () => enabled && !disabled,
    onDown: (s) => {
      sheetRef.current = s.el;
      blockedRef.current = !innerAtTop(s.target);
      // 抓手上没有任何可交互内容，一按下就该进入"拖"的语义
      if (!blockedRef.current) s.el.dataset.sheetDrag = 'dragging';
    },
    onDrag: (s) => {
      if (blockedRef.current) return;
      // 往上推：不跟手（弹层已经到底了，再往上就是把内容推出去）
      write(Math.max(0, s.dy));
    },
    onUp: (s, cancelled) => {
      const el = sheetRef.current;
      const wasBlocked = blockedRef.current;
      blockedRef.current = false;
      if (el) el.dataset.sheetDrag = 'settling';
      if (wasBlocked) return;
      if (cancelled) {
        settle(0);
        return;
      }
      const height = el?.getBoundingClientRect().height ?? 0;
      const ratio = height > 0 ? s.dy / height : 0;
      if (s.vy > GESTURE.sheetDismissVelocity || ratio > GESTURE.sheetDismissRatio) {
        haptic('light');
        // 先滑出去再卸载，否则面板会"啪"地消失
        write(Math.max(s.dy, height));
        window.setTimeout(onDismiss, 180);
      } else {
        settle(0);
      }
    },
  });

  return { handlers, getOffset: () => offsetRef.current };
}
