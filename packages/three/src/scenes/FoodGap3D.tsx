'use client';

/**
 * S2 · 食材拆解（规格 §16.2 S2）
 *
 * 规格：「每种食材一个部件，逐件炸开 + 连线 + 中文标签；**未匹配项线框幽灵**」。
 * 挂载点是菜谱详情页。数据只来自 `VisualDataSet.foodGaps`（§5.4⑤）。
 *
 * 与 S1 遵守同一套硬约束：
 *  - `frameloop="demand"`，useFrame 里判收敛，收敛后停 invalidate
 *  - DPR 上限 2；几何体程序化生成
 *    （本场景刻意**不用 GLB**：规格 §16.3 写明 glTF 管线必须 `--join false`
 *      才能按节点名取件，缺了这个前提拆解动画会静默失效；
 *      在没有可靠外部资产的前提下，用参数化多面体表达"每份食材一个部件"更稳）
 *  - **不用 EffectComposer**（§16.4②：与 View 多视口互斥，本项目已选 View）
 *  - 中文标签用画布下方的 HTML 图例而不是 drei 的 `<Html>`：
 *    `<Html>` 要给每个标签建 DOM 并每帧同步 transform，在 demand 模式下
 *    反而是负担；图例与画布由**同一份节点数据**驱动，所以永远不会说错
 *
 * ⚠️ 「逐件炸开」的收敛规则：炸开距离正比于 `ghostRatio`（缺口），
 * 缺得多的先被扒开 —— 这样"最该补的那一样"视觉上最先跳出来。
 */

import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import { buildFoodGapLayout, buildFoodGapSlices, foodGapSummary, type FoodGapNode } from './food-gaps.ts';
import { converge, isConverged } from './converge.ts';
import type { VisualDataSet } from '../types.ts';

interface FoodGap3DProps {
  data: VisualDataSet;
  className?: string;
  height?: number;
  /** 最多同时画几份食材（超出的只进文案，不进画面） */
  maxNodes?: number;
}

/** 整份食材的块高（世界单位），实体块与幽灵框共用同一个尺寸基准 */
const FULL_HEIGHT = 0.34;

