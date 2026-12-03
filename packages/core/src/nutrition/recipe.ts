/**
 * 菜谱营养计算（规格 C3）
 *
 * 规则：
 * - 每份营养 = Σ(食材营养 × 用量) ÷ 份数
 * - 食材匹配优先级：精确名 → 别名 → 模糊（pg_trgm）→ 手动指定（匹配逻辑在服务端，
 *   本函数只负责"已匹配结果"的算术）
 * - 单位换算表存 food_unit_conversion（1 碗/1 勺/1 个 → 克）；
 *   标准公制单位（g / ml）按 1:1 视作克，无需换算表
 * - 匹配不上 → 计入 missing，界面标黄提示补录
 */

import { NUTRIENT_KEYS, type NutrientKey } from '../domain/constants.ts';
import type { IngredientLine, IngredientRatio, MissingIngredient, RecipeNutritionResult } from '../domain/types.ts';
import { round, safeDivide } from '../units/units.ts';
import { addNutrition, emptyNutrition, nutritionForGrams, normalizeNutrition, roundNutrition } from './nutrition.ts';

/** 可直接视作克的标准公制单位名（含中文与常见写法） */
const METRIC_UNIT_NAMES = new Set([
  'g',
  'gram',
  'grams',
  '克',
  'ml',
  'milliliter',
  'milliliters',
  '毫升',
  'cc',
]);

/** 判断单位名是否是可 1:1 折算为克的公制单位 */
export function isMetricUnitName(name: string | null | undefined): boolean {
  if (!name) return false;
  return METRIC_UNIT_NAMES.has(name.trim().toLowerCase());
}

/** 解析结果：克数 + 失败原因 */
export interface GramsResolution {
  grams: number | null;
  reason?: MissingIngredient['reason'];
}

/**
 * 把一行食材换算成克数。
 * 优先级：显式 grams → 子菜谱 → 公制单位 → 单位换算表。
 */
export function resolveIngredientGrams(line: IngredientLine): GramsResolution {
  // 1. 直接给了克数（按克录入场景）
  if (typeof line.grams === 'number' && Number.isFinite(line.grams) && line.grams > 0) {
    return { grams: line.grams };
  }

  // 2. 子菜谱：份数 × 整份克重
  if (line.isSubRecipe && line.subRecipe) {
    const sub = line.subRecipe;
    const servings = sub.servings && sub.servings > 0 ? sub.servings : 1;
    if (sub.totalWeightG && sub.totalWeightG > 0) return { grams: sub.totalWeightG * servings };
    return { grams: null, reason: 'no_conversion' };
  }

  // 3. 缺少数量
  if (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0) {
    return { grams: null, reason: 'no_quantity' };
  }

  // 4. 公制单位直接按克
  if (isMetricUnitName(line.unitName)) return { grams: line.quantity };

  // 5. 查单位换算表
  if (line.unitId != null && line.conversions && line.conversions.length > 0) {
    const conv = line.conversions.find((c) => c.unitId === line.unitId);
    if (conv && conv.grams > 0) return { grams: line.quantity * conv.grams };
  }

  return { grams: null, reason: 'no_conversion' };
}

export interface ComputeRecipeNutritionInput {
  ingredients: IngredientLine[];
  /** 份数（servings），<=0 时按 1 处理 */
  servings: number;
  /**
   * 成品额外克重（面糊加水、汤汁等无法追溯到单个食材的量）。
   * 只影响 per100g 的分母，不影响 total。
   */
  extraWeightG?: number;
}

/**
 * 计算菜谱营养（规格 C3）。
 * 返回 total / perServing / per100g 三套口径 + 缺失清单。
 */
