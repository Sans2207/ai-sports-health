'use client';

/**
 * S6 · 相机接力（规格 §16.2 S6）
 *
 * 规格：「换页相机从哑铃"飞"到下一场景，**零重建零黑帧**」，
 * 构成写的是「唯一 `<Canvas>` portal 到 body + `View` 多视口」。
 *
 * ── 本项目怎么落这条 ──────────────────────────────────────────────
 *  规格 §16.4① 的真正红线是**全站 1 个 `<Canvas>`**（多视口计算机位，
 *  底层是同一个 WebGL 上下文）。所以这里的 S6 **不是"同时渲染多个场景"**，
 *  而是：**一个 Canvas，同一时刻只挂载一个场景组件**，
 *  相机按 `buildCameraChoreography()` 产出的关键帧在场景之间飞。
 *
 *  为什么不用 `View` 多视口：
 *   `View` 要求场景常驻内存以便"随时切回"，而这四个场景的顶点数据都是
 *   一次性生成的（arc / heightfield / 炸开布局），常驻只是白占显存。
 *   真正的收益是"相机位置连续、不黑帧"，用一个 Canvas + 一次卸载/挂载
 *   就能拿到，代价却低得多。**这属于刻意的规格裁剪，README 里已写明。**
 *
 *  "零黑帧"怎么保证：
 *   场景切换发生在**关键帧的飞行段内**（`sampleChoreography` 在飞行途中
 *   就返回目的地场景），React 卸载旧组件、挂载新组件与相机插值同一帧完成，
 *   Canvas 本身从不销毁 → 没有重建，也就没有黑帧。
 *
 *  硬约束：
 *   - `frameloop="demand"`：飞行中持续 invalidate，整段放完就停
 *   - **不用 EffectComposer**（§16.4②，与 View 多视口互斥）
 *   - 相机位姿插值是纯函数（`camera-choreography.ts`），可在 node 里单测
 *   - 每个场景都带可访问摘要，切换时同步更新画布外的文案
 */

import * as React from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Vector3 } from 'three';
import {
  buildCameraChoreography,
  choreographySummary,
  sampleChoreography,
  type CameraChoreography,
  type CameraPose,
  type ChoreographyStep,
} from './camera-choreography.ts';

/** 一个可挂载的场景：id 与关键帧里的 `scene` 对应 */
export interface RelayScene {
  id: string;
  /** 场景内容（会被包在同一个 Canvas 里，同一时刻只挂一个） */
  render: React.ReactNode;
}

interface CameraRelay3DProps {
  scenes: readonly RelayScene[];
  /** 接力步骤（机位、时长、停留、文案） */
  steps: readonly ChoreographyStep[];
  className?: string;
  height?: number;
  /** 放完一遍后是否回到起点循环 */
  loop?: boolean;
  /** 起播前是否等待用户操作（无障碍：给用户一个开始按钮） */
  manualStart?: boolean;
}

