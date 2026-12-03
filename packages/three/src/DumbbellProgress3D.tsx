'use client';

/**
 * S1 · 3D 配重哑铃主卡（规格 §16.2 S1；第 19 章 B1/B2 升级）
 *
 * 规则（严格照规格）：
 *  - **片数 = 今日热量完成度**：完成的片是实体金属，未达成的片是"幽灵"（半透明线框）
 *  - 唯一 Canvas（规格 §16.4①：绝不一个页面多个 Canvas）
 *  - `frameloop="demand"`：不常驻渲染，只在数据变化时补帧（省电）
 *  - **放弃 EffectComposer 后期链**（§16.4：与 View 多视口互斥，本项目选 View）
 *  - 只消费 `VisualDataSet`，不读库、不调 API（§5.4⑤ 数据与渲染分离）
 *  - 必须由调用方用 `next/dynamic` 懒加载，绝不进首屏 bundle（§5.4①）
 *
 * ── 第 19 章加进来什么（B1 / B2）────────────────────────────────────
 *  B1 材质与光  ：`createStudioLighting` 三点光 + PMREM 环境（只烘一次）；
 *                 杠铃杆 = 不锈钢（拉丝贴图仅 high 档），配重片 = 铸铁，
 *                 未达成 = 幽灵材质；下方 `ContactShadow` 接地柔影
 *  B1 装配动画  ：配重片点亮时从四周飞入装配（临界阻尼弹簧 + 逐片错峰）
 *  B2 S7 汇聚   ：首次进入时数百光粒汇聚成三环 → 落定后转交常驻 Sparkles。
 *                 **挂在同一个 Canvas 里**（§16.4① 的单 Canvas 纪律），
 *                 位置在哑铃背后（z 更远、半径更大），读作光环而不是抢戏
 *  降级         ：richness=calm / reduced-motion / 非首访 → 不播动画，
 *                 三环以静态构图呈现（§19.1②「calm = 静态构图」）
 */

import * as React from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import type { Group, Mesh } from 'three';
import { clamp01, MAX_PLATES_PER_SIDE, plateSummary } from './plate-summary.ts';
import type { VisualDataSet } from './types';
import { detectCapability } from './capability.ts';
import { is3dEnabled } from './flag.ts';
import {
  prefersReducedMotion,
  qualityFromRichness,
  resolveRichness,
  type MaterialQuality,
  type RichnessTier,
} from './richness.ts';
import {
  createBrushedSteelMaterial,
  createCastIronMaterial,
  createGhostMaterial,
  createStudioLighting,
  type StudioLightingRig,
} from './materials.ts';
import { ContactShadow } from './scenes/ContactShadow.tsx';
import { GatheringRings, useGatheringIntro } from './scenes/GatheringRings.tsx';
import {
  flightOrigin,
  spreadAngles,
  springPose,
  staggerDelay,
  type Vec3Tuple,
} from './assembly-animation.ts';

interface DumbbellProgress3DProps {
  data: VisualDataSet;
  className?: string;
  /** 画布高度（px）；宽度自适应 */
  height?: number;
}

