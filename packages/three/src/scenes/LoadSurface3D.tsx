'use client';

/**
 * S5 · 训练负荷曲面（规格 §16.2 S5）＋ B3 升级（规格 §19.2「统计 /stats」行）
 *
 * 规格（§16.2 S5）：「近 30 天训练量 × 时间曲面，**隆起 = 高负荷日**」，
 * 构成是「程序化 heightfield + 顶点色」。挂载点是统计页。
 *
 * 规格（§19.2 统计行）的升级：**「顶点色蓝→红渐变 + 时间扫描线
 * （一道光面沿时间轴扫过，扫到之处隆起发光）」**，技术栏写的是
 * 「程序化着色器 uniform 动画」。
 *
 * ── 扫描线的四要素登记（规格 §19.1 第 4 条）────────────────────────
 *  挂载点：统计页 /stats 的 S5 负荷曲面（**该页唯一的主角效果**）
 *  数据语义：扫描位置 = 时间轴进度；扫到的地方隆起 + 发暖光，
 *           本身不承载新数据（是对已有曲面的"阅读引导"）
 *  代价：**三角面 58**（30 列 × 2 行 → 29 段 × 2 三角）、
 *        **draw call 32**（曲面 1 + 峰顶小柱 ≤30 + 网格 1）；
 *        每帧只写 4 个 uniform，**零几何重建**；
 *        **有限时长**（默认 2 圈 ≈ 8.4s），跑完自动停 invalidate
 *  降级替身：`scan={false}` 或 calm 档 → 静态渐变曲面（同一份几何、无动画）
 * ────────────────────────────────────────────────────────────────
 *
 * 为什么换成自定义 `ShaderMaterial`（而不是 `meshStandardMaterial`）：
 *  扫描线要"扫到之处隆起"，必须在**顶点着色器里按时间轴位置位移顶点**，
 *  这是标准材质给不了的（除非走 `onBeforeCompile` 往 three 的着色器里
 *  插字符串 —— 那种写法绑死 three 内部 chunk 名，升级即碎）。
 *  这里自己写的着色器只有 30 行：一个主光 + 一个补光 + 顶点色 + 扫描隆起，
 *  没有任何三方依赖，也不碰 three 的 ShaderLib。
 *
 * 与 S1 遵守同一套硬约束：
 *  - `frameloop="demand"`：扫描线跑完就停 invalidate（§16.4③）
 *  - DPR 上限 2；**几何体全部程序化生成**
 *  - **不用 EffectComposer**（§16.4②）
 *  - 文案由本组件输出（3D 画布给不了读屏信息）
 *
 * ⚠️ 数据不足的降级：近 N 天一条记录都没有时**不画空曲面**
 * （空曲面比没有信息更糟），而是画一个平的休息面 + 明确文案。
 */

import * as React from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
// 值导入（不是 type）：DoubleSide 是 three 的常量枚举，
// heightfield 是单面的曲面，斜视角下背面会被剔除，所以要显式开双面。
import { BufferAttribute, BufferGeometry, DoubleSide, ShaderMaterial, Vector3 } from 'three';
import type { Group } from 'three';
import {
  buildLoadSurface,
  loadSurfaceSummary,
  scanlineUniforms,
  surfaceBuffers,
  surfaceNormals,
  surfaceProgress,
  SCANLINE_DEFAULTS,
  type LoadSurface,
  type ScanlineOptions,
} from './load-surface.ts';
import { converge, isConverged } from './converge.ts';
import { allowsCanvas, type EffectQuality } from './quality.ts';
import type { VisualDataSet } from '../types.ts';

interface LoadSurface3DProps {
  data: VisualDataSet;
  className?: string;
  height?: number;
  /** 取最近几天（规格 §16.2 S5 写的是 30 天） */
  days?: number;
  /** 华丽档；calm 走静态替身。默认 standard */
  quality?: EffectQuality;
  /** 是否播放时间扫描线（默认开；关掉就是 §16.2 的静态渐变曲面） */
  scan?: boolean;
  /** 扫描线参数（周期 / 带宽 / 强度 / 圈数） */
  scanline?: ScanlineOptions;
}

