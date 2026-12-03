'use client';

/**
 * Press —— "被按到了"这件事的实感
 *
 * 详见 docs/视觉特效方案-v3.md §4B.1「四件基本件」/ E54 / E83 / E84。
 *
 * 三件事合起来才叫"实感"：
 *   ① 缩放 0.97（T1 120ms）—— 按下即响应，不等松手
 *   ② 一圈光环从按压点扩散（α.06，两段式：30ms 出现、T2 淡出）
 *   ③ 可选触觉：轻 10ms / 中 20ms / 重 35ms
 *
 * 触觉政策（方案 §4B.3）：
 *   · 只在 Capacitor 壳内可能有真触觉（需 @capacitor/haptics，当前未装 → 不装也能跑）
 *   · Web 端安卓用 navigator.vibrate 兜底；iOS Safari 静默跳过
 *   · **无则不震，不报错**：触觉是加分项，不是反馈本身
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export type HapticStrength = 'light' | 'medium' | 'heavy';

const HAPTIC_MS: Record<HapticStrength, number> = {
  light: 10,
  medium: 20,
  heavy: 35,
};

/** 触觉：所有失败路径都必须安静地返回，不允许抛错、不允许阻断点击 */
export function haptic(strength: HapticStrength = 'light'): void {
  if (typeof navigator === 'undefined') return;
  try {
    // 尊重用户的降低动效偏好：这类用户通常也不想被震
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const vibrate = (navigator as unknown as { vibrate?: (ms: number | number[]) => boolean }).vibrate;
    if (typeof vibrate === 'function') vibrate.call(navigator, HAPTIC_MS[strength]);
  } catch {
    // 静默：触觉不可用时绝不能影响操作
  }
}

export interface UsePressOptions {
  /** 按下时的触觉强度；不传则不震 */
  hapticOnPress?: HapticStrength;
  /** 禁用（如 loading 中）——仍保留按压视觉，但不触发回调 */
  disabled?: boolean;
}

export interface PressHandlers {
  onPointerDown: React.PointerEventHandler<HTMLElement>;
  onPointerUp: React.PointerEventHandler<HTMLElement>;
  onPointerCancel: React.PointerEventHandler<HTMLElement>;
  onPointerLeave: React.PointerEventHandler<HTMLElement>;
}

/** 给任意元素加"按压实感"：把手返回的 props 展开到元素上即可 */
export function usePress({ hapticOnPress, disabled }: UsePressOptions = {}): PressHandlers & {
  className: string;
} {
  const onPointerDown = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      if (disabled) return;
      const el = e.currentTarget;
      el.dataset.pressed = '';
      /**
       * 记下按压点：光环以这里为圆心扩散（E40 / E83）。
       * 用 `--fx-press-x/y` 局部变量而不是内联 background —— 光环本体在
       * `styles/controls.css` 的 `.fx-pressable::after`，这里只提供坐标。
       * 键盘 Space 触发时没有 pointer 坐标，光环落回中心（CSS 的 50% 兜底）。
       */
      try {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && (e.clientX !== 0 || e.clientY !== 0)) {
          el.style.setProperty('--fx-press-x', `${Math.round(e.clientX - rect.left)}px`);
          el.style.setProperty('--fx-press-y', `${Math.round(e.clientY - rect.top)}px`);
        }
      } catch {
        // 拿不到布局也不影响按压本身
      }
      if (hapticOnPress) haptic(hapticOnPress);
    },
    [disabled, hapticOnPress],
  );

  const release = React.useCallback<React.PointerEventHandler<HTMLElement>>((e) => {
    delete e.currentTarget.dataset.pressed;
  }, []);

  return {
    className: 'fx-pressable',
    onPointerDown,
    onPointerUp: release,
    onPointerCancel: release,
    onPointerLeave: release,
  };
}

export interface PressProps extends React.ComponentPropsWithoutRef<'button'> {
  /** 按下触觉；只在移动端真的会震 */
  hapticOnPress?: HapticStrength;
  /** 危险操作（重触觉 + 危险色描边） */
  danger?: boolean;
}

/** 最小可用按钮：把"按压实感"做对，样式交给调用方 */
export const Press = React.forwardRef<HTMLButtonElement, PressProps>(function Press(
  { hapticOnPress, danger = false, className, disabled, type = 'button', children, ...rest },
  ref,
) {
  const press = usePress({ hapticOnPress, disabled });
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled}
      // disabled 用 aria 表达原因，而不仅仅是 disabled 属性：
      // 方案 §9.7 明确要求"保留可聚焦以说明原因"，这里交给调用方决定 tabIndex
      aria-disabled={disabled || undefined}
      className={cn(
        'relative inline-flex items-center justify-center gap-2',
        'min-h-[var(--tap-min)] rounded-[var(--r-md)] px-4',
        'text-[length:var(--fs-200)] font-medium',
        'text-[color:var(--c-ink)] transition-transform duration-[var(--d-fast)] ease-[var(--ease-out)]',
        'disabled:opacity-[0.55] disabled:pointer-events-none',
        danger && 'text-[color:var(--c-danger)]',
        press.className,
        className,
      )}
      onPointerDown={press.onPointerDown}
      onPointerUp={press.onPointerUp}
      onPointerCancel={press.onPointerCancel}
      onPointerLeave={press.onPointerLeave}
      {...rest}
    >
      {children}
    </button>
  );
});