export function FoodGap3D({ data, className, height = 280, maxNodes = 12 }: FoodGap3DProps) {
  // 两步纯计算：先切实体/幽灵，再排布局。图例与画布共用同一份 nodes，不会说错
  const slices = React.useMemo(() => buildFoodGapSlices(data.foodGaps), [data.foodGaps]);
  const layout = React.useMemo(() => buildFoodGapLayout(slices, { maxNodes }), [slices, maxNodes]);
  const summary = React.useMemo(() => foodGapSummary(data.foodGaps), [data.foodGaps]);

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 1.55, 3.3], fov: 42 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          <ambientLight intensity={0.62} />
          <directionalLight position={[3, 5, 3]} intensity={1.5} />
          <directionalLight position={[-4, 2, -3]} intensity={0.42} color="#F59E0B" />

          {/* 餐盘：给"炸开的部件"一个参照物，否则悬空的部件读不出位置关系 */}
          <mesh>
            <cylinderGeometry args={[1.28, 1.16, 0.06, 48]} />
            <meshStandardMaterial color="#1A2334" metalness={0.25} roughness={0.65} />
          </mesh>

          {layout.nodes.map((node) => (
            <FoodPart key={node.label} node={node} />
          ))}

          <gridHelper args={[8, 16, '#1A2334', '#151D2B']} position={[0, -0.28, 0]} />
        </Canvas>
      </div>

      {/* 中文标签 + 无障碍摘要：与画布同源，所以图例永远和画面一致 */}
      {layout.nodes.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-100 text-ink-3">
          {layout.nodes.map((node) => (
            <li key={node.label} className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: node.color, opacity: node.hasGhost ? 0.5 : 1 }}
              />
              {node.label}
              <span className="tnum text-ink-2">
                {node.hasGhost ? `还差 ${Math.round(node.ghostRatio * 100)}%` : '已满足'}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <p className="mt-1 text-100 text-ink-3">{summary.label}</p>
      {layout.truncated > 0 ? (
        <p className="mt-1 text-[11px] text-ink-3">另有 {layout.truncated} 份食材未在图中显示</p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 单份食材                                                            */
/* ------------------------------------------------------------------ */

/**
 * 一份食材 = 一个"份量块"，由三层叠加而成（语义与 S1 的配重片完全一致）：
 *
 *   ① **幽灵框**（永远满高，线框 + 半透明深灰）——"这一份应该有多大"
 *   ② **缺口层**（线框里比幽灵矮的那部分，深灰半透明）——"还差多少"
 *   ③ **实体层**（已满足部分，不透明 + 轻微自发光）——"已经有多少"
 *
 * 规格 §16.1「缺失 ≠ 零」的关键就在这：缺口不是画成 0 或留空，
 * 而是画成**满高线框里未被填满的那一段**，用户一眼能读出"差多少"。
 */
function FoodPart({ node }: { node: FoodGapNode }) {
  const groupRef = React.useRef<Group>(null);
  const solidRef = React.useRef<Group>(null);
  const ghostRef = React.useRef<Group>(null);

  // 三个层的目标比例（0 表示该层不存在，用 0.0001 避免 three 的奇异矩阵）
  const solidTarget = Math.max(node.solidRatio, 0.0001);
  const ghostTarget = Math.max(node.ghostRatio, 0.0001);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // ① 炸开位移：数据变化 / 首帧入场都走弹簧收敛，不跳变
    const targetX = node.restPosition[0] + node.explodeOffset[0];
    const targetY = node.restPosition[1] + node.explodeOffset[1];
    const targetZ = node.restPosition[2] + node.explodeOffset[2];

    const nextX = converge(group.position.x, targetX, delta, 4.5);
    const nextY = converge(group.position.y, targetY, delta, 4.5);
    const nextZ = converge(group.position.z, targetZ, delta, 4.5);

    const settledX = isConverged(nextX, targetX);
    const settledY = isConverged(nextY, targetY);
    const settledZ = isConverged(nextZ, targetZ);
    group.position.set(settledX ? targetX : nextX, settledY ? targetY : nextY, settledZ ? targetZ : nextZ);

    // ② 实体层高度
    const solid = solidRef.current;
    let solidSettled = true;
    if (solid) {
      const next = converge(solid.scale.y, solidTarget, delta, 5);
      solidSettled = isConverged(next, solidTarget, 0.004);
      solid.scale.set(1, solidSettled ? solidTarget : Math.max(next, 0.0001), 1);
    }

    // ③ 缺口层高度（幽灵层本身始终满高，见渲染部分）
    const ghost = ghostRef.current;
    let ghostSettled = true;
    if (ghost) {
      const next = converge(ghost.scale.y, ghostTarget, delta, 5);
      ghostSettled = isConverged(next, ghostTarget, 0.004);
      ghost.scale.set(1, ghostSettled ? ghostTarget : Math.max(next, 0.0001), 1);
      ghost.visible = node.hasGhost;
    }

    // 三者全部收敛 → 停 invalidate（frameloop="demand" 的关键，静止时不烧电）
    if (!(settledX && settledY && settledZ && solidSettled && ghostSettled)) state.invalidate();
  });

  return (
    <>
      {/* 引线：从盘心连到部件内缘（规格 S2「+ 连线」）。用细圆柱而不是 Line，省一个材质 */}
      {node.hasGhost ? (
        <mesh position={leaderMidpoint(node)} rotation={[0, leaderYaw(node), 0]}>
          <cylinderGeometry args={[0.006, 0.006, leaderLength(node), 6]} />
          <meshStandardMaterial color="#64748B" transparent opacity={0.5} metalness={0.2} roughness={0.8} />
        </mesh>
      ) : null}

      <group ref={groupRef} position={node.restPosition}>
        {/* ① 幽灵框：整份食材的"应有体积"，永远满高 */}
        <mesh position={[0, FULL_HEIGHT / 2, 0]} scale={node.scale}>
          <boxGeometry args={[0.3, FULL_HEIGHT, 0.3]} />
          <meshStandardMaterial
            color="#94A3B8"
            wireframe
            metalness={0.1}
            roughness={0.85}
            transparent
            opacity={node.hasGhost ? 0.45 : 0.2}
          />
        </mesh>

        {/* ③ 实体层：已满足的部分，从盘面往上长 */}
        <group ref={solidRef} position={[0, 0.02, 0]} scale={[1, solidTarget, 1]}>
          <mesh position={[0, FULL_HEIGHT / 2, 0]}>
            <boxGeometry args={[0.3, FULL_HEIGHT, 0.3]} />
            <meshStandardMaterial
              color={node.color}
              metalness={0.5}
              roughness={0.3}
              // 不用 EffectComposer 的前提下，用材质自发光近似"Bloom 感"
              emissive={node.color}
              emissiveIntensity={node.tier === 'satisfied' ? 0.24 : 0.12}
            />
          </mesh>
        </group>

        {/* ② 缺口层：线框里未填满的那段，深灰半透明 —— 规格 §16.1「缺失 ≠ 零」 */}
        {node.hasGhost ? (
          <group ref={ghostRef} position={[0, 0.02, 0]} scale={[1, ghostTarget, 1]}>
            <mesh position={[0, FULL_HEIGHT / 2, 0]}>
              <boxGeometry args={[0.3, FULL_HEIGHT, 0.3]} />
              <meshStandardMaterial
                color="#4A5568"
                metalness={0.15}
                roughness={0.8}
                transparent
                opacity={0.55}
              />
            </mesh>
          </group>
        ) : null}
      </group>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 引线几何（纯计算，抽出来是为了让 FoodPart 的 useFrame 保持干净）    */
/* ------------------------------------------------------------------ */

function leaderLength(node: FoodGapNode): number {
  return Math.hypot(
    node.leaderEnd[0] - node.leaderStart[0],
    node.leaderEnd[1] - node.leaderStart[1],
    node.leaderEnd[2] - node.leaderStart[2],
  );
}

function leaderMidpoint(node: FoodGapNode): [number, number, number] {
  return [
    (node.leaderStart[0] + node.leaderEnd[0]) / 2,
    (node.leaderStart[1] + node.leaderEnd[1]) / 2,
    (node.leaderStart[2] + node.leaderEnd[2]) / 2,
  ];
}

/** 圆柱默认沿 +Y，绕 Y 转 yaw 让它躺平指向目标（水平偏移为主，俯仰可忽略） */
function leaderYaw(node: FoodGapNode): number {
  return Math.atan2(node.leaderEnd[0] - node.leaderStart[0], node.leaderEnd[2] - node.leaderStart[2]) + Math.PI / 2;
}
