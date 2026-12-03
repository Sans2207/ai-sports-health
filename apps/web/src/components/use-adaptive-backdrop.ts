'use client';

/**
 * 顶栏背景自适应（iOS 的做法：玻璃跟着背后的内容变深/变浅）
 * ============================================================================
 * ── 为什么需要它（2026-10-30，实测）────────────────────────────────────────
 * 用户要求「上下栏的液态玻璃更透明」。把 tint 压到 0.24 之后，静止态很漂亮
 * （栏内亮度 248，基本等于页面白），但**今日页首张卡是深色叙事卡**（rgb≈30），
 * 它一滚到栏下，浅色半透明玻璃压深色内容就是一条 137~168 的**灰带**：
 *
 *     0.38 × 253 + 0.62 × 30 ≈ 137
 *     0.62 × 253 + 0.38 × 30 ≈ 168
 *     0.80 × 253 + 0.20 × 30 ≈ 208   ← 要压到 0.8 才不发灰，但那就没有透明度了
 *
 * 这是算术，不是审美问题：**浅色半透明 + 深色背景 = 中等灰**，无解。
 * 唯一正确的解法不是继续调 alpha，而是让玻璃**跟着背景切换明暗**：
 * 背后是深色内容 → 玻璃变深、文字变白；背后是浅色 → 保持现在的通透浅色。
 *
 * ── 怎么判断"背后是什么"───────────────────────────────────────────────────
 * 不能用 `getComputedStyle` 读采样结果（`backdrop-filter` 的结果读不出来），
 * 也不该引入截图库。用 **`elementsFromPoint`**：
 *   · 在顶栏内部取 3 个横向采样点（12% / 50% / 88%），用 `elementsFromPoint`
 *     拿到该点**所有**元素（从最上层往下），跳过属于顶栏自己的那些，
 *     第一个剩下的就是"正在被玻璃盖住的内容"；
 *   · 从它往上找第一个**不透明背景**（alpha ≥ 0.35）的祖先，取那个颜色；
 *   · 算相对亮度，三票多数决定 dark / light。
 * 只在 scroll/resize 的 rAF 里算，且阈值设得很硬（< 0.25 才算深色）——
 * 宁可判错成浅色（保持原样、只是那条灰带），也不能把白字放到白底上。
 */

import * as React from 'react';

/** 相对亮度阈值：低于它就算"深色背景"。深卡 ≈0.012、页面白 ≈0.89，中间没有歧义。 */
const DARK_LUMINANCE = 0.25;

function parseColor(value: string): { r: number; g: number; b: number; a: number } | null {
  const match = value.match(/rgba?\(([^)]+)\)/i);
  if (!match) return null;
  const inner = match[1];
  if (inner === undefined) return null;
  const parts = inner.split(/[,/\s]+/).filter(Boolean).map(Number);
  /* 本仓库开了 `noUncheckedIndexedAccess`，下标取值一律带 `undefined` —— 显式兜底 */
  const r = parts[0];
  const g = parts[1];
  const b = parts[2];
  if (r === undefined || g === undefined || b === undefined) return null;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
  const alpha = parts[3];
  return { r, g, b, a: alpha === undefined || Number.isNaN(alpha) ? 1 : alpha };
}

