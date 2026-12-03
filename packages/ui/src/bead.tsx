'use client';

/**
 * Bead —— 一颗会移动的选中指示物
 *
 * 来源：底栏 `.lg-drop`（components/bottom-nav.tsx）的物理规律提取。
 * 详见 docs/视觉特效方案-v3.md §4B.1「四件基本件」/ E51 / E53 / E59。
 *
 * 为什么它看起来"高级"（三个不可省的细节）：
 *   ① **位置变化是连续的**：用 CSS `translate` 属性（不是 transform），
 *      与 `scale` 互不干扰，因此按压缩放不会打乱定位。
 *   ② **身后有黏性拖尾**：一枚模糊 7px、慢 80ms 的副本。
 *      一块刚体会瞬间到位，液体不会 —— 这是"液体"而非"滑块"的全部秘密。
 *   ③ **首次挂载不播动画**：否则会看到它"从 0 号位飞过来"。
 *
 * ⚠️ 不要加挤压/抖动：用户 2026-10-30 明确否决过（globals.css 有原文），
 *    `.lg-drop-squash` 已删除。形状不参与弹性表演（方案 E52 已随之撤回）。
 *
 * ── 两种轨道几何（`fit`），这是唯一需要区分的地方 ──────────────────────
 *   · 等宽轨道（默认，`flex-1` 均分）：珠宽 = 轨道宽 / 槽数，位移 = `i * 100%`
 *     （100% 是珠自己的宽度 = 一个槽位），**纯 CSS 百分比，零布局读取**。
 *   · 不等宽轨道（`fit`，标签宽度随文案变化，如 `7 天 / 30 天 / 365 天`）：
 *     百分比公式会让珠比槽位窄/宽，必须**实测**槽位像素位置，用 px 落位。
 *     这条通路同时承担「中文标签字体加载后宽度会变」——见下方 fonts.ready。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

/**
 * `useLayoutEffect` 在 SSR 阶段会告警（"does nothing on the server"），
 * 而珠的实测**必须发生在首次绘制之前**，否则会先画在错位置再跳一下。
 * 所以客户端用 layout effect、服务端降级成 effect。
 */
const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export interface BeadTrackProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 当前选中下标（0 起） */
  index: number;
  /** 槽位总数 */
  count: number;
  /** 珠的水平内缩，默认 4px；底栏是 6px */
  insetX?: number;
  /** 珠的垂直内缩 */
  insetY?: number;
  /** 关掉拖尾（用于密集的分段控件，避免糊成一片） */
  noEcho?: boolean;
  /**
   * 槽位宽度不等时**必须**打开：轨道实测每个槽位的像素位置，珠按像素落位。
   * 打开后珠在首次实测完成前不可见（否则会先在百分比的错位置闪一下）。
   * 等宽槽位不要打开 —— 那条通路不需要任何 JavaScript。
   */
  fit?: boolean;
  children?: React.ReactNode;
}

interface BeadBox {
  x: number;
  w: number;
}

/**
 * 用法：把槽位元素（带 `data-bead-slot`）作为 children 平铺进来，
 * 轨道自己负责渲染珠与拖尾。珠是绝对定位的，children 自然排在它上面。
 */
