'use client';

/**
 * 指针会话（pointer session）—— **整个手势层的唯一底座**
 *
 * 所有手势（长按 / 横滑 / 拖拽排序 / 下拉刷新 / 边缘返回 / 弹层下拉）
 * 都是同一个过程的不同"解读"：
 *
 *   按下 → 一段位移 → 抬起
 *
 * 不同的只有三件事：**什么时候判定为用户想干这件事**（激活）、
 * **判定之后怎么表达**（写 CSS 变量 / 调回调）、**结束的时候怎么落定**（吸附 / 回弹 / 提交）。
 *
 * 所以这里只做第一步：把原始 pointer 事件整理成一个「会话对象」
 * （起点、当前位移、速度、时长、方向锁、长按是否达成），
 * 由各手势 hook 在自己的 `onActivate` / `onDrag` / `onUp` 里解读。
 *
 * ── 为什么不用现成库（而自己写这一层）─────────────────────────────
 *
 * 仓库里已经有 `packages/three` 的指针处理；再引一个 DOM 手势库就会成为
 * **第二套手势语义**（`docs/GSAP技能包-学习与落地手册.md` 已经因为这个理由
 * 否决过 GSAP Observer）。而且我们要的判据非常具体（260ms/8px/0.35/0.5/64px），
 * 通用库的默认值和这套设计稿对不上，改起来比自己写更绕。
 *
 * ── 三条硬纪律（违反任一条都会把"只有点击"变成"点击都点不动"）──────
 *
 * ① **pending 阶段不接管任何东西**：不 preventDefault、不写 transform、
 *    不 capture 之后的默认行为。点击、滚动、长按浏览器菜单都照旧。
 *    只有判定为手势（active）之后才动手。
 *
 * ② **方向锁必须真的锁**：横向手势一旦发现纵向位移占优，立刻判定"用户想滚页面"，
 *    整个会话作废（并且此后不再接管，直到抬指）。这是横滑行操作与
 *    页面滚动能共存的唯一办法。
 *
 * ③ **文档里的"不拦截原生 selection"要兑现**：只有当调用方显式要求
 *    长按（`longPressMs`）时，我们才在 active 之后压掉上下文菜单；
 *    普通文本区域（AI 回答、邀请码）不挂这套，用户该能选字就能选字。
 *
 * ── 速度怎么算 ────────────────────────────────────────────────────
 *
 * 用最近 5 个采样点里、时间跨度 ≥ 40ms 的那一段算 px/ms。
 * 只取最后两个点的差值会被浏览器 8ms 的合帧放大成离谱的瞬时速度
 * （实测同一甩手能算出 0.2 和 2.8 两个值），吸附判定就会随机跳。
 */

import * as React from 'react';
import { GESTURE, type GestureAxis } from './constants.ts';

/** 一次会话的完整快照（回调里拿到的就是这个） */
export interface GestureSession {
  /** 按下点（client 坐标） */
  startX: number;
  startY: number;
  /** 当前点（client 坐标） */
  x: number;
  y: number;
  /** 相对按下点的位移（client 坐标口径，px） */
  dx: number;
  dy: number;
  /** 速度 px/ms，两个轴都算（绝对值可能为负，按方向理解） */
  vx: number;
  vy: number;
  /** 按下到现在的毫秒数 */
  elapsed: number;
  /** 触发会话的元素（= currentTarget） */
  el: HTMLElement;
  /** 指针类型：'touch' / 'mouse' / 'pen' */
  pointerType: string;
  /**
   * 按下时的真实目标（`event.target`）。
   *
   * 为什么需要它：页面级横滑（左右滑切同级页）必须知道"这一按落在谁身上"，
   * 才能避开输入框、避开本来就横向可滚的条、避开已经声明自己要横滑的行
   * （`[data-fx-swipe-row]`）。没有这个字段时，唯一能拿到的是 currentTarget，
   * 而它永远是那个外层容器 —— 于是只能靠"给每个可疑元素打标记"来回避，
   * 那种做法一定会漏。
   */
  target: EventTarget | null;
  /** 是不是已经越过 slop / 长按达成（也就是"这事真的成立"） */
  active: boolean;
  /** 长按是否已经触发过（同一次按下只触发一次） */
  longPressed: boolean;
}

