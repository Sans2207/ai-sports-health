/**
 * BMI 与体型指标（规格 4.7.1 #2 BMI 计算器）
 *
 * 提供中国标准与 WHO 标准两套分级。
 * 默认用**中国标准**（本项目主要用户在中国大陆）：
 * <18.5 偏瘦 / 18.5–23.9 正常 / 24–27.9 超重 / ≥28 肥胖
 */

import { round } from '../units/units.ts';

export type BmiCategory = 'underweight' | 'normal' | 'overweight' | 'obese';
export type BmiStandard = 'cn' | 'who';

export interface BmiResult {
  /** BMI 数值 */
  value: number;
  category: BmiCategory;
  label: string;
  /** 建议配色（与设计令牌语义一致：正常=蓝，超重=琥珀，肥胖=红） */
  tone: 'info' | 'success' | 'warning' | 'danger';
  standard: BmiStandard;
}

const CN_THRESHOLDS: Array<{ max: number; category: BmiCategory; label: string; tone: BmiResult['tone'] }> = [
  { max: 18.5, category: 'underweight', label: '偏瘦', tone: 'info' },
  { max: 24, category: 'normal', label: '正常', tone: 'success' },
  { max: 28, category: 'overweight', label: '超重', tone: 'warning' },
  { max: Infinity, category: 'obese', label: '肥胖', tone: 'danger' },
];

const WHO_THRESHOLDS: Array<{ max: number; category: BmiCategory; label: string; tone: BmiResult['tone'] }> = [
  { max: 18.5, category: 'underweight', label: '偏瘦', tone: 'info' },
  { max: 25, category: 'normal', label: '正常', tone: 'success' },
  { max: 30, category: 'overweight', label: '超重', tone: 'warning' },
  { max: Infinity, category: 'obese', label: '肥胖', tone: 'danger' },
];

/** BMI = 体重(kg) / 身高(m)² */
export function calcBmi(weightKg: number, heightCm: number): number | null {
  if (!weightKg || !heightCm || weightKg <= 0 || heightCm <= 0) return null;
  const h = heightCm / 100;
  return round(weightKg / (h * h), 1);
}

/** BMI + 分级 */
export function classifyBmi(
  weightKg: number,
  heightCm: number,
  standard: BmiStandard = 'cn',
): BmiResult | null {
  const value = calcBmi(weightKg, heightCm);
  if (value == null) return null;
  const table = standard === 'cn' ? CN_THRESHOLDS : WHO_THRESHOLDS;
  const hit = table.find((t) => value < t.max) ?? table[table.length - 1]!;
  return { value, category: hit.category, label: hit.label, tone: hit.tone, standard };
}

/** BMI 健康区间对应的体重范围（中国标准 18.5–23.9） */
export function healthyWeightRange(heightCm: number, standard: BmiStandard = 'cn'): { minKg: number; maxKg: number } | null {
  if (!heightCm || heightCm <= 0) return null;
  const h = heightCm / 100;
  const [minBmi, maxBmi] = standard === 'cn' ? [18.5, 23.9] : [18.5, 24.9];
  return {
    minKg: round(minBmi * h * h, 1),
    maxKg: round(maxBmi * h * h, 1),
  };
}

/**
 * 腰臀比 WHR = 腰围 / 臀围。
 * WHO 建议男性 <0.90、女性 <0.85；仅作参考，不做医疗建议。
 */
export function waistHipRatio(waistCm: number, hipCm: number): number | null {
  if (!waistCm || !hipCm || waistCm <= 0 || hipCm <= 0) return null;
  return round(waistCm / hipCm, 2);
}

/**
 * 估算体脂率（美国海军法，Deurenberg 简化版按 BMI 估算）。
 * 仅在用户未填体脂率、且不想用皮尺测量时作为兜底，界面上必须标明「估算」。
 */
export function estimateBodyFatPct(bmi: number, ageYears: number, gender: 'male' | 'female'): number {
  const sexFactor = gender === 'male' ? 1 : 0;
  const value = 1.2 * bmi + 0.23 * ageYears - 10.8 * sexFactor - 5.4;
  return round(Math.min(Math.max(value, 3), 60), 1);
}
