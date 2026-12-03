/**
 * B1 · 材质与光（规格 §19.2 P-首页、§19.5 B1）
 *
 * 规格原文（§19.2 首页）：
 *  「S1 哑铃升级：**影棚三点光（Lightformer 条光）+ 铸铁/不锈钢材质库 + 接地柔影**
 *   + 完成度变化时哑铃片『飞入装配』动画」
 *
 * ── 四要素登记（§19.1④，动工前先写）──────────────────────────────────
 *  挂载点  ：任一已有 `<Canvas>` 内部（宿主用 `<primitive object={rig.group} />`
 *            挂灯光；材质用在 mesh 上）
 *  数据语义：不含业务数据。铸铁 = 已达成/实心（沉稳），不锈钢 = 杆与卡箍（亮），
 *            幽灵材质 = 未达成（半透明，沿用 S1「缺失 ≠ 零」的语义）
 *  代价    ：实时光 3~4 个（≈0）；`bakeSoftboxScene` + PMREM **只在初始化时跑一次**
 *            （一次 GPU 渲染 + 一张立方体贴图），之后零逐帧成本
 *  降级替身：quality='low' 或没有 renderer → 不打 envMap、不投影，
 *            退化成「主光 + 补光 + 环境光」的静态构图，画面不会空洞
 *
 * ── 为什么不用 drei 的 Lightformer ────────────────────────────────────
 *  Lightformer 的本质不是"一个亮面片"，而是**把一堆自发光面片烘进环境贴图**，
 *  让金属有事可反射。所以用 three 原生照样能做：
 *    `PMREMGenerator.fromScene(小场景)` ← 场景里只有几张 `MeshBasicMaterial` 亮面
 *  这比 drei 的做法更省 —— drei 的 Environment 会额外维护一个离屏画布与逐帧更新，
 *  这里**只烘一次**，拿到贴图就把它丢掉。
 *
 * 不 import React —— 纯 .ts，可被 `node --test` 覆盖参数计算部分。
 */

import {
  AmbientLight,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  PMREMGenerator,
  RepeatWrapping,
  Scene,
  SpotLight,
  type MeshStandardMaterialParameters,
  type Texture,
  type WebGLRenderer,
} from 'three';
import type { MaterialQuality } from './richness.ts';

/* ================================================================== */
/* 一、材质：铸铁 / 不锈钢 / 幽灵                                        */
/* ================================================================== */

/**
 * 为什么是这三种：
 *  铸铁   —— 哑光、粗糙、几乎不反射 → 已完成的配重片（"沉甸甸的真实"）
 *  不锈钢 —— 高金属度、各向异性拉丝 → 杆、卡箍（唯一的"亮"点，用来收拢视线）
 *  幽灵   —— 半透明深灰        → 未达成的片（§16.1「缺失 ≠ 零」，与 S1 完全一致）
 *
 * 刻意**不用** `MeshPhysicalMaterial` 的 transmission/clearcoat：
 * 规格 §19.4 只允许 clearcoat 假玻璃且限于身体页水晶柱，
 * 真折射仍是禁止项（每帧重渲染）。
 */
export interface MetalOverrides {
  color?: string;
  metalness?: number;
  roughness?: number;
  /** 自发光色 / 强度：不用 EffectComposer 的前提下，这是唯一的"Bloom 感"来源（§16.4②） */
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  transparent?: boolean;
  /** 环境贴图强度：金属"看起来贵不贵"全靠它 */
  envMapIntensity?: number;
}

/** 数值边界（写死在这里，避免某个调用方塞进非法值把材质画黑） */
export const MATERIAL_LIMITS = {
  metalness: [0, 1] as const,
  roughness: [0.02, 1] as const,
  envMapIntensity: [0, 4] as const,
  opacity: [0, 1] as const,
};

export interface MetalParams {
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  envMapIntensity: number;
  transparent: boolean;
  opacity: number;
}

