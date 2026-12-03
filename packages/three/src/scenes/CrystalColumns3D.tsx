'use client';

/**
 * B3 · 水晶柱阵（规格 §19.2「身体 /body」行）
 *
 * 规格：「体重曲线卡：**3D 水晶柱阵**（90 天体重为柱高，
 * 玻璃感 `MeshPhysicalMaterial`，standard 档）」，
 * 技术栏写的是「Instances + physical material」。
 *
 * ── 四要素登记（规格 §19.1 第 4 条）────────────────────────────────
 *  挂载点：身体页 /body 体重曲线卡（**该页唯一的主角效果**）
 *  数据语义：近 90 天每日体重 → 柱高；颜色 = 相对目标体重的偏离
 *           （蓝 = 低于目标，绿 = 达标，红 = 高于目标）
 *  代价：**1 个 draw call**（`InstancedMesh` 90 个实例）+ 地面 1 个；
 *        三角面 ≤ 90 × (6×2 + 4×2) = 1800
 *  降级替身：calm 档 / 一次体重都没记 → 静态 DOM 柱图，不建 Canvas
 * ────────────────────────────────────────────────────────────────
 *
 * ⚠️ **禁止真折射**：规格 §19.4 明写「真折射仍禁止（每帧重渲染）」，
 * 所以这里用 `clearcoat` 假玻璃 —— `transmission` 永远保持 0。
 * clearcoat 只叠一层薄高光，代价是几个 ALU 指令，
 * 而 transmission 会把整帧拷进 render target 再采样（等于每帧多渲染一遍场景），
 * 在中端安卓上是直接的掉帧源。
 *
 * ⚠️ 为什么用 `InstancedMesh` 而不是 90 个 `<mesh>`：
 *  90 个 mesh = 90 个 draw call，直接吃掉 §19.5 B3「draw call ≤120」的
 *  四分之三预算，页面其它部分就没得花了。实例化后无论多少根柱子都是 1 次。
 *  柱高差异走实例矩阵的 Y 缩放，颜色走 `instanceColor`（都不打断批次）。
 */

import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Color, Matrix4 } from 'three';
import type { Group, InstancedMesh } from 'three';
import {
  buildCrystalColumns,
  crystalFieldSummary,
  type CrystalField,
  type WeightPoint,
} from './crystal-columns.ts';
import { converge, isConverged } from './converge.ts';
import { allowsCanvas, type EffectQuality } from './quality.ts';

export interface CrystalColumns3DProps {
  /** 近 N 天体重，按日期升序，尾部是最近一天 */
  points: ReadonlyArray<WeightPoint>;
  className?: string;
  height?: number;
  /** 取最近几天（规格写的是 90 天） */
  days?: number;
  /** 目标体重（kg）；给了就按"相对目标"上色 */
  targetKg?: number | null;
  /** 华丽档；calm 走静态替身。默认 standard */
  quality?: EffectQuality;
}