export function LoadSurface3D({
  data,
  className,
  height = 240,
  days = 30,
  quality = 'standard',
  scan = true,
  scanline,
}: LoadSurface3DProps) {
  const surface = React.useMemo(() => buildLoadSurface(data.loadSurface, days), [data.loadSurface, days]);
  const summary = React.useMemo(() => loadSurfaceSummary(data.loadSurface, days), [data.loadSurface, days]);

  // 降级替身①：calm 档走静态构图（不建 Canvas，规格 §19.1）
  if (!allowsCanvas(quality)) {
    return <LoadSurfaceStatic surface={surface} summary={summary.label} className={className} />;
  }

  return (
    <div className={className}>
      <div style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 1.75, 3.5], fov: 44 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />

          {/*
            曲面自己带着色器（不吃 three 的灯光），但**峰顶小柱和休息面**
            用的是 `meshStandardMaterial`，没灯就会全黑 —— 这两盏是给它们留的。
          */}
          <ambientLight intensity={0.66} />
          <directionalLight position={[4, 6, 3]} intensity={1.5} />
          <directionalLight position={[-4, 1, -3]} intensity={0.4} color="#F43F5E" />

          <LoadField surface={surface} scan={scan} scanline={scanline} />

          <gridHelper args={[8, 16, '#1A2334', '#151D2B']} position={[0, -0.55, 0]} />
        </Canvas>
      </div>

      <p className="mt-2 text-100 text-ink-3">{summary.label}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 曲面本体                                                            */
/* ------------------------------------------------------------------ */

const SCAN_VERTEX_SHADER = /* glsl */ `
  // aProgress = 该顶点在时间轴上的归一化位置（0 = 最老，1 = 最新）
  attribute float aProgress;

  uniform float uProgress;
  uniform float uWidth;
  uniform float uIntensity;
  uniform float uLift;

  varying vec3 vColor;
  varying vec3 vNormalView;
  varying float vGlow;

  void main() {
    float d = (aProgress - uProgress) / max(uWidth, 0.0001);
    float bump = exp(-d * d);

    vec3 transformed = position;
    // 扫到的地方隆起（§19.2「扫到之处隆起发光」）
    transformed.y += bump * uLift * uIntensity;

    vGlow = bump * uIntensity;
    vColor = color;
    vNormalView = normalize(normalMatrix * normal);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  }
`;

const SCAN_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uKeyDir;
  uniform vec3 uKeyColor;
  uniform vec3 uFillColor;
  uniform float uAmbient;
  uniform vec3 uGlowColor;

  varying vec3 vColor;
  varying vec3 vNormalView;
  varying float vGlow;

  void main() {
    vec3 n = normalize(vNormalView);
    // 双面材质：背面法线要翻过来，否则背光的半边会全黑
    n *= gl_FrontFacing ? 1.0 : -1.0;

    float key = clamp(dot(n, normalize(uKeyDir)), 0.0, 1.0);
    float fill = clamp(dot(n, normalize(vec3(-0.6, 0.25, -0.8))), 0.0, 1.0);

    vec3 lit = vColor * (uAmbient + key * uKeyColor + fill * uFillColor);
    vec3 color = lit + uGlowColor * vGlow;

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * 曲面从"平"长到目标形状，扫描线沿时间轴扫过。
 *
 * 两件事都在 `useFrame` 里自己判收敛：
 *  ① 生长只改 `scale.y`（顶点数据算一次就固定，重建 BufferAttribute 太贵）
 *  ② 扫描线只写 4 个 uniform（不重建任何缓冲）
 * 两个都到位 → 不再 `invalidate()`，浏览器停止出帧。
 */
function LoadField({
  surface,
  scan,
  scanline,
}: {
  surface: LoadSurface;
  scan: boolean;
  scanline?: ScanlineOptions;
}) {
  const groupRef = React.useRef<Group>(null);
  const elapsedRef = React.useRef(0);

  const buffers = React.useMemo(() => surfaceBuffers(surface), [surface]);

  const geometry = React.useMemo(() => {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(buffers.positions, 3));
    geo.setAttribute('color', new BufferAttribute(buffers.colors, 3));
    geo.setAttribute('normal', new BufferAttribute(surfaceNormals(surface), 3));
    geo.setAttribute('aProgress', new BufferAttribute(surfaceProgress(surface), 1));
    geo.setIndex(new BufferAttribute(buffers.indices, 1));
    // 空曲面（无数据）时跳过包围球计算：0 个顶点算出来的球会让剔除逻辑发疯
    if (surface.vertices.length > 0) geo.computeBoundingSphere();
    return geo;
  }, [buffers, surface]);

  const material = React.useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: SCAN_VERTEX_SHADER,
        fragmentShader: SCAN_FRAGMENT_SHADER,
        // 顶点色（蓝→红渐变）由 `color` 属性提供；three 会为 ShaderMaterial
        // 自动注入 `attribute vec3 color;`（设置 vertexColors 即定义 USE_COLOR）
        vertexColors: true,
        side: DoubleSide,
        uniforms: {
          uProgress: { value: 0 },
          uWidth: { value: SCANLINE_DEFAULTS.width },
          uIntensity: { value: 0 },
          uLift: { value: 0.22 },
          uKeyDir: { value: new Vector3(4, 6, 3).normalize() },
          uKeyColor: { value: new Vector3(1, 0.98, 0.94) },
          uFillColor: { value: new Vector3(0.25, 0.16, 0.2) },
          uAmbient: { value: 0.42 },
          uGlowColor: { value: new Vector3(1, 0.72, 0.35) },
        },
      }),
    [],
  );

  // 手动 new 出来的资源要自己释放（R3F 只自动释放 JSX 声明的那部分）
  React.useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // ① 生长：从平到目标形状
    const target = surface.hasData ? 1 : 0.001;
    const next = converge(group.scale.y, target, delta, 4);
    const settled = isConverged(next, target, 0.004);
    group.scale.set(1, settled ? target : Math.max(next, 0.001), 1);

    // ② 扫描线：有限时长，跑完就停（不申请常驻帧）
    let scanning = false;
    if (scan && surface.hasData) {
      elapsedRef.current += delta * 1000;
      const state2 = scanlineUniforms(elapsedRef.current, scanline);
      material.uniforms.uProgress!.value = state2.progress;
      material.uniforms.uWidth!.value = state2.width;
      material.uniforms.uIntensity!.value = state2.intensity;
      scanning = state2.active === 1;
    }

    if (!settled || scanning) state.invalidate();
  });

  if (surface.columns === 0) {
    // 一条记录都没有：明确画"休息日"平面，而不是给一张空曲面
    return (
      <group ref={groupRef}>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.5, 0]}>
          <planeGeometry args={[4.2, 1.15]} />
          <meshStandardMaterial color="#1E293B" metalness={0.2} roughness={0.8} />
        </mesh>
      </group>
    );
  }

  return (
    <group ref={groupRef} position={[0, -0.5, 0]} scale={[1, 0.001, 1]}>
      <mesh geometry={geometry} material={material} />

      {/* 每一天的"峰顶"小柱：让"哪一天隆起"在斜视角下更易读 */}
      {surface.samples.map((sample, index) => (
        <PeakPin key={sample.date} surface={surface} index={index} height={sample.height} color={sample.color} />
      ))}
    </group>
  );
}