export function DumbbellProgress3D({ data, className, height = 240 }: DumbbellProgress3DProps) {
  const completion = clamp01(data.calorie.completion);

  // 片数按完成度分配：0% → 0 片，100% → 满片
  const achievedPerSide = Math.round(completion * MAX_PLATES_PER_SIDE);

  // 华丽档位：客户端探测一次（SSR 一律 standard，避免水合不一致）。
  // 宿主（VisualProgressCard）已经探过一次并决定要不要渲染 3D，
  // 这里再探是为了拿到**材质/灯光的画质档**—— 两者回答的不是同一个问题。
  const [tier, setTier] = React.useState<RichnessTier>('standard');
  React.useEffect(() => {
    const capability = detectCapability();
    setTier(
      resolveRichness({
        flagOn: is3dEnabled(),
        tier: capability.tier,
        reducedMotion: prefersReducedMotion(),
      }),
    );
  }, []);

  const quality: MaterialQuality = qualityFromRichness(tier);

  // 已经走到这里说明 3D 是开的、设备也支持 → enabled / canRender3d 直接给 true
  const intro = useGatheringIntro({ enabled: true, canRender3d: true, tier });

  return (
    <div className={className} style={{ height }} aria-label="今日热量完成度三维配重图" role="img">
      <Canvas
        // 需求帧率：只在需要时渲染（规格 §5.4 / §16.4 性能红线）
        frameloop="demand"
        // DPR 上限 2：再高对观感没帮助，只会拖慢低端机
        dpr={[1, 2]}
        camera={{ position: [0, 1.15, 4.2], fov: 42 }}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <color attach="background" args={['#111826']} />

        {/* B1 影棚三点光 + PMREM 环境（只烘一次，之后零逐帧成本） */}
        <StudioLights quality={quality} />

        {/* B2 S7 汇聚开场：挂在同一 Canvas 内，环更大、位置更靠后 → 读作光环 */}
        <group position={[0, 0, -1.9]}>
          <GatheringRings tier={tier} controller={intro} ringRadii={[2.05, 1.55, 1.0]} count={220} />
        </group>

        <BarbellGroup achievedPerSide={achievedPerSide} quality={quality} />

        {/* B1 接地柔影：贴地、不写深度、不投影 */}
        <ContactShadow quality={quality} radius={1.9} position={[0, -0.68, 0]} />

        <gridHelper args={[12, 24, '#1A2334', '#151D2B']} position={[0, -0.72, 0]} />
      </Canvas>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 影棚灯光（B1）                                                        */
/* ------------------------------------------------------------------ */

function StudioLights({ quality }: { quality: MaterialQuality }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);

  const rig = React.useMemo<StudioLightingRig>(
    () =>
      createStudioLighting({
        quality,
        renderer: gl,
        scene,
        // 低端档不投影：省一整个 shadow pass（接触影由 ContactShadow 补）
        shadows: quality !== 'low',
      }),
    [quality, gl, scene],
  );

  // 卸载即释放：PMREM 的 render target 不手动 dispose 会一直占显存
  React.useEffect(() => () => rig.dispose(), [rig]);

  return <primitive object={rig.group} />;
}

/* ------------------------------------------------------------------ */
/* 哑铃本体                                                            */
/* ------------------------------------------------------------------ */

function BarbellGroup({ achievedPerSide, quality }: { achievedPerSide: number; quality: MaterialQuality }) {
  const groupRef = React.useRef<Group>(null);

  // 目标旋转角度（用户完成度变化时轻微转一下，作为"有反馈"的暗示）
  const targetRotation = React.useMemo(() => -0.35 + achievedPerSide * 0.06, [achievedPerSide]);

  // B1：不锈钢杆（拉丝贴图只有 high 档才生成）
  const barMaterial = React.useMemo(() => createBrushedSteelMaterial(quality), [quality]);
  React.useEffect(() => () => barMaterial.dispose(), [barMaterial]);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // 缓慢自转：极低速度，避免持续抢 GPU
    group.rotation.y += delta * 0.12;

    // 俯仰角向目标值弹簧收敛；收敛到位后停止请求新帧（demand 模式的关键）
    const next = group.rotation.x + (targetRotation - group.rotation.x) * Math.min(delta * 6, 1);
    const settled = Math.abs(next - targetRotation) < 0.0005;
    group.rotation.x = settled ? targetRotation : next;
    if (!settled) state.invalidate();
  });

  const platePositions = Array.from({ length: MAX_PLATES_PER_SIDE }, (_, index) => index);

  return (
    <group ref={groupRef} rotation={[targetRotation, 0, 0]} position={[0, 0.08, 0]}>
      {/* 杠身 */}
      <mesh rotation={[0, 0, Math.PI / 2]} castShadow={false}>
        <cylinderGeometry args={[0.055, 0.055, 3.1, 20]} />
        <primitive object={barMaterial} attach="material" />
      </mesh>

      {/* 两侧配重片：镜像摆放 */}
      {[1, -1].map((side) => (
        <group key={side} position={[side * 1.05, 0, 0]}>
          {platePositions.map((index) => (
            <Plate
              key={index}
              offset={index * 0.13}
              side={side}
              index={index}
              achieved={index < achievedPerSide}
              quality={quality}
            />
          ))}
        </group>
      ))}
    </group>
  );
}

