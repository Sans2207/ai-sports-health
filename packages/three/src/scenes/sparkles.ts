/**
 * B2 · Sparkles 悬浮微粒的纯参数层（规格 §19.4「Sparkles 扩大使用面」）
 *
 * drei 的 `<Sparkles>` 不可用（受限不引 drei），本文件 + `Sparkles.tsx` 用 three 原生
 * `Points` 复刻它。拆分的原因与 S2/S3/S5/S6 一致（README「分层原则」）：
 * **凡是不需要 WebGL 就能算的，都放这里**，`.tsx` 只负责把数喂给几何体与材质。
 *
 * ── 关键取舍：每一帧都要在 CPU 上重算位置吗？──────────────────────────
 *  不。位置只在构造时算一次（种子化随机数），波动与闪烁放进**顶点着色器**：
 *  每帧只更新一个 `uTime` uniform。这样 CPU 侧的逐帧成本是 O(1) 而非 O(count)，
 *  `frameloop="demand"` 下也更省 —— 这是比 drei 原实现更省的写法（drei 每帧重排 packed attribute）。
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：任一 `<Canvas>` 内的装饰层（S7 汇聚落定后、S3 营养环周、卡片右上角）
 *  数据语义：**零业务数据**。它不构成任何结论，删掉不影响可读性
 *  代价    ：1 个 draw call；顶点着色器 count 次；填充率由 gl_PointSize 与数量决定
 *  降级替身：calm 档 / 数量为 0 → `Sparkles` 返回 null
 *
 * 不 import three / React（纯数与字符串），`node --test` 可直跑。
 */

import { particleBudget, type RichnessTier } from '../richness.ts';

export interface SparkleOptions {
  /** 期望粒子数（会被档位预算与 LIMITS 双重夹取） */
  count?: number;
  /** 分布盒的半尺寸 [x, y, z]（世界单位） */
  scale?: readonly [number, number, number];
  /** 单点基础像素尺寸（会再乘透视衰减与 DPR） */
  size?: number;
  /** 漂移速率（着色器用它推进相位） */
  speed?: number;
  /** 峰值不透明度 0~1 */
  opacity?: number;
  color?: string;
  /** 每帧漂移幅度（世界单位），0 = 只闪烁不移动 */
  drift?: number;
  /** 随机种子：同一个种子永远得到同一份分布（便于截图复核与单测） */
  seed?: number;
  /** 华丽档位：决定上限 */
  tier?: RichnessTier;
}

export interface ResolvedSparkleOptions {
  count: number;
  scale: [number, number, number];
  size: number;
  speed: number;
  opacity: number;
  color: string;
  drift: number;
  seed: number;
}

/** 参数硬边界：越界一律吸附（把非法值交给 three 会得到 NaN 顶点，整片点云消失） */
export const SPARKLE_LIMITS = {
  count: [0, 400] as const,
  size: [0.5, 64] as const,
  speed: [0, 3] as const,
  opacity: [0, 1] as const,
  drift: [0, 1] as const,
} as const;

export const DEFAULT_SPARKLE_COLOR = '#9FC5FF';

function finitize(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? (value as number) : fallback;
}

function clampRange(value: number, range: readonly [number, number], fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  if (value < range[0]) return range[0];
  if (value > range[1]) return range[1];
  return value;
}

/**
 * 归一化并夹取所有参数。
 *
 * 两道夹：① 档位预算（§19.1③ 氛围层先降级）② 物理边界（SPARKLE_LIMITS）。
 * 顺序不能反 —— 先做合法性夹取再压预算，会让 budget 在边界值上失真。
 */
export function resolveSparkleOptions(options: SparkleOptions = {}): ResolvedSparkleOptions {
  const tier = options.tier ?? 'standard';
  const count = particleBudget(options.count, tier);

  const rawScale = options.scale ?? [1.2, 0.85, 1.2];
  const scale: [number, number, number] = [
    Math.max(0.01, finitize(rawScale[0], 1.2)),
    Math.max(0.01, finitize(rawScale[1], 0.85)),
    Math.max(0.01, finitize(rawScale[2], 1.2)),
  ];

  return {
    count,
    scale,
    size: clampRange(finitize(options.size, 11), SPARKLE_LIMITS.size, 11),
    speed: clampRange(finitize(options.speed, 0.55), SPARKLE_LIMITS.speed, 0.55),
    opacity: clampRange(finitize(options.opacity, 0.9), SPARKLE_LIMITS.opacity, 0.9),
    color: options.color ?? DEFAULT_SPARKLE_COLOR,
    drift: clampRange(finitize(options.drift, 0.05), SPARKLE_LIMITS.drift, 0.05),
    seed: finitize(options.seed, 20261015) >>> 0,
  };
}

/* ------------------------------------------------------------------ */
/* 确定性随机（mulberry32）                                             */
/* ------------------------------------------------------------------ */

/**
 * 为什么不用 `Math.random()`：粒子每次重挂载都会换一份分布，画面会"跳"；
 * 种子化之后同一个 seed 永远得到同一份分布 —— 截图对比与单测都能复现。
 */
export function createRandom(seed: number): () => number {
  let state = (Number.isFinite(seed) ? seed : 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 生成粒子初始位置（Float32Array，长度 count*3）。
 *
 * 用**分布盒内的均匀分布**而不是球分布：S3 营养环、S7 三环周围的空间本来就是扁的，
 * 球分布会把粒子甩到画面外的上下面，白占填充率。
 */
export function sparklePositions(count: number, seed: number, scale: readonly [number, number, number]): Float32Array {
  const total = Math.max(0, Math.floor(finitize(count, 0)));
  const result = new Float32Array(total * 3);
  const random = createRandom(seed);

  for (let i = 0; i < total; i += 1) {
    result[i * 3] = (random() * 2 - 1) * scale[0];
    result[i * 3 + 1] = (random() * 2 - 1) * scale[1];
    result[i * 3 + 2] = (random() * 2 - 1) * scale[2];
  }
  return result;
}

/**
 * 每粒一个 [0,1) 的相位种子：着色器用它错开闪烁与漂移的相位，
 * 否则整片点云会同频呼吸 —— 那种"整齐"恰恰是廉价的。
 */
export function sparkleSeeds(count: number, seed: number): Float32Array {
  const total = Math.max(0, Math.floor(finitize(count, 0)));
  const result = new Float32Array(total);
  const random = createRandom(seed ^ 0x9e3779b9);
  for (let i = 0; i < total; i += 1) result[i] = random();
  return result;
}

/** 单粒闪烁亮度 ∈[0,1]（纯函数，与着色器里的公式保持一致便于校验） */
/**
 * 单粒闪烁亮度 ∈[0,1]。
 *
 * 公式与顶点着色器里的那一行**必须一致** —— 两边不一致会出现
 * "文档说一个值、画面是另一个值"，而这类偏差极难被发现。
 */
export function sparkleTwinkle(seed01: number, time: number): number {
  const phase = seed01 * Math.PI * 2;
  // 非法时间按 0 处理：NaN 进 sin() 会在 GPU 上得到未定义行为
  const clock = Number.isFinite(time) ? time : 0;
  const raw = Math.sin(clock * (1.5 + seed01 * 2) + phase);
  return 0.45 + 0.55 * (raw * 0.5 + 0.5);
}

/** 给设计师/文档的口径说明：这一层不含任何业务结论 */
export function sparkleSummary(options: ResolvedSparkleOptions): string {
  return `悬浮微粒 ${options.count} 粒（上限 ${SPARKLE_LIMITS.count[1]}），仅装饰层，不含数据语义`;
}