/** 夹到合法区间（纯函数，便于单测） */
export function clampMaterial(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** 三套材质的共同形状（给 buildParams 用：三种基材的字段完全一致） */
interface MetalBase {
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  envMapIntensity: number;
}

/** 铸铁：哑光黑灰金属（S1 已完成的配重片） */
export const CAST_IRON_BASE: MetalBase = {
  color: '#3B4149',
  metalness: 0.52,
  roughness: 0.62,
  emissive: '#0A0E15',
  emissiveIntensity: 0.05,
  envMapIntensity: 0.75,
} as const;

/** 不锈钢：亮面拉丝（杠铃杆、卡箍） */
export const BRUSHED_STEEL_BASE: MetalBase = {
  color: '#C9D4E2',
  metalness: 0.94,
  roughness: 0.26,
  emissive: '#0B1220',
  emissiveIntensity: 0.04,
  envMapIntensity: 1.4,
} as const;

/** 幽灵：未达成部分（§16.1「缺失 ≠ 零」，语义与 S1 完全一致） */
export const GHOST_BASE: MetalBase = {
  color: '#4A5568',
  metalness: 0.2,
  roughness: 0.8,
  emissive: '#0A0E15',
  emissiveIntensity: 0,
  envMapIntensity: 0.35,
} as const;

/**
 * 画质档对材质做什么：**只调 roughness 与 envMapIntensity，不动 metalness**。
 *
 * 为什么不动 metalness：metalness 是**物性**（这是钢还是铁），
 * 画质低就把它改了，等于换了一种材料 —— 那种降级是骗人的。
 * 画质低时该省的是"反射的细节"（envMapIntensity / 拉丝贴图），而不是材料本身。
 */
const QUALITY_TUNING: Record<MaterialQuality, { roughnessScale: number; envScale: number; streak: boolean }> = {
  high: { roughnessScale: 1, envScale: 1, streak: true },
  medium: { roughnessScale: 1.18, envScale: 0.7, streak: false },
  low: { roughnessScale: 1.45, envScale: 0.45, streak: false },
};

/** 铸铁参数（已完成的哑光黑金属） */
export function castIronParams(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MetalParams {
  return buildParams(CAST_IRON_BASE, quality, overrides, false);
}

/** 不锈钢参数（杆、卡箍：亮面 + 拉丝） */
export function brushedSteelParams(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MetalParams {
  return buildParams(BRUSHED_STEEL_BASE, quality, overrides, false);
}

/** 幽灵参数（未达成：永远半透明） */
export function ghostParams(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MetalParams {
  return buildParams(GHOST_BASE, quality, overrides, true);
}

function buildParams(base: MetalBase, quality: MaterialQuality, overrides: MetalOverrides, forceTransparent: boolean): MetalParams {
  const tuning = QUALITY_TUNING[quality] ?? QUALITY_TUNING.medium;
  const [metalMin, metalMax] = MATERIAL_LIMITS.metalness;
  const [roughMin, roughMax] = MATERIAL_LIMITS.roughness;
  const [envMin, envMax] = MATERIAL_LIMITS.envMapIntensity;
  const [opMin, opMax] = MATERIAL_LIMITS.opacity;

  const opacity = clampMaterial(overrides.opacity ?? (forceTransparent ? 0.22 : 1), opMin, opMax, 1);

  return {
    color: overrides.color ?? base.color,
    metalness: clampMaterial(overrides.metalness ?? base.metalness, metalMin, metalMax, base.metalness),
    roughness: clampMaterial((overrides.roughness ?? base.roughness) * tuning.roughnessScale, roughMin, roughMax, base.roughness),
    emissive: overrides.emissive ?? base.emissive,
    emissiveIntensity: Math.max(0, overrides.emissiveIntensity ?? base.emissiveIntensity),
    envMapIntensity: clampMaterial((overrides.envMapIntensity ?? base.envMapIntensity) * tuning.envScale, envMin, envMax, base.envMapIntensity),
    transparent: overrides.transparent ?? forceTransparent ?? opacity < 0.99,
    opacity,
  };
}

/** 是否值得生成拉丝贴图（只有 high 档配得上这张 256² 贴图） */
export function useStreakTexture(quality: MaterialQuality): boolean {
  return (QUALITY_TUNING[quality] ?? QUALITY_TUNING.medium).streak;
}

/* ------------------------------------------------------------------ */
/* 拉丝贴图：不用外部图片，程序化生成（规格 §5.4② 资产管线统一）          */
/* ------------------------------------------------------------------ */

/**
 * 各向异性拉丝的程序化近似：横向随机细条纹。
 *
 * 这不是真的各向异性（three 的 standard 材质没有 anisotropy，
 * 得等到 physical 的 aniso 扩展落地），但**视觉诉求是"经纬方向反光度不同"**，
 * 用一张横向噪声 roughnessMap 就能拿到八成效果 —— 代价只是一张 256² 贴图。
 *
 * 浏览器外返回 null → 调用方（与降级替身）按"没有贴图"处理，绝不抛错。
 */
export function createBrushedStreakTexture(size = 256): Texture | null {
  const canvas = createCanvas(size, size);
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  // 逐行画横向细纹：行亮度随机 ±14，宽度足够细才能读作"拉丝"而不是"条纹衫"
  for (let y = 0; y < size; y += 1) {
    const jitter = (Math.random() - 0.5) * 28;
    const value = Math.max(0, Math.min(255, Math.round(128 + jitter)));
    ctx.fillStyle = `rgb(${value},${value},${value})`;
    ctx.fillRect(0, y, size, 1);
  }

  return new CanvasTexture(canvas);
}

/* ------------------------------------------------------------------ */
/* 材质实例（命令式 API：给 scene.clone / 非 R3F 场景用）                */
/* ------------------------------------------------------------------ */

export function createCastIronMaterial(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MeshStandardMaterial {
  return toMaterial(castIronParams(quality, overrides));
}

export function createBrushedSteelMaterial(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MeshStandardMaterial {
  const material = toMaterial(brushedSteelParams(quality, overrides));
  // 只有 high 档才挂贴图：中低端省一次纹理采样与显存
  if (useStreakTexture(quality)) {
    const streak = createBrushedStreakTexture();
    if (streak) {
      streak.wrapS = RepeatWrapping;
      streak.wrapT = RepeatWrapping;
      material.roughnessMap = streak;
    }
  }
  return material;
}

export function createGhostMaterial(quality: MaterialQuality = 'medium', overrides: MetalOverrides = {}): MeshStandardMaterial {
  return toMaterial(ghostParams(quality, overrides));
}

function toMaterial(params: MetalParams): MeshStandardMaterial {
  const typed = params as MeshStandardMaterialParameters;
  return new MeshStandardMaterial({
    color: typed.color,
    metalness: typed.metalness,
    roughness: typed.roughness,
    emissive: typed.emissive,
    emissiveIntensity: typed.emissiveIntensity,
    envMapIntensity: typed.envMapIntensity,
    transparent: typed.transparent,
    opacity: typed.opacity,
  });
}

/* ================================================================== */
/* 二、影棚三点光（Lightformer 的原生替代）                              */
/* ================================================================== */

export interface LightSpec {
  position: [number, number, number];
  intensity: number;
  color: string;
}

export interface SpotLightSpec extends LightSpec {
  angle: number;
  penumbra: number;
}

/** 柔光箱 = 一张自发光面片，只参与环境贴图烘焙，不进主场景（省 draw call） */
export interface SoftboxSpec {
  position: [number, number, number];
  /** 朝向 target（three 的 Object3D.lookAt 语义） */
  target: [number, number, number];
  size: [number, number];
  /** 面片自发光强度（可 >1，PMREM 的 RT 是半浮点，能存 HDR 值） */
  intensity: number;
  color: string;
}

export interface StudioLightingSpec {
  ambient: { intensity: number; color: string };
  /** 主光：唯一投影的光 */
  key: LightSpec;
  /** 补光：压暗部、拉开金属层次，刻意染冷色避免"灰扑扑" */
  fill: LightSpec;
  /** 轮廓光：从背后侧打的窄光斑，把哑铃边缘从深色背景里"勾"出来 */
  rim: SpotLightSpec;
  softboxes: SoftboxSpec[];
  shadows: boolean;
  shadowMapSize: number;
}

/** 三点光的构成（纯数据，便于单测：位置有限、强度为正、左右分居两侧） */
export function studioLightingSpec(quality: MaterialQuality = 'medium'): StudioLightingSpec {
  const shadows = quality !== 'low';
  return {
    ambient: { intensity: quality === 'high' ? 0.42 : 0.55, color: '#DCE6F5' },
    key: { position: [3.2, 4.6, 3.0], intensity: quality === 'high' ? 2.5 : 2.0, color: '#FFF6E8' },
    fill: { position: [-4.2, 1.4, 2.4], intensity: 0.55, color: '#8FB6FF' },
    rim: { position: [-2.4, 3.2, -4.4], intensity: 3.2, color: '#FFFFFF', angle: 0.62, penumbra: 0.85 },
    softboxes: quality === 'low' ? [] : [
      // 正面大柔光箱：金属正面那道"长条高光"就是它
      { position: [-2.6, 2.2, 3.6], target: [0, 0, 0], size: [4.4, 2.2], intensity: 3.4, color: '#FFFFFF' },
      // 顶部面光：给杠铃杆一条贯通的高光，是"不锈钢"读得出来的关键
      { position: [0, 4.8, 0.6], target: [0, 0, 0], size: [5.0, 3.0], intensity: 2.2, color: '#E8F1FF' },
      // 背后小亮点：与 rim 同向，让轮廓更"脆"
      { position: [2.8, 2.6, -3.4], target: [0, 0, 0], size: [2.2, 2.2], intensity: 2.8, color: '#9FC5FF' },
    ],
    shadows,
    shadowMapSize: quality === 'high' ? 1024 : 512,
  };
}

export interface StudioLightingOptions {
  quality?: MaterialQuality;
  /** 想要 envMap 就必须给 renderer；不给则只搭实时光（降级替身路径） */
  renderer?: WebGLRenderer | null;
  /** 有 envMap 时顺手挂到该场景的 `environment` 上 */
  scene?: Scene | null;
  /** 显式关掉 PMREM（例如宿主已经有自己的 Environment） */
  environment?: boolean;
  /** 是否投影（应来自 `capability.allowShadows`） */
  shadows?: boolean;
  /** 整体强度倍率（例如卡片退到背景时调暗） */
  intensityScale?: number;
}

export interface StudioLightingRig {
  /** 直接 `<primitive object={rig.group} />` 挂进 Canvas */
  group: Group;
  /** 烘出来的环境贴图；没有 renderer / 低端时为 null */
  environment: Texture | null;
  /** 给某个场景套环境（金属才有东西可反射） */
  applyTo(scene: Scene): void;
  /** 整体调光：0 = 全黑，1 = 原始强度 */
  setIntensity(scale: number): void;
  dispose(): void;
}

/**
 * 搭建三点光 + 可选的柔光箱环境贴图。
 *
 * 宿主用法（放在 `<Canvas>` 里，且必须在一个 effect 里 dispose）：
 * ```tsx
 * const rig = React.useMemo(() => createStudioLighting({ quality, renderer, scene }), []);
 * React.useEffect(() => () => rig.dispose(), [rig]);
 * return <primitive object={rig.group} />;
 * ```
 */
export function createStudioLighting(options: StudioLightingOptions = {}): StudioLightingRig {
  const quality = options.quality ?? 'medium';
  const spec = studioLightingSpec(quality);
  const scale = Number.isFinite(options.intensityScale) ? Math.max(0, options.intensityScale as number) : 1;

  const group = new Group();
  group.name = 'studio-lighting';

  const ambient = new AmbientLight(spec.ambient.color, spec.ambient.intensity * scale);
  ambient.name = 'ambient';

  const key = new DirectionalLight(spec.key.color, spec.key.intensity * scale);
  key.position.set(...spec.key.position);
  key.name = 'key';

  const fill = new DirectionalLight(spec.fill.color, spec.fill.intensity * scale);
  fill.position.set(...spec.fill.position);
  fill.name = 'fill';

  const rim = new SpotLight(spec.rim.color, spec.rim.intensity * scale, 0, spec.rim.angle, spec.rim.penumbra);
  rim.position.set(...spec.rim.position);
  rim.name = 'rim';

  const wantShadows = (options.shadows ?? spec.shadows) && quality !== 'low';
  if (wantShadows) {
    key.castShadow = true;
    key.shadow.mapSize.width = spec.shadowMapSize;
    key.shadow.mapSize.height = spec.shadowMapSize;
    // 收紧阴影相机：哑铃就在这个盒子里，范围一大精度就浪费了
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 18;
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    key.shadow.bias = -0.0008;
  }

  group.add(ambient, key, fill, rim);

  let environment: Texture | null = null;
  let target: ReturnType<PMREMGenerator['fromScene']> | null = null;

  if (options.renderer && options.environment !== false && quality !== 'low' && spec.softboxes.length > 0) {
    try {
      const pmrem = new PMREMGenerator(options.renderer);
      const baked = bakeSoftboxScene(spec);
      target = pmrem.fromScene(baked.scene, 0.04);
      environment = target.texture;
      pmrem.dispose();
      disposeBake(baked);
    } catch {
      // PMREM 失败（上下文丢失 / 显存不足）不该让整屏黑掉：退回纯实时光
      environment = null;
      target = null;
    }
  }

  const rig: StudioLightingRig = {
    group,
    environment,
    applyTo(scene: Scene): void {
      if (environment) {
        scene.environment = environment;
        // 刻意**不设** scene.background：把柔光箱当背景会露出一张假黑底（§16.4① 的单背景原则）
      }
    },
    setIntensity(next: number): void {
      const nextScale = Number.isFinite(next) ? Math.max(0, next) : 1;
      ambient.intensity = spec.ambient.intensity * nextScale;
      key.intensity = spec.key.intensity * nextScale;
      fill.intensity = spec.fill.intensity * nextScale;
      rim.intensity = spec.rim.intensity * nextScale;
    },
    dispose(): void {
      group.clear();
      target?.dispose();
      key.dispose();
      fill.dispose();
      rim.dispose();
    },
  };

  if (options.scene) rig.applyTo(options.scene);
  return rig;
}

/* ------------------------------------------------------------------ */
/* PMREM 烘焙                                                          */
/* ------------------------------------------------------------------ */

interface BakeResult {
  scene: Scene;
  geometries: PlaneGeometry[];
  materials: MeshBasicMaterial[];
}

/** 只用自发光面片搭一个"影棚"，烘完即弃 */
function bakeSoftboxScene(spec: StudioLightingSpec): BakeResult {
  const scene = new Scene();
  const geometries: PlaneGeometry[] = [];
  const materials: MeshBasicMaterial[] = [];

  for (const box of spec.softboxes) {
    const geometry = new PlaneGeometry(box.size[0], box.size[1]);
    const material = new MeshBasicMaterial({ side: DoubleSide });
    // MeshBasicMaterial 的 color 允许 >1：RT 是半浮点，能存下 HDR 强度
    material.color = new Color(box.color).multiplyScalar(box.intensity);
    const mesh = new Mesh(geometry, material);
    mesh.position.set(...box.position);
    mesh.lookAt(box.target[0], box.target[1], box.target[2]);
    geometries.push(geometry);
    materials.push(material);
    scene.add(mesh);
  }

  return { scene, geometries, materials };
}

function disposeBake(baked: BakeResult): void {
  for (const geometry of baked.geometries) geometry.dispose();
  for (const material of baked.materials) material.dispose();
  baked.scene.clear();
}

/* ------------------------------------------------------------------ */
/* 画布小工具（SSR 安全）                                               */
/* ------------------------------------------------------------------ */

function createCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
