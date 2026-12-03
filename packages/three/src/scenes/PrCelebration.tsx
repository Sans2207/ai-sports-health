'use client';

/**
 * S8 · PR 破纪录庆祝（规格 §19.3 S8、§19.5 B2 验收①④）
 *
 * 规格原文：
 *  「哑铃**缓慢挥动一次**（旋转补间 + Trail 残影拉长）→ 定格瞬间**爆 confetti**
 *   + **数字滚动到新纪录**。全程 ≤2.5s、可跳过」
 *  验收：① ≤2.5s 且可跳过；② **同帧 rAF ≤1**；③ reduced-motion 下跳过；
 *        ④ **庆祝不打断页面操作（pointer-events 不挡）**
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：运动详情 / 纪录页。**必须成对使用**：
 *            `<PrCelebrationSwing>` 放既有 `<Canvas>` **内部**（挥手 + 残影，
 *            不新开 WebGL 上下文 —— §16.4①「全站 1 个 Canvas」红线）；
 *            `<PrCelebrationOverlay>` 放 Canvas **外部**（彩纸 + 数字 + 跳过）
 *  数据语义：`from` = 旧纪录、`to` = 新纪录。**滚动终点严格等于 `to`**，
 *            庆祝动画不许把数字报成"约等于"
 *  代价    ：confetti 走 **2D canvas**（瞬时效果不值得再开一套 GPU 生命周期）；
 *            全程 ≤2.5s 后即销毁，**无常驻成本**（§19.4「confetti 瞬时效果」）
 *  降级替身：calm 档 / reduced-motion → **不挥、不喷**，数字从 from **直接写成 to**
 *            （§16.1「降级不是少看一个信息」：纪录破了这件事仍要被看见）
 *
 * ── "同帧 rAF ≤1"（验收②）是怎么落地的 ────────────────────────────────
 *  Overlay 在 Canvas 外面，**用不了 useFrame**。若它自己再开一条 rAF 来画彩纸，
 *  一帧里就有两条动画循环（还可能各自算出不同进度）。
 *  于是：**时间只在 `PrCelebrationSwing` 的 useFrame 里推进**，
 *  Overlay 通过 `controller.subscribe()` 注册一个"画回调"，
 *  被同一帧、同一处分派调用。整条链路上**只有一个时钟、一条循环**。
 *
 * ── "pointer-events 不挡"（验收④）─────────────────────────────────────
 *  Overlay 容器写死 `pointerEvents:'none'`，**只有"跳过"按钮**单独开 'auto'。
 */

import * as React from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import {
  MAX_CELEBRATION_MS,
  celebrationSummary,
  celebrationTimeline,
  confettiParticleOpacity,
  drawConfetti,
  planConfetti,
  sampleCelebration,
  stepConfetti,
  type CelebrationSample,
  type CelebrationTimeline,
  type ConfettiParticle,
} from '../confetti.ts';
import { Trail } from './Trail.tsx';
import { prefersReducedMotion, type RichnessTier } from '../richness.ts';

/** 每一帧拿到的 sample + 彩纸数组 */
export type CelebrationFrameListener = (sample: CelebrationSample, particles: ConfettiParticle[]) => void;

export interface UsePrCelebrationOptions {
  /** 是否触发庆祝（事件驱动：这次训练破了纪录） */
  trigger: boolean;
  /** 旧纪录 */
  from: number;
  /** 新纪录 */
  to: number;
  unit?: string;
  tier?: RichnessTier;
  timeline?: Partial<CelebrationTimeline>;
  /** reduced-motion 覆盖（不传则自己探测） */
  reducedMotion?: boolean;
  onFinish?: () => void;
}

export interface PrCelebrationController {
  /** 是否正在演（false = 走降级路径：静态地把数字写成 to） */
  running: boolean;
  /** 是否已结束（含"一开始就不演"的情况） */
  finished: boolean;
  /** 当前帧（由 useFrame 写入，React 不感知 → 全程零 setState） */
  sampleRef: React.MutableRefObject<CelebrationSample>;
  /** 毫秒时钟：唯一真源，只在 useFrame 里推进 */
  clockRef: React.MutableRefObject<number>;
  /** 彩纸数组：同一份对象被 step 与 draw 共用（零分配） */
  particles: ConfettiParticle[];
  timeline: CelebrationTimeline;
  from: number;
  to: number;
  tier: RichnessTier;
  unitLabel: string;
  /** 跳到终态：宿主把它绑给"跳过"按钮 */
  skip: () => void;
  /** 注册每帧回调（给 Canvas 外的 Overlay 用），返回取消函数 */
  subscribe: (listener: CelebrationFrameListener) => () => void;
  /** Canvas 内那一位用来推进时间；一帧只准被调一次 */
  advance: (deltaMs: number) => CelebrationSample;
  summary: string;
}

