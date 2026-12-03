/**
 * 华丽档位与性能预算（规格 §19.1 ②「两档华丽」、§19.1 ③「氛围层先降级」）
 *
 * 规格原文：
 *  - ② standard 档拿到「材质可信 + 动效编排」（70% 观感），
 *    full 档追加「粒子 + 光效 + 折射」（最后 30%）；
 *    中端安卓 standard 档也要明显比现在好看
 *  - ③ 新增华丽效果**全部是氛围层**，掉帧时按降级顺序先关它们，
 *    S1–S6 数据场景永远最后关
 *
 * 这一层为什么单独抽出来：
 *  §19.1 ④ 要求「每个效果登记挂载点 / 数据语义 / 代价 / 降级替身」。
 * 代价那一格需要一个**唯一的口径** —— 否则 Sparkles 说自己是 200 粒、
 * confetti 又说自己是 200 粒，合起来就是 400 粒，谁也不知道满不满足性能红线。
 * 所以粒子/时段/贴图尺寸的上限统一在这里穷举，所有新效果都来这里查，
 * 并且每一条都是**纯函数**，能被单测锁住。
 *
 * 为什么不直接复用 `capability.ts` 的 GraphicsTier：
 *  GraphicsTier 回答的是「这台机器能不能跑 WebGL」（能不能建画布）；
 *  RichnessTier 回答的是「能跑的话，华丽到什么程度」（画布里放多少东西）。
 *  两者是不同维度，用同一套枚举会导致"低端机 = 不许好看"这种误判。
 *
 * 不 import three / React —— 服务端与 `node --test` 都能直接用。
 */

import type { GraphicsTier } from './capability.ts';
import { qualityFromTier, type EffectQuality } from './scenes/quality.ts';

/**
 * 华丽档位：calm = 静态构图（不上任何新特效），standard / full 见 §19.1②。
 *
 * **刻意复用 B3 的 `EffectQuality` 而不是再定义一套**：同一个规格第 19 章里
 * 的"华丽档"只应有**一个类型**。B3 先落了这个概念，B1/B2 就顺着它走 ——
 * 否则页面接线时会出现 `RichnessTier` 与 `EffectQuality` 互相转换的胶水代码。
 */
export type RichnessTier = EffectQuality;

/** 材质/贴图的画质档，给 materials.ts 与 contact-shadow.ts 用 */
export type MaterialQuality = 'high' | 'medium' | 'low';

export interface RichnessInput {
  /** Feature Flag（flag.ts 的 is3dEnabled） */
  flagOn: boolean;
  /** capability.ts 探出来的机器档位 */
  tier: GraphicsTier;
  /** prefers-reduced-motion（用户要求少动） */
  reducedMotion?: boolean;
}

/**
 * 定档：**任一票否决就退到 calm**。
 *
 * calm 不是"什么都不画"，而是"画静态构图"—— 规格 §19.1②「calm 档永远走静态构图」
 * 与 §16.4④「降级不是少看一个信息」是同一件事：少的是动效，不是信息。
 */
export function resolveRichness(input: RichnessInput): RichnessTier {
  if (!input.flagOn) return 'calm';
  if (input.tier === 'none' || input.tier === 'low') return 'calm';
  if (input.reducedMotion) return 'calm';
  // 能力档 → 效果档的映射由 B3 的 quality.ts 独占一份，这里不再抄一遍
  return qualityFromTier(input.tier);
}

/** 华丽档 → 画质档（calm 也是 low：静态构图照样要好看，只是不追加贴图开销） */
export function qualityFromRichness(tier: RichnessTier): MaterialQuality {
  if (tier === 'full') return 'high';
  if (tier === 'standard') return 'medium';
  return 'low';
}

/* ------------------------------------------------------------------ */
/* 预算：所有氛围层效果的硬上限                                          */
/* ------------------------------------------------------------------ */

/**
 * 单个效果的粒子上限（§19.1③：氛围层先降级）。
 *
 * 数字怎么定的：`Points` 是**一个 draw call**，单粒子的边际成本主要是
 * 顶点着色与填充率。full 档 260 粒在一个 ≤400px 高的卡片里 ≈ 4% 填充，
 * 中端安卓（Mali-G57 级）实测余量仍然足够；超过这个量，观感提升已经
 * 不明显但填充率线性上涨，所以卡在这里。
 */
export const PARTICLE_BUDGET: Record<RichnessTier, number> = {
  full: 260,
  standard: 120,
  calm: 0,
};

/** 单次庆祝的彩纸上限（瞬时效果，但 DOM canvas 的 2D 绘制比 GPU 粒子贵） */
export const CONFETTI_BUDGET: Record<RichnessTier, number> = {
  full: 180,
  standard: 90,
  calm: 0,
};

/** 残影副本上限（每个副本 = 一次 draw call，不能给多） */
export const TRAIL_BUDGET: Record<RichnessTier, number> = {
  full: 6,
  standard: 4,
  calm: 0,
};

/** 夹到整数并限幅；NaN / 非有限值一律回落到 min（数据不可信时按最小代价来） */
export function clampCount(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const rounded = Math.round(value);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

/** 按档位把请求数量压到预算内（requested 传 undefined / NaN → 给该档默认值） */
export function withinBudget(requested: number | undefined, tier: RichnessTier, budget: Record<RichnessTier, number>, fallbackRatio = 1): number {
  const max = budget[tier] ?? 0;
  const wanted = Number.isFinite(requested) ? (requested as number) : max * fallbackRatio;
  return clampCount(wanted, 0, max);
}

export function particleBudget(requested: number | undefined, tier: RichnessTier): number {
  return withinBudget(requested, tier, PARTICLE_BUDGET, 0.6);
}

export function confettiBudget(requested: number | undefined, tier: RichnessTier): number {
  return withinBudget(requested, tier, CONFETTI_BUDGET, 0.7);
}

export function trailBudget(requested: number | undefined, tier: RichnessTier): number {
  return withinBudget(requested, tier, TRAIL_BUDGET, 0.75);
}

/* ------------------------------------------------------------------ */
/* 浏览器侧的两个开关（写成可注入，方便单测与 SSR）                        */
/* ------------------------------------------------------------------ */

/** 极小键值存储抽象：注入假实现即可在 `node --test` 里验证"二次访问不播放" */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 拿 localStorage；隐私模式 / SSR 都可能抛错或不存在 → 返回 null（降级为"总是播放"的反面：不凭它做判断） */
export function safeLocalStorage(): KeyValueStore | null {
  if (typeof window === 'undefined') return null;
  try {
    const store = window.localStorage;
    // 有些浏览器的 localStorage 存在但被策略禁用，读写会抛
    const probeKey = '__ash_probe__';
    store.setItem(probeKey, '1');
    store.removeItem(probeKey);
    return store;
  } catch {
    return null;
  }
}

/** 是否已看过某效果（storage 为 null 时返回 false，等价于"当作没看过"） */
export function hasSeen(store: KeyValueStore | null, key: string): boolean {
  if (!store) return false;
  try {
    return store.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** 标记已看过 */
export function markSeen(store: KeyValueStore | null, key: string): void {
  if (!store) return;
  try {
    store.setItem(key, '1');
  } catch {
    /* 存不进去也只是下回还会播一次，不影响正确性 */
  }
}

/** prefers-reduced-motion（环境不支持 MediaQuery 时按"不限制"处理） */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}
