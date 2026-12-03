'use client';

/**
 * S3 · 营养三层环（规格 §16.2 S3）
 *
 * 规格：「蛋白/脂肪/碳水立体环，**环厚=克数、弧长=占比**」，
 * 挂载点是饮食页主卡。数据只来自 `VisualDataSet.macros`（§5.4⑤）。
 *
 * 与 S1 遵守同一套硬约束：
 *  - `frameloop="demand"`，动画在自己的 useFrame 里判收敛，收敛后停 invalidate
 *  - DPR 上限 2；几何体全部程序化（`<torusGeometry>`，不加载任何模型文件）
 *  - **不用 EffectComposer**：规格 §16.4② 与 View 多视口互斥，本项目已选 View。
 *    需要"Bloom 感"就用材质自身的 emissive，而不是后期链（见 macroEmissiveIntensity）
 *  - 只消费 VisualDataSet，不读库不调 API
 *  - 文案由本组件输出（3D 画布给不了读屏信息）
 */

import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import {
  buildMacroArcs,
  macroEmissiveIntensity,
  macroSummary,
  type MacroArc,
} from '../arcs/macro-arc.ts';
import { converge, isConverged } from './converge.ts';
import type { VisualDataSet } from '../types.ts';

interface MacroRing3DProps {
  data: VisualDataSet;
  className?: string;
  /** 画布高度（px）；宽度自适应 */
  height?: number;
}

export function MacroRing3D({ data, className, height = 240 }: MacroRing3DProps) {
  // 几何参数只在数据变化时重算（依赖 macros 三个标量）
  const arcs = React.useMemo(() => buildMacroArcs(data.macros), [data.macros]);
  const summary = React.useMemo(() => macroSummary(data.macros), [data.macros]);

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 1.9, 3.4], fov: 40 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          <ambientLight intensity={0.7} />
          <directionalLight position={[3, 5, 3]} intensity={1.4} />
          <directionalLight position={[-4, 1, -3]} intensity={0.45} color="#22D3EE" />

          <RingStack arcs={arcs} />

          {/* 地面参考网格：让"环浮在空中"这件事有参照 */}
          <gridHelper args={[8, 16, '#1A2334', '#151D2B']} position={[0, -0.75, 0]} />
        </Canvas>
      </div>

      {/* 无障碍摘要：3D 画布是纯像素，读屏软件读不到任何东西 */}
      <p className="mt-2 text-100 text-ink-3">{summary.label}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 三层环本体                                                          */
/* ------------------------------------------------------------------ */

/** three 的 torus 默认从 +X 绕起；我们把整组绕 Y 转 90° 让它"躺平"俯视 */
function RingStack({ arcs }: { arcs: readonly MacroArc[] }) {
  const groupRef = React.useRef<Group>(null);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // 缓慢绕 Y 自转，让三层的厚度差异在转动中更明显
    group.rotation.y += delta * 0.16;

    // 俯仰向 0（平视）收敛：给一点"落位"的仪式感，然后停
    const targetPitch = -0.32;
    const next = converge(group.rotation.x, targetPitch, delta, 5);
    const settled = isConverged(next, targetPitch);

    group.rotation.x = settled ? targetPitch : next;
    if (!settled) state.invalidate();
  });

  return (
    <group ref={groupRef} rotation={[-0.32, 0, 0]} position={[0, 0.16, 0]}>
      {arcs.map((arc) => (
        <MacroRing key={arc.key} arc={arc} />
      ))}

      {/* 中心小球：三层的圆心，给构图一个落点 */}
      <mesh>
        <sphereGeometry args={[0.11, 16, 12]} />
        <meshStandardMaterial color="#E2E8F0" metalness={0.5} roughness={0.35} />
      </mesh>
    </group>
  );
}

/** 单层环：底圈（幽灵轨道）+ 进度弧（实体） */
function MacroRing({ arc }: { arc: MacroArc }) {
  const arcRef = React.useRef<Group>(null);
  const hasData = arc.share > 0;

  useFrame((state, delta) => {
    const group = arcRef.current;
    if (!group) return;

    // 弧长用缩放收敛（0 → 满），比逐帧重建几何便宜得多
    const targetScale = hasData ? 1 : 0.0001;
    const next = converge(group.scale.x, targetScale, delta, 6);

    const settled = isConverged(next, targetScale, 0.004);
    group.scale.setScalar(settled ? targetScale : Math.max(next, 0.0001));

    if (!settled) state.invalidate();
  });

  return (
    <group rotation={[-Math.PI / 2, 0, 0]}>
      {/* 轨道底圈：整圈都画，缺的那部分用极暗的实体表示（不是空白） */}
      <mesh>
        <torusGeometry args={[arc.radius, arc.tube * 0.34, 8, 64]} />
        <meshStandardMaterial color="#1E293B" metalness={0.3} roughness={0.7} />
      </mesh>

      {/* 进度弧：从 12 点顺时针展开；占比为 0 时不画弧（spec §16.1 缺失≠零） */}
      {hasData ? (
        <group ref={arcRef} rotation={[0, 0, -arc.startAngle]} scale={0.0001}>
          <mesh>
            <torusGeometry
              args={[
                arc.radius,
                // 环厚 = 克数比例（规格原话"环厚=克数"），这里传的是 tube 半径
                arc.tube,
                10,
                // 细分段数按弧长给，小弧不需要那么多面
                Math.max(Math.round(arc.sweepAngle * 12), 8),
                arc.sweepAngle,
              ]}
            />
            <meshStandardMaterial
              color={arc.color}
              metalness={0.42}
              roughness={0.32}
              emissive={arc.color}
              // 不用 EffectComposer 的前提下，用材质自发光近似"Bloom 感"
              emissiveIntensity={macroEmissiveIntensity(arc)}
            />
          </mesh>
        </group>
      ) : null}
    </group>
  );
}
