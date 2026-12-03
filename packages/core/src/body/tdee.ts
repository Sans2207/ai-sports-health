/**
 * TDEE 与每日热量目标（规格 3.2 B2）
 *
 * - `TDEE = BMR × 活动系数 + 运动净消耗`
 * - `每日目标热量 = TDEE ± 缺口`（减脂 −15%~20%，增肌 +10%~15%，维持 0）
 *
 * 该结果实时展示，并作为饮食日志的「今日剩余额度」（规格 B2 实现要点）。
 */

import {
  ACTIVITY_FACTORS,
  GOAL_KCAL_ADJUSTMENT,
  type ActivityLevel,
  type GoalType,
} from '../domain/constants.ts';
import { round } from '../units/units.ts';
import { calcBmr, type BmrInput } from './bmr.ts';

export interface TdeeInput {
  /** 直接给 BMR */
  bmr?: number;
  /** 或给档案信息由本函数内部算 BMR */
  profile?: BmrInput;
  activityLevel: ActivityLevel;
  /**
   * 当日运动净消耗（kcal）。
   * 规格 B2 的公式里含这一项；日常展示用 0（TDEE 只反映基础+日常活动），
   * 记完运动后再把净消耗加上去，得到「今日总消耗」。
   */
  exerciseNetCalories?: number;
}

export interface TdeeResult {
  bmr: number;
  activityFactor: number;
  /** BMR × 活动系数 */
  baseTdee: number;
  exerciseNetCalories: number;
  tdee: number;
}

/** 计算 TDEE */
export function calcTdee(input: TdeeInput): TdeeResult {
  const bmr = input.bmr ?? (input.profile ? calcBmr(input.profile).value : 0);
  const activityFactor = ACTIVITY_FACTORS[input.activityLevel] ?? ACTIVITY_FACTORS.sedentary;
  const exerciseNetCalories = Math.max(0, input.exerciseNetCalories ?? 0);
  const baseTdee = bmr * activityFactor;

  return {
    bmr,
    activityFactor,
    baseTdee: round(baseTdee, 0),
    exerciseNetCalories: round(exerciseNetCalories, 0),
    tdee: round(baseTdee + exerciseNetCalories, 0),
  };
}

export interface DailyTargetInput {
  tdee: number;
  goalType: GoalType;
  /**
   * 强度档位 0~1：0 = 区间最温和端，1 = 区间最激进端。
   * 默认 0.5（取区间中点）。减脂 0→−15%、1→−20%；增肌 0→+10%、1→+15%。
   */
  intensity?: number;
}

export interface DailyTargetResult {
  /** 每日目标热量（kcal） */
  targetKcal: number;
  /** 相对 TDEE 的实际调整比例（带符号） */
  adjustRatio: number;
  /** 调整热量（带符号，负数=缺口） */
  adjustKcal: number;
  /** 若完全按给定目标执行，理论每周体重变化（kg，负数=掉秤），按 7700 kcal/kg */
  weeklyWeightChangeKg: number;
}

/** 计算每日目标热量 */
export function calcDailyTarget(input: DailyTargetInput): DailyTargetResult {
  const range = GOAL_KCAL_ADJUSTMENT[input.goalType] ?? GOAL_KCAL_ADJUSTMENT.maintain;
  const t = Math.min(Math.max(input.intensity ?? 0.5, 0), 1);
  const adjustRatio = range.min + (range.max - range.min) * t;
  const adjustKcal = input.tdee * adjustRatio;
  const targetKcal = input.tdee + adjustKcal;

  return {
    targetKcal: Math.round(targetKcal),
    adjustRatio: round(adjustRatio, 4),
    adjustKcal: Math.round(adjustKcal),
    weeklyWeightChangeKg: round((adjustKcal * 7) / 7700, 2),
  };
}

/**
 * 一步到位：从档案直接得到 TDEE + 每日目标。
 * 前端「身体数据 → 热量目标」卡片直接用这个。
 */
export function calcEnergyPlan(input: TdeeInput & { goalType: GoalType; intensity?: number }): {
  energy: TdeeResult;
  target: DailyTargetResult;
} {
  const energy = calcTdee(input);
  const target = calcDailyTarget({
    tdee: energy.tdee,
    goalType: input.goalType,
    ...(input.intensity === undefined ? {} : { intensity: input.intensity }),
  });
  return { energy, target };
}

/* ------------------------------------------------------------------ */
/* 今日剩余额度（规格 C5：实时显示「今日摄入 vs 目标」）                 */
/* ------------------------------------------------------------------ */

export interface DailyBudgetInput {
  targetKcal: number;
  /** 已摄入（饮食日志汇总） */
  intakeKcal: number;
  /** 运动消耗（可抵扣） */
  burnedKcal?: number;
}

export interface DailyBudgetResult {
  targetKcal: number;
  intakeKcal: number;
  burnedKcal: number;
  /** 剩余可摄入 = 目标 + 运动 − 已摄入；可为负（超标） */
  remainingKcal: number;
  /** 完成度 0~1+（可超 1，UI 需处理极端值，规格 11.4） */
  completion: number;
  /** 是否超标 */
  overBudget: boolean;
}

/** 计算今日热量预算余额 */
export function calcDailyBudget(input: DailyBudgetInput): DailyBudgetResult {
  const target = Math.max(0, input.targetKcal);
  const burned = Math.max(0, input.burnedKcal ?? 0);
  const intake = Math.max(0, input.intakeKcal);
  const budget = target + burned;

  return {
    targetKcal: round(target, 0),
    intakeKcal: round(intake, 0),
    burnedKcal: round(burned, 0),
    remainingKcal: round(budget - intake, 0),
    completion: budget > 0 ? round(intake / budget, 4) : 0,
    overBudget: intake > budget,
  };
}
