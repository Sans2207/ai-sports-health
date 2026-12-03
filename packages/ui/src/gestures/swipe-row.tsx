'use client';

/**
 * SwipeRow —— 滑动行操作（方案 E63 / 撤销窗 E68）
 *
 * ── 它解决的是什么 ────────────────────────────────────────────────
 *
 * 列表行上的次要动作（删除 / 标记 / 归档）不该各占一颗按钮 —— 一行只有
 * 一条主信息，塞三颗按钮出来的是工具栏不是列表。方案选的形态是：
 * **左滑露出 1–2 个动作，跟手 1:1，超过 35% 或速度 >0.5 吸附展开，带橡皮筋。**
 *
 * ── 三个实现选择（都是踩过坑才这么写的）────────────────────────────
 *
 * ① **跟手用 CSS 变量，不用 React state。**
 *    每帧 setState 会让整行（含 620 张卡片的网格）重渲染，实测滚动中掉到 30fps。
 *    这里只写 `--fx-swipe-x` 一个自定义属性，让合成器去动 transform。
 *    状态机（dragging / settling）也走 `data-*` 属性，同样不触发 React。
 *
 * ② **只在横向占优时接管（axis: 'x'）。**
 *    纵向占优立刻作废会话，把滚动还给浏览器。没有这条，手机上手一斜
 *    列表就滑不动了 —— 这是"加了手势反而不能用"的第一号来源。
 *
 * ③ **动作区是真 `<button>`，且在 DOM 里常驻。**
 *    方案 §9.1 是硬要求：任何只能靠手势完成的操作都是 bug。
 *    所以动作按钮永远渲染，只是关闭时 `tabIndex={-1}` + `aria-hidden`；
 *    行本身可聚焦，`←` 打开 / `→`、`Esc` 关闭。
 *    视觉上"被盖住"不等于无障碍树上不存在 —— 键盘用户 Tab 到这一行，
 *    按左箭头就能看见同样的动作。
 *
 * ── 橡皮筋 ──────────────────────────────────────────────────────
 *
 * 关闭态往右拖：允许 12px 的回弹位移（乘 0.28），松手归零。
 * 完全拽不动会让人以为界面卡了；能拖一点点再弹回去，才是"这一行是稳的"。
 */

import * as React from 'react';
import { cn } from '../lib/cn.ts';
import { haptic } from '../press.tsx';
import { GESTURE } from './constants.ts';
import { usePointerSession, type GestureSession } from './session.ts';

export type SwipeActionTone = 'default' | 'accent' | 'danger';

export interface SwipeAction {
  /** 稳定标识（React key 用） */
  key: string;
  /** 动作名（同时作为无障碍标签） */
  label: string;
  /** 图标（lucide 组件）；只给 label 也能用，只是会略挤 */
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean }>;
  tone?: SwipeActionTone;
  /** 点了以后干什么。返回 false / Promise<false> 表示"不关闭"，用于二次确认 */
  onAction: () => void | boolean | Promise<void | boolean>;
  /** 禁用（例如没权限） */
  disabled?: boolean;
}

export interface SwipeRowProps {
  actions: SwipeAction[];
  children: React.ReactNode;
  /** 单个动作的宽度（px）。默认 76 —— 刚好放得下「图标 + 两个汉字」 */
  actionWidthPx?: number;
  /** 关闭侧滑（例如多选模式下） */
  disabled?: boolean;
  className?: string;
  /** 内容层额外的类（一般用来放内边距 / 圆角） */
  contentClassName?: string;
  /**
   * 关闭态的"非手势通路"：给了就在行尾渲染一颗 44×44 的「更多」按钮，
   * 点它等价于左滑打开动作区。**列表页应当给**（方案 §9.1）。
   * 不给也不会报错，但请确认这一行的动作另有可点入口。
   */
  moreLabel?: string;
  /** 动作区打开/关闭时的回调（外部若要联动遮罩/埋点用） */
  onOpenChange?: (open: boolean) => void;
}