/**
 * 庆祝的时钟与彩纸持有者。
 *
 * 刻意**不开任何定时器**：时间推进由 `<PrCelebrationSwing>` 的 useFrame 调用
 * `controller.advance(dt)` 完成（见文件头"同帧 rAF ≤1"）。
 */
export function usePrCelebration(options: UsePrCelebrationOptions): PrCelebrationController {
  const tier = options.tier ?? 'standard';
  const reduced = options.reducedMotion === undefined ? prefersReducedMotion() : options.reducedMotion;
  const timeline = React.useMemo(() => celebrationTimeline(options.timeline ?? {}), [options.timeline]);
  const unit = options.unit ?? 'kg';

  // calm 档 / reduced-motion / 没触发 → 不演；但仍要把数呈出来（降级的落点）
  const animate = options.trigger && tier !== 'calm' && !reduced;

  const clockRef = React.useRef<number>(animate ? 0 : timeline.totalMs);
  const sampleRef = React.useRef<CelebrationSample>(
    sampleCelebration(timeline, animate ? 0 : timeline.totalMs, { from: options.from, to: options.to }),
  );
  const [finished, setFinished] = React.useState<boolean>(!animate);
  const finishedRef = React.useRef<boolean>(!animate);
  const listeners = React.useRef<Set<CelebrationFrameListener>>(new Set());

  // 彩纸：**只在真的要演时才生成**（不演时数组为空 → overlay 一步不多画）
  const particles = React.useMemo<ConfettiParticle[]>(() => {
    if (!animate) return [];
    return planConfetti({ tier, seed: 90210 });
  }, [animate, tier]);

  const notify = React.useCallback(
    (sample: CelebrationSample) => {
      for (const listener of listeners.current) listener(sample, particles);
    },
    [particles],
  );

  const finishNow = React.useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    setFinished(true);
    options.onFinish?.();
  }, [options]);

  const skip = React.useCallback(() => {
    clockRef.current = timeline.totalMs;
    sampleRef.current = sampleCelebration(timeline, timeline.totalMs, { from: options.from, to: options.to });
    notify(sampleRef.current);
    finishNow();
  }, [timeline, options.from, options.to, notify, finishNow]);

  const advance = React.useCallback(
    (deltaMs: number): CelebrationSample => {
      if (finishedRef.current) return sampleRef.current;

      const dt = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
      clockRef.current = Math.min(timeline.totalMs, clockRef.current + dt);
      sampleRef.current = sampleCelebration(timeline, clockRef.current, { from: options.from, to: options.to });

      // 物理与上色都在这一处推进：同一个 dt、同一帧 —— 这是"同帧 rAF ≤1"的核心
      stepConfetti(particles, dt / 1000);
      notify(sampleRef.current);

      if (clockRef.current >= timeline.totalMs) finishNow();
      return sampleRef.current;
    },
    [timeline, options.from, options.to, particles, notify, finishNow],
  );

  const subscribe = React.useCallback((listener: CelebrationFrameListener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  // 换一次触发就整体复位（同一条纪录导出的两次破纪录不该共用一份彩纸）
  React.useEffect(() => {
    clockRef.current = animate ? 0 : timeline.totalMs;
    finishedRef.current = !animate;
    setFinished(!animate);
    sampleRef.current = sampleCelebration(timeline, animate ? 0 : timeline.totalMs, { from: options.from, to: options.to });
  }, [animate, timeline, options.from, options.to, options.trigger]);

  return {
    running: animate && !finished,
    finished: finished || !animate,
    sampleRef,
    clockRef,
    particles,
    timeline,
    from: options.from,
    to: options.to,
    tier,
    unitLabel: unit,
    skip,
    subscribe,
    advance,
    summary: celebrationSummary(options.from, options.to, unit),
  };
}

/* ------------------------------------------------------------------ */
/* ① Canvas 内：挥手 + 残影（唯一的时间推进者）                          */
/* ------------------------------------------------------------------ */

export interface PrCelebrationSwingProps {
  controller: PrCelebrationController;
  children: React.ReactNode;
  /** 残影层数（会被 TRAIL_BUDGET 压到 4~6） */
  trailSlots?: number;
  /** 是否挂残影（false = 只要旋转补间） */
  withTrail?: boolean;
}

export function PrCelebrationSwing({ controller, children, trailSlots = 5, withTrail = true }: PrCelebrationSwingProps) {
  const swingRef = React.useRef<Group>(null);

  useFrame((state, delta) => {
    if (controller.finished) return;

    const sample = controller.advance(Number.isFinite(delta) ? delta * 1000 : 0);

    const group = swingRef.current;
    if (group) group.rotation.z = sample.angle;

    // 还在演 → 要下一帧；演完了 → 什么都不做，让 GPU 停（§16.4③）
    if (!controller.finished) state.invalidate();
  });

  const useTrailShell = withTrail && controller.tier !== 'calm';

  if (!useTrailShell) {
    // 降级替身：只有旋转补间，没有残影副本（少 3~5 次 draw call）
    return <group ref={swingRef}>{children}</group>;
  }

  return (
    <Trail
      tier={controller.tier}
      slots={trailSlots}
      intervalSec={0.035}
      fade={0.5}
      active={controller.running}
      gain={controller.sampleRef.current.trailGain}
    >
      <group ref={swingRef}>{children}</group>
    </Trail>
  );
}

/* ------------------------------------------------------------------ */
/* ② Canvas 外：彩纸 + 数字滚动 + 跳过按钮                               */
/* ------------------------------------------------------------------ */

export interface PrCelebrationOverlayProps {
  controller: PrCelebrationController;
  /** 前置标签，例如"深蹲 1RM" */
  label?: string;
  /** 是否显示"跳过"按钮（默认显示 —— 规格要求可跳过） */
  showSkip?: boolean;
  className?: string;
  /** 数字格式化（默认保留 1 位小数） */
  format?: (value: number) => string;
}

export function PrCelebrationOverlay({ controller, label, showSkip = true, className, format }: PrCelebrationOverlayProps) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const numberRef = React.useRef<HTMLSpanElement>(null);
  const formatRef = React.useRef(format);
  formatRef.current = format;

  const paint = React.useCallback((sample: CelebrationSample, particles: ConfettiParticle[]) => {
    const canvas = canvasRef.current;
    if (canvas && sample.burstStarted) drawConfetti(canvas, particles, sample.burstOpacity);
    const text = numberRef.current;
    if (text) {
      const fmt = formatRef.current ?? ((value: number) => value.toFixed(1));
      text.textContent = fmt(sample.numberValue);
    }
  }, []);

  // 挂在同一个时钟上（**自己不开 rAF** —— 这就是"同帧 rAF ≤1"的落点）
  React.useEffect(() => controller.subscribe(paint), [controller, paint]);

  // 不演的情况（降级路径）：静态地把终值写进去，一个字都不能少
  React.useEffect(() => {
    if (controller.running) return;
    const fmt = format ?? ((value: number) => value.toFixed(1));
    if (numberRef.current) numberRef.current.textContent = fmt(controller.to);
  }, [controller.running, controller.to, format]);

  return (
    <div
      className={className}
      // 验收④：整层不吃指针事件 —— 绝不挡住页面上的任何操作
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}
      aria-live="polite"
      aria-label={controller.summary}
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
      />

      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: '10%',
          transform: 'translateX(-50%)',
          textAlign: 'center',
          pointerEvents: 'none',
        }}
      >
        {label ? <div style={{ fontSize: 12, opacity: 0.7 }}>{label}</div> : null}
        <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: '0.02em' }}>
          <span ref={numberRef}>{(format ?? ((v: number) => v.toFixed(1)))(controller.finished ? controller.to : controller.from)}</span>
          <span style={{ fontSize: 14, marginLeft: 2, opacity: 0.7 }}>{controller.unitLabel}</span>
        </div>
        {controller.finished ? <div style={{ fontSize: 12, marginTop: 4, opacity: 0.75 }}>{controller.summary}</div> : null}
      </div>

      {showSkip && controller.running ? (
        <button
          type="button"
          onClick={controller.skip}
          // 全层唯一吃指针事件的元素：规格要求"可跳过"
          style={{ position: 'absolute', right: 8, top: 8, pointerEvents: 'auto', fontSize: 12, padding: '4px 8px' }}
        >
          跳过动画
        </button>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 彩纸绘制（自写 2D canvas，不引 magicui）                              */
/* ------------------------------------------------------------------ */

// 绘制逻辑在 confetti.ts（纯文件）：点菜页要同款彩纸但不引 three
export { MAX_CELEBRATION_MS };
