'use client';

/**
 * B2 · 残影（three 原生实现，替代 drei `<Trail>`）
 *
 * 槽位与透明度衰减的纯算法在 `scenes/trail.ts`；本文件负责两件事：
 *  ① 把 children 克隆成 N 份半透明副本；
 *  ② 每帧把环形历史里读到的位姿写进这些副本，并判断"何时可以停止出帧"。
 *
 * ── 为什么是"克隆副本"而不是 drei 的 ribbon ───────────────────────────
 *  drei 的 Trail 每帧重建一条 ribbon 的 BufferAttribute（逐帧显存上传）。
 *  而规格 §19.3 S8 要的感知是「残影**拉长**」—— 一串渐渐淡去的副本就够了，
 *  不需要几何连续的带子。副本方案每帧只做 N 次矩阵写入，**零上传、零 GC**。
 *
 * ── 代价为什么钉得这么死 ─────────────────────────────────────────────
 *  **每个副本 = 1 次 draw call**（对比：260 粒 Sparkles 也才 1 次）。
 *  所以上限由 `TRAIL_BUDGET` 钉在 standard 4 / full 6，
 *  任何超预算的配置都被**静默压回去**，而不是照单全收。
 *
 * ── 已知边界（如实写明，不是漏做）────────────────────────────────────
 *  副本是挂载那一刻从 children **克隆**出来的，之后 children 的结构变化
 *  不会自动同步；需要重建时改 `resetKey`。S8 的内容是固定的哑铃，够用。
 *
 * ── frameloop="demand" 下的停帧契约 ──────────────────────────────────
 *  `active=false` 或主体连续静止 → 残影全隐并停止 `invalidate()`：
 *  静止的东西不该继续留影，也不该继续要帧。
 *
 * ── 降级替身 ─────────────────────────────────────────────────────────
 *  calm 档 / slots 为 0 / 克隆失败 → **直接渲染原 children**，不加任何副本。
 */

import * as React from 'react';
import { useFrame } from '@react-three/fiber';
import { Group, Mesh, Object3D, type Material } from 'three';
import {
  createTrailBuffer,
  resolveTrailOptions,
  shouldSampleTrail,
  trailOpacity,
  trailSlotIndex,
  type TrailOptions,
  type TrailPose,
} from './trail.ts';
import { TRAIL_BUDGET, trailBudget, type RichnessTier } from '../richness.ts';

export interface TrailProps extends TrailOptions {
  children: React.ReactNode;
  /** 华丽档位：决定副本上限 */
  tier?: RichnessTier;
  /** 是否正在运动（false 时残影全隐，且不写历史） */
  active?: boolean;
  /** 残影强度 0~1（乘在最亮那个副本的不透明度上） */
  gain?: number;
  /** children 结构变化时改这个值，触发重建副本 */
  resetKey?: string | number;
}

/** 判定"主体已经静止"的阈值：位移 <1e-4 且四元数变化 <1e-5 视作没动 */
const STILL_POSITION_EPS = 1e-4;
const STILL_QUATERNION_EPS = 1e-5;