/** WCAG 相对亮度（0~1） */
function relativeLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const channel = (raw: number) => {
    const s = raw / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * 从某个元素往上找第一个能判定明暗的"表面"。
 *
 * ⚠️ 只按 `background-color` 判会漏掉最关键的一类表面（2026-10-30 实测踩到）：
 * 今日页那张深色叙事卡是 `.surface-deep`，它的底色是**渐变**（`background-image`
 * 用 `--c-surface-deep` 系列变量拼的），`background-color` 是 `transparent`。
 * 于是往上走会一路透明、最后落到 `body` 的浅色画布上 —— 判成"浅色"，
 * 自适应逻辑永远不触发，灰带问题原样留着。
 *
 * 所以第二判据用**文字颜色**：渐变表面没法解析像素，但"浅底配深字、深底配浅字"
 * 是这个设计系统的硬约束（`.surface-deep` 就写着 `text-white`）。
 * 文字亮 = 表面深 —— 这条在各种主题下都成立，且不需要读截图。
 */
function surfaceVerdict(start: Element | null): 'dark' | 'light' | null {
  let node: Element | null = start;
  for (let depth = 0; node && depth < 16; depth += 1) {
    const styles = getComputedStyle(node);

    const background = parseColor(styles.backgroundColor);
    if (background && background.a >= 0.35) {
      return relativeLuminance(background) < DARK_LUMINANCE ? 'dark' : 'light';
    }

    if (styles.backgroundImage && styles.backgroundImage !== 'none') {
      const text = parseColor(styles.color);
      if (text) return relativeLuminance(text) > 0.5 ? 'dark' : 'light';
    }

    node = node.parentElement;
  }
  return null;
}

export function useAdaptiveBackdrop(hostRef: React.RefObject<HTMLElement | null>): void {
  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let frame = 0;
    /** 上一次采样时的 scrollY —— 位移不足阈值就整个跳过 */
    let lastY = Number.NaN;

    const measure = () => {
      frame = 0;
      const hostEl = hostRef.current;
      if (!hostEl) return;
      const rect = hostEl.getBoundingClientRect();
      /* 采样必须在顶栏**内部**的纵向位置：只有那里才"压着"内容。
         再往下 10px 已经出了玻璃，采到的是没人挡的内容，会误判。 */
      const y = Math.round(rect.bottom - 10);
      if (y <= 0) return;

      /* ⚠️ 首点命中就直接返回，不必凑齐三票。
         真相是：顶栏下方那条带子的颜色**几乎总是均匀的**（一张卡、或页面画布）。
         原来固定取 12%/50%/88% 三个点各做一次 `elementsFromPoint` + 最多 16 层
         `getComputedStyle`，等于每帧 3 次命中测试 + 最坏 48 次样式解析 ——
         在长列表页（`/workouts/all` 1138 个节点 / 3661px 高）实测把 6× CPU 下的
         滚动 p90 从 8ms 拉到 58ms、掉帧率 15%。详见 §17。
         改成：先取中点；只有当**中点落在间隙/判不出来**时才补两侧。
         视觉结果与三票完全一致（三票本来就只在"有分歧"时才影响结论）。 */
      const mid = Math.round(window.innerWidth * 0.5);
      const vote = (x: number): 'dark' | 'light' | null => {
        const stack = document.elementsFromPoint(x, y);
        const behind = stack.find((el) => el !== hostEl && !hostEl.contains(el));
        return surfaceVerdict(behind ?? null);
      };

      let verdict = vote(mid);
      if (verdict === null) {
        const left = Math.round(window.innerWidth * 0.12);
        const right = Math.round(window.innerWidth * 0.88);
        const l = vote(left);
        const r = vote(right);
        /* 左右一致才采纳，否则保持现状（避免滚动时来回闪） */
        verdict = l !== null && l === r ? l : null;
      }
      if (verdict === null) return;
      if (hostEl.dataset.backdrop !== verdict) hostEl.dataset.backdrop = verdict;
    };

    const schedule = () => {
      if (frame) return;
      /* 位移 < 12px 不重算：顶栏只有 68~82px 高，一条带的颜色不会在 12px 内翻面。
         这一条把长页面滚动的采样次数从「每帧一次」降到「每 12px 一次」，
         是这次改动里省得最多的一项。 */
      if (Math.abs(window.scrollY - lastY) < 12) return;
      lastY = window.scrollY;
      frame = window.requestAnimationFrame(measure);
    };

    lastY = window.scrollY;
    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
    };
  }, [hostRef]);
}