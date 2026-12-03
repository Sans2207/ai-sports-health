/**
 * 营养值通用工具（规格 4.9.2 / C3）
 *
 * Mealie 只存字符串不计算；本项目一律按**数值 + 每 100g** 存储与计算。
 * 这里只放与"量"无关的纯函数；菜谱级汇总见 `recipe.ts`。
 */

import { NUTRIENT_KEYS, type NutrientKey } from '../domain/constants.ts';
import type { NutritionPer100g } from '../domain/types.ts';
import { round } from '../units/units.ts';

/** 创建一个全部为 0 的营养记录 */
export function emptyNutrition(): Record<NutrientKey, number> {
  return Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, 0])) as Record<NutrientKey, number>;
}

/** 把可能为 null/undefined/NaN 的营养对象规整为纯数值记录 */
export function normalizeNutrition(input: NutritionPer100g | null | undefined): Record<NutrientKey, number> {
  const out = emptyNutrition();
  if (!input) return out;
  for (const key of NUTRIENT_KEYS) {
    const v = input[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
  }
  return out;
}

/** 按克数换算：把「每 100g」营养折算成实际克重的营养 */
export function nutritionForGrams(
  per100g: NutritionPer100g | null | undefined,
  grams: number,
): Record<NutrientKey, number> {
  const base = normalizeNutrition(per100g);
  const factor = grams / 100;
  const out = emptyNutrition();
  for (const key of NUTRIENT_KEYS) out[key] = base[key] * factor;
  return out;
}

/** 按倍率缩放营养（份量缩放用，规格 4.9.1 use-scaled-amount） */
export function scaleNutrition(
  nutrition: NutritionPer100g | null | undefined,
  factor: number,
): Record<NutrientKey, number> {
  const base = normalizeNutrition(nutrition);
  const out = emptyNutrition();
  for (const key of NUTRIENT_KEYS) out[key] = base[key] * factor;
  return out;
}

/** 逐项相加 */
export function addNutrition(
  ...items: Array<NutritionPer100g | null | undefined>
): Record<NutrientKey, number> {
  const out = emptyNutrition();
  for (const item of items) {
    const n = normalizeNutrition(item);
    for (const key of NUTRIENT_KEYS) out[key] += n[key];
  }
  return out;
}

/** 按固定小数位整理，避免 UI 出现 12.340000000000002 */
export function roundNutrition(
  nutrition: Record<NutrientKey, number>,
  digits = 1,
): Record<NutrientKey, number> {
  const out = emptyNutrition();
  for (const key of NUTRIENT_KEYS) {
    // 能量取整，钠/胆固醇取整（mg），其余保留一位小数
    out[key] = key === 'calories' || key === 'sodiumContent' || key === 'cholesterolContent'
      ? Math.round(nutrition[key])
      : round(nutrition[key], digits);
  }
  return out;
}

/** 三大营养素的供能占比是否合理（蛋白质+脂肪+碳水 ≈ 能量值），用于数据校验提示 */
export function nutritionSanityCheck(nutrition: NutritionPer100g): {
  ok: boolean;
  computedKcal: number;
  declaredKcal: number;
  diffPct: number | null;
} {
  const n = normalizeNutrition(nutrition);
  const computedKcal = n.proteinContent * 4 + n.fatContent * 9 + n.carbohydrateContent * 4;
  const declaredKcal = n.calories;
  const diffPct =
    declaredKcal > 0 ? round(Math.abs(computedKcal - declaredKcal) / declaredKcal * 100, 0) : null;
  // 允许 20% 偏差（膳食纤维、糖醇、酒精等会造成差异）
  return { ok: diffPct == null ? true : diffPct <= 20, computedKcal: round(computedKcal, 0), declaredKcal, diffPct };
}