export interface PointerSessionOptions {
  /* ── 判定 ─────────────────────────────────────────────────────── */
  /** 方向锁。默认 'any'。'x' 表示纵向占优即作废，'y' 反之。 */
  axis?: GestureAxis;
  /** 越过多少位移算"滑动"。默认 `GESTURE.swipeSlopPx` */
  slopPx?: number;
  /** >0 时启用长按判定（毫秒）。默认 0 = 不启用 */
  longPressMs?: number;
  /** 长按期间允许的漂移。默认 `GESTURE.longPressSlopPx` */
  longPressSlopPx?: number;
  /**
   * 是否启用。传 false 时所有处理器直接放行（用于 loading / 禁用态）。
   * 允许传函数，便于在渲染期之外读最新状态。
   */
  enabled?: boolean | (() => boolean);
  /**
   * 什么时候 `setPointerCapture`。
   *
   * 默认 `'activate'` —— **这是踩过坑之后改的默认值，别随手改回 `'down'`**。
   *
   * 按下即 capture 会把之后所有 pointer 事件重定向到捕获元素，
   * 于是 `pointerup` 的目标也变成捕获元素，浏览器据此把 `click`
   * 派发给**共同祖先** —— 结果就是"包了一层下拉刷新以后，卡片点不开了"。
   * 这类回归极难定位（控制台没有任何报错，只是点了没反应）。
   *
   * 改成 `'activate'`：pending 阶段完全不碰指针，点击/滚动/长按浏览器菜单
   * 全部照旧；只有判定为手势（越过 slop 或长按达成）之后才 capture，
   * 此时我们本来就要接管后续 move，capture 只是保证手指移出元素也能收到。
   */
  capture?: 'activate' | 'down' | false;

  /* ── 回调 ─────────────────────────────────────────────────────── */
  /** 手指/指针按下（此时还不知道要干什么） */
  onDown?: (s: GestureSession) => void;
  /**
   * 每次移动都会调用（含 pending 阶段）。
   * ⚠️ pending 阶段**不要**在这里改视觉 —— 那会让每一次点击都先动一下。
   */
  onMove?: (s: GestureSession) => void;
  /** 刚刚越过 slop / 长按达成的那一次（每个会话只触发一次） */
  onActivate?: (s: GestureSession) => void;
  /** 长按达成（`longPressMs > 0` 才可能触发） */
  onLongPress?: (s: GestureSession) => void;
  /** 长按进行中的进度 0..1（每帧一次，用来画进度环） */
  onLongPressProgress?: (progress: number, s: GestureSession) => void;
  /** 已激活之后每次移动（1:1 跟手的活都写这里） */
  onDrag?: (s: GestureSession) => void;
  /**
   * 抬起。`cancelled` 为 true 表示这次会话被丢弃
   * （被系统收走 / 双指 / 方向锁判负 / 组件卸载）。
   */
  onUp?: (s: GestureSession, cancelled: boolean) => void;
}

/** 会话内部状态（外部只需要 handlers，特殊情况才读 ref） */
export interface PointerSessionHandle {
  /** 当前是不是 active（避免用 state 引起重渲染） */
  isActive: () => boolean;
  /** 强制取消当前会话（例如外部打开了一个弹层） */
  cancel: () => void;
}

interface Sample {
  x: number;
  y: number;
  t: number;
}

/** 速度窗口：至少取这么久的一段的平均速度（见文件头「速度怎么算」） */
const VELOCITY_WINDOW_MS = 40;
/** 采样点上限：5 个足够，多了纯浪费 */
const MAX_SAMPLES = 5;

function makeSession(
  el: HTMLElement,
  startX: number,
  startY: number,
  pointerType: string,
  target: EventTarget | null,
): GestureSession {
  return {
    startX,
    startY,
    x: startX,
    y: startY,
    dx: 0,
    dy: 0,
    vx: 0,
    vy: 0,
    elapsed: 0,
    el,
    pointerType,
    target,
    active: false,
    longPressed: false,
  };
}

/** 从采样环里算速度（px/ms）。样本不够就回 0，不要编一个数出来。 */
function velocityOf(samples: Sample[]): { vx: number; vy: number } {
  if (samples.length < 2) return { vx: 0, vy: 0 };
  const last = samples[samples.length - 1];
  if (!last) return { vx: 0, vy: 0 };
  // 从最后一个点往前找，取第一个时间跨度 ≥ 窗口的点
  let first: Sample | undefined;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const candidate = samples[i];
    if (!candidate) continue;
    first = candidate;
    if (last.t - candidate.t >= VELOCITY_WINDOW_MS) break;
  }
  if (!first) return { vx: 0, vy: 0 };
  const dt = last.t - first.t;
  if (dt <= 0) return { vx: 0, vy: 0 };
  return { vx: (last.x - first.x) / dt, vy: (last.y - first.y) / dt };
}