interface PlateProps {
  offset: number;
  side: number;
  /** 在整侧 6 片里的序号（决定错峰延迟与起飞角） */
  index: number;
  achieved: boolean;
  quality: MaterialQuality;
}

/** 单片配重：达成 = 铸铁实体；未达成 = 幽灵线框；点亮时飞入装配 */
function Plate({ offset, side, index, achieved, quality }: PlateProps) {
  const meshRef = React.useRef<Mesh>(null);

  // B1 材质库：铁 / 幽灵 两种，切换时整块换（物性不该被动画篡改）
  const ironMaterial = React.useMemo(() => createCastIronMaterial(quality), [quality]);
  const ghostMaterial = React.useMemo(() => createGhostMaterial(quality), [quality]);
  React.useEffect(() => {
    return () => {
      ironMaterial.dispose();
      ghostMaterial.dispose();
    };
  }, [ironMaterial, ghostMaterial]);

  const material = achieved ? ironMaterial : ghostMaterial;

  // 装配位与起飞位（纯函数算，组件只负责播放）
  const slot = React.useMemo<Vec3Tuple>(() => [side * offset, 0, 0], [side, offset]);
  const origin = React.useMemo<Vec3Tuple>(
    () => flightOrigin(slot, spreadAngles(MAX_PLATES_PER_SIDE)[index] ?? 0, 3.2),
    [slot, index],
  );

  // 飞行状态：挂载时已达成 → 播；中途被点亮 → 再播一次
  const flight = React.useRef<{ t: number } | null>(null);
  React.useEffect(() => {
    if (achieved) flight.current = { t: 0 };
  }, [achieved]);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dt = Number.isFinite(delta) ? delta : 0;

    // ① 飞入装配：弹簧走完才交给下面的常态过渡
    const flying = flight.current;
    if (flying) {
      flying.t += dt;
      // 逐片错峰：第 index 片晚 55ms 起步，总量封顶 0.42s
      const local = Math.max(0, flying.t - staggerDelay(index));
      const pose = springPose(local, { from: origin, to: slot });
      mesh.position.set(pose.position[0], pose.position[1], pose.position[2]);
      mesh.rotation.y = pose.rotation[1];
      mesh.scale.setScalar(pose.scale);
      material.opacity = pose.opacity;
      material.transparent = material.opacity < 0.99;

      if (pose.settled) {
        flight.current = null;
        mesh.position.set(slot[0], slot[1], slot[2]);
        mesh.rotation.y = 0;
      } else {
        state.invalidate();
        return;
      }
    }

    // ② 达成/未达成之间平滑过渡（避免布尔切换时的"跳变"）
    const targetScale = achieved ? 1 : 0.82;
    const targetOpacity = achieved ? 1 : 0.22;

    const nextScale = mesh.scale.x + (targetScale - mesh.scale.x) * Math.min(dt * 5, 1);
    const nextOpacity = material.opacity + (targetOpacity - material.opacity) * Math.min(dt * 5, 1);

    const settled = Math.abs(nextScale - targetScale) < 0.002 && Math.abs(nextOpacity - targetOpacity) < 0.002;

    mesh.scale.setScalar(settled ? targetScale : nextScale);
    material.opacity = settled ? targetOpacity : nextOpacity;
    material.transparent = material.opacity < 0.99;

    if (!settled) state.invalidate();
  });

  return (
    <mesh ref={meshRef} position={[slot[0], slot[1], slot[2]]} rotation={[0, 0, Math.PI / 2]}>
      <cylinderGeometry args={[0.34, 0.34, 0.085, 28]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}

/* ------------------------------------------------------------------ */
/* 供外部使用的小工具                                                  */
/* ------------------------------------------------------------------ */

/**
 * 片数换算与完成度夹取统一放在 `plate-summary.ts`，
 * 这样服务端（页面里的无障碍文案）与客户端（2D/3D 两种呈现）用的是同一套口径。
 */
export { clamp01, MAX_PLATES_PER_SIDE, plateSummary };