export function computeRecipeNutrition(input: ComputeRecipeNutritionInput): RecipeNutritionResult {
  const servings = input.servings && input.servings > 0 ? input.servings : 1;

  let total = emptyNutrition();
  let totalWeightG = input.extraWeightG && input.extraWeightG > 0 ? input.extraWeightG : 0;
  const missing: MissingIngredient[] = [];
  const unconvertible: MissingIngredient[] = [];
  /** 逐行克数，最后统一算「比例」列 */
  const rows: IngredientRatio[] = [];

  for (const line of input.ingredients) {
    const label = line.foodName ?? (line.isSubRecipe ? '（子菜谱）' : '未命名食材');

    // --- 子菜谱：按其每 100g 营养 × 消耗克重折算 ---
    if (line.isSubRecipe && line.subRecipe) {
      const sub = line.subRecipe;
      const servingsUsed = sub.servings && sub.servings > 0 ? sub.servings : 1;
      const subGrams = (sub.totalWeightG ?? 0) * servingsUsed;
      if (sub.totalNutrition && subGrams > 0) {
        total = addNutrition(total, nutritionForGrams(sub.totalNutrition, subGrams));
        totalWeightG += subGrams;
        rows.push({ id: line.id, grams: subGrams, ratioPercent: null, isBase: Boolean(line.isRatioBase) });
      } else {
        unconvertible.push({
          ingredientId: line.id,
          name: label,
          reason: 'no_conversion',
          hint: '子菜谱缺少整份克重或营养数据，无法折算',
        });
        rows.push({ id: line.id, grams: null, ratioPercent: null, isBase: Boolean(line.isRatioBase) });
      }
      continue;
    }

    // --- 普通食材：先要有克数，再要有库内营养 ---
    const { grams, reason } = resolveIngredientGrams(line);

    if (grams == null) {
      const hint =
        reason === 'no_quantity'
          ? '缺少用量，请补填数量'
          : '该单位没有换算规则，请补充「1 单位 = 多少克」';
      unconvertible.push({ ingredientId: line.id, name: label, reason: reason ?? 'no_conversion', hint });
      rows.push({ id: line.id, grams: null, ratioPercent: null, isBase: Boolean(line.isRatioBase) });
      continue;
    }

    if (!line.foodId || !line.nutrition) {
      missing.push({
        ingredientId: line.id,
        name: label,
        reason: 'food_not_matched',
        hint: '未匹配到食材库，请补录或指定对应食材',
      });
      // 未匹配的食材重量仍然计入总重，保证 per100g 分母不至于失真
      totalWeightG += grams;
      rows.push({ id: line.id, grams, ratioPercent: null, isBase: Boolean(line.isRatioBase) });
      continue;
    }

    total = addNutrition(total, nutritionForGrams(line.nutrition, grams));
    totalWeightG += grams;
    rows.push({ id: line.id, grams, ratioPercent: null, isBase: Boolean(line.isRatioBase) });
  }

  // --- 「比例」列：烘焙比例法 ---
  // 基准 = 显式勾选的那行；没勾选（或它无法换算）时，退化为第一条能换算的食材。
  const flagged = rows.find((r) => r.isBase && r.grams != null && r.grams > 0);
  const base = flagged ?? rows.find((r) => r.grams != null && r.grams > 0);
  if (base) {
    base.isBase = true;
    for (const row of rows) {
      if (row.grams != null && row.grams > 0) row.ratioPercent = round((row.grams / base.grams!) * 100, 1);
    }
  }

  const perServing = emptyNutrition();
  for (const key of NUTRIENT_KEYS) perServing[key] = total[key] / servings;

  const per100g =
    totalWeightG > 0
      ? (() => {
          const out = emptyNutrition();
          for (const key of NUTRIENT_KEYS) out[key] = (total[key] / totalWeightG) * 100;
          return roundNutrition(out);
        })()
      : null;

  return {
    total: roundNutrition(total),
    perServing: roundNutrition(perServing),
    per100g,
    totalWeightG: round(totalWeightG, 0),
    perIngredient: rows,
    missing,
    unconvertible,
    complete: missing.length === 0 && unconvertible.length === 0,
  };
}

/* ------------------------------------------------------------------ */
/* 份量缩放（规格 4.9.1 use-scaled-amount）                             */
/* ------------------------------------------------------------------ */

/**
 * 把食材用量从原份数缩放到目标份数。
 * 返回 null 表示该行没有数值用量（如"适量"），UI 应原样展示原文。
 */
export function scaleIngredientQuantity(
  quantity: number | null | undefined,
  fromServings: number,
  toServings: number,
): number | null {
  if (quantity == null || !Number.isFinite(quantity)) return null;
  const factor = safeDivide(toServings, fromServings <= 0 ? 1 : fromServings);
  if (factor == null) return null;
  return round(quantity * factor, 2);
}

/** 缩放倍率 */
export function servingFactor(fromServings: number, toServings: number): number {
  const from = fromServings > 0 ? fromServings : 1;
  return toServings / from;
}

/** 营养标尺：把 perServing 结果按目标份数放大（每份 × 份数） */
export function scaleServingNutrition(
  perServing: Record<NutrientKey, number>,
  factor: number,
): Record<NutrientKey, number> {
  const out = emptyNutrition();
  for (const key of NUTRIENT_KEYS) out[key] = perServing[key] * factor;
  return roundNutrition(out);
}

/** 把整份营养归一化为"每 100g"（子菜谱作为食材时使用） */
export function toPer100g(
  totalNutrition: Partial<Record<NutrientKey, number>>,
  totalWeightG: number,
): Record<NutrientKey, number> | null {
  if (!totalWeightG || totalWeightG <= 0) return null;
  const base = normalizeNutrition(totalNutrition);
  const out = emptyNutrition();
  for (const key of NUTRIENT_KEYS) out[key] = (base[key] / totalWeightG) * 100;
  return roundNutrition(out);
}