export function Trail({ children, tier = 'standard', active = true, gain = 1, resetKey, ...options }: TrailProps) {
  const resolved = resolveTrailOptions(options);
  const slots = trailBudget(resolved.slots, tier);

  const sourceRef = React.useRef<Group>(null);
  const [ghosts, setGhosts] = React.useState<Object3D[]>([]);

  // 历史环形缓冲 + 游标 + 已填格数（全是 ref：改它们不该触发重渲染）
  const history = React.useRef<TrailPose[]>([]);
  const cursor = React.useRef(0);
  const filled = React.useRef(0);
  const lastSampleAt = React.useRef(-1);
  const stillFrames = React.useRef(0);

  React.useEffect(() => {
    history.current = createTrailBuffer(slots);
    cursor.current = 0;
    filled.current = 0;
    lastSampleAt.current = -1;
    stillFrames.current = 0;
  }, [slots]);

  // layout 阶段克隆：此时 children 已挂载、sourceRef 已填充，
  // 且克隆发生在首次绘制之前 → 不会看到"闪一下没有残影"
  React.useLayoutEffect(() => {
    const source = sourceRef.current;
    if (!source || slots <= 0 || TRAIL_BUDGET[tier] <= 0) {
      setGhosts([]);
      return;
    }

    const clones: Object3D[] = [];
    for (let i = 0; i < slots; i += 1) clones.push(prepareGhost(source.clone(true)));
    setGhosts(clones);

    return () => {
      for (const ghost of clones) disposeGhost(ghost);
      setGhosts([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, tier, resetKey]);

  useFrame((state) => {
    const source = sourceRef.current;
    if (!source || !active || ghosts.length === 0) {
      setGhostVisible(ghosts, false);
      return;
    }

    const now = state.clock.elapsedTime;
    let didSample = false;

    if (shouldSampleTrail(now, lastSampleAt.current, resolved.intervalSec)) {
      lastSampleAt.current = now;
      didSample = recordPose(source);
    }

    // 连续几次采样都没动起来 → 认为已经静止：收掉残影并停止出帧
    stillFrames.current = didSample ? 0 : stillFrames.current + 1;
    if (stillFrames.current > 2) {
      setGhostVisible(ghosts, false);
      return;
    }

    applyHistory(ghosts, resolved.fade, Math.max(0, Math.min(1, gain)));

    // 还需要下一帧才能继续留影（§16.4③：只有确实还在动的时候才要帧）
    state.invalidate();
  });

  /**
   * 把主体当前的位姿写进历史环形缓冲。
   *
   * @returns 这次采样相对上一格是否真的动了 —— "没动"是停止出帧的唯一依据
   *
   * 注意用的是**父级局部位姿**：副本与主体挂在同一个父节点下，
   * 用局部值就足够对齐，还能省掉每帧一次矩阵分解。
   */
  function recordPose(source: Group): boolean {
    const total = history.current.length;
    if (total === 0) return false;

    const p = source.position;
    const q = source.quaternion;
    const s = source.scale;

    const writeAt = ((cursor.current % total) + total) % total;
    const previous = filled.current > 0 ? history.current[((writeAt - 1) % total + total) % total] : undefined;

    let moved = true;
    if (previous) {
      moved =
        Math.abs(previous.position[0] - p.x) > STILL_POSITION_EPS ||
        Math.abs(previous.position[1] - p.y) > STILL_POSITION_EPS ||
        Math.abs(previous.position[2] - p.z) > STILL_POSITION_EPS ||
        Math.abs(previous.quaternion[0] - q.x) > STILL_QUATERNION_EPS ||
        Math.abs(previous.quaternion[1] - q.y) > STILL_QUATERNION_EPS ||
        Math.abs(previous.quaternion[2] - q.z) > STILL_QUATERNION_EPS ||
        Math.abs(previous.quaternion[3] - q.w) > STILL_QUATERNION_EPS;
    }

    // 直接写环形缓冲里那一格的对象：运行时零分配（§16.4③ 禁止每帧 new）
    const slot = history.current[writeAt];
    if (slot) {
      slot.position[0] = p.x;
      slot.position[1] = p.y;
      slot.position[2] = p.z;
      slot.quaternion[0] = q.x;
      slot.quaternion[1] = q.y;
      slot.quaternion[2] = q.z;
      slot.quaternion[3] = q.w;
      slot.scale[0] = s.x;
      slot.scale[1] = s.y;
      slot.scale[2] = s.z;
    }

    cursor.current = (writeAt + 1) % total;
    filled.current = Math.min(total, filled.current + 1);
    return moved;
  }

  /** 把历史写到每个副本：第 0 个最亮（紧跟主体），越旧越淡 */
  function applyHistory(targets: Object3D[], fade: number, strength: number): void {
    for (let i = 0; i < targets.length; i += 1) {
      const ghost = targets[i]!;
      const index = trailSlotIndex(i, cursor.current, filled.current, history.current.length);
      const pose = history.current[index];
      if (!pose) continue;

      ghost.position.set(pose.position[0], pose.position[1], pose.position[2]);
      ghost.quaternion.set(pose.quaternion[0], pose.quaternion[1], pose.quaternion[2], pose.quaternion[3]);
      ghost.scale.set(pose.scale[0], pose.scale[1], pose.scale[2]);
      ghost.visible = true;

      setGhostOpacity(ghost, trailOpacity(i, targets.length, fade, true) * strength);
    }
  }

  // calm 档 / slots=0 → ghosts 为空，这里照常渲染 children（降级替身就是"没有残影"）
  return (
    <>
      {ghosts.map((ghost, index) => (
        <primitive key={index} object={ghost} />
      ))}
      <group ref={sourceRef}>{children}</group>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 克隆、释放与透明度写入                                               */
/* ------------------------------------------------------------------ */

/**
 * 让副本具备"可被单独调透明度"的能力。
 *
 * 材质必须**逐副本克隆**：共享材质会让所有副本一起变透明，
 * 那样就分不出先后 —— 而"分得出先后"正是残影要表达的东西。
 */
function prepareGhost(clone: Object3D): Object3D {
  clone.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(cloneMaterial) : cloneMaterial(mesh.material);
  });
  return clone;
}

function cloneMaterial<T extends Material>(material: T): T {
  const next = material.clone() as T;
  next.transparent = true;
  next.depthWrite = false;
  return next;
}

/** 卸载时释放克隆出来的材质（几何体是与主体共享的，绝不能 dispose） */
function disposeGhost(ghost: Object3D): void {
  ghost.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) for (const material of mesh.material) material.dispose();
    else mesh.material?.dispose();
  });
}

function setGhostOpacity(ghost: Object3D, opacity: number): void {
  ghost.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material) continue;
      const target = material as Material & { opacity?: number };
      if (typeof target.opacity === 'number') target.opacity = opacity;
    }
  });
}

function setGhostVisible(ghosts: Object3D[], visible: boolean): void {
  for (const ghost of ghosts) ghost.visible = visible;
}

export default Trail;
