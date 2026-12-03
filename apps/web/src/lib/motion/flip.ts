'use client';

/**
 * Flip 辅助（跨分组 / 列表重排的"物理解释"动画）
 *
 * ── 为什么需要 ─────────────────────────────────────────────────────
 * 本项目的点菜板（`/dishes`）按状态分组。把一单从「待接单」改成「已接单」时，
 * 那张卡片会**瞬间从 A 组消失、在 B 组瞬间出现** —— 读者只会看到"页面闪了一下"，
 * 不知道它去哪了。这类「元素换了位置」的过渡，CSS 做不到（CSS 不知道"之前在哪"），
 * 只有 FLIP 能做：First（量旧位置）→ Last（改 DOM）→ Invert（算差值）→ Play（播回去）。
 * 这正是 `gsap-plugins` 里 Flip 的定位：*"animating between two layout states"*。
 *
 * ── 为什么要包一层而不是直接 import ────────────────────────────────
 * Flip 是 **+8.6 KB gzip** 的增量（实测）。它只在这一个页面用得上，
 * 所以照样走动态 import（与 `lib/motion/gsap.ts` 同一策略），首屏零代价。
 *
 * ── 降级 ──────────────────────────────────────────────────────────
 * 降级档（reduced-motion / saveData / 低端机）→ `getFlipState()` 返回 null
 * 且**不下载 Flip chunk**，`playFlip(null)` 是空操作：
 * 卡片直接落位 —— 信息一点不少，只是没有移动过程。
 */

import { getGsap, readMotionPrefs } from './gsap';

type FlipModule = typeof import('gsap/Flip');
type FlipInstance = FlipModule['Flip'];
/** Flip.getState() 的返回值；对调用方是不透明对象，只用来回传给 playFlip */
export type FlipSnapshot = ReturnType<FlipInstance['getState']>;

let flipCached: FlipInstance | null = null;
let flipPending: Promise<FlipInstance> | null = null;

/** 一个可复用的选择器：只给"卡片级"元素量位置（别把内层元素也算进来） */
export const FLIP_TARGET = '[data-flip-id]';

async function getFlip(): Promise<FlipInstance> {
  if (flipCached) return flipCached;
  if (flipPending) return flipPending;

  flipPending = Promise.all([getGsap(), import('gsap/Flip')]).then(([g, mod]) => {
    const Flip = mod.Flip;
    g.registerPlugin(Flip);
    flipCached = Flip;
    return Flip;
  });

  return flipPending;
}

/**
 * 在**改 DOM 之前**调用：把当前每个 `[data-flip-id]` 的位置量下来。
 *
 * 返回 null 的情形：降级档、DOM 还没挂载。
 * 调用方拿到 null 就正常改 DOM，不做动画 —— 这是正常路径，不是错误。
 */
export async function getFlipState(): Promise<FlipSnapshot | null> {
  if (typeof document === 'undefined') return null;
  if (!readMotionPrefs().enabled) return null;
  const targets = document.querySelectorAll(FLIP_TARGET);
  // 少于 2 个元素没有"相对移动"，不值得为它下 8.6 KB 的 chunk
  if (targets.length < 2) return null;

  const Flip = await getFlip();
  return Flip.getState(FLIP_TARGET);
}

/**
 * 在**改完 DOM 之后**调用：从旧位置动画到新位置。
 *
 * `state` 为 null（降级 / 没量到）→ 空操作。
 */
export function playFlip(
  state: FlipSnapshot | null,
  vars: { duration?: number; ease?: string } = {},
): void {
  if (!state || !flipCached) return;

  // ⚠️ Flip.from 需要同一帧内跟着 DOM 变更调用；这里通过 refresh() 后的
  //    下一次微任务触发仍然有效（Flip 内部会比对当前 DOM 与快照）。
  flipCached.from(state, {
    duration: vars.duration ?? 0.42,
    ease: vars.ease ?? 'power2.inOut',
    // absolute: true → 动画期间元素脱离文档流，避免"移动中把邻居挤走"
    absolute: true,
    // 只做位置/尺寸，不做交叉淡入 —— 跨组移动时淡入淡出会让人看不清
    onComplete: () => {
      /* 无需清理：Flip 自己会移除临时内联样式 */
    },
  });
}