export function CrystalColumns3D({
  points,
  className,
  height = 260,
  days = 90,
  targetKg = null,
  quality = 'standard',
}: CrystalColumns3DProps) {
  const field = React.useMemo(() => buildCrystalColumns(points, days, { targetKg }), [points, days, targetKg]);
  const summary = React.useMemo(
    () => crystalFieldSummary(points, days, targetKg),
    [points, days, targetKg],
  );

  if (!allowsCanvas(quality) || !field.hasData) {
    return <CrystalStatic field={field} summary={summary.label} className={className} />;
  }

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 2.1, 3.6], fov: 44 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          <ambientLight intensity={0.7} />
          <directionalLight position={[4, 6, 4]} intensity={1.6} />
          {/* 冷色侧光：clearcoat 的高光要靠它才出得来（玻璃感全在这道边上） */}
          <directionalLight position={[-5, 2, -3]} intensity={0.6} color="#22D3EE" />

          <ColumnArray field={field} />

          {/* 底座：给"柱阵"一个接地参照，否则一堆悬空柱子读不出高度 */}
          <mesh position={[0, -0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[7, 5]} />
            <meshStandardMaterial color="#151D2B" metalness={0.2} roughness={0.85} />
          </mesh>
        </Canvas>
      </div>

      <p className="mt-2 text-100 text-ink-3">{summary.label}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 柱阵本体（InstancedMesh：1 个 draw call）                            */
/* ------------------------------------------------------------------ */

const INSTANCE_MATRIX = new Matrix4();
const INSTANCE_COLOR = new Color();

function ColumnArray({ field }: { field: CrystalField }) {
  const meshRef = React.useRef<InstancedMesh>(null);
  const groupRef = React.useRef<Group>(null);

  // 实例矩阵与实例颜色只在数据变化时写一次 —— 之后每帧零 CPU 开销
  React.useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || field.instanceCount === 0) return;

    field.columns.forEach((column) => {
      // 棱柱几何体高度为 1、中心在原点（y ∈ [−0.5, 0.5]），
      // 所以缩放 Y = 柱高、位移 Y = 柱高的一半 → 底面正好落在 y = 0 的地面上
      INSTANCE_MATRIX.makeScale(1, column.height, 1);
      INSTANCE_MATRIX.setPosition(column.x, column.height / 2, column.z);
      mesh.setMatrixAt(column.index, INSTANCE_MATRIX);
      mesh.setColorAt(column.index, INSTANCE_COLOR.set(column.color));
    });

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [field]);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // 入场：整个柱阵从地面"长"起来，收敛后停 invalidate
    const target = 1;
    const next = converge(group.scale.y, target, delta, 3.5);
    const settled = isConverged(next, target, 0.004);

    group.scale.set(1, settled ? target : Math.max(next, 0.001), 1);
    if (!settled) state.invalidate();
  });

  return (
    <group ref={groupRef} scale={[1, 0.001, 1]}>
      {/*
        args 里传 `undefined` 是为了让 R3F 走"geometry/material 由子元素提供"的路径，
        count 必须给：InstancedMesh 的构造函数需要它来预分配实例缓冲。
      */}
      <instancedMesh
        ref={meshRef}
        args={[undefined, undefined, Math.max(field.instanceCount, 1)]}
        frustumCulled={false}
      >
        {/* 六棱柱（full 档）/ 四棱柱（standard 档）：水晶感来自棱面而不是圆滑 */}
        <cylinderGeometry args={[0.13, 0.16, 1, 6, 1, false]} />
        <meshPhysicalMaterial
          color="#E2E8F0"
          metalness={0}
          roughness={0.16}
          // clearcoat = 假玻璃：一层薄高光壳，规格 §19.4 允许且推荐
          clearcoat={1}
          clearcoatRoughness={0.06}
          // ⛔ transmission 恒为 0：真折射会每帧重渲染整帧，规格明令禁止
          transmission={0}
          ior={1.45}
          reflectivity={0.5}
          transparent
          opacity={0.88}
        />
      </instancedMesh>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* 降级替身：静态 DOM 柱图（零 WebGL）                                  */
/* ------------------------------------------------------------------ */

function CrystalStatic({
  field,
  summary,
  className,
}: {
  field: CrystalField;
  summary: string;
  className?: string;
}) {
  const max = field.columns.reduce((best, column) => Math.max(best, column.height), field.minHeight);

  return (
    <div className={className}>
      <div
        className="relative flex flex-col justify-end overflow-hidden rounded-lg px-4 py-3"
        style={{ height: 260 }}
        role="img"
        aria-label={summary}
      >
        <div
          style={{ background: 'linear-gradient(135deg, var(--c-surface-deep), var(--c-surface-deep-2))' }}
          className="absolute inset-0"
          aria-hidden
        />

        <div className="relative flex items-end justify-center gap-[2px]">
          {field.columns.length === 0 ? (
            <p className="text-100 text-white/60">这段时间还没有体重记录</p>
          ) : (
            field.columns.map((column) => (
              <span
                key={column.date || column.index}
                aria-hidden
                className="w-1 rounded-sm"
                style={{
                  height: 12 + (column.height / max) * 76,
                  background: column.color,
                  opacity: column.missing ? 0.4 : 0.9,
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
