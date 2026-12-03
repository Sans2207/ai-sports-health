/**
 * 宏量营养素目标（规格 3.2 B2）
 *
 * 规则：
 * - 蛋白质：减脂 1.6–2.2 g/kg，增肌 1.6–2.0 g/kg（本函数默认取区间中点，可覆盖）
 * - 脂肪：20%–30% 供能（默认中点 25%）
 * - 碳水：剩余热量
 *
 * 输出同时给「克数」与「热量占比」，供饮食页宏量环形图直接使用。
 */

import {
  FAT_KCAL_RATIO,
  KCAL_PER_GRAM,
  PROTEIN_G_PER_KG,
  type GoalType,
  type MacroKey,
} from '../domain/constants.ts';
import { round } from '../units/units.ts';

export interface MacroTargetInput {
  weightKg: number;
  /** 每日目标热量 */
  targetKcal: number;
  goalType: GoalType;
  /** 覆盖蛋白质系数（g/kg），留空取区间中点 */
  proteinPerKg?: number;
  /** 覆盖脂肪供能比（0~1），留空取 0.25 */
  fatRatio?: number;
}

export interface MacroTargetResult {
  proteinG: number;
  fatG: number;
  carbsG: number;
  proteinKcal: number;
  fatKcal: number;
  carbsKcal: number;
  /** 三项热量占比合计 = 1（因碳水兜底，可能因四舍五入略有偏差） */
  ratio: Record<MacroKey, number>;
  /** 实际使用的系数，便于 UI 说明 */
  usedProteinPerKg: number;
  usedFatRatio: number;
  /** 极端情况下（目标热量过低）碳水被压到 0，需要给用户提示 */
  carbsClamped: boolean;
}

/** 取区间中点 */
function midpoint(range: { min: number; max: number }): number {
  return (range.min + range.max) / 2;
}

/** 计算宏量目标 */
export function calcMacroTargets(input: MacroTargetInput): MacroTargetResult {
  const proteinRange = PROTEIN_G_PER_KG[input.goalType] ?? PROTEIN_G_PER_KG.maintain;
  const proteinPerKg = input.proteinPerKg ?? midpoint(proteinRange);
  const fatRatio = input.fatRatio ?? midpoint(FAT_KCAL_RATIO);

  const proteinG = input.weightKg * proteinPerKg;
  const fatG = (input.targetKcal * fatRatio) / KCAL_PER_GRAM.fat;

  const proteinKcal = proteinG * KCAL_PER_GRAM.protein;
  const fatKcal = fatG * KCAL_PER_GRAM.fat;
  const remainingKcal = input.targetKcal - proteinKcal - fatKcal;
  const carbsClamped = remainingKcal < 0;
  const carbsKcal = Math.max(0, remainingKcal);
  const carbsG = carbsKcal / KCAL_PER_GRAM.carbs;

  const totalKcal = proteinKcal + fatKcal + carbsKcal || 1;

  return {
    proteinG: round(proteinG, 1),
    fatG: round(fatG, 1),
    carbsG: round(carbsG, 1),
    proteinKcal: round(proteinKcal, 0),
    fatKcal: round(fatKcal, 0),
    carbsKcal: round(carbsKcal, 0),
    ratio: {
      proteinContent: round(proteinKcal / totalKcal, 4),
      fatContent: round(fatKcal / totalKcal, 4),
      carbohydrateContent: round(carbsKcal / totalKcal, 4),
    },
    usedProteinPerKg: round(proteinPerKg, 2),
    usedFatRatio: round(fatRatio, 3),
    carbsClamped,
  };
}

/** 由克数反算热量（营养环形图 / 每餐汇总用） */
export function macroKcal(grams: { protein?: number; fat?: number; carbs?: number }): {
  proteinKcal: number;
  fatKcal: number;
  carbsKcal: number;
  totalKcal: number;
} {
  const proteinKcal = (grams.protein ?? 0) * KCAL_PER_GRAM.protein;
  const fatKcal = (grams.fat ?? 0) * KCAL_PER_GRAM.fat;
  const carbsKcal = (grams.carbs ?? 0) * KCAL_PER_GRAM.carbs;
  return {
    proteinKcal: round(proteinKcal, 0),
    fatKcal: round(fatKcal, 0),
    carbsKcal: round(carbsKcal, 0),
    totalKcal: round(proteinKcal + fatKcal + carbsKcal, 0),
  };
}

/**
 * 计算宏量占比（用于环形图）。
 * 输入在营养字段键名空间（proteinContent / fatContent / carbohydrateContent），
 * 与 domain/constants 的 MACRO_KEYS 对齐。
 */
export function macroRatio(grams: Partial<Record<MacroKey, number>>): Record<MacroKey, number> {
  const kcal = macroKcal({
    protein: grams.proteinContent ?? 0,
    fat: grams.fatContent ?? 0,
    carbs: grams.carbohydrateContent ?? 0,
  });
  const total = kcal.totalKcal || 1;
  return {
    proteinContent: round(kcal.proteinKcal / total, 4),
    fatContent: round(kcal.fatKcal / total, 4),
    carbohydrateContent: round(kcal.carbsKcal / total, 4),
  };
}

/* ------------------------------------------------------------------ */
/* 进度对比（饮食日志三环 / 剩余额度）                                   */
/* ------------------------------------------------------------------ */

export interface MacroProgressInput {
  /** 目标克数 */
  target: Partial<Record<MacroKey, number>>;
  /** 已摄入克数 */
  actual: Partial<Record<MacroKey, number>>;
}

export interface MacroProgressItem {
  key: MacroKey;
  target: number;
  actual: number;
  remaining: number;
  /** 完成度，可超 1 */
  completion: number;
  over: boolean;
}

/** 逐一对比三大营养素的目标与摄入 */
export function calcMacroProgress(input: MacroProgressInput): MacroProgressItem[] {
  return (['proteinContent', 'fatContent', 'carbohydrateContent'] as MacroKey[]).map((key) => {
    const target = input.target[key] ?? 0;
    const actual = input.actual[key] ?? 0;
    return {
      key,
      target: round(target, 1),
      actual: round(actual, 1),
      remaining: round(target - actual, 1),
      completion: target > 0 ? round(actual / target, 4) : 0,
      over: target > 0 && actual > target,
    };
  });
}