/** 单日的峰顶标记（很小的方块，够读出位置又不抢主体） */
function PeakPin({
  surface,
  index,
  height,
  color,
}: {
  surface: LoadSurface;
  index: number;
  height: number;
  color: string;
}) {
  const stepX = surface.columns > 1 ? surface.width / (surface.columns - 1) : surface.width;
  const x = surface.columns > 1 ? -surface.width / 2 + index * stepX : 0;

  if (height <= 0) return null;

  return (
    <mesh position={[x, height * surface.maxHeight + 0.045, 0]}>
      <boxGeometry args={[0.055, 0.055, 0.055]} />
      <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.6} metalness={0.4} roughness={0.35} />
    </mesh>
  );
}

/* ------------------------------------------------------------------ */
/* 降级替身：静态 DOM（零 WebGL）                                       */
/* ------------------------------------------------------------------ */

function LoadSurfaceStatic({
  surface,
  summary,
  className,
}: {
  surface: LoadSurface;
  summary: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <div
        className="relative flex flex-col justify-end overflow-hidden rounded-lg px-4 py-3"
        style={{ height: 240 }}
        role="img"
        aria-label={summary}
      >
        <div
          style={{ background: 'linear-gradient(135deg, var(--c-surface-deep), var(--c-surface-deep-2))' }}
          className="absolute inset-0"
          aria-hidden
        />

        <div className="relative flex items-end justify-center gap-[3px]">
          {surface.samples.length === 0 ? (
            <p className="text-100 text-white/60">近 30 天还没有训练负荷记录</p>
          ) : (
            surface.samples.map((sample, index) => (
              <span
                key={sample.date || index}
                aria-hidden
                className="w-2 rounded-sm"
                style={{ height: 8 + sample.height * 76, background: sample.color }}
              />
            ))
          )}
        </div>
      </div>

      <p className="mt-2 text-100 text-ink-3">{summary}</p>
    </div>
  );
}
