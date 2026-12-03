'use client';

/**
 * 长按家族：长按预览（E21/E69）、长按菜单（E78）、长按连发（E57 在另一个文件）
 *
 * ── 方案里"长按"到底指几件事 ─────────────────────────────────────
 *
 * 三件完全不同的事，共用一个 260ms 阈值：
 *   ① **长按抬起**（V10 Lift）：按住 260ms → `scale 1.02` + 阴影升一档 + veil 0.12。
 *      手指还按着，页面已经告诉你"我抓住它了"。
 *   ② **松手进详情**（E21）：抬起后松手 = 打开。这样"长按预览 + 松手进入"
 *      是用一个连续动作完成的，比"长按 → 弹菜单 → 点详情"少一步。
 *   ③ **长按菜单**（E78）：给了 `menu` 就改成弹动作面板。
 *
 * ── 无障碍（§9.1）必须同时成立 ──────────────────────────────────
 *
 * 长按菜单**绝不能是唯一入口**。所以这里同时实现：
 *   · 键盘：`Shift+F10` / 菜单键 → 打开同一个面板
 *   · 面板本身是 `role="dialog"` + `aria-modal`，打开时焦点进第一项，Esc 关闭后焦点归位
 *   · 每个长按可做的动作，页面里都另有 44×44 的可聚焦按钮（这是调用方的责任，
 *     文档里反复写；`SwipeRow` 的 `moreLabel` 就是它的实现）
 *
 * ── 为什么 veil 只到 0.12 ───────────────────────────────────────
 *
 * 方案定的是 0.12，不是常见的 0.4+。0.12 是"注意力的轻微收拢"，
 * 0.4 是"模态"。长按预览必须让用户**还能看见周围**（他要判断"这张卡是哪一张"），
 * 压暗太多就变成弹窗了，那是另一种交互。
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn.ts';
import { haptic } from '../press.tsx';
import { GESTURE } from './constants.ts';
import { usePointerSession } from './session.ts';
import { useSheetDrag } from './use-sheet-drag.ts';

export interface ActionSheetItem {
  key: string;
  label: string;
  /** 次要说明（例如"会同时加入采购清单"） */
  hint?: string;
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean }>;
  tone?: 'default' | 'danger';
  onSelect: () => void | Promise<void>;
  disabled?: boolean;
}

export interface LongPressableProps {
  children: React.ReactNode;
  /** 给了就长按弹动作面板（E78）；不给则只有抬起预览 */
  menu?: ActionSheetItem[];
  /** 面板标题 */
  menuTitle?: string;
  /** 长按达成（可以用来自定义预览） */
  onLongPress?: () => void;
  /** 长按之后松手（E21「松手进详情」）。只在**没有 menu** 时有意义 */
  onLongPressRelease?: () => void;
  /** 关掉 */
  disabled?: boolean;
  className?: string;
  /** 抬起时给子元素加的类（默认抬起 wrapper 本身） */
  innerClassName?: string;
}

