'use client';

/**
 * B3 · 心率山脊（规格 §19.2「运动 /workouts」行）
 *
 * 规格：「运动页顶部深色卡：**3D 心率曲线地形**
 * （近 7 天心率为高度的微型山脊，**顶点色 = 心率区间五色**）」，
 * 技术栏写的是「程序化 heightfield（同 S5 技术）」。
 *
 * ── 四要素登记（规格 §19.1 第 4 条：动工前必须写清）────────────────
 *  挂载点：运动页 /workouts 顶部深色卡（**该页唯一的主角效果**）
 *  数据语义：近 7 天每日心率 → 脊线高度；顶点色 = 心率五区间（越红越高）
 *  代价：21 顶点 / 24 三角面 / 1 个 draw call（+ 高心率日标记 ≤7 个）
 *  降级替身：calm 档或没有心率记录时 → 画布外的**静态 DOM 柱图**，不建 Canvas
 * ────────────────────────────────────────────────────────────────
 *
 * 硬约束（与 S1–S6 同一套）：
 *  - `frameloop="demand"`：只有"山脊从平长到目标形状"这一段会 invalidate，
 *    收敛后立刻停（静止场景不烧电，§16.4③）
 *  - DPR 上限 2；**几何体全部程序化生成**（`buildHeartRidge` 直接给顶点数组）
 *  - **不用 EffectComposer**（§16.4②）
 *  - 不读库不调 API，数据只从 props 进
 *  - 文案由本组件输出（3D 画布给不了读屏信息）
 *
 * ⚠️ 页面接线（apps/web）负责保证"同一时刻只挂一个 Canvas"（§16.4①）：
 * 本组件自带一个 Canvas，不要和同页的另一个 3D 场景同时挂载。
 */

import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { DoubleSide } from 'three';
import type { Group } from 'three';
import {
  buildHeartRidge,
  heartRidgeBuffers,
  heartRidgeSummary,
  HEART_ZONES,
  type HeartRidge,
  type HeartRidgePoint,
} from './heart-ridge.ts';
import { converge, isConverged } from './converge.ts';
import { allowsCanvas, type EffectQuality } from './quality.ts';

export interface HeartRidge3DProps {
  /** 近 N 天心率，按日期升序，尾部是最近一天 */
  points: ReadonlyArray<HeartRidgePoint>;
  className?: string;
  /** 画布高度（px） */
  height?: number;
  /** 取最近几天（规格写的是 7 天） */
  days?: number;
  /** 最大心率（用于划分区间；不给就用 190） */
  maxHr?: number;
  /** 华丽档；calm 走静态替身。默认 standard */
  quality?: EffectQuality;
}

export function HeartRidge3D({
  points,
  className,
  height = 200,
  days = 7,
  maxHr,
  quality = 'standard',
}: HeartRidge3DProps) {
  const options = React.useMemo(() => ({ maxHr }), [maxHr]);
  const ridge = React.useMemo(
    () => buildHeartRidge(points, days, { maxHr }),
    // options 只承载 maxHr，直接用它做依赖，避免每次渲染都重建几何
    [points, days, options],
  );
  const summary = React.useMemo(() => heartRidgeSummary(points, days, { maxHr }), [points, days, options]);

  // 降级替身①：calm 档不建 Canvas（规格 §19.1「calm 档永远走静态构图」）
  // 降级替身②：一条有效心率都没有时也不建 Canvas —— 空山脊比没有信息更糟
  if (!allowsCanvas(quality) || !ridge.hasData) {
    return <HeartRidgeStatic ridge={ridge} summary={summary.label} className={className} />;
  }

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 1.25, 2.9], fov: 42 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          <ambientLight intensity={0.62} />
          <directionalLight position={[3, 5, 3]} intensity={1.4} />
          {/* 暖色补光：心率高的日子（红色顶点）在暗背景里要靠它才不发闷 */}
          <directionalLight position={[-4, 1.6, -3]} intensity={0.5} color="#F59E0B" />

          <Ridge ridge={ridge} />

          <gridHelper args={[6, 12, '#1A2334', '#151D2B']} position={[0, -0.42, 0]} />
        </Canvas>
      </div>

      {/* 图例：与画布同源（都由 HEART_ZONES 驱动），永远不会说错话 */}
      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-100 text-ink-3">
        {HEART_ZONES.map((zone) => (
          <li key={zone.id} className="inline-flex items-center gap-1">
            <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: zone.color }} />
            {zone.label}
          </li>
        ))}
      </ul>

      <p className="mt-1 text-100 text-ink-3">{summary.label}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 山脊本体                                                            */
