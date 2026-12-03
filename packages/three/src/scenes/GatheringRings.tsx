'use client';

/**
 * S7 · 今日之环 · 汇聚开场（规格 §19.3 S7、§19.5 B2 验收①③）
 *
 * 规格原文：
 *  「进入首页 **1.2s 内**：数百个光粒从屏幕四周**汇聚成三环雏形**
 *   → 环落定后粒子**散作 Sparkles 常驻**。给'每天打开 App'一个仪式感」
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：首页主卡（`<Canvas>` 内），**首次进入时**才播
 *  数据语义：**零业务数据**。三环是"今日"的象征，不编码任何数字 ——
 *           真正的读数由 plateSummary() 承担，开场不许抢数据的解释权
 *  代价    ：汇聚段 1 个 draw call + 每帧 N 次二次贝塞尔求值（N ≤ 260，纯算术）；
 *            落定后交接给 `<Sparkles>`（1 个 draw call），**CPU 侧归零**
 *  降级替身：calm 档 / reduced-motion / 非首次访问 → **直接渲染终态三环**
 *            （规格原文「calm 档 = 环直接淡入」）：不播动效，但环照样在
 *
 * ── "可跳过"怎么实现 ─────────────────────────────────────────────────
 *  跳过按钮是 DOM，必须由宿主放在 Canvas **外面**（Canvas 内部渲染不了 DOM）。
 *  所以这里导出 `useGatheringIntro()`：它就是给宿主的那枚遥控器
 *  （`skip()` / `finished` / `shouldPlay`），宿主拿它渲染按钮，它同时驱动本组件。
 *
 * ── "同帧 rAF ≤1"（B2 验收②）怎么保证 ────────────────────────────────
 *  全程只有本组件的一个 `useFrame` 在推进时间；落定后立刻把舞台交给 Sparkles，
 *  两者**永不同时**各跑一条动画循环。整条链路上也只有一处 `invalidate()`。
 */

import * as React from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry } from 'three';
import {
  GATHER_INTRO_MS,
  INTRO_SEEN_KEY,
  buildGatheringPlan,
  gatherProgressAt,
  introGate,
  sampleGatherPath,
  type GatheringPlan,
  type GatheringPlanOptions,
} from './gathering-rings.ts';
import { Sparkles, createPointMaterial } from './Sparkles.tsx';
import { hasSeen, markSeen, prefersReducedMotion, safeLocalStorage, type RichnessTier } from '../richness.ts';

/* ------------------------------------------------------------------ */
/* 遥控器：给宿主的 hook（它同时决定"这次要不要播"）                      */
/* ------------------------------------------------------------------ */

export interface UseGatheringIntroOptions {
  /** Feature Flag 打开（flag.ts 的 is3dEnabled） */
  enabled: boolean;
  /** capability.canRender3D */
  canRender3d: boolean;
  /** 华丽档位 */
  tier: RichnessTier;
  /** 时长（ms），默认 GATHER_INTRO_MS = 1100ms（规格要求 ≤1.2s） */
  durationMs?: number;
  /** localStorage 键；传 null 表示不做"二次访问不播放"的去重 */
  storageKey?: string | null;
}

export interface GatheringIntroController {
  /** 该不该播放汇聚动画 */
  shouldPlay: boolean;
  /** 该不该画三环（false 时连静态环都不画：设备不支持时才为 false） */
  shouldRender: boolean;
  /** 已播放毫秒的**可变引用**（读它不会触发重渲染 —— 每帧 setState 是掉帧捷径） */
  elapsedRef: React.MutableRefObject<number>;
  /** 是否已走完（或已被跳过） */
  finished: boolean;
  /** 跳过：立即落到终态（绑到宿主的"跳过"按钮上） */
  skip: () => void;
  /** 内部用：由粒子组件在收束时调用 */
  markFinished: () => void;
  /** 给用户看的理由（为什么没播；界面上要能解释） */
  reason: string;
  /** 全程时长 */
  durationMs: number;
}

/**
 * 决定"这次进首页播不播"，并给宿主一个可调用的 `skip()`。
 *
 * 五条门禁（规格 B2 验收①③）：flag 关闭、设备不支持 3D、calm 档、
 * reduced-motion、非首次访问 —— **任一命中都不播**，且每一条都给出人话理由。
 */
export function useGatheringIntro(options: UseGatheringIntroOptions): GatheringIntroController {
  const durationMs = Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs as number) : GATHER_INTRO_MS;
  const storageKey = options.storageKey === undefined ? INTRO_SEEN_KEY : options.storageKey;

  // 只探测一次（挂载时）：用户中途改系统设置，也不该把已经放完的开场再放一遍
  const [seen] = React.useState<boolean>(() => (storageKey ? hasSeen(safeLocalStorage(), storageKey) : false));
  const [reduced] = React.useState<boolean>(() => prefersReducedMotion());

  const gate = introGate({
    enabled: options.enabled,
    canRender3d: options.canRender3d,
    tier: options.tier,
    seen,
    reducedMotion: reduced,
  });

  const elapsedRef = React.useRef<number>(0);
  const [finished, setFinished] = React.useState<boolean>(!gate.play);

  const markFinished = React.useCallback(() => setFinished(true), []);

  const skip = React.useCallback(() => {
    elapsedRef.current = durationMs;
    setFinished(true);
  }, [durationMs]);

  // 播完了就落标记：规格「二次访问不再播放，localStorage 标记」
  React.useEffect(() => {
    if (!storageKey) return;
    if (!gate.play && finished) return; // 本来就没播（且不是"播完了"）——保持原状
    markSeen(safeLocalStorage(), storageKey);
  }, [storageKey, gate.play, finished]);

  return {
    shouldPlay: gate.play && !finished,
    shouldRender: gate.renderStatic,
    elapsedRef,
    finished,
    skip,
    markFinished,
    reason: gate.reason,
    durationMs,
  };
}