export function LongPressable({
  children,
  menu,
  menuTitle = '操作',
  onLongPress,
  onLongPressRelease,
  disabled = false,
  className,
  innerClassName,
}: LongPressableProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const raisedRef = React.useRef(false);
  const longPressedAtRef = React.useRef(0);

  const setState = React.useCallback((state: 'idle' | 'holding' | 'raised') => {
    const el = rootRef.current;
    if (!el) return;
    if (state === 'idle') delete el.dataset.lp;
    else el.dataset.lp = state;
  }, []);

  const { handlers } = usePointerSession({
    axis: 'any',
    longPressMs: GESTURE.longPressMs,
    slopPx: GESTURE.longPressSlopPx,
    enabled: () => !disabled,
    onLongPressProgress: (progress) => {
      const el = rootRef.current;
      if (!el) return;
      el.style.setProperty('--fx-lp', progress.toFixed(3));
      if (progress > 0.05) setState('holding');
    },
    onLongPress: () => {
      raisedRef.current = true;
      // 记下时刻：松手后浏览器可能补一次 click，必须吞掉（见 onClickCapture）
      longPressedAtRef.current = performance.now();
      setState('raised');
      haptic(GESTURE.hapticLongPress);
      onLongPress?.();
      /*
       * ⚠️ 动作面板**不在这里弹**，而是等松手（见 onUp）。
       *
       * 原因（实测，`_tools/gesture-debug.mjs --hold=450` 的值班记录）：
       * 手指还按着的时候把全屏遮罩插上去，松手那一下浏览器会补发
       * `mousedown → mouseup → click`，而此刻最上层已经是遮罩 ——
       * 这段"幽灵点击"结结实实打在遮罩的 onClick 上，面板刚出现就关了。
       * 表现：长按有抬起效果、松手后面板一闪（甚至完全看不到），
       * 用户只会得出"长按没用"的结论。
       *
       * 把"弹面板"挪到 `pointerup` 之后再插遮罩，屏幕上根本不存在
       * "手指按着 + 遮罩已就位"这个瞬间，幽灵点击无处可落。
       * 手感上就是 iOS 的"按住抬起 → 松手出菜单"，与方案 E78 一致。
       */
    },
    onUp: (_s, cancelled) => {
      const raised = raisedRef.current;
      raisedRef.current = false;
      setState('idle');
      const el = rootRef.current;
      if (el) el.style.removeProperty('--fx-lp');
      if (cancelled || !raised) return;
      // 有菜单 → 松手弹面板；没有菜单 → 松手直接"进入"（E21 松手进详情）
      if (menu && menu.length > 0) setSheetOpen(true);
      else onLongPressRelease?.();
    },
  });

  /**
   * 吞掉"长按之后那一次 click"。
   *
   * 为什么必须有：浏览器在长按松手后**有时会补发 click**（实测
   * `_tools/gesture-debug.mjs --hold` 的 trace 里能直接看到 `click@328,402`）。
   * 对一行包着 `<Link>` 的记录来说，这一下 click 会把用户带到详情页 ——
   * 而用户的本意是"长按看看能干什么"。更糟的是动作面板刚弹出就被导航掉了，
   * 表现为"长按什么都没用"。
   *
   * 用**捕获阶段**拦截并停止冒泡：否则锚点的默认导航在冒泡之后照样发生。
   * 时间窗 900ms 足够覆盖"松手 → 合成 click"的延迟，又短到不会误吞下一次点击。
   */
  const onClickCapture = React.useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (performance.now() - longPressedAtRef.current < 900) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  /** 键盘等价通路（§9.1）：Shift+F10 / 菜单键 */
  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (disabled) return;
      if (!menu || menu.length === 0) return;
      const isMenuKey = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
      if (!isMenuKey) return;
      event.preventDefault();
      setState('raised');
      haptic('light');
      setSheetOpen(true);
    },
    [disabled, menu, setState],
  );

  return (
    <>
      <div
        ref={rootRef}
        {...handlers}
        onClickCapture={onClickCapture}
        onKeyDown={onKeyDown}
        className={cn('fx-longpress relative', className)}
        data-lp-disabled={disabled ? 'true' : undefined}
      >
        <div className={cn('fx-longpress-inner', innerClassName)}>{children}</div>
        {/*
          抬起时的 veil：**跟着这一张卡**的位置而不是整屏，
          用 fixed + inset-0 会盖住底栏；这里用绝对定位只压在卡片周围一圈。
          方案要的是"层级压暗"，不是"全屏模态"。
        */}
        <span aria-hidden className="fx-lp-veil pointer-events-none absolute inset-0" />
      </div>

      <ActionSheet
        open={sheetOpen}
        title={menuTitle}
        items={menu ?? []}
        onClose={() => {
          setSheetOpen(false);
          setState('idle');
          // 关闭后焦点归位到触发它的那张卡（§9.1）
          rootRef.current?.querySelector<HTMLElement>('[tabindex], a, button')?.focus();
        }}
      />
    </>
  );
}

/* ── 动作面板 ───────────────────────────────────────────────────── */

export interface ActionSheetProps {
  open: boolean;
  title?: string;
  items: ActionSheetItem[];
  onClose: () => void;
}

