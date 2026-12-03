'use client';

/**
 * B3 · 轨迹飘带（规格 §19.2「运动详情 /workouts/[id]」行）
 *
 * 规格：「**3D 轨迹飘带**：GPX 路线拉成发光丝带
 * （`TubeGeometry` + **顶点色 = 配速**），**相机缓慢环绕**；
 * **无 GPX 时用心率飘带**」。技术栏写的是 `three TubeGeometry`，
 * 2D 降级 = 现有的 Leaflet 地图（由页面层负责切换）。
 *
 * ── 四要素登记（规格 §19.1 第 4 条）────────────────────────────────
 *  挂载点：运动详情页轨迹卡（**该页唯一的主角效果**）
 *  数据语义：GPX 轨迹点 → 米制投影 → 发光管道；顶点色 = 配速档（越红越快）
 *  代价：220 管段 × 8 径向 = 3504 三角面；draw call 2（管体 + 外发光壳）
 *        **相机环绕需要常驻帧 → 只在本组件 `orbit` 为真时开，默认仅 full 档**
 *  降级替身：calm 档 / 无轨迹且无心率 → 静态 DOM 摘要卡，不建 Canvas
 * ────────────────────────────────────────────────────────────────
 *
 * 关于"相机缓慢环绕"与 `frameloop="demand"`（规格 §16.4③）：
 *  环绕是**停不下来的动画**，和"静止场景不烧电"直接冲突。本组件的取舍是：
 *   - `orbit` 默认只在 `quality === 'full'` 时打开，并且
 *     **默认只转 `orbitDurationMs`（12 秒）就停下**（转完停 invalidate）；
 *   - standard 档完全不环绕，只做一次"落到 3/4 视角"的收敛动画然后停。
 *  这是规格 §19.5 B3 允许的那句话的落实方式：
 *  「该效果需要常驻帧 → 仅在 full 档开启」，而且能不常驻就不常驻。
 *
 * 其余硬约束与 S1–S6 一致：程序化几何、不用 EffectComposer、DPR ≤2。
 */

import * as React from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { AdditiveBlending, BackSide, BufferAttribute, CatmullRomCurve3, TubeGeometry, Vector3 } from 'three';
import type { Group, PerspectiveCamera } from 'three';
import {
  buildHeartRibbon,
  buildRouteRibbon,
  formatPaceLabel,
  ribbonTubeColors,
  routeRibbonSummary,
  RIBBON_PACE_BANDS,
  type RibbonPoint,
  type RouteRibbon,
} from './route-ribbon.ts';
import { converge, isConverged } from './converge.ts';
import { allowsCanvas, allowsContinuousFrames, type EffectQuality } from './quality.ts';

export interface RouteRibbon3DProps {
  /** GPX 轨迹点；没有就传空数组并给 `heart`，走"心率飘带" */
  points: ReadonlyArray<RibbonPoint>;
  /** 无 GPX 时的心率序列（规格原话：无 GPX 时用心率飘带） */
  heart?: ReadonlyArray<{ bpm: number }>;
  className?: string;
  height?: number;
  /** 华丽档；calm 走静态替身。默认 standard */
  quality?: EffectQuality;
  /**
   * 相机是否缓慢环绕（**需要常驻帧**）。
   * 默认 = `quality === 'full'`，即只在 full 档开。
   */
  orbit?: boolean;
  /** 环绕持续多久（毫秒）后自动停下；0 = 一直转（会一直 invalidate） */
  orbitDurationMs?: number;
  /** 管道半径（世界单位） */
  tubeRadius?: number;
}

