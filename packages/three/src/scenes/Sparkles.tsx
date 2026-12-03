'use client';

/**
 * B2 · 悬浮微粒（three 原生实现，替代 drei `<Sparkles>`）
 *
 * 纯参数（位置怎么排、数量怎么压）在 `scenes/sparkles.ts` 里，
 * 本文件只负责两件事：把算好的数据喂给 three，以及管好
 * 「什么时候可以停止出帧」（§16.4③ 静止场景不烧电）。
 *
 * ── 为什么位置动画全在顶点着色器里 ───────────────────────────────────
 *  drei 的 Sparkles 每帧在 CPU 上重排 position 属性。这里的做法是：
 *   静态 attribute（position + seed）× 1，逐帧**只更新 `uTime` uniform**。
 *  于是 CPU 逐帧成本是 O(1) 而不是 O(count)，且零 GC
 *  （规格 §16.4③ 明令：useFrame 里禁止 new 对象与重建 BufferAttribute）。
 *
 * ── frameloop="demand" 下的停帧契约 ──────────────────────────────────
 *  - `active=false` / `twinkle=false` → 出完这一帧就再也不 invalidate
 *  - `durationMs` 到了 → 冻结 uTime 并停 invalidate（画面**定格**，不是消失）
 *  - 两者都不给 → 持续出帧（常驻装饰层的用法，由宿主决定挂载多久）
 *
 * ── 降级替身（§19.1③ 氛围层）────────────────────────────────────────
 *  calm 档 / 数量为 0 / 预算为 0 → **返回 null**。
 *  粒子不含任何数据语义，所以降级就是"不画"，删掉不影响一个字的结论。
 */

import * as React from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ShaderMaterial,
  type IUniform,
} from 'three';
import { resolveSparkleOptions, sparklePositions, sparkleSeeds, type SparkleOptions } from './sparkles.ts';
import { PARTICLE_BUDGET, type RichnessTier } from '../richness.ts';

export interface SparklesProps extends SparkleOptions {
  /** 是否出帧（false = 静态一帧后完全停止） */
  active?: boolean;
  /** 演出时长（ms）；给定时会在该时长后自动冻结并停 invalidate */
  durationMs?: number;
  /** 是否闪烁（false = 静止的一帧） */
  twinkle?: boolean;
  /** 挂载位置（随父级锚点走） */
  position?: [number, number, number];
}

/* ------------------------------------------------------------------ */
/* 程序化点材质：柔边圆点 + 加法混合（不需要任何贴图）                    */
/* ------------------------------------------------------------------ */

const VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uSize;
  uniform float uDrift;
  uniform float uSpeed;
  uniform float uPixelRatio;
  attribute float aSeed;
  varying float vTwinkle;

  void main() {
    float phase = aSeed * 6.2831853;
    vec3 p = position;

    // 缓慢漂移：三个不同频率的正弦，避免读出明显的往复运动
    p.y += sin(uTime * uSpeed + phase) * uDrift;
    p.x += cos(uTime * uSpeed * 0.70 + phase * 1.31) * uDrift * 0.6;
    p.z += sin(uTime * uSpeed * 0.53 + phase * 0.77) * uDrift * 0.4;

    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;

    float tw = 0.45 + 0.55 * sin(uTime * (1.5 + aSeed * 2.0) + phase);
    vTwinkle = tw;

    // 透视衰减：-mv.z 是到相机的距离（正值）；300 是把"毫米级"换算到可用像素
    gl_PointSize = uSize * uPixelRatio * (0.65 + 0.35 * tw) * (300.0 / max(-mv.z, 0.001));
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vTwinkle;

  void main() {
    // gl_PointCoord 是点内的 0~1 坐标：转成到中心的半径就能画出圆形柔边
    float r = length(gl_PointCoord - vec2(0.5));
    if (r > 0.5) discard;
    float alpha = smoothstep(0.5, 0.0, r);
    alpha *= alpha;
    gl_FragColor = vec4(uColor, alpha * uOpacity * vTwinkle);
  }
`;

export interface PointMaterialOptions {
  color: string;
  /** 基础像素尺寸（顶点着色器里再乘透视系数） */
  size: number;
  opacity: number;
  speed: number;
  drift: number;
  pixelRatio?: number;
}

/**
 * 建一个"柔边圆点 + 加法混合"的 ShaderMaterial。
 *
 * 特意导出：S7 汇聚开场（GatheringRings）复用同一份 GLSL，
 * 不让同一段 shader 在两个组件里各写一遍。
 */
export function createPointMaterial(options: PointMaterialOptions): ShaderMaterial {
  const uniforms: Record<string, IUniform> = {
    uTime: { value: 0 },
    uSize: { value: options.size },
    uDrift: { value: options.drift },
    uSpeed: { value: options.speed },
    uPixelRatio: { value: options.pixelRatio ?? 1 },
    // 注意：vec3 uniform 必须是 Color 实例，塞 CSS 字符串会让 three 静默画黑
    uColor: { value: new Color(options.color) },
    uOpacity: { value: options.opacity },
  };

  return new ShaderMaterial({
    uniforms,
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    // 粒子永远不写深度：否则互相遮挡会出现难看的方块边界
    depthWrite: false,
    // 加法混合：粒子叠在一起会发光，这是"星尘感"的来源
    blending: AdditiveBlending,
  });
}

/** 运行时改颜色（扩到这个方法是为了让宿主不必知道 uniform 的内部形状） */
export function setPointMaterialColor(material: ShaderMaterial, color: string): void {
  const uniform = material.uniforms.uColor;
  if (!uniform) return;
  const current = uniform.value as Color | string | undefined;
  if (current instanceof Color) current.set(color);
  else uniform.value = new Color(color);
}

/* ------------------------------------------------------------------ */
/* 组件                                                                */
/* ------------------------------------------------------------------ */

export function Sparkles({ active = true, twinkle = true, durationMs, position, ...options }: SparklesProps) {
  const tier: RichnessTier = options.tier ?? 'standard';
  const dpr = useThree((state) => state.viewport.dpr) || 1;

  // 参数解析是纯函数且极便宜，随 props 每次重算即可，避免 JSON.stringify 这种脏 key
  const resolved = resolveSparkleOptions({ ...options, tier });

  const resources = React.useMemo(() => {
    if (resolved.count <= 0 || PARTICLE_BUDGET[tier] <= 0) return null;

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(sparklePositions(resolved.count, resolved.seed, resolved.scale), 3));
    geometry.setAttribute('aSeed', new BufferAttribute(sparkleSeeds(resolved.count, resolved.seed), 1));

    const material = createPointMaterial({
      color: resolved.color,
      size: resolved.size,
      opacity: resolved.opacity,
      speed: resolved.speed,
      drift: resolved.drift,
      pixelRatio: dpr,
    });

    return { geometry, material };
    // dpr 不进依赖：它每帧可能微变，重建几何体就违背了"只建一次"的初衷
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved.count, resolved.seed, resolved.scale[0], resolved.scale[1], resolved.scale[2], resolved.color, resolved.size, resolved.opacity, resolved.speed, resolved.drift, tier]);

  // 卸载时释放 GPU 资源：本包所有资源都是一次性生成的，泄漏会被反复挂载放大
  React.useEffect(() => {
    return () => {
      resources?.geometry.dispose();
      resources?.material.dispose();
    };
  }, [resources]);

  const clock = React.useRef({ elapsed: 0, done: false });

  useFrame((state, delta) => {
    if (!resources) return;
    const c = clock.current;
    if (!active || c.done) return;

    if (!twinkle) {
      c.done = true;
      return;
    }

    c.elapsed += Number.isFinite(delta) ? delta : 0;
    resources.material.uniforms.uTime!.value = c.elapsed;
    resources.material.uniforms.uPixelRatio!.value = dpr;

    // 到点收束：定格当前 uTime，之后不再 invalidate —— 画面留着但不耗电
    if (durationMs != null && Number.isFinite(durationMs) && c.elapsed * 1000 >= durationMs) {
      c.done = true;
      return;
    }

    state.invalidate();
  });

  // 降级替身：拿不到资源（calm 档 / 0 粒 / 预算为 0）就什么都不渲染
  if (!resources) return null;

  return (
    <points frustumCulled={false} position={position}>
      <primitive object={resources.geometry} attach="geometry" />
      <primitive object={resources.material} attach="material" />
    </points>
  );
}

export default Sparkles;
