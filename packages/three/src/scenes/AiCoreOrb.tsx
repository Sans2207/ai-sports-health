'use client';

/**
 * S12 · AI 光核（规格 §19.2「AI /ai」行、§19.3 S12）
 *
 * 规格：「**光核陪伴体**：一枚 shader 光球，待机缓慢呼吸，AI 思考时加速脉动
 * 并变色（蓝→紫），语音播放时随音量起伏。是全站唯一的『活物』」。
 * 技术栏允许「@paper-design/shaders **或自定义 GLSL（30 行内）**」——
 * 走自定义 GLSL：前者不可用（见 MANIFEST「未引入的依赖及原因」），
 * 而且自写 30 行能顺带把状态映射做成**可单测的纯函数**（`ai-core.ts`）。
 *
 * ── 四要素登记（§19.1④）────────────────────────────────────────────
 *  挂载点  ：AI 对话页 /ai 顶部。**若该页已有 Canvas，请改用 `<AiCoreOrbView>`
 *            （不含 `<Canvas>` 的版本）**，别开第二个 WebGL 上下文（§16.4①）
 *  数据语义：`state` = 对话状态机，`volume` = 语音音量 0~1。
 *            **不构成健康结论**，只是"AI 现在在干嘛"的状态指示
 *  代价    ：1 个 draw call + 1 个球（48×32 = 3072 三角面）；
 *            每帧 6 个 uniform 写入，无几何重建、无逐帧分配
 *  降级替身：calm 档 / 能力不足 → **不建画布**，渲染同色系 DOM 光点
 *            （颜色仍区分待机/思考/说话：降级少的是动效，不是信息）
 * ────────────────────────────────────────────────────────────────
 *
 * ── 为什么脉动在着色器里算，但参数在 CPU 上算 ───────────────────────
 *  波形本身是 `sin(uTime × 频率)`，放 GPU 上算 → CPU 每帧只写 uniform。
 *  而"该用哪个频率/幅度/颜色"是**业务映射**（状态机 → 观感），
 *  放纯函数里才能被 `node --test` 锁住（见 `ai-core.ts`）。
 */

import * as React from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { AdditiveBlending, Color, ShaderMaterial, type IUniform, type Mesh } from 'three';
import {
  aiCoreFramePolicy,
  aiCoreLabel,
  aiCorePulse,
  AI_CORE_PROFILES,
  resolveAiCoreState,
  type AiCorePulse,
  type AiCoreState,
} from './ai-core.ts';
import type { EffectQuality } from './quality.ts';

export interface AiCoreOrbProps {
  /** 对话状态；不认识的值一律兜底成 'idle'（见 ai-core.ts 的兜底理由） */
  state?: AiCoreState | string;
  /** 语音播放音量 0~1（非 speaking 状态时被忽略） */
  volume?: number;
  /** 华丽档位，默认 standard（宿主应传 `resolveRichness()` 的结果） */
  quality?: EffectQuality;
  /** 是否要求减少动效（true → 光核定格，颜色照旧） */
  reducedMotion?: boolean;
  /** 画布边长（px） */
  size?: number;
  className?: string;
  /** 覆盖无障碍文案 */
  label?: string;
}