const TONE_CLASS: Record<SwipeActionTone, string> = {
  default: 'bg-card-2 text-ink',
  accent: 'bg-accent text-canvas',
  danger: 'bg-[color:var(--c-danger)] text-white',
};

/**
 * 单行组件。**受控于自己**：外部只需要给 actions + children。
 *
 * ⚠️ 不要给它套 `overflow-hidden` 的祖先之外的东西：动作区是靠
 * 内容层位移露出来的，祖先一旦 `overflow: visible` 就会露到行外。
 */
export function SwipeRow({
  actions,
  children,
  actionWidthPx = 76,
  disabled = false,
  className,
  contentClassName,
  moreLabel,
  onOpenChange,
}: SwipeRowProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = React.useState(false);
  const openRef = React.useRef(false);
  /** 拖动开始时是不是已经打开的（决定 dx 的基准） */
  const baseRef = React.useRef(0);
  /** 本次会话是否已经在拖（避免 up 时用错基准） */
  const draggingRef = React.useRef(false);

  const totalWidth = actionWidthPx * Math.max(1, actions.length);

  const applyX = React.useCallback((x: number) => {
    const el = contentRef.current;
    if (!el) return;
    el.style.setProperty('--fx-swipe-x', `${x.toFixed(2)}px`);
  }, []);

  const setPhase = React.useCallback((phase: 'idle' | 'dragging' | 'settling') => {
    const el = contentRef.current;
    if (!el) return;
    el.dataset.fxSwipe = phase;
  }, []);

  /** 落定到某个位置：先切 settling（让 transition 生效），下一帧再写目标值 */
  const settleTo = React.useCallback(
    (x: number, nextOpen: boolean) => {
      setPhase('settling');
      openRef.current = nextOpen;
      setOpen(nextOpen);
      const el = contentRef.current;
      // 双 rAF：第一帧让 data-fx-swipe=settling 的 transition 规则先上；
      // 同一帧同时改属性值的话，浏览器会把两次样式计算合成一次，过渡被跳过。
      requestAnimationFrame(() => {
        requestAnimationFrame(() => applyX(x));
      });
      // 落定触觉：只有真的改变了开/关状态才震，否则"点一下也震"很吵
      if (nextOpen !== undefined) haptic(GESTURE.hapticSnap);
      void el;
    },
    [applyX, setPhase],
  );

  const close = React.useCallback(() => {
    settleTo(0, false);
    onOpenChange?.(false);
  }, [onOpenChange, settleTo]);

  const openActions = React.useCallback(() => {
    settleTo(-totalWidth, true);
    onOpenChange?.(true);
  }, [onOpenChange, settleTo, totalWidth]);

  React.useEffect(() => {
    openRef.current = open;
  }, [open]);

  /* ── 打开状态下：点外面 / 按 Esc / 滚走 都要自动关闭 ───────────────
   * 没有这一步，一行开着就"粘"在那里，用户得再左滑一次才能复位。 */
  React.useEffect(() => {
    if (!open) return;
    const onDocPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && root.contains(event.target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    // 捕获阶段：行内按钮的 click 先于冒泡的关闭逻辑，避免"点动作反而先关掉"
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [close, open]);

  const { handlers } = usePointerSession({
    axis: 'x',
    enabled: !disabled,
    onDown: (s) => {
      baseRef.current = openRef.current ? -totalWidth : 0;
      draggingRef.current = false;
      setPhase('dragging');
      void s;
    },
    onActivate: () => {
      draggingRef.current = true;
      // 拖起时给一次极轻的触觉：告诉手指"这一行归你了"
      haptic(GESTURE.hapticSnap);
    },
    onDrag: (s: GestureSession) => {
      const raw = baseRef.current + s.dx;
      let next: number;
      if (raw < -totalWidth) {
        // 超过最大露出：橡皮筋（能拽一点点，拽不动更多）
        next = -totalWidth + (raw + totalWidth) * GESTURE.rubberBand;
      } else if (raw > 0) {
        // 关闭态往右拖：给 12px 的回弹余地
        next = Math.min(raw * 0.28, 12);
      } else {
        next = raw;
      }
      applyX(next);
    },
    onUp: (s, cancelled) => {
      setPhase('settling');
      draggingRef.current = false;
      if (cancelled) {
        applyX(openRef.current ? -totalWidth : 0);
        return;
      }
      const total = baseRef.current + s.dx;
      const wantOpen = (() => {
        // 速度优先：轻甩就该按轻甩的方向落定
        if (s.vx <= -GESTURE.swipeSnapVelocity) return true;
        if (s.vx >= GESTURE.swipeSnapVelocity) return false;
        return Math.abs(total) > totalWidth * GESTURE.swipeSnapRatio;
      })();
      if (wantOpen === openRef.current) {
        applyX(wantOpen ? -totalWidth : 0);
        return;
      }
      settleTo(wantOpen ? -totalWidth : 0, wantOpen);
      onOpenChange?.(wantOpen);
    },
  });

  /** 动作按钮点击：执行 → 关回去（除非动作自己说别关） */
  const runAction = React.useCallback(
    async (action: SwipeAction) => {
      if (action.disabled) return;
      const result = await action.onAction();
      if (result === false) return;
      close();
    },
    [close],
  );

  /** 键盘：← 打开 / → 关闭 / Esc 关闭。行本身可聚焦，等价于手势（§9.1） */
  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (event.key === 'ArrowLeft' && !openRef.current) {
        event.preventDefault();
        openActions();
      } else if (event.key === 'ArrowRight' && openRef.current) {
        event.preventDefault();
        close();
      }
    },
    [close, disabled, openActions],
  );

  return (
    <div
      ref={rootRef}
      className={cn('relative overflow-hidden rounded-lg', className)}
      data-fx-swipe-row=""
      data-open={open ? 'true' : 'false'}
    >
      {/* ── 动作区（永远在 DOM 里；关闭时不可聚焦、不进无障碍树）──────── */}
      <div
        aria-hidden={!open}
        className="absolute inset-y-0 right-0 flex items-stretch"
        style={{ width: totalWidth }}
      >
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <button
              key={action.key}
              type="button"
              tabIndex={open ? 0 : -1}
              disabled={action.disabled}
              onClick={() => void runAction(action)}
              aria-label={action.label}
              className={cn(
                'flex flex-1 flex-col items-center justify-center gap-0.5',
                'text-75 font-medium transition-colors duration-fast',
                'disabled:opacity-40',
                TONE_CLASS[action.tone ?? 'default'],
              )}
              style={{ width: actionWidthPx }}
            >
              {Icon ? <Icon className="h-4.5 w-4.5" strokeWidth={1.75} aria-hidden /> : null}
              <span className="whitespace-nowrap">{action.label}</span>
            </button>
          );
        })}
      </div>

      {/*
        内容层：手势与键盘都在这一层。
        `touch-action: pan-y` 是关键 —— 它告诉浏览器"横向归我，纵向归你"，
        于是我们不需要在任何时候 preventDefault 就能拿到横向 move（见 gestures.css）。
      */}
      <div
        ref={contentRef}
        {...handlers}
        onKeyDown={onKeyDown}
        tabIndex={moreLabel || actions.length > 0 ? 0 : undefined}
        role={moreLabel ? 'group' : undefined}
        className={cn(
          'fx-swipe-content relative bg-card',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ring-focus)]',
          contentClassName,
        )}
        style={{ ['--fx-swipe-max' as string]: `${totalWidth}px` }}
      >
        {children}

        {/* 非手势通路（§9.1）：一颗 44×44 的「更多」，点它 = 左滑 */}
        {moreLabel ? (
          <button
            type="button"
            aria-label={moreLabel}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (openRef.current) close();
              else openActions();
            }}
            className="absolute right-0 top-1/2 z-[1] flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-ink-3"
          >
            <span aria-hidden className="text-lg leading-none">
              ⋯
            </span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