/**
 * 把 pointer 事件整理成「会话」。返回可以展开到元素上的 handlers。
 *
 * 用法（这就是全部用法，没有第二个入口）：
 *
 * ```tsx
 * const session = usePointerSession({
 *   axis: 'x',
 *   onActivate: (s) => { ... },
 *   onDrag: (s) => { ... },
 *   onUp: (s, cancelled) => { ... },
 * });
 * return <div {...session.handlers} />;
 * ```
 */
export function usePointerSession(options: PointerSessionOptions): {
  handlers: {
    onPointerDown: React.PointerEventHandler<HTMLElement>;
    onPointerMove: React.PointerEventHandler<HTMLElement>;
    onPointerUp: React.PointerEventHandler<HTMLElement>;
    onPointerCancel: React.PointerEventHandler<HTMLElement>;
    onPointerLeave: React.PointerEventHandler<HTMLElement>;
    onContextMenu: React.MouseEventHandler<HTMLElement>;
    onLostPointerCapture: React.PointerEventHandler<HTMLElement>;
  };
  handle: PointerSessionHandle;
} {
  /**
   * options 放 ref：handlers 必须**引用稳定**（否则每次父组件重渲染都会换一套
   * handler，正在进行的指针会话会被 React 的合成事件系统切断）。
   * 同时这样也顺手解决了 stale closure。
   */
  const optionsRef = React.useRef(options);
  optionsRef.current = options;

  const stateRef = React.useRef<{
    session: GestureSession | null;
    pointerId: number | null;
    samples: Sample[];
    raf: number;
    timer: ReturnType<typeof setTimeout> | null;
    /** 方向锁是否已经判负（判负后本次按下彻底不再接管） */
    aborted: boolean;
    /**
     * touch 兜底监听（见 `onPointerDown` 里那段注释）。
     * 只在该次会话是**触摸**发起时存在；`finish()` 负责摘掉。
     */
    touchGuard: (() => void) | null;
  }>({
    session: null,
    pointerId: null,
    samples: [],
    raf: 0,
    timer: null,
    aborted: false,
    touchGuard: null,
  });

  const isEnabled = React.useCallback((): boolean => {
    const enabled = optionsRef.current.enabled;
    return typeof enabled === 'function' ? enabled() : enabled !== false;
  }, []);

  const clearTimer = React.useCallback(() => {
    const st = stateRef.current;
    if (st.timer != null) {
      clearTimeout(st.timer);
      st.timer = null;
    }
    if (st.raf) {
      cancelAnimationFrame(st.raf);
      st.raf = 0;
    }
  }, []);

  const finish = React.useCallback(
    (cancelled: boolean) => {
      const st = stateRef.current;
      const session = st.session;
      if (!session) return;
      clearTimer();
      // 摘掉 touch 兜底监听（见 onPointerDown 里的解释）
      if (st.touchGuard) {
        window.removeEventListener('touchend', st.touchGuard);
        window.removeEventListener('touchcancel', st.touchGuard);
        st.touchGuard = null;
      }
      st.session = null;
      st.pointerId = null;
      st.samples = [];
      st.aborted = false;
      // 长按进度条收尾：进度归零，避免"环停在 70% 不回位"
      optionsRef.current.onLongPressProgress?.(0, { ...session });
      optionsRef.current.onUp?.(session, cancelled);
    },
    [clearTimer],
  );

  /** 长按计时 + 进度帧循环 */
  const armLongPress = React.useCallback((session: GestureSession) => {
    const st = stateRef.current;
    const longPressMs = optionsRef.current.longPressMs ?? 0;
    if (longPressMs <= 0) return;

    const startedAt = performance.now();
    st.timer = setTimeout(() => {
      st.timer = null;
      const live = st.session;
      if (!live || live.active) return;
      live.longPressed = true;
      // 长按达成 = 激活：此后允许接管（例如进入拖拽）
      live.active = true;
      optionsRef.current.onActivate?.(live);
      optionsRef.current.onLongPress?.(live);
    }, longPressMs);

    const tick = () => {
      const live = st.session;
      if (!live || live.active || live.longPressed) {
        st.raf = 0;
        return;
      }
      const p = Math.min(1, (performance.now() - startedAt) / longPressMs);
      optionsRef.current.onLongPressProgress?.(p, live);
      st.raf = requestAnimationFrame(tick);
    };
    st.raf = requestAnimationFrame(tick);
  }, []);

  const onPointerDown = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const st = stateRef.current;
      // 双指 = 不是我们管的事（缩放由 pinch 那套负责），直接不接管
      if (e.isPrimary === false) return;
      // 已经有会话在跑：第二个指针一律忽略（多指按住同一行会互相打架）
      if (st.session) return;
      if (!isEnabled()) return;
      // 只处理主键（右键/中键不参与手势）
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      // 上一场如果没走 finish（极端情况），先把它的兜底监听摘干净，避免叠加
      if (st.touchGuard) {
        window.removeEventListener('touchend', st.touchGuard);
        window.removeEventListener('touchcancel', st.touchGuard);
        st.touchGuard = null;
      }

      const el = e.currentTarget as HTMLElement;
      const session = makeSession(el, e.clientX, e.clientY, e.pointerType, e.target);
      st.session = session;
      st.pointerId = e.pointerId;
      st.samples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
      st.aborted = false;

      if (optionsRef.current.capture === 'down') {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // 某些环境（旧 WebView）不支持 capture；没有它也能跑，只是移出元素后收不到 move
        }
      }

      /*
       * 兜底：**只收 touch 的收尾事件**，防"指针流被系统吞掉"。
       *
       * 真机实测（vivo / Android WebView，2026-11-03）：在文字上长按，
       * Android 的原生长按手势（文本选择 / 上下文菜单）会接管这一次触摸，
       * 页面**收不到 `pointerup`，也收不到 `pointercancel`** ——
       * 于是会话永远不结束：长按抬起状态卡住不回落，松手也不触发"进详情 / 弹面板"。
       * 桌面 Chrome 不会这样（没有原生文本长按），所以 CDP 探针查不出来。
       *
       * 这里只在**触摸**时挂 touchend / touchcancel，且延时一个宏任务再判定：
       * `pointerup` 正常情况下紧跟 `touchend`（甚至更早），延时是为了让正常路径先收尾，
       * 这样兜底只会在"真的没有指针收尾"时生效，不会抢在 onUp 之前把它当成取消。
       */
      if (e.pointerType !== 'mouse') {
        const guard = () => {
          window.setTimeout(() => {
            if (stateRef.current.session === session) finish(true);
          }, 0);
        };
        st.touchGuard = guard;
        window.addEventListener('touchend', guard, { passive: true });
        window.addEventListener('touchcancel', guard, { passive: true });
      }

      optionsRef.current.onDown?.(session);
      armLongPress(session);
    },
    [armLongPress, finish, isEnabled],
  );

  const onPointerMove = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const st = stateRef.current;
      const session = st.session;
      if (!session || st.pointerId !== e.pointerId || st.aborted) return;

      const now = performance.now();
      session.x = e.clientX;
      session.y = e.clientY;
      session.dx = e.clientX - session.startX;
      session.dy = e.clientY - session.startY;
      session.elapsed = now - (st.samples[0]?.t ?? now);
      st.samples.push({ x: e.clientX, y: e.clientY, t: now });
      if (st.samples.length > MAX_SAMPLES) st.samples.shift();
      const v = velocityOf(st.samples);
      session.vx = v.vx;
      session.vy = v.vy;

      const opts = optionsRef.current;
      const slop = opts.slopPx ?? GESTURE.swipeSlopPx;
      const absDx = Math.abs(session.dx);
      const absDy = Math.abs(session.dy);

      if (!session.active) {
        // 长按期间：漂移超过容差 → 用户其实想滚页面，整场作废
        if (opts.longPressMs && opts.longPressMs > 0) {
          if (
            absDx > (opts.longPressSlopPx ?? GESTURE.longPressSlopPx) ||
            absDy > (opts.longPressSlopPx ?? GESTURE.longPressSlopPx)
          ) {
            clearTimer();
            // 没长按成就移动了：这不是长按，但可能仍然是滑动 ——
            // 所以不走 "aborted"，继续下面的 slop 判定。
          }
        }

        const passed = absDx > slop || absDy > slop;
        if (passed) {
          const axis = opts.axis ?? 'any';
          // 方向锁：横向手势遇到纵向占优 → 放行给浏览器滚动，本场作废
          if (axis === 'x' && absDy > absDx) {
            st.aborted = true;
            clearTimer();
            finish(true);
            return;
          }
          if (axis === 'y' && absDx > absDy) {
            st.aborted = true;
            clearTimer();
            finish(true);
            return;
          }
          session.active = true;
          // 激活即没收长按计时（已经进入滑动，不可能再是长按）
          clearTimer();
          /*
           * 激活时才 capture（默认口径）。理由见 `capture` 选项的注释：
           * 按下就 capture 会让后续 click 落到共同祖先上，表现为"点不动了"。
           */
          if (optionsRef.current.capture !== 'down' && optionsRef.current.capture !== false) {
            try {
              session.el.setPointerCapture(e.pointerId);
            } catch {
              // 不支持就算了，主要影响"手指移出元素后还能不能收到 move"
            }
          }
          optionsRef.current.onActivate?.(session);
        }
      }

      opts.onMove?.(session);
      if (session.active) opts.onDrag?.(session);
    },
    [clearTimer, finish],
  );

  const onPointerUp = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const st = stateRef.current;
      if (!st.session || st.pointerId !== e.pointerId) return;
      // 抬起时补最后一次坐标：某些浏览器 pointerup 之前不再发 move，
      // 缺了这一步会让"快速轻甩"的最终位移差 1–2px，吸附判定就飘
      const session = st.session;
      session.x = e.clientX;
      session.y = e.clientY;
      session.dx = e.clientX - session.startX;
      session.dy = e.clientY - session.startY;
      finish(false);
    },
    [finish],
  );

  const onPointerCancel = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const st = stateRef.current;
      if (!st.session || st.pointerId !== e.pointerId) return;
      finish(true);
    },
    [finish],
  );

  /**
   * ⚠️ 这里**刻意什么都不做** —— 这条是踩坑之后定的，别"顺手"改成 finish(true)。
   *
   * 踩的坑：SwipeRow（或任何在激活时才 `setPointerCapture` 的手势）一激活就死。
   * 实测轨迹（`_tools/gesture-debug.mjs`）：
   *   `pointerdown → pointermove(dx=-10) → onActivate → onDrag(一次) → 会话 cancelled`
   * 而事件流里**没有任何 `pointercancel`**。
   *
   * 原因：触摸指针在按下时浏览器已经给了**隐式捕获**（捕获在真正的 touch target 上）。
   * 我们在激活时又对祖先层调用 `setPointerCapture`，于是浏览器先在旧目标上派发
   * `lostpointercapture`（"捕获被交出去了"）。React 会把这个不冒泡的事件也沿
   * 组件树派发，结果**我们自己**的 `onLostPointerCapture` 收到了"捕获丢失"，
   * 把手势当场掐掉 —— 然而捕获其实刚刚被我们拿到，一个像素都没丢。
   *
   * 真正的"系统收走指针"只有一种可靠信号：`pointercancel`（已在上面处理）。
   * 捕获丢失不等于触摸结束，所以这里保持空实现。
   */
  const onLostPointerCapture = React.useCallback<React.PointerEventHandler<HTMLElement>>(() => {
    // 见上面的注释：这不是取消信号。
  }, []);

  /**
   * 鼠标移出元素：只有**还没激活**时才当作放弃。
   *
   * 触屏上 pointerleave 是抬指之后才来的，此时会话已经被 onPointerUp 收掉了，
   * 进来也是空跑；真正需要这条的是桌面鼠标 —— 拖着拖着划出卡片，就该结束。
   */
  const onPointerLeave = React.useCallback<React.PointerEventHandler<HTMLElement>>(
    (e) => {
      const st = stateRef.current;
      const session = st.session;
      if (!session || session.active) return;
      if (session.pointerType !== 'mouse') return;
      if (st.pointerId !== e.pointerId) return;
      finish(true);
    },
    [finish],
  );

  /**
   * 长按语境下压掉原生上下文菜单。
   *
   * 只在 `longPressMs > 0` 时生效：这就是方案 §9.1 那句
   * 「用原生 selection 时不拦截」的落点 —— AI 回答、邀请码这类可复制文本
   * 不该挂这套 hook，挂了就会长按选不了字。
   */
  const onContextMenu = React.useCallback<React.MouseEventHandler<HTMLElement>>((e) => {
    const opts = optionsRef.current;
    if (!opts.longPressMs) return;
    e.preventDefault();
  }, []);

  const cancel = React.useCallback(() => {
    const st = stateRef.current;
    if (st.session) {
      st.aborted = true;
      finish(true);
    }
  }, [finish]);

  // 组件卸载时把计时器/帧循环收干净，否则 unmount 后仍会回调已死组件
  React.useEffect(() => () => clearTimer(), [clearTimer]);

  return {
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onPointerLeave,
      onContextMenu,
      onLostPointerCapture,
    },
    handle: {
      isActive: () => stateRef.current.session?.active ?? false,
      cancel,
    },
  };
}
