'use client';

/**
 * AnimatedNumber —— 数字滚动（GSAP 版，替代原 CountUp 的手写 rAF）
 *
 * ── 为什么替换 ─────────────────────────────────────────────────────
 * 原来的 `CountUp`（`features/dashboard/activity-rings.tsx` 里那个）有两个真实问题：
 *   ① **每帧 setState** → 每帧一次 React 重渲染。60fps × 1.1s ≈ 66 次渲染，
 *      这段时间里 React 还要处理首页的其它更新。GSAP 直接写 `textContent`，
 *      完全绕开 React 调和 —— 这不是"代码好看"，是实打实的帧预算。
 *   ② **`from` 写死为 0** → 数字变化时（例如记了一餐后热量结余 1589 → 1200）
 *      会从 0 重新滚一遍。读者看到的是"归零再涨"，不是"从旧值滑到新值"。
 *
 * ── 一个必须处理的时序陷阱（本组件最容易写错的地方）─────────────────
 * gsap 是**异步加载**的（省首屏 27 KB gzip）。如果无脑"挂载即从 0 滚"，
 * 会出现这段坏观感：
 *     挂载 → 显示 1589 → （200ms 后 gsap 到了）→ 突然变 0 → 滚回 1589
 * 中间那次"跳回 0"是明确的视觉故障。
 *
 * 解法（`INTRO_BUDGET_MS`）：只在"gsap 到得足够快"时才播开场滚动；
 * 到得慢就**直接显示终值**，只保留后续的"值变化"过渡。
 * 也就是说：慢网的读者看不到开场动画，但绝不会看到归零闪一下。
 *
 * ── 无障碍 ────────────────────────────────────────────────────────
 * 滚动中的数字对读屏是噪声（而且每次 textContent 变化都可能被播报）。
 *   - 视觉节点 `aria-hidden`
 *   - 旁边一个 `sr-only` 静态终值，读屏只读它
 */

import * as React from 'react';
import { useAnim } from '@/lib/motion/use-anim';

export interface AnimatedNumberProps {
  /** 目标值 */
  value: number;
  /** 小数位（默认 0） */
  precision?: number;
  /** 后缀（如 "%"），不参与滚动 */
  suffix?: string;
  /** 前缀（如 "¥"），不参与滚动 */
  prefix?: string;
  /** 动画时长（秒，默认 0.9） */
  duration?: number;
  /** 千分位分隔（默认 false；热量这类 3~4 位整数不需要） */
  group?: boolean;
  className?: string;
  /** 读屏用的完整描述（缺省自动拼） */
  label?: string;
}

/**
 * 开场动画的说明（保留这段注释是因为它记录了一次**已修复的视觉故障**）：
 *
 * 最初实现是"开场从 0 滚到终值"。但 SSR 已经把终值渲染进 HTML（1589），
 * gsap 到货后再把文本改成 0 往上滚 → 读者看到 `1589 → 0 → 1589` 的回落。
 * 真浏览器采样抓到了这个中间值（`["1589","30","234",…]`），确认是可见闪动。
 *
 * 现在开场只做"轻微上浮 + 淡入"（动 transform/opacity，不动文本），
 * 数字滚动只用于**值变化**（从旧值到新值，没有回落）。
 */

/** 格式化（滚动过程与终帧共用，保证终帧与静态值一字不差） */
function format(n: number, precision: number, group: boolean): string {
  const safe = Number.isFinite(n) ? n : 0;
  const fixed = Math.abs(safe).toFixed(precision);
  if (!group) return (safe < 0 ? '-' : '') + fixed;
  const [intPart = '', decPart] = fixed.split('.');
  const withSep = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (safe < 0 ? '-' : '') + withSep + (decPart ? `.${decPart}` : '');
}