export function RouteRibbon3D({
  points,
  heart,
  className,
  height = 260,
  quality = 'standard',
  orbit,
  orbitDurationMs = 12000,
  tubeRadius = 0.045,
}: RouteRibbon3DProps) {
  const ribbon = React.useMemo(() => {
    const route = buildRouteRibbon(points);
    if (route.hasData) return route;
    // 规格：无 GPX 时用心率飘带（不是留空，是换一种有信息量的画法）
    return buildHeartRibbon(heart);
  }, [points, heart]);

  const summary = React.useMemo(() => routeRibbonSummary(ribbon), [ribbon]);

  // full 档才默认开环绕：常驻帧是 full 的特权（规格 §19.5 B3）
  const shouldOrbit = orbit ?? (quality === 'full' && allowsContinuousFrames(quality));

  if (!allowsCanvas(quality) || !ribbon.hasData) {
    return <RouteRibbonStatic ribbon={ribbon} summary={summary} className={className} />;
  }

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 1.5, 3.4], fov: 44 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          {/* 丝带是自发光体（meshBasicMaterial），灯光只用来照外面的光壳 */}
          <ambientLight intensity={0.8} />
          <directionalLight position={[3, 5, 3]} intensity={0.9} />

          <Ribbon ribbon={ribbon} radius={tubeRadius} />
          <OrbitCamera enabled={shouldOrbit} durationMs={orbitDurationMs} radius={ribbon.radius} />

          <gridHelper args={[7, 14, '#1A2334', '#151D2B']} position={[0, -1.1, 0]} />
        </Canvas>
      </div>

      {ribbon.source === 'route' ? (
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-100 text-ink-3">
          {RIBBON_PACE_BANDS.map((band) => (
            <li key={band.id} className="inline-flex items-center gap-1">
              <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: band.color }} />
              {band.label}
            </li>
          ))}
        </ul>
      ) : null}

      <p className="mt-1 text-100 text-ink-3">{summary}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 丝带本体                                                            */
/* ------------------------------------------------------------------ */

/**
 * 两层同心管道：
 *  ① **管体**：`meshBasicMaterial` + 顶点色 —— 不吃灯光，看起来就是"自己在发光"，
 *    这是不用 EffectComposer（§16.4②）的前提下最接近"Bloom"的做法
 *  ② **光壳**：放大 2.2 倍的同一条管道，只画背面 + 加法混合 → 一圈柔光，
 *    比真辉光便宜两个数量级（多 1 个 draw call、3504 个三角面）
 */
