/**
 * S3 · 营养三层环的弧/环几何纯计算（规格 §16.2 S3）
 *
 * 规格原话：「蛋白/脂肪/碳水立体环，**环厚=克数、弧长=占比**」。
 * 于是这里有两个独立的量：
 *  - `share`  供能占比 0~1 → 决定**弧长**（圆周上占多少）
 *  - `grams`  克数         → 决定**环厚**（管径，看起来有多"重"）
 *
 * 为什么要分层（三层而不是挤在一个平面上）：
 *  三大营养素同时用颜色 + 弧长表达时，一根环上三段颜色容易读错
 *  （"哪段是我的"）。拆成同心三层后，每层的弧长仍然是自己的占比，
 *  但"这是蛋白"由半径唯一确定，不需要靠颜色去认领。
 *
 * ⚠️ 纯函数：**不 import three**。角度、厚度、坐标全用普通数字算，
 * 于是能被 `node --test` 直接跑（three 的向量类在 node 里跑没有意义），
 * 组件那边只负责把算出来的数喂给 `<torusGeometry>`。
 */

import { clamp01 } from '../plate-summary.ts';

/** 三大营养素键（与 `VisualDataSet.macros` 的字段一一对应） */
export type MacroKey = 'protein' | 'fat' | 'carbs';

export const MACRO_KEYS: readonly MacroKey[] = ['protein', 'fat', 'carbs'] as const;

export const MACRO_LABELS: Record<MacroKey, string> = {
  protein: '蛋白质',
  fat: '脂肪',
  carbs: '碳水',
};

/**
 * 配色沿用 2D `MuscleMap2D` 的语义色族（蓝/琥珀/青），
 * 这样用户在 2D 与 3D 之间切换时不用重新学一套颜色。
 * 值写成十六进制而非 CSS 变量：three 的材质要真实颜色字符串。
 */
export const MACRO_COLORS: Record<MacroKey, string> = {
  protein: '#3B82F6',
  fat: '#F59E0B',
  carbs: '#22D3EE',
};

/** 蛋白/碳水 4 kcal/g、脂肪 9 kcal/g（营养学通用值，用于把占比反推成克数） */
export const KCAL_PER_GRAM: Record<MacroKey, number> = {
  protein: 4,
  fat: 9,
  carbs: 4,
};

/** 一整圈的弧度 */
export const FULL_CIRCLE = Math.PI * 2;

/** 环的起始角：12 点方向（正上方）。three 里 +Y 朝上，所以从 π/2 起绕 */
export const START_ANGLE = Math.PI / 2;

/** 营养素分档（驱动配色深浅与文案口吻） */
export type MacroTier = 'dominant' | 'balanced' | 'minor' | 'none';

/** 分档阈值：≥50% 主导、≥25% 均衡、>0 少量、0 缺项 */
export const MACRO_TIER_THRESHOLDS = { dominant: 0.5, balanced: 0.25 } as const;

export function macroTier(share: number): MacroTier {
  if (!Number.isFinite(share) || share <= 0) return 'none';
  if (share >= MACRO_TIER_THRESHOLDS.dominant) return 'dominant';
  if (share >= MACRO_TIER_THRESHOLDS.balanced) return 'balanced';
  return 'minor';
}

/**
 * 把 `VisualDataSet.macros` 归一化成和为 1 的占比。
 *
 * 边界（决定了环会不会画坏，所以写死在这）：
 *  - 任意项为 NaN / 负数 → 当成 0（缺项，不是负数）
 *  - 三项全 0（还没记饮食）→ 返回全 0，**不**均分成 1/3。
 *    均分会凭空造出一顿不存在的饭，比画空环更糟。
 */
export function normalizeMacroShares(macros: {
  protein: number;
  fat: number;
  carbs: number;
}): Record<MacroKey, number> {
  const safe = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

  const protein = safe(macros.protein);
  const fat = safe(macros.fat);
  const carbs = safe(macros.carbs);

  const total = protein + fat + carbs;
  if (total <= 0) return { protein: 0, fat: 0, carbs: 0 };

  // 保留 4 位小数：three 的顶点数据用 Float32，超过 7 位有效数字没有意义
  const round = (value: number) => Math.round((value / total) * 10000) / 10000;
  return { protein: round(protein), fat: round(fat), carbs: round(carbs) };
}

/**
 * 由占比反推"等效克数比例"：用于决定环厚。
 *
 * 注意这不是营养学上的真实克数（那需要总热量），而是
 * 「在同等总热量下，这份占比对应多少克」的相对量。
 * 换句话说：脂肪占比 30% 时，等效克数会比碳水占比 30% 时更高（9 vs 4 kcal/g），
 * 这正是"脂肪环更厚"应该被看出来的物理原因。
 */
