/**
 * 基础代谢率 BMR（规格 3.2 B2，公式必须按此实现）
 *
 * - Mifflin-St Jeor（默认）：
 *   男 `10×kg + 6.25×cm − 5×age + 5`
 *   女 `10×kg + 6.25×cm − 5×age − 161`
 * - Katch-McArdle（**有体脂率时**使用）：`370 + 21.6 × 瘦体重kg`
 *
 * 参考实现：wger `core/models/profile.py`（规格 4.5 ①）。
 */

import type { Gender } from '../domain/constants.ts';
import { round } from '../units/units.ts';

export type BmrFormula = 'mifflin_st_jeor' | 'katch_mcardle';

export interface BmrInput {
  weightKg: number;
  heightCm: number;
  ageYears: number;
  gender: Gender;
  /** 体脂率 %；提供时自动切换为 Katch-McArdle */
  bodyFatPct?: number | null;
  /** 强制指定公式（用于「5 种公式对照」类展示，规格 4.7.1 #1） */
  forceFormula?: BmrFormula;
}

export interface BmrResult {
  /** BMR（kcal/天），已四舍五入到整数 */
  value: number;
  formula: BmrFormula;
  /** 使用的瘦体重（Katch-McArdle 时非空） */
  leanBodyMassKg: number | null;
  /** 公式说明，便于在 UI 上解释数值来源 */
  formulaLabel: string;
}

/** 瘦体重 = 体重 × (1 − 体脂率) */
export function calcLeanBodyMass(weightKg: number, bodyFatPct: number): number {
  return weightKg * (1 - bodyFatPct / 100);
}

/** 计算年龄（周岁） */
export function calcAge(birthdate: Date | string, at: Date = new Date()): number {
  const bd = typeof birthdate === 'string' ? new Date(birthdate) : birthdate;
  if (Number.isNaN(bd.getTime())) return 0;
  let age = at.getFullYear() - bd.getFullYear();
  const monthDiff = at.getMonth() - bd.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && at.getDate() < bd.getDate())) {
    age -= 1;
  }
  return Math.max(age, 0);
}

/** Mifflin-St Jeor */
export function mifflinStJeor(weightKg: number, heightCm: number, ageYears: number, gender: Gender): number {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * ageYears;
  return gender === 'male' ? base + 5 : base - 161;
}

/** Katch-McArdle（需要瘦体重） */
export function katchMcArdle(leanBodyMassKg: number): number {
  return 370 + 21.6 * leanBodyMassKg;
}

/**
 * 计算 BMR。
 * 规则：显式指定 forceFormula 优先；否则有体脂率走 Katch-McArdle，没有走 Mifflin-St Jeor。
 */
export function calcBmr(input: BmrInput): BmrResult {
  const { weightKg, heightCm, ageYears, gender, bodyFatPct, forceFormula } = input;

  const hasBodyFat =
    typeof bodyFatPct === 'number' && Number.isFinite(bodyFatPct) && bodyFatPct > 0 && bodyFatPct < 70;

  const formula: BmrFormula = forceFormula ?? (hasBodyFat ? 'katch_mcardle' : 'mifflin_st_jeor');

  if (formula === 'katch_mcardle' && hasBodyFat) {
    const lbm = calcLeanBodyMass(weightKg, bodyFatPct as number);
    return {
      value: Math.round(katchMcArdle(lbm)),
      formula: 'katch_mcardle',
      leanBodyMassKg: round(lbm, 2),
      formulaLabel: 'Katch-McArdle（基于体脂率）',
    };
  }

  return {
    value: Math.round(mifflinStJeor(weightKg, heightCm, ageYears, gender)),
    formula: 'mifflin_st_jeor',
    leanBodyMassKg: hasBodyFat ? round(calcLeanBodyMass(weightKg, bodyFatPct as number), 2) : null,
    formulaLabel: 'Mifflin-St Jeor',
  };
}

/** 派生便捷函数：从档案输入直接拿 BMR 数值 */
export function bmrValue(input: BmrInput): number {
  return calcBmr(input).value;
}