export function AnimatedNumber({
  value,
  precision = 0,
  suffix = '',
  prefix = '',
  duration = 0.9,
  group = false,
  className,
  label,
}: AnimatedNumberProps) {
  const scopeRef = React.useRef<HTMLSpanElement>(null);
  const numRef = React.useRef<HTMLSpanElement>(null);
  /** 上一次的终值：值变化时从这里起步（而不是从 0） */
  const prevRef = React.useRef<number>(value);
  /**
   * gsap 的闸门：**只有数值真的变过之后**才允许它上岗。
   *
   * 为什么（2026-10-31 实测）：首页水合期有一个 765ms 长任务，
   * 二分定位到本组件开场的 `gsap.from()` —— 它必须读 computed style 才能算反向起点，
   * 而"水合提交阶段做强制样式重算"会把整页首次样式计算（4 个 SVG 位移滤镜
   * + 52 处 backdrop-filter）硬拽进脚本里同步付掉。改成 CSS keyframes 后长任务归零。
   * 详见 `lib/motion/use-anim.tsx` 的 `UseAnimOptions.enabled`。
   */
  const [rolling, setRolling] = React.useState(false);

  const finalText = format(value, precision, group);

  /**
   * ⚠️ 渲染用的文本**只在首帧取值，之后永不随 props 变**。
   *
   * 这是一个必须这么做、否则一定有视觉故障的地方：
   *   React 在 props 变化时会立刻把 `<span>` 的文本改成新终值（1200），
   *   而 GSAP 的 tween 是在 effect 里之后才跑的 —— 它从**旧值** 1589 开始滚。
   *   于是读者看到：1589 → **闪一下 1200** → 跳回 1574 → 1562 → … → 1200。
   *   实测采样确认过这个序列（`1589 → 1200 → 1574 → 1562 → …`）。
   *
   * 做法：把首帧文本钉在 ref 里。React 之后每次渲染算出的仍是同一个字符串，
   * 文本节点不会被改动（React 对比前后 vnode 相同就跳过），
   * 于是 GSAP 写进去的中间值不会被 React 覆盖。
   *
   * 降级时（reduced-motion / saveData / 低端机）必须由下面那个 effect
   * 把文本显式写成终值 —— 否则文本会永远停在首帧的旧数字。
   */
  const initialTextRef = React.useRef(finalText);
  /** 挂载时的值：用来判断"是第一次变化还是只是父组件重渲染" */
  const initialValueRef = React.useRef(value);

  const status = useAnim(
    (gsap, { prefs }) => {
      const node = numRef.current;
      if (!node) return;

      const from = prevRef.current;
      prevRef.current = value;

      // 值没变（父组件重渲染但数据一样）→ 不播
      if (from === value) {
        node.textContent = finalText;
        return;
      }

      // 触屏：长距离数字滚动在移动端读作"卡"，压短
      const dur = prefs.coarsePointer ? Math.min(duration, 0.55) : duration;

      /**
       * 起始值取**当前屏幕上正在显示的数字**，而不是上一轮的终值。
       *
       * 为什么要这样：如果上一轮 tween 还没跑完（例如快速连点两次），
       * 屏幕上是 1350，而 prevRef 已经是 1200 —— 从 1200 起跳会让数字
       * **往回跳一下**再走。读当前 DOM 文本就是从视觉连续处接上。
       *
       * 解析失败（文本里有前缀/后缀/千分位以外的字符）时退回 from。
       */
      const onScreen = Number(node.textContent?.replace(/[^\d.-]/g, '') ?? '');
      const start = Number.isFinite(onScreen) ? onScreen : from;

      const counter = { v: start };
      gsap.to(counter, {
        v: value,
        duration: dur,
        ease: 'power2.out',
        // 同一元素上的旧 tween 会被 GSAP 自动接管；这里显式覆盖属性以策安全
        overwrite: 'auto',
        onUpdate: () => {
          node.textContent = format(counter.v, precision, group);
        },
        onComplete: () => {
          // 终帧写精确值：避免浮点尾差出现 "1199" 而不是 "1200"
          node.textContent = finalText;
        },
      });
    },
    { scope: scopeRef, deps: [value, precision, group, duration], enabled: rolling },
  );

  /* 第一次数值变化 → 放开 gsap 闸门。挂载那一次不算（开场交给 CSS）。 */
  React.useEffect(() => {
    if (value !== initialValueRef.current) setRolling(true);
  }, [value]);

  /**
   * 文本同步：**只要动画没在接管，文本就必须等于当前终值。**
   *
   * 三条分支，每条都有它存在的理由：
   *  ① `ran`    → tween 正在写 textContent，交给它，别抢；
   *  ② `skipped`→ 降级档（reduced-motion / saveData / 低端机），写终值；
   *  ③ `idle`   → 分两种：
   *       · `rolling === false`（还是挂载态）：文本本来就是首帧终值，不用动；
   *       · `rolling === true`（刚发生数值变化，gsap 还在路上）：**先别动**，
   *         否则 tween 到货时读到的"屏幕上的数"已经是新值，滚动就没了。
   *         但不能无限等 —— 1.2s 还没来就兜底写终值（宁可少一次滚动，
   *         绝不能让数字停在旧值上）。
   */
  React.useEffect(() => {
    const node = numRef.current;
    if (!node) return;
    if (status === 'ran') return;
    if (status === 'skipped') {
      node.textContent = finalText;
      return;
    }
    if (!rolling) return;
    const id = window.setTimeout(() => {
      if (numRef.current) numRef.current.textContent = finalText;
    }, 1200);
    return () => window.clearTimeout(id);
  }, [status, finalText, rolling]);

  return (
    <span ref={scopeRef} className={className}>
      {prefix ? <span aria-hidden>{prefix}</span> : null}
      {/*
        视觉层：开场用 **CSS keyframes**（`fx-num-in`），不动文本、不读样式；
        之后的数值变化才由 GSAP 接管 textContent。

        ⚠️ 这里渲染的是**首帧文本**（initialTextRef），不是实时的 finalText ——
        如果让 React 跟着 props 改文本，会出现"先闪新值、再倒回旧值滚动"的故障
        （实测采样抓到过 `1589 → 1200 → 1574 → …`）。上面的文本同步 effect
        负责在动画缺席的情况下把文本补成终值。
      */}
      <span ref={numRef} className="fx-num-in" aria-hidden>
        {initialTextRef.current}
      </span>
      {suffix ? <span aria-hidden>{suffix}</span> : null}
      {/*
        读屏层：始终是**当前**终值（实时跟 props）。
        读屏不需要动画过程，只需要正确结果 —— 所以这一层让它跟着 React 走。
      */}
      <span className="sr-only">{label ?? `${prefix}${finalText}${suffix}`}</span>
    </span>
  );
}
