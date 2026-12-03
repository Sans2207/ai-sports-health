/**
 * 1RM 估算与力量曲线（规格 A4）
 *
 * 公式（文档指定，必须按此实现）：
 * - Brzycki：`w × 36 / (37 − r)`
 * - Epley：`w × (1 + r / 30)`
 *
 * 说明：Brzycki 在 r ≥ 37 时分母非正，此时返回 null 由调用方改走 Epley。
 * r = 1 时两式都应返回 w（Epley 会略高 3.3%，本实现特判为 w）。
 */

import type { WorkoutSetInput } from '../domain/types.ts';
import { round } from '../units/units.ts';

export type OneRmFormula = 'brzycki' | 'epley' | 'average';

export const ONE_RM_FORMULA_LABELS: Record<OneRmFormula, string> = {
  brzycki: 'Brzycki',
  epley: 'Epley',
  average: '两式平均',
};

/** Brzycki 公式；r ≥ 37 时无意义，返回 null */
export function brzycki(weightKg: number, reps: number): number | null {
  if (!isValid(weightKg, reps)) return null;
  if (reps === 1) return weightKg;
  const denominator = 37 - reps;
  if (denominator <= 0) return null;
  return (weightKg * 36) / denominator;
}

/** Epley 公式 */
export function epley(weightKg: number, reps: number): number | null {
  if (!isValid(weightKg, reps)) return null;
  if (reps === 1) return weightKg;
  return weightKg * (1 + reps / 30);
}

function isValid(weightKg: number, reps: number): boolean {
  return (
    Number.isFinite(weightKg) &&
    Number.isFinite(reps) &&
    weightKg > 0 &&
    reps >= 1 &&
    reps <= 100
  );
}

/**
 * 估算 1RM。
 * @param formula 默认 `average`（两式平均，比单一公式更稳）
 */
export function estimateOneRm(
  weightKg: number,
  reps: number,
  formula: OneRmFormula = 'average',
): number | null {
  if (!isValid(weightKg, reps)) return null;

  const b = brzycki(weightKg, reps);
  const e = epley(weightKg, reps);

  if (formula === 'brzycki') return b == null ? null : round(b, 1);
  if (formula === 'epley') return e == null ? null : round(e, 1);

  if (b == null) return e == null ? null : round(e, 1);
  if (e == null) return round(b, 1);
  return round((b + e) / 2, 1);
}

/**
 * 反推：给定 1RM 和预计次数，算出应该用多少重量（做计划时用）。
 */
export function weightForReps(oneRm: number, reps: number, formula: OneRmFormula = 'brzycki'): number | null {
  if (!Number.isFinite(oneRm) || oneRm <= 0 || reps < 1) return null;
  if (reps === 1) return round(oneRm, 1);

  if (formula === 'epley') {
    return round(oneRm / (1 + reps / 30), 1);
  }
  const denominator = 36 / (37 - reps);
  if (denominator <= 0) return null;
  return round(oneRm / denominator, 1);
}

/** 从一组组数里取最高的 1RM 估算（自动跳过热身组） */
export function bestOneRmFromSets(
  sets: WorkoutSetInput[],
  formula: OneRmFormula = 'average',
): { oneRm: number; weightKg: number; reps: number; setIndex: number } | null {
  let best: { oneRm: number; weightKg: number; reps: number; setIndex: number } | null = null;

  for (const set of sets) {
    if (set.isWarmup) continue;
    const w = set.weightKg ?? 0;
    const r = set.reps ?? 0;
    const oneRm = estimateOneRm(w, r, formula);
    if (oneRm == null) continue;
    if (!best || oneRm > best.oneRm) {
      best = { oneRm, weightKg: w, reps: r, setIndex: set.setIndex };
    }
  }

  return best;
}

/** 训练强度占 1RM 的百分比 → 建议重复次数（力量计划的经典对照表） */
export const INTENSITY_REP_TABLE: Array<{ pctOf1Rm: number; reps: number; use: string }> = [
  { pctOf1Rm: 100, reps: 1, use: '极限力量' },
  { pctOf1Rm: 95, reps: 2, use: '最大力量' },
  { pctOf1Rm: 90, reps: 4, use: '力量' },
  { pctOf1Rm: 85, reps: 6, use: '力量/增肌' },
  { pctOf1Rm: 80, reps: 8, use: '增肌' },
  { pctOf1Rm: 75, reps: 10, use: '增肌' },
  { pctOf1Rm: 70, reps: 12, use: '增肌/耐力' },
  { pctOf1Rm: 65, reps: 15, use: '肌耐力' },
  { pctOf1Rm: 60, reps: 20, use: '肌耐力' },
];

/** 根据目标次数推荐强度百分比 */
export function recommendedIntensity(reps: number): number | null {
  if (!Number.isFinite(reps) || reps < 1) return null;
  const hit = INTENSITY_REP_TABLE.find((row) => row.reps >= reps);
  return hit ? hit.pctOf1Rm : 60;
}