export const BeadTrack = React.forwardRef<HTMLDivElement, BeadTrackProps>(function BeadTrack(
  {
    index,
    count,
    insetX = 4,
    insetY = 4,
    noEcho = false,
    fit = false,
    className,
    children,
    style,
    ...rest
  },
  ref,
) {
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  React.useImperativeHandle(ref, () => trackRef.current as HTMLDivElement);

  /** 首次挂载期间禁用过渡：避免"从 0 号位飞过来" */
  const [instant, setInstant] = React.useState(true);
  /** `fit` 轨道实测结果；`null` = 还没量到 */
  const [box, setBox] = React.useState<BeadBox | null>(null);

  /**
   * 读一次当前槽位的像素盒子。
   *
   * 用 `getBoundingClientRect` 而不是 `offsetLeft`：后者相对 `offsetParent`，
   * 一旦调用方把槽位写成非定位元素就会错。rect 相减永远对，再乘一个
   * `offsetWidth / rect.width` 的比例把"祖先上有 scale"的情形换算回布局像素。
   */
  const readBox = React.useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const slot = el.querySelectorAll<HTMLElement>('[data-bead-slot]')[index];
    if (!slot) return;
    const trackRect = el.getBoundingClientRect();
    const slotRect = slot.getBoundingClientRect();
    if (slotRect.width <= 0) return;
    const ratio = trackRect.width > 0 ? el.offsetWidth / trackRect.width : 1;
    const next: BeadBox = {
      x: (slotRect.left - trackRect.left) * ratio,
      w: slotRect.width * ratio,
    };
    // 亚像素抖动不算变化，避免 ResizeObserver 自激
    setBox((prev) =>
      prev && Math.abs(prev.x - next.x) < 0.5 && Math.abs(prev.w - next.w) < 0.5 ? prev : next,
    );
  }, [index]);

  /**
   * 首次落位必须在绘制之前完成（`useLayoutEffect`），并把过渡再禁一帧，
   * 让实测结果先上屏、之后才允许滑动。
   */
  useIsomorphicLayoutEffect(() => {
    if (!fit) return;
    readBox();
  }, [fit, readBox, count]);

  React.useEffect(() => {
    if (!fit) {
      setInstant(false);
      return;
    }
    const raf = requestAnimationFrame(() => setInstant(false));
    return () => cancelAnimationFrame(raf);
  }, [fit]);

  /* 槽位宽度变化（窗口缩放 / 侧栏收起 / 分段数变化）→ 重量一次 */
  React.useEffect(() => {
    if (!fit) return;
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => readBox());
    ro.observe(el);
    el.querySelectorAll<HTMLElement>('[data-bead-slot]').forEach((slot) => ro.observe(slot));
    return () => ro.disconnect();
  }, [fit, readBox, count]);

  /* 中文标签在 webfont 载入后宽度会变，珠必须重新落位 —— 这一条不是装饰 */
  React.useEffect(() => {
    if (!fit) return;
    if (typeof document === 'undefined' || !document.fonts) return;
    const fonts = document.fonts;
    let alive = true;
    const run = () => {
      if (alive) readBox();
    };
    fonts.ready.then(run).catch(() => {
      /* 字体 API 不可用时静默：位置已经由 ResizeObserver 兜住 */
    });
    fonts.addEventListener?.('loadingdone', run);
    return () => {
      alive = false;
      fonts.removeEventListener?.('loadingdone', run);
    };
  }, [fit, readBox]);

  const vars: Record<string, string | number> = {
    '--bead-i': index,
    '--bead-count': Math.max(count, 1),
    '--bead-inset-x': `${insetX}px`,
    '--bead-inset-y': `${insetY}px`,
  };
  if (fit && box) {
    // 珠 = 槽位盒子向两侧各内缩 insetX，所以位移要补回这个内缩
    vars['--bead-w'] = `${Math.max(box.w - insetX * 2, 0)}px`;
    vars['--bead-tx'] = `${box.x}px`;
  }

  return (
    <div
      ref={trackRef}
      className={cn('fx-bead-track', className)}
      data-bead-instant={instant ? '' : undefined}
      data-bead-fit={fit ? '' : undefined}
      data-bead-measured={fit && box ? '' : undefined}
      // 实测值也写进 DOM：验收脚本据此断言"珠真的落在槽位上"，不靠肉眼
      data-bead-index={index}
      style={{ ...(vars as React.CSSProperties), ...style }}
      {...rest}
    >
      {!noEcho && <span className="fx-bead-echo" aria-hidden="true" />}
      <span className="fx-bead" aria-hidden="true" />
      {children}
    </div>
  );
});

/** 槽位视觉全部在 `apps/web/src/styles/controls.css` 的 `.fx-bead-slot*` 里 */
export const BEAD_SLOT_CLASS = 'fx-bead-slot';

export interface BeadSlotProps extends Omit<React.ComponentPropsWithoutRef<'button'>, 'disabled' | 'role'> {
  active?: boolean;
  /**
   * 语义分支（三者互斥，别叠加）：
   * - `role="tab"`   → `aria-selected`（tablist：视图切换）
   * - `role="radio"` → `aria-checked`（radiogroup：一组互斥选项，如主题三态）
   * - 省略           → `aria-pressed`（group：一组开关，如分段筛选）
   * ⚠️ 同时给两套，读屏会念出互相矛盾的状态。
   */
  role?: 'tab' | 'radio';
  /**
   * 禁用：**不用原生 `disabled`**。方案 §4B.4 / §9.7 要求"保留可聚焦以说明原因"，
   * 所以只给 `aria-disabled` + α.55 + 非颜色线索，点击在这里被拦掉。
   */
  disabled?: boolean;
}

/** 槽位：珠在下面滑动，槽位只负责文字与命中区（44px 高） */
export const BeadSlot = React.forwardRef<HTMLButtonElement, BeadSlotProps>(function BeadSlot(
  { active = false, disabled = false, role, className, children, onClick, type = 'button', ...rest },
  ref,
) {
  const isTab = role === 'tab';
  const isRadio = role === 'radio';
  return (
    <button
      ref={ref}
      type={type}
      data-bead-slot=""
      data-active={active ? '' : undefined}
      role={role}
      {...(isTab ? { 'aria-selected': active } : isRadio ? { 'aria-checked': active } : { 'aria-pressed': active })}
      aria-disabled={disabled || undefined}
      className={cn(BEAD_SLOT_CLASS, className)}
      onClick={(event) => {
        if (disabled) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        onClick?.(event);
      }}
      {...rest}
    >
      {/*
        E53：选中文字用 **opacity 交叉**，不用 color 过渡（暗色下 color 过渡会发脏）。
        两层同文案叠在同一个 grid 格子里：
          · `__off` 是**可读层**（留在无障碍树里，字重 500 / ink-2）
          · `__on` 是 `aria-hidden` 的视觉层（字重 600 / ink），只负责交叉淡入
        两层同格 → 宽度取两者较大者，切换时**不重排**。
        ⚠️ 类名契约：`apps/web/src/styles/controls.css` 的 `.fx-bead-label*`。
           链接型槽位（features/controls/bead-segmented.tsx）复用同一套类名。
      */}
      <span className="fx-bead-label" data-active={active ? '' : undefined}>
        <span className="fx-bead-label__off">{children}</span>
        <span className="fx-bead-label__on" aria-hidden="true">
          {children}
        </span>
      </span>
    </button>
  );
});