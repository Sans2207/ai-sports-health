/**
 * B1 · 接地柔影（AccumulativeShadows 的原生替代）
 *
 * 规格 §19.2 首页原文：「铸铁/不锈钢材质库 + **接地柔影**」。
 * 规格 §19.4 列的 drei AccumulativeShadows —— 但**受限不允许引入 drei**，
 * 而且要认清它的适用边界：
 *
 *  AccumulativeShadows 的代价是**先把影子逐帧累积渲染 N 帧**（默认几十帧），
 *  再冻结成静态贴图。它只在"相机不动、几何不动"时才有意义，
 *  而 S1 的哑铃是**缓慢自转 + 配重片随完成度变化**的 —— 每变一次就要重新累积，
 *  等于每 data change 手写一次 N 帧渲染。`frameloop="demand"` 下这是自相矛盾的。
 *
 *  本项目真正需要的是"**物体踩在地上有影**"这个感知线索，
 *  于是用**径向渐变 CanvasTexture 贴一张水平面**来提供它：
 *   - 一次性生成，之后零逐帧成本（影子是静态贴图，只有 radius 变了才重建）
 *   - 形状源自主体接地半径，跟着 dumbbell 的包围盒走，不会"浮空"
 *   - 与 AccumulativeShadows 的区别：它不追踪真实遮挡，
 *     所以**只对"主体是个大致圆/方的块"成立** —— S1 哑铃正符合，
 *     若要给细长/多孔物体用真实感阴影，应改回 `capability.allowShadows` 的 key light 投影
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：`<Canvas>` 内、紧贴主体下方（见 `scenes/ContactShadow.tsx`）
 *  数据语义：不含业务数据；`radius` 来自主体的接地半径（世界单位）
 *  代价    ：1 个 draw call + 一张 32~512² 的 R8 级贴图（一次性）
 *  降级替身：生成不出画布（SSR / 无 DOM）时返回 null → 组件渲染为空，
 *            画面只是"没有接地影"，绝不白屏、也不糊一块黑板
 *
 * 本文件**不 import React**（组件在 `scenes/ContactShadow.tsx`），
 * 于是下面这些纯函数能被 `node --test` 直接覆盖。
 */

import { CanvasTexture } from 'three';
import type { MaterialQuality } from './richness.ts';

export interface ContactShadowOptions {
  /** 主体接地半径（世界单位）；决定影面大小 */
  radius?: number;
  /** 影面相对 radius 的外扩倍数（1 = 恰好贴边，>1 = 留出虚边） */
  padding?: number;
  /** 阴影不透明度 0~1 */
  opacity?: number;
  quality?: MaterialQuality;
  /** 纹理尺寸上限（会被吸到 2 的幂） */
  maxTextureSize?: number;
}

export interface ContactShadowPlan {
  /** 纹理边长，一定是 2 的幂且 ∈ [MIN_TEXTURE_SIZE, maxTextureSize] */
  textureSize: number;
  /** 影面边长（世界单位） */
  planeSize: number;
  /** 最终不透明度 0~1 */
  opacity: number;
  /** 渐变四个停靠点（0→1 递增），内圈到虚边逐步衰减 */
  stops: ReadonlyArray<{ offset: number; alpha: number }>;
  /** 离地抬升（世界单位）：贴地渲染会与主地面 z-fighting */
  y: number;
}

export const MIN_TEXTURE_SIZE = 32;
export const DEFAULT_MAX_TEXTURE_SIZE = 512;

