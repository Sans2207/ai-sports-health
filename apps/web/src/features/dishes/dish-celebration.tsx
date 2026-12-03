'use client';

/**
 * B2 S8 · 点菜完成庆祝（规格 §19.2「点菜 /dishes」行）
 *
 * 规格原话：「状态机流转用 motion layout 动画；confetti 侧喷」。
 * 改版后口径：**只有「已完成」这一状态才喷，且每单只喷一次**（接单不喷）。
 *
 * 这一页按规格是「数据页，不加 3D」—— 所以这里**不碰 three / WebGL**：
 * 粒子规划与步进全部来自 `@ash/three` 的纯函数（`planConfetti` /
 * `stepConfetti` / `confettiParticleOpacity` / `drawConfetti`），
 * 绘制走 2D canvas，整页只有一个短寿命 rAF（喷完自己停）。
 *
 * ── 四要素登记（§19.1④）────────────────────────────────────────────
 *  挂载点  ：`features/dishes/dish-board.tsx`，状态变「已完成」成功时触发一次
 *  数据语义：不含健康数据；`trigger` 只表示"这一单做完了"
 *  代价    ：2D canvas + ≤90/180 个矩形（按档位封顶），喷发 ≤2.5s 后自停
 *  降级替身：calm 档 / reduced-motion → **不喷**，只显示一行文字
 *            （"已完成"这件事照样被说出来：少的是动效，不是信息）
 */

import * as React from 'react';
import {
  confettiParticleOpacity,
  detectCapability,
  drawConfetti,
  is3dEnabled,
  planConfetti,
  prefersReducedMotion,
  resolveRichness,
  stepConfetti,
  type ConfettiParticle,
} from '@ash/three';

export interface DishCelebrationProps {
  /** 每次 +1 就喷一次（调用方在接单成功后自增） */
  trigger: number;
  /** 喷发中心（归一化 0~1，默认从接单按钮那一带的上方） */
  origin?: [number, number];
}

/** 喷发总时长（秒）：与 `MAX_CELEBRATION_MS` 对齐，超时就停 rAF */
const BURST_SECONDS = 2.2;

export function DishCelebration({ trigger, origin = [0.5, 0.42] }: DishCelebrationProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [notice, setNotice] = React.useState(false);

  // 档位：calm 或 reduced-motion → 只出文字，不喷
  const [enabled, setEnabled] = React.useState(true);
  React.useEffect(() => {
    const capability = detectCapability();
    const tier = resolveRichness({
      flagOn: is3dEnabled(),
      tier: capability.tier,
      reducedMotion: prefersReducedMotion(),
    });
    setEnabled(tier !== 'calm' && !prefersReducedMotion());
  }, []);

  React.useEffect(() => {
    if (trigger <= 0) return;

    // 降级路径：一句话也不能少
    setNotice(true);
    const noticeTimer = window.setTimeout(() => setNotice(false), 1800);
    if (!enabled) return () => window.clearTimeout(noticeTimer);

    const canvas = canvasRef.current;
    if (!canvas) return () => window.clearTimeout(noticeTimer);

    const particles: ConfettiParticle[] = planConfetti({ tier: 'standard', origin, seed: 90210 });
    if (particles.length === 0) return () => window.clearTimeout(noticeTimer);

    let raf = 0;
    const started = performance.now();
    let last = started;

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const elapsed = (now - started) / 1000;

      stepConfetti(particles, dt);
      // 收尾 0.4s 整体淡出，不要"啪"地消失
      const fade = elapsed > BURST_SECONDS - 0.4 ? Math.max(0, (BURST_SECONDS - elapsed) / 0.4) : 1;
      drawConfetti(canvas, particles, fade);

      if (elapsed < BURST_SECONDS) {
        raf = window.requestAnimationFrame(loop);
      } else {
        // 收工：清一次画布，把 rAF 还回去（规格 §16.4③ 不烧电）
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };

    raf = window.requestAnimationFrame(loop);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.clearTimeout(noticeTimer);
    };
  }, [trigger, origin, enabled]);

  return (
    <>
      {/* 不吃指针事件：绝不挡住接单按钮 */}
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-toast h-full w-full"
      />
      {notice ? (
        <p
          /* Toast = 方案 §2.3 的 E4：`--sh-float` + `--sh-inner-light`，`.fx-float` 正好是这条。
             原来 `shadow-2` 是 Hero 档，比 Toast 该有的"离地感"低两档；
             这颗胶囊是 `bg-ink` 深色面，--sh-inner-light 的白色顶边正好把它从背景里"抬"起来。

             `text-white` → `text-canvas`（顺手修的对比度缺陷）：`bg-ink` 在暗色主题下是**亮**的,
             白字压上去等于不可见；`--c-canvas` 在亮/暗两侧都正好是 `--c-ink` 的反色，
             所以亮色主题下渲染结果与原来完全一致，暗色主题下才真的读得出来。 */
          className="fx-float pointer-events-none fixed inset-x-0 top-4 z-toast mx-auto w-fit rounded-pill bg-ink px-4 py-2 text-100 text-canvas"
          role="status"
        >
          {enabled ? '🎉 开饭啦' : '已完成'}
        </p>
      ) : null}
    </>
  );
}

export default DishCelebration;