/* ------------------------------------------------------------------ */
/* GLSL：一枚会呼吸的发光球（顶点 10 行 / 片元 9 行，规格要求 30 行内）   */
/* ------------------------------------------------------------------ */

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uFrequency;
  uniform float uAmplitude;
  uniform float uVolume;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying float vWave;

  void main() {
    float wave = sin(uTime * 6.2831853 * uFrequency);
    float ripple = sin(position.y * 8.0 - uTime * 6.2831853 * uFrequency * 2.0) * uAmplitude * uVolume * 0.5;
    vec3 displaced = position * (1.0 + wave * uAmplitude) + normal * ripple;
    vec4 world = modelMatrix * vec4(displaced, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - world.xyz);
    vWave = wave * 0.5 + 0.5;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColorCore;
  uniform vec3 uColorRim;
  uniform float uBlend;
  uniform float uGlow;
  uniform float uOpacity;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying float vWave;

  void main() {
    float fres = pow(1.0 - clamp(dot(normalize(vNormalW), normalize(vViewDir)), 0.0, 1.0), 2.4);
    vec3 base = mix(uColorCore, uColorRim, clamp(uBlend, 0.0, 1.0));
    vec3 col = base * (0.35 + 0.75 * vWave) + vec3(0.9, 0.95, 1.0) * fres * (0.45 + uGlow);
    float alpha = clamp(0.5 + 0.5 * fres + 0.3 * uGlow, 0.0, 1.0) * uOpacity;
    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * 建光核材质。
 *
 * 加法混合 + 不写深度：光核是"发光体"而不是"实体"，叠在深色背景上自然出辉光。
 * 这是不引 Bloom 后期链（§16.4② 已放弃 composer）的前提下最省的发光做法。
 */
export function createCoreMaterial(): ShaderMaterial {
  const uniforms: Record<string, IUniform> = {
    uTime: { value: 0 },
    uFrequency: { value: AI_CORE_PROFILES.idle.frequency },
    uAmplitude: { value: AI_CORE_PROFILES.idle.amplitude },
    uVolume: { value: 0 },
    uBlend: { value: 0 },
    uGlow: { value: AI_CORE_PROFILES.idle.glow },
    uOpacity: { value: 0.92 },
    // vec3 uniform 必须是 Color 实例：塞 CSS 字符串 three 会静默画黑
    // 色带两端固定为"蓝 → 紫"，状态只改 uBlend（每帧只动一个 float）
    uColorCore: { value: new Color(AI_CORE_PROFILES.idle.colorFrom) },
    uColorRim: { value: new Color(AI_CORE_PROFILES.idle.colorTo) },
  };

  return new ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
}

/** 把一次脉动写进 uniform（组件每帧调一次，无分配） */
export function applyCorePulse(material: ShaderMaterial, pulse: AiCorePulse, timeSeconds: number): void {
  const uniforms = material.uniforms;
  if (uniforms.uTime) uniforms.uTime.value = timeSeconds;
  if (uniforms.uFrequency) uniforms.uFrequency.value = pulse.frequency;
  if (uniforms.uAmplitude) uniforms.uAmplitude.value = pulse.amplitude;
  if (uniforms.uVolume) uniforms.uVolume.value = pulse.volume;
  if (uniforms.uBlend) uniforms.uBlend.value = pulse.blend;
  if (uniforms.uGlow) uniforms.uGlow.value = pulse.glow;
}

/* ------------------------------------------------------------------ */
/* 球本体（也可放进宿主已有的 Canvas，见 `AiCoreOrbView`）               */
/* ------------------------------------------------------------------ */

export interface CoreSphereProps {
  state?: AiCoreState | string;
  volume?: number;
  /** 是否常驻出帧（由 `aiCoreFramePolicy` 决定） */
  continuous: boolean;
  /** 球半径（世界单位） */
  radius?: number;
}

export function CoreSphere({ state = 'idle', volume = 0, continuous, radius = 0.85 }: CoreSphereProps) {
  const resolvedState = resolveAiCoreState(state);
  const material = React.useMemo(() => createCoreMaterial(), []);
  const meshRef = React.useRef<Mesh>(null);
  const clock = React.useRef(0);
  const invalidate = useThree((store) => store.invalidate);

  // 卸载即释放：本包所有 GPU 资源都是一次性生成的，泄漏会被反复挂载放大
  React.useEffect(() => () => material.dispose(), [material]);

  // 状态/音量变化 → 补一帧。constant 出帧的场景（standard 档待机）全靠它刷新颜色
  React.useEffect(() => {
    invalidate();
  }, [resolvedState, volume, invalidate]);

  useFrame((store, delta) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    // 不常驻时时钟**不推进** → 画面冻在相位 0（球还在，只是不喘）
    if (continuous) clock.current += Number.isFinite(delta) ? delta : 0;

    const pulse = aiCorePulse(resolvedState, volume, clock.current);
    applyCorePulse(material, pulse, clock.current);
    mesh.scale.setScalar(radius * pulse.scale);

    if (continuous) store.invalidate();
  });

  return (
    <mesh ref={meshRef} scale={radius}>
      {/* 48×32 = 3072 三角面：球不大，但轮廓要圆；再细分对观感无增益 */}
      <sphereGeometry args={[1, 48, 32]} />
      <primitive object={material} attach="material" />
    </mesh>
  );
}

/** 挂在宿主已有的 `<Canvas>` 内（不新开 WebGL 上下文，§16.4①） */
export function AiCoreOrbView({ state = 'idle', volume = 0, continuous, radius }: CoreSphereProps) {
  return <CoreSphere state={state} volume={volume} continuous={continuous} radius={radius} />;
}

/* ------------------------------------------------------------------ */
/* 组件（自带 Canvas 的整卡版本）                                       */
/* ------------------------------------------------------------------ */

export function AiCoreOrb({
  state = 'idle',
  volume = 0,
  quality = 'standard',
  reducedMotion = false,
  size = 132,
  className,
  label,
}: AiCoreOrbProps) {
  const resolvedState = resolveAiCoreState(state);
  const policy = aiCoreFramePolicy({ quality, state: resolvedState, reducedMotion });
  const text = label ?? aiCoreLabel(resolvedState, volume);

  // 降级替身：calm 档不建画布，但颜色照旧区分状态 —— 少的是动效，不是信息
  if (!policy.canvas) {
    return <AiCoreDot className={className} size={size} label={text} state={resolvedState} volume={volume} />;
  }

  return (
    <div className={className}>
      <div style={{ width: size, height: size }} role="img" aria-label={text}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          camera={{ position: [0, 0, 3.2], fov: 40 }}
          // alpha：光核是"浮在页面上"的发光体，不该自己带一块黑板背景
          gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        >
          <CoreSphere state={resolvedState} volume={volume} continuous={policy.continuous} />
        </Canvas>
      </div>

      <p className="mt-2 text-100 text-ink-3">{text}</p>
      {!policy.continuous ? (
        <p className="mt-1 text-[11px] text-ink-3">{policy.reason}</p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 降级替身：纯 DOM 光点（零 WebGL）                                    */
/* ------------------------------------------------------------------ */

function AiCoreDot({
  className,
  size,
  label,
  state,
  volume,
}: {
  className?: string;
  size: number;
  label: string;
  state: AiCoreState;
  volume: number;
}) {
  // 时间传 0 → 定格在相位 0（与画布版"不常驻"时的画面一致，不会两套观感）
  const pulse = aiCorePulse(state, volume, 0);

  return (
    <div className={className}>
      <div style={{ width: size, height: size }} role="img" aria-label={label}>
        <div
          aria-hidden
          style={{
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            background: `radial-gradient(circle at 50% 45%, ${pulse.color} 0%, transparent 72%)`,
            opacity: 0.45 + 0.45 * pulse.glow,
          }}
        />
      </div>
      <p className="mt-2 text-100 text-ink-3">{label}</p>
    </div>
  );
}

export default AiCoreOrb;