/** 向上吸到 2 的幂（2, 4, 8, …；非法值或非正数给 1） */
export function nextPowerOfTwo(value: number): number {
  if (!Number.isFinite(value) || value <= 1) return 1;
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

/** 夹上下限并把结果吸成 2 的幂 */
export function clampTextureSize(value: number, min = MIN_TEXTURE_SIZE, max = DEFAULT_MAX_TEXTURE_SIZE): number {
  if (!Number.isFinite(value)) return min;
  const snapped = nextPowerOfTwo(value);
  if (snapped < min) return nextPowerOfTwo(min);
  if (snapped > max) return nextPowerOfTwo(max);
  return snapped;
}

/** 画质 → 建议纹理边长（high 512 / medium 256 / low 128） */
export function suggestedTextureSize(quality: MaterialQuality): number {
  if (quality === 'high') return 512;
  if (quality === 'medium') return 256;
  return 128;
}

/** 渐变停靠点：alpha 必须落在 [0,1]，offset 严格递增（见 `validateStops`） */
function defaultStops(): ReadonlyArray<{ offset: number; alpha: number }> {
  return [
    { offset: 0, alpha: 1 },
    { offset: 0.42, alpha: 0.62 },
    { offset: 0.72, alpha: 0.2 },
    { offset: 1, alpha: 0 },
  ];
}

/** 纯计算：给出影面的所有几何/α 参数（只是算式，不碰 DOM） */
export function contactShadowPlan(options: ContactShadowOptions = {}): ContactShadowPlan {
  const quality = options.quality ?? 'medium';
  const radius = Number.isFinite(options.radius) ? Math.max(0.05, options.radius as number) : 1;
  const padding = Number.isFinite(options.padding) ? Math.max(1, options.padding as number) : 1.35;
  const maxTextureSize = Number.isFinite(options.maxTextureSize)
    ? clampTextureSize((options.maxTextureSize as number) || DEFAULT_MAX_TEXTURE_SIZE, MIN_TEXTURE_SIZE, DEFAULT_MAX_TEXTURE_SIZE)
    : DEFAULT_MAX_TEXTURE_SIZE;

  const rawOpacity = Number.isFinite(options.opacity) ? (options.opacity as number) : 0.55;
  // 低端画质再压一档不透明度：GPU 带宽有限，深色大块的 alpha 混合是纯填充开销，
  // 而且低端设备本来就走"更少层次"的静态构图
  const opacityForQuality = quality === 'low' ? rawOpacity * 0.75 : rawOpacity;
  const opacity = Math.max(0, Math.min(1, opacityForQuality));

  const textureSize = clampTextureSize(Math.min(suggestedTextureSize(quality), maxTextureSize), MIN_TEXTURE_SIZE, maxTextureSize);

  return {
    textureSize,
    planeSize: radius * 2 * padding,
    opacity,
    stops: defaultStops(),
    // 0.004 世界单位：够躲开 z-fighting，肉眼又看不出"影子浮起来"
    y: 0.004,
  };
}

/** 供单测查看：停靠点必须严格递增且都落在 [0,1] */
export function validateStops(stops: ReadonlyArray<{ offset: number; alpha: number }>): boolean {
  if (stops.length < 2) return false;
  let previous = -1;
  for (const stop of stops) {
    if (!Number.isFinite(stop.offset) || stop.offset < 0 || stop.offset > 1) return false;
    if (stop.offset <= previous) return false;
    if (!Number.isFinite(stop.alpha) || stop.alpha < 0 || stop.alpha > 1) return false;
    previous = stop.offset;
  }
  return true;
}

/**
 * 把径向渐变画到给定 2D 上下文。
 *
 * 抽成"吃 ctx"的形式是为了能在 node 里用**假 ctx**验证停靠点
 * （真 canvas 拿不到，但 `addColorStop` 的调用序列是能被断言的）。
 */
export function drawContactShadow(ctx: CanvasLikeContext, plan: ContactShadowPlan = contactShadowPlan()): void {
  const size = plan.textureSize;
  const center = size / 2;

  ctx.clearRect(0, 0, size, size);
  const gradient = ctx.createRadialGradient(center, center, 0, center, center, center);
  for (const stop of plan.stops) {
    gradient.addColorStop(stop.offset, `rgba(0,0,0,${stop.alpha})`);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
}

/** 我们只用 CanvasRenderingContext2D 的这三个能力，抽窄接口便于注入测试替身 */
export interface CanvasLikeContext {
  clearRect(x: number, y: number, width: number, height: number): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): {
    addColorStop(offset: number, color: string): void;
  };
  fillRect(x: number, y: number, width: number, height: number): void;
  fillStyle: unknown;
}

/**
 * 生成接地柔影贴图。
 *
 * 返回 null 的场合（SSR / 无 DOM / 无 2D 上下文）都由
 * `scenes/ContactShadow.tsx` 走降级替身，不抛错。
 */
export function createContactShadowTexture(options: ContactShadowOptions = {}): CanvasTexture | null {
  const plan = contactShadowPlan(options);

  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = createCanvasElement(plan.textureSize, plan.textureSize);
  } catch {
    canvas = null;
  }
  if (!canvas) return null;

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  drawContactShadow(ctx as unknown as CanvasLikeContext, plan);
  return new CanvasTexture(canvas);
}

function createCanvasElement(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