export function CameraRelay3D({
  scenes,
  steps,
  className,
  height = 320,
  loop = false,
  manualStart = false,
}: CameraRelay3DProps) {
  // 编排是纯计算：steps 变了才重算
  const choreography = React.useMemo<CameraChoreography>(
    () => buildCameraChoreography(steps),
    [steps],
  );

  const sceneById = React.useMemo(() => new Map(scenes.map((scene) => [scene.id, scene])), [scenes]);

  // 当前应当挂载的场景 id（由 Canvas 内部的时钟驱动回传）
  const [activeSceneId, setActiveSceneId] = React.useState(() => steps[0]?.scene ?? '');
  const [started, setStarted] = React.useState(!manualStart);
  const [progressLabel, setProgressLabel] = React.useState(0);

  const activeScene = sceneById.get(activeSceneId);
  const summary = React.useMemo(() => choreographySummary(choreography), [choreography]);

  // 数据没到时不建 Canvas（规格 §16.4④ 的思路：宁可少一个特效也别画错的东西）
  if (steps.length === 0 || scenes.length === 0) {
    return (
      <div className={className}>
        <p className="text-100 text-ink-3">相机接力尚未编排场景</p>
      </div>
    );
  }

  return (
    <div className={className}>
      {/* 唯一 Canvas：全站只应有这一个（§16.4①） */}
      <div style={{ height }} role="img" aria-label={summary}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: steps[0]!.pose.position, fov: steps[0]!.pose.fov ?? 42 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          <ambientLight intensity={0.6} />
          <directionalLight position={[4, 6, 4]} intensity={1.5} />
          <directionalLight position={[-5, 2, -4]} intensity={0.45} color="#3B82F6" />

          <RelayStage
            choreography={choreography}
            sceneById={sceneById}
            loop={loop}
            running={started}
            onSceneChange={setActiveSceneId}
            onProgress={setProgressLabel}
          />
        </Canvas>
      </div>

      {/* 画布外的可访问文案：3D 给不了读屏信息，这里逐站播报 */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-100 text-ink-3">
        <span className="tnum">
          第 {Math.min(choreography.keyframes.length, progressLabel + 1)} / {choreography.keyframes.length} 站
        </span>
        <span>{summary}</span>
      </div>

      {manualStart && !started ? (
        <button
          type="button"
          className="mt-2 rounded-md border border-line px-3 py-1 text-100"
          onClick={() => setStarted(true)}
        >
          播放三维镜头
        </button>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 舞台：相机 + 同一时刻唯一的场景                                     */
/* ------------------------------------------------------------------ */

function RelayStage({
  choreography,
  sceneById,
  loop,
  running,
  onSceneChange,
  onProgress,
}: {
  choreography: CameraChoreography;
  sceneById: Map<string, RelayScene>;
  loop: boolean;
  running: boolean;
  onSceneChange: (sceneId: string) => void;
  onProgress: (keyframeIndex: number) => void;
}) {
  const camera = useThree((state) => state.camera);

  // 时间用 ref 存：改它不触发 React 重渲染（重渲染交给 onSceneChange）
  const clockRef = React.useRef(0);
  const sceneRef = React.useRef<string>(choreography.keyframes[0]?.scene ?? '');
  const indexRef = React.useRef(0);
  const finishedRef = React.useRef(false);

  // 换了一段编排就把时钟与"是否已放完"复位
  React.useEffect(() => {
    clockRef.current = 0;
    finishedRef.current = false;
    sceneRef.current = choreography.keyframes[0]?.scene ?? '';
    indexRef.current = 0;
    // 首帧把相机摆到第一站的起始机位（避免从默认位置"闪"一下）
    const first = choreography.keyframes[0];
    if (first) applyPose(camera, first.fromPose);
  }, [camera, choreography]);

  useFrame((state, delta) => {
    if (!running || finishedRef.current) return;

    const total = choreography.totalDurationMs;
    const nextTime = clockRef.current + delta * 1000;

    // 整段放完：标记收尾并停 invalidate（静止场景不烧电，§16.4③）
    if (!loop && nextTime >= total) {
      finishedRef.current = true;
      clockRef.current = total;

      const sample = sampleChoreography(choreography, total);
      applyPose(camera, sample.pose);
      if (sceneRef.current !== sample.scene) {
        sceneRef.current = sample.scene;
        onSceneChange(sample.scene);
      }
      return;
    }

    const time = loop && total > 0 ? nextTime % total : nextTime;
    clockRef.current = time;

    const sample = sampleChoreography(choreography, time);
    applyPose(camera, sample.pose);

    // 场景切换与相机插值发生在同一帧 → Canvas 从不销毁 → 零黑帧
    if (sceneRef.current !== sample.scene) {
      sceneRef.current = sample.scene;
      onSceneChange(sample.scene);
    }
    if (indexRef.current !== sample.keyframeIndex) {
      indexRef.current = sample.keyframeIndex;
      onProgress(sample.keyframeIndex);
    }

    state.invalidate();
  });

  // 同一时刻只渲染一个场景：这就是"一个页面最多一个 Canvas"的落点
  const scene = sceneById.get(sceneRef.current);

  return <>{scene ? scene.render : null}</>;
}

/**
 * 把纯函数算出的位姿写进 three 的相机。
 *
 * ⚠️ 刻意写成"模块级向量 + 零分配"：规格 §16.4③ 明确要求
 * `useFrame` 里禁止 `new Vector3()`（每帧分配是 GC 卡顿的头号来源）。
 */
const SCRATCH_POSITION = new Vector3();
const SCRATCH_TARGET = new Vector3();

function applyPose(camera: unknown, pose: CameraPose): void {
  const cam = camera as {
    position: Vector3;
    lookAt: (x: number, y: number, z: number) => void;
    fov?: number;
    updateProjectionMatrix?: () => void;
  };

  SCRATCH_POSITION.set(pose.position[0], pose.position[1], pose.position[2]);
  SCRATCH_TARGET.set(pose.target[0], pose.target[1], pose.target[2]);

  cam.position.copy(SCRATCH_POSITION);
  cam.lookAt(SCRATCH_TARGET.x, SCRATCH_TARGET.y, SCRATCH_TARGET.z);

  // fov 变了才更新投影矩阵（每帧调会白算一遍矩阵分解）
  if (pose.fov != null && cam.fov != null && Math.abs(cam.fov - pose.fov) > 0.001) {
    cam.fov = pose.fov;
    cam.updateProjectionMatrix?.();
  }
}