/* ------------------------------------------------------------------ */
/* 组件                                                                */
/* ------------------------------------------------------------------ */

export interface GatheringRingsProps extends GatheringPlanOptions {
  tier: RichnessTier;
  /** 由 `useGatheringIntro()` 产出的控制器 */
  controller: GatheringIntroController;
  durationMs?: number;
  color?: string;
  size?: number;
  /** 落定后是否转交常驻 Sparkles（默认转交） */
  handoffToSparkles?: boolean;
  /** 汇聚完成回调（宿主可在这里挂别的装饰） */
  onSettled?: () => void;
}

export function GatheringRings({
  tier,
  controller,
  durationMs = GATHER_INTRO_MS,
  color = '#9FC5FF',
  size = 14,
  handoffToSparkles = true,
  onSettled,
  ...planOptions
}: GatheringRingsProps) {
  const radiiKey = JSON.stringify(planOptions.ringRadii ?? null);
  const plan = React.useMemo<GatheringPlan>(
    () => buildGatheringPlan({ ...planOptions, durationMs }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [planOptions.count, planOptions.seed, planOptions.spread, radiiKey, durationMs],
  );

  if (!controller.shouldRender) return null;

  // 已经定格（不播动画 / 已跳过 / 已播完）→ 直接画终态三环，一个粒子帧都不跑
  const staticView = !controller.shouldPlay;

  return (
    <group>
      {/* 三环本体：无论播不播它都在 —— 这就是 calm 档看到的静态构图 */}
      <RingOutlines plan={plan} />

      {staticView ? null : (
        <GatheringParticles
          plan={plan}
          controller={controller}
          color={color}
          size={size}
          onSettled={onSettled}
        />
      )}

      {/* 落定后交接给常驻 Sparkles：此后 CPU 侧零求值 */}
      {handoffToSparkles && controller.finished && tier !== 'calm' ? (
        <Sparkles
          tier={tier}
          count={Math.max(24, Math.round(plan.particles.length * 0.45))}
          color={color}
          scale={[(plan.ringRadii[0] ?? 1) * 1.3, (plan.ringRadii[0] ?? 1) * 0.8, (plan.ringRadii[0] ?? 1) * 1.3]}
          size={9}
          speed={0.5}
          opacity={0.72}
        />
      ) : null}
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* 汇聚中的粒子（唯一推进时间的 useFrame）                               */
/* ------------------------------------------------------------------ */

function GatheringParticles({
  plan,
  controller,
  color,
  size,
  onSettled,
}: {
  plan: GatheringPlan;
  controller: GatheringIntroController;
  color: string;
  size: number;
  onSettled?: () => void;
}) {
  const count = plan.particles.length;

  const resources = React.useMemo(() => {
    if (count <= 0) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute('aSeed', new BufferAttribute(new Float32Array(count), 1));
    const material = createPointMaterial({ color, size, opacity: 1, speed: 0, drift: 0 });
    return { geometry, material };
  }, [count, color, size]);

  React.useEffect(() => {
    return () => {
      resources?.geometry.dispose();
      resources?.material.dispose();
    };
  }, [resources]);

  const notified = React.useRef(false);

  useFrame((state, delta) => {
    if (!resources || controller.finished) return;

    controller.elapsedRef.current += Number.isFinite(delta) ? delta * 1000 : 0;
    const t = gatherProgressAt(controller.elapsedRef.current, controller.durationMs);

    const positions = resources.geometry.getAttribute('position') as BufferAttribute;
    const array = positions.array as Float32Array;

    for (let i = 0; i < count; i += 1) {
      const sample = sampleGatherPath(plan.particles[i]!, t);
      array[i * 3] = sample.position[0];
      array[i * 3 + 1] = sample.position[1];
      array[i * 3 + 2] = sample.position[2];
    }
    positions.needsUpdate = true;

    if (t >= 1) {
      if (!notified.current) {
        notified.current = true;
        onSettled?.();
        controller.markFinished();
      }
      // 收敛到位 → 不再请求新帧（frameloop="demand" 的关键）
      return;
    }

    state.invalidate();
  });

  if (!resources) return null;

  return (
    <points frustumCulled={false}>
      <primitive object={resources.geometry} attach="geometry" />
      <primitive object={resources.material} attach="material" />
    </points>
  );
}

/* ------------------------------------------------------------------ */
/* 三环（静态构图 & 落定后的主体）—— 播不播都在                            */
/* ------------------------------------------------------------------ */

function RingOutlines({ plan }: { plan: GatheringPlan }) {
  return (
    <group>
      {plan.ringRadii.map((radius, index) => (
        // torusGeometry 默认躺在 XY 平面：正好正对相机，与环图表的读法一致
        <mesh key={radius}>
          <torusGeometry args={[radius, 0.006 + (plan.ringRadii.length - index) * 0.0016, 8, 96]} />
          <meshBasicMaterial color={index === 0 ? '#9FC5FF' : '#5B7DB1'} transparent opacity={index === 0 ? 0.5 : 0.32} />
        </mesh>
      ))}
    </group>
  );
}

export default GatheringRings;