function Ribbon({ ribbon, radius }: { ribbon: RouteRibbon; radius: number }) {
  const groupRef = React.useRef<Group>(null);

  const { geometry, haloGeometry } = React.useMemo(() => {
    const curve = new CatmullRomCurve3(
      ribbon.path.map(([x, y, z]) => new Vector3(x, y, z)),
      false,
      'centripetal',
      // centripetal：GPS 点常有密集重采样，这种参数化不会在急弯处自交出毛刺
      0.5,
    );
    const tubularSegments = Math.max(ribbon.path.length - 1, 1);
    const radialSegments = 8;

    const buildTube = (tubeRadius: number) => {
      // TubeGeometry 是 three 自带的程序化几何，不需要任何外部资产
      const tube = new TubeGeometry(curve, tubularSegments, tubeRadius, radialSegments, false);
      const colors = ribbonTubeColors(ribbon, tubularSegments, radialSegments);
      tube.setAttribute('color', new BufferAttribute(colors, 3));
      return tube;
    };

    return { geometry: buildTube(radius), haloGeometry: buildTube(radius * 2.2) };
  }, [ribbon, radius]);

  // 几何体是手动 new 出来的，卸载时要自己释放（R3F 只自动释放 JSX 声明的）
  React.useEffect(
    () => () => {
      geometry.dispose();
      haloGeometry.dispose();
    },
    [geometry, haloGeometry],
  );

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // 入场：丝带整体从 0 长到 1，收敛后停 invalidate（standard 档到此为止）
    const target = 1;
    const next = converge(group.scale.x, target, delta, 3.5);
    const settled = isConverged(next, target, 0.004);

    group.scale.setScalar(settled ? target : Math.max(next, 0.001));
    if (!settled) state.invalidate();
  });

  return (
    <group ref={groupRef} scale={0.001}>
      <mesh geometry={geometry}>
        <meshBasicMaterial vertexColors toneMapped={false} />
      </mesh>

      {/* 外发光壳：只画背面 + 加法混合，避免和管体自身做深度打架 */}
      <mesh geometry={haloGeometry}>
        <meshBasicMaterial
          vertexColors
          toneMapped={false}
          transparent
          opacity={0.16}
          side={BackSide}
          blending={AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* 相机：缓慢环绕（full 档）或一次性落位（standard 档）                  */
/* ------------------------------------------------------------------ */

const ORBIT_SCRATCH = new Vector3();

/**
 * 相机环绕。
 *
 * ⚠️ 这一段是**本包唯一会持续 invalidate 的地方**，而且仅在 full 档开启：
 *  - `enabled=false`：只做一次"绕到 3/4 视角"的收敛，收敛后不再出帧；
 *  - `enabled=true`：绕 `durationMs` 毫秒后停下（`durationMs=0` 才真的常驻）。
 */
function OrbitCamera({
  enabled,
  durationMs,
  radius,
}: {
  enabled: boolean;
  durationMs: number;
  radius: number;
}) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera;
  const elapsedRef = React.useRef(0);
  const angleRef = React.useRef(0);

  // 相机站位的距离：按轨迹包围半径给，小轨迹不会被推出画面
  const distance = Math.max(radius * 2.4, 3.2);
  const elevation = Math.max(radius * 1.5, 1.4);

  useFrame((state, delta) => {
    const targetAngle = Math.PI * 0.28;
    const step = delta * 0.22; // 每秒约 0.22 弧度 —— "缓慢"环绕

    if (!enabled) {
      // standard 档：只落位一次，收敛后就不再 invalidate（静止场景不烧电）
      const next = converge(angleRef.current, targetAngle, delta, 3);
      const settled = isConverged(next, targetAngle, 0.004);
      angleRef.current = settled ? targetAngle : next;
      if (!settled) state.invalidate();
    } else {
      // full 档：环绕 durationMs 后自行停止（durationMs = 0 才真的常驻帧）
      if (durationMs > 0) {
        elapsedRef.current += delta * 1000;
        if (elapsedRef.current >= durationMs) return;
      }
      angleRef.current += step;
      state.invalidate();
    }

    const angle = angleRef.current;
    ORBIT_SCRATCH.set(Math.sin(angle) * distance, elevation, Math.cos(angle) * distance);
    camera.position.copy(ORBIT_SCRATCH);
    camera.lookAt(0, 0, 0);
  });

  return null;
}

/* ------------------------------------------------------------------ */
/* 降级替身：静态 DOM（零 WebGL）                                       */
/* ------------------------------------------------------------------ */

function RouteRibbonStatic({
  ribbon,
  summary,
  className,
}: {
  ribbon: RouteRibbon;
  summary: string;
  className?: string;
}) {
  const pace = ribbon.durationS > 0 && ribbon.distanceKm > 0 ? ribbon.durationS / ribbon.distanceKm : null;

  return (
    <div className={className}>
      <div
        className="relative flex flex-col justify-center gap-2 overflow-hidden rounded-lg px-4 py-3"
        style={{ height: 260 }}
        role="img"
        aria-label={summary}
      >
        <div
          style={{ background: 'linear-gradient(135deg, var(--c-surface-deep), var(--c-surface-deep-2))' }}
          className="absolute inset-0"
          aria-hidden
        />

        <div className="relative text-center">
          {ribbon.hasData ? (
            <>
              <p className="tnum text-500 font-semibold text-white">
                {ribbon.distanceKm > 0 ? `${ribbon.distanceKm} 公里` : `${ribbon.pointCount} 个心率采样`}
              </p>
              <p className="mt-0.5 text-100 text-white/60">
                {pace != null ? `平均配速 ${formatPaceLabel(pace)} /公里` : '本次训练没有轨迹数据'}
                {ribbon.elevationGainM > 0 ? ` · 爬升 ${ribbon.elevationGainM} 米` : ''}
              </p>
            </>
          ) : (
            <p className="text-100 text-white/60">本次训练没有轨迹或心率数据</p>
          )}
        </div>
      </div>

      <p className="mt-2 text-100 text-ink-3">{summary}</p>
    </div>
  );
}