/* ------------------------------------------------------------------ */

/**
 * 山脊从"平"长到目标形状。
 *
 * 只对 `scale.y` 做收敛：顶点数据算一次就固定，之后每帧只改一个缩放值，
 * 比逐帧重建 BufferAttribute 便宜得多（重建会重新上传显存）。
 */
function Ridge({ ridge }: { ridge: HeartRidge }) {
  const groupRef = React.useRef<Group>(null);
  const buffers = React.useMemo(() => heartRidgeBuffers(ridge), [ridge]);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    const target = 1;
    const next = converge(group.scale.y, target, delta, 4.5);
    const settled = isConverged(next, target, 0.004);

    group.scale.set(1, settled ? target : Math.max(next, 0.001), 1);
    // 收敛后不再 invalidate → demand 模式下浏览器不再出帧
    if (!settled) state.invalidate();
  });

  const stepX = ridge.columns > 1 ? ridge.width / (ridge.columns - 1) : ridge.width;
  const x0 = ridge.columns > 1 ? -ridge.width / 2 : 0;

  return (
    <group ref={groupRef} position={[0, -0.4, 0]} scale={[1, 0.001, 1]}>
      <mesh>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[buffers.positions, 3]} />
          <bufferAttribute attach="attributes-color" args={[buffers.colors, 3]} />
          <bufferAttribute attach="index" args={[buffers.indices, 1]} />
        </bufferGeometry>
        <meshStandardMaterial
          vertexColors
          metalness={0.3}
          roughness={0.5}
          side={DoubleSide}
          emissive="#0F172A"
          emissiveIntensity={0.3}
        />
      </mesh>

      {/*
        高强度日标记：只给阈值区/无氧区（z4/z5）打点。
        "哪天练猛了"是这张图唯一需要额外强调的信息，
        其余日子靠山脊高度本身就够读了 —— 也省掉多余的 draw call。
      */}
      {ridge.samples.map((sample, index) =>
        sample.zone === 'z4' || sample.zone === 'z5' ? (
          <mesh
            key={sample.date || index}
            position={[x0 + index * stepX, sample.height * ridge.maxHeight + 0.05, 0]}
          >
            <boxGeometry args={[0.05, 0.05, 0.05]} />
            <meshStandardMaterial
              color={sample.color}
              emissive={sample.color}
              emissiveIntensity={0.7}
              metalness={0.4}
              roughness={0.35}
            />
          </mesh>
        ) : null,
      )}
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* 降级替身：静态 DOM 柱图（零 WebGL）                                  */
/* ------------------------------------------------------------------ */

/**
 * 静态构图：用一排 CSS 柱表达"这周心率的高低起伏"。
 *
 * 为什么不是直接返回 null：规格 §11.4「不做白屏」。
 * 卡片位置空出来会让整页布局塌一块，而且用户会以为数据加载失败。
 * 高度与配色仍由 `HeartRidge` 算出，所以**结论与 3D 完全一致**。
 */
function HeartRidgeStatic({
  ridge,
  summary,
  className,
}: {
  ridge: HeartRidge;
  summary: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <div
        className="relative flex flex-col justify-end overflow-hidden rounded-lg px-4 py-3"
        style={{ height: 200 }}
        role="img"
        aria-label={summary}
      >
        <div
          style={{ background: 'linear-gradient(135deg, var(--c-surface-deep), var(--c-surface-deep-2))' }}
          className="absolute inset-0"
          aria-hidden
        />

        <div className="relative flex items-end justify-center gap-1.5">
          {ridge.samples.length === 0 ? (
            <p className="text-100 text-white/60">这段时间还没有心率记录</p>
          ) : (
            ridge.samples.map((sample, index) => (
              <span
                key={sample.date || index}
                aria-hidden
                className="w-5 rounded-sm"
                style={{
                  height: 18 + sample.height * 68,
                  background: sample.color,
                  opacity: sample.bpm > 0 ? 1 : 0.45,
                }}
              />
            ))
          )}
        </div>
      </div>

      <p className="mt-2 text-100 text-ink-3">{summary}</p>
    </div>
  );
}