export function ActionSheet({ open, title, items, onClose }: ActionSheetProps) {
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = React.useState(false);
  const titleId = React.useId();
  /** 面板出现在屏幕上的时刻：用来吃掉"撑开它的那一根手指"松手时补发的 click */
  const openedAtRef = React.useRef(0);

  const { handlers: dragHandlers } = useSheetDrag({ onDismiss: onClose, enabled: open });

  React.useEffect(() => {
    if (!open) return;
    openedAtRef.current = performance.now();
    // 焦点进第一项：键盘用户打开后立刻能用方向键/Enter
    const first = panelRef.current?.querySelector<HTMLElement>('[data-sheet-item]');
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    // 面板打开时锁住背景滚动（否则手指在面板上滑会带动后面列表）
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, open]);

  if (!open) return null;

  /*
   * 遮罩的点击要"挡住幽灵点击"。
   *
   * 场景：手指按住 → 260ms 长按达成 → 面板弹出 → **手指还按着** → 松手。
   * 浏览器在这一下松手时会补发兼容鼠标事件，而此刻屏幕最上层已经是这块
   * 全屏遮罩 —— 于是 `click` 打到遮罩上，`onClose` 立刻执行。
   * 表现就是"长按弹出面板，一松手就没了"，看起来像完全没反应。
   *
   * 所以刚出现的 350ms 内忽略遮罩点击。真人不可能在 350ms 内决定关闭。
   */
  const onVeilClick = () => {
    if (performance.now() - openedAtRef.current < 350) return;
    onClose();
  };

  /*
   * ⚠️ 必须 portal 到 body，不能就地渲染。
   *
   * 长按面板最常见的宿主是「滑动行」里的内容层 —— 而那层为了跟手位移
   * 一直带着 `transform`（`.fx-swipe-content` 的 `translate3d`）。
   * 有 `transform` 的祖先会成为 `position: fixed` 的**包含块**，
   * 于是 `fixed inset-0` 不再铺满视口，而是缩进那一行（97px 高）里，
   * 再被行上的 `overflow: hidden` 裁掉 —— 面板等于不存在。
   *
   * 这个 bug 在 DOM 里查得到元素、`role="dialog"` 也在，所以只能靠截图发现；
   * 挂到 body 之后与祖先的 transform 彻底无关。
   */
  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)]">
      {/*
        遮罩用**普通 div**，不用 `<button>`。
        两个理由：
          · 按钮会在 mousedown 时抢焦点 —— 长按松手那一下正好点在遮罩上，
            焦点会从面板第一项跑到遮罩，读屏用户就"站在了面板外面"；
          · 模态面板的关闭通路已经有 Esc 和面板里的「取消」按钮（§9.1 要求的
            非手势等价物），遮罩不需要再当一次可聚焦控件。
        所以它 `aria-hidden` + 不参与 Tab 序。点击关闭只是鼠标/触摸的顺路便利。
      */}
      <div
        aria-hidden="true"
        onClick={onVeilClick}
        /*
         * 压掉 mousedown 的默认行为：控件默认会在按下时把焦点抢到自己身上，
         * 而这块遮罩不可聚焦 —— 焦点会被甩到 body，读屏用户就"离开"了面板。
         * 面板打开时焦点已经在第一项上，这一下 preventDefault 保住它。
         */
        onMouseDown={(event) => event.preventDefault()}
        className="fx-sheet-veil absolute inset-0"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-sheet-drag="idle"
        className="fx-sheet-panel absolute inset-x-0 bottom-0 mx-auto w-full max-w-[520px] rounded-t-xl border-t border-line-soft bg-card pb-[calc(8px+env(safe-area-inset-bottom,0px))]"
      >
        {/* 抓手：告诉用户可以往下拽（E66 的视觉暗示，没有它没人会试） */}
        <div {...dragHandlers} className="flex touch-none justify-center py-2">
          <span aria-hidden className="h-1 w-9 rounded-pill bg-line" />
        </div>

        <p id={titleId} className="px-5 pb-1 text-100 font-medium text-ink-3">
          {title}
        </p>

        <ul className="px-2 pb-2">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <button
                  type="button"
                  data-sheet-item
                  disabled={item.disabled || busy}
                  onClick={async () => {
                    if (item.disabled || busy) return;
                    setBusy(true);
                    try {
                      await item.onSelect();
                    } finally {
                      setBusy(false);
                      onClose();
                    }
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md px-3 py-3 text-left',
                    'min-h-[var(--tap-min)] text-200 font-medium transition-colors duration-fast',
                    'disabled:opacity-45',
                    item.tone === 'danger' ? 'text-[color:var(--c-danger)]' : 'text-ink',
                    'hover:bg-card-2 focus-visible:bg-card-2',
                  )}
                >
                  {Icon ? (
                    <Icon className="h-5 w-5 shrink-0" strokeWidth={1.6} aria-hidden />
                  ) : null}
                  <span className="flex-1">
                    {item.label}
                    {item.hint ? (
                      <span className="mt-0.5 block text-75 font-normal text-ink-3">
                        {item.hint}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <div className="px-2 pb-1">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[var(--tap-min)] w-full rounded-md px-3 py-3 text-200 font-medium text-ink-2 hover:bg-card-2"
          >
            取消
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