export function macroGramWeights(shares: Record<MacroKey, number>): Record<MacroKey, number> {
  const protein = shares.protein / KCAL_PER_GRAM.protein;
  const fat = shares.fat / KCAL_PER_GRAM.fat;
  const carbs = shares.carbs / KCAL_PER_GRAM.carbs;

  const total = protein + fat + carbs;
  if (total <= 0) return { protein: 0, fat: 0, carbs: 0 };

  const round = (value: number) => Math.round((value / total) * 10000) / 10000;
  return { protein: round(protein), fat: round(fat), carbs: round(carbs) };
}

/** 单层环的全部几何参数（组件直接喂给 `<torusGeometry>`） */
export interface MacroArc {
  key: MacroKey;
  label: string;
  color: string;
  /** 供能占比 0~1（决定弧长） */
  share: number;
  /** 等效克数比例 0~1（决定环厚） */
  gramWeight: number;
  tier: MacroTier;
  /** 起始角（弧度，顺时针递增） */
  startAngle: number;
  /** 结束角（弧度） */
  endAngle: number;
  /** 扫过的弧度 = 占比 × 一整圈（严格等比，不做修正） */
  sweepAngle: number;
  /** 环中心线半径（同心三层逐层外扩） */
  radius: number;
  /** 管半径 = 环厚 */
  tube: number;
  /** 换算成"克"的可读文案 */
  gramLabel: string;
}

export interface MacroArcOptions {
  /** 基础半径 */
  baseRadius?: number;
  /** 层间距（每层往外扩多少）—— 三层不靠角度间隙分隔，靠半径分隔 */
  layerGap?: number;
  /** 管半径下限（占比为 0 时至少能看见一圈细线，而不是整环消失） */
  minTube?: number;
  /** 管半径上限（避免脂肪环粗到糊住内层） */
  maxTube?: number;
}

/**
 * 生成三层环的几何参数。
 *
 * 约定（组件与单测共用，改动要同步）：
 *  - 角度从 12 点（π/2）起**顺时针**增长
 *  - **弧长严格 = `share × 2π`，不做任何修正**
 *    （曾经想给每层留一个角度间隙让分层更明显，但那会让规格承诺的
 *     "弧长=占比"在数值上不成立 —— 30% 就不该量出 28%。
 *     分层靠 `layerGap` 的半径差，本来就不会糊在一起。）
 *  - 环厚 = `minTube + gramWeight × (maxTube − minTube)`
 */
export function buildMacroArcs(
  macros: { protein: number; fat: number; carbs: number },
  options: MacroArcOptions = {},
): MacroArc[] {
  const {
    baseRadius = 0.85,
    layerGap = 0.42,
    minTube = 0.045,
    maxTube = 0.16,
  } = options;

  const shares = normalizeMacroShares(macros);
  const grams = macroGramWeights(shares);

  let cursor = START_ANGLE;

  return MACRO_KEYS.map((key, index) => {
    const share = shares[key];
    const gramWeight = grams[key];

    // 弧长严格正比于占比；占比为 0 时自然是 0（该层不画弧）
    const sweepAngle = share * FULL_CIRCLE;
    const startAngle = cursor;
    cursor += sweepAngle;

    return {
      key,
      label: MACRO_LABELS[key],
      color: MACRO_COLORS[key],
      share,
      gramWeight,
      tier: macroTier(share),
      startAngle,
      endAngle: startAngle + sweepAngle,
      sweepAngle,
      radius: baseRadius + index * layerGap,
      tube: minTube + gramWeight * (maxTube - minTube),
      gramLabel: `${Math.round(gramWeight * 100)}%`,
    };
  });
}

/**
 * 营养环的可访问文本摘要（3D 画布给不了读屏信息，文案必须由外层提供）。
 *
 * 与 2D `ProgressRing` 用的是**同一份 share**，所以降级到 2D 时结论不变。
 */
export function macroSummary(macros: {
  protein: number;
  fat: number;
  carbs: number;
}): { label: string; hasData: boolean; dominant: MacroKey | null; dominantShare: number } {
  const shares = normalizeMacroShares(macros);
  const total = shares.protein + shares.fat + shares.carbs;

  if (total <= 0) {
    return { label: '还没有记录今日营养素，无法计算三大营养素占比', hasData: false, dominant: null, dominantShare: 0 };
  }

  const arcs = buildMacroArcs(macros);
  // 环上减掉了层间隙，文案要还原成"纯占比"
  const dominantArc = arcs.reduce((best, arc) => (arc.share > best.share ? arc : best), arcs[0]!);

  const percent = (share: number) => Math.round(share * 100);
  const parts = MACRO_KEYS.map((key) => `${MACRO_LABELS[key]} ${percent(shares[key])}%`);

  return {
    label: `三大营养素供能占比：${parts.join('、')}，以${MACRO_LABELS[dominantArc.key]}为主`,
    hasData: true,
    dominant: dominantArc.key,
    dominantShare: dominantArc.share,
  };
}

/** 环厚档位对应的亮度系数（组件给材质 emissiveIntensity 用，避免高亮环"发光过度"） */
export function macroEmissiveIntensity(arc: MacroArc): number {
  return arc.tier === 'dominant' ? 0.55 : arc.tier === 'balanced' ? 0.32 : 0.16;
}

export { clamp01 };
