/**
 * 训练递进算法（规格 A3 自动递进）
 *
 * 参考 wger `manager/models/slot_entry.py` 的
 * `WeightConfig / RepetitionsConfig / RiRConfig` 三配置，移植为 TS。
 *
 * 语义：
 * - `weight`：直接加重（保次数）
 * - `reps`：先加次数，加到 maxReps 后改为加重并把次数重置到 minReps
 * - `rir`：先减 RIR（更接近力竭），减到 0 后加重并把 RIR 复位
 * - `deload`：降载周期，重量 ×0.9
 */

import type { ProgressionConfig } from '../domain/types.ts';
import { round } from '../units/units.ts';

/** 上一次同动作的实际表现 */
export interface LastPerformance {
  weightKg: number;
  reps: number;
  rir?: number | null;
  /** 上一次完成的有效组数 */
  completedSets?: number | null;
}

export type ProgressionChange = 'weight' | 'reps' | 'rir' | 'deload' | 'none';

export interface ProgressionSuggestion {
  weightKg: number;
  reps: number;
  rir: number | null;
  change: ProgressionChange;
  /** 展示给用户的一句话理由 */
  reason: string;
}

/** 默认 RIR（未记录时按留 2 次余量理解） */
export const DEFAULT_RIR = 2;

/** 重量取整到 0.5kg（健身房最小配重片通常是 0.5/1.25kg） */
function roundWeight(weightKg: number): number {
  return round(Math.round(weightKg * 2) / 2, 2);
}

/**
 * 计算本次训练的建议重量 / 次数 / RIR。
 *
 * @param last 上次表现
 * @param config 递进配置（PlanSlot.progression）
 * @param targetSets 计划组数；上次未完成全部组数时**不递进**（先保住当前强度）
 */
export function suggestProgression(
  last: LastPerformance,
  config: ProgressionConfig,
  targetSets?: number | null,
): ProgressionSuggestion {
  const step = config.step && config.step > 0 ? config.step : 2.5;
  const baseRir = typeof last.rir === 'number' ? last.rir : DEFAULT_RIR;

  // --- 0. 未完组则不递进 ---
  if (
    typeof targetSets === 'number' &&
    targetSets > 0 &&
    typeof last.completedSets === 'number' &&
    last.completedSets < targetSets
  ) {
    return {
      weightKg: roundWeight(last.weightKg),
      reps: last.reps,
      rir: baseRir,
      change: 'none',
      reason: `上次只完成 ${last.completedSets}/${targetSets} 组，先保持当前强度再练一次`,
    };
  }

  // --- 1. 降载周期 ---
  if (config.deload) {
    const weightKg = roundWeight(last.weightKg * 0.9);
    return {
      weightKg,
      reps: last.reps,
      rir: baseRir + 1,
      change: 'deload',
      reason: '处于降载周期：重量 −10%，RIR +1，用于恢复',
    };
  }

  const cappedWeight = (w: number) =>
    config.maxWeightKg != null ? Math.min(w, config.maxWeightKg) : w;

  switch (config.type) {
    case 'weight': {
      const weightKg = roundWeight(cappedWeight(last.weightKg + step));
      const capped = config.maxWeightKg != null && weightKg >= config.maxWeightKg;
      return {
        weightKg,
        reps: last.reps,
        rir: baseRir,
        change: 'weight',
        reason: capped
          ? `加重至器械上限 ${weightKg}kg，转为增加次数或组数`
          : `上次完成，本次重量 +${step}kg → ${weightKg}kg`,
      };
    }

    case 'reps': {
      const maxReps = config.maxReps ?? null;
      const nextReps = last.reps + step;

      if (maxReps != null && nextReps > maxReps) {
        const weightKg = roundWeight(cappedWeight(last.weightKg + step));
        const resetReps = config.minReps ?? Math.max(1, last.reps - (maxReps - (config.minReps ?? 1)));
        return {
          weightKg,
          reps: resetReps,
          rir: baseRir,
          change: 'weight',
          reason: `次数已达上限 ${maxReps}，改为加重 +${step}kg 并重置到 ${resetReps} 次`,
        };
      }

      return {
        weightKg: roundWeight(last.weightKg),
        reps: nextReps,
        rir: baseRir,
        change: 'reps',
        reason: `上次完成，本次次数 +${step} → ${nextReps} 次`,
      };
    }

    case 'rir': {
      const nextRir = baseRir - step;
      if (nextRir < 0) {
        const weightKg = roundWeight(cappedWeight(last.weightKg + step));
        return {
          weightKg,
          reps: last.reps,
          rir: DEFAULT_RIR,
          change: 'weight',
          reason: `已练到力竭（RIR 0），改为加重 +${step}kg 并把 RIR 复位到 ${DEFAULT_RIR}`,
        };
      }
      return {
        weightKg: roundWeight(last.weightKg),
        reps: last.reps,
        rir: nextRir,
        change: 'rir',
        reason: `上次完成，本次更接近力竭：RIR ${baseRir} → ${nextRir}`,
      };
    }

    default:
      return {
        weightKg: roundWeight(last.weightKg),
        reps: last.reps,
        rir: baseRir,
        change: 'none',
        reason: '未配置递进方式，保持上次强度',
      };
  }
}

/**
 * 把一个动作的全部组折叠成"上次表现"（取最重的一组作为代表）。
 * 若全部为热身组，返回 null。
 */
export function summarizeLastPerformance(
  sets: Array<{ weightKg?: number | null; reps?: number | null; rir?: number | null; isWarmup?: boolean }>,
): LastPerformance | null {
  const working = sets.filter((s) => !s.isWarmup && (s.weightKg ?? 0) > 0 && (s.reps ?? 0) > 0);
  if (working.length === 0) return null;

  const top = working.reduce((best, s) => ((s.weightKg ?? 0) > (best.weightKg ?? 0) ? s : best));

  return {
    weightKg: top.weightKg ?? 0,
    reps: top.reps ?? 0,
    rir: typeof top.rir === 'number' ? top.rir : null,
    completedSets: working.length,
  };
}

/**
 * 预估本次训练的容量提升幅度（用于"按此递进，本周容量 +3.2%"这类提示）。
 * 简化模型：只比较主项的 重量×次数 之和。
 */
export function estimateVolumeGain(
  last: LastPerformance,
  suggestion: ProgressionSuggestion,
  sets = 3,
): number | null {
  const before = last.weightKg * last.reps * sets;
  const after = suggestion.weightKg * suggestion.reps * sets;
  if (before <= 0) return null;
  return round((after - before) / before, 4);
}
