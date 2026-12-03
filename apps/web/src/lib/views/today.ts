/**
 * 今日视图的唯一计算入口（2026-10-30）
 *
 * ── 为什么要有这个文件 ────────────────────────────────────────────
 * 用户要求：「今日界面里面的各个模块和内容，在运动和饮食界面都要有」。
 * 一旦同一个数字要在 3 个页面上出现，就不能再三处各写一遍公式 ——
 * 上一轮就吃过这个亏：同一个"今日目标"在首页是 1943、在饮食页是 2032。
 *
 * 所以把「今日结余 / 三环 / 宏量 / 体重」四组数全部收敛到 `buildTodayView()`：
 *   今日页（/）      = 从这四组里挑 5 块展示（摘录）
 *   饮食页（/nutrition）= 结余 + 宏量（完整版）
 *   运动页（/workouts） = 三环（今日活动）
 * 三页拿到的**是同一个对象里的同一批字段**，物理上不可能漂开。
 *
 * ── 口径（冻结，不要改）──────────────────────────────────────────
 * 能量：`calcTdee → calcDailyTarget → calcDailyBudget`（TDEE ± 目标调整）
 *   已吃 = 饮食日记汇总 + 手动补录
 *   今日可摄入 = 每日目标 + 今日活动消耗
 *   结余 = 可摄入 − 已吃
 * 活动：运动分钟取「训练记录时长」与「手环/手机实时」的较大值；步数同理取较大值
 * 体重：取体重序列最后一点；7 天变化用倒数第 8 点（不足则用首点）
 */

import { calcDailyBudget, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import { calcMoveGoals } from '@ash/core/domain/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import type { TrendPoint, WorkoutSnapshot } from '@ash/ai';
import type { DashboardData } from '@/lib/data';
import { getLiveMoveToday } from '@/lib/data';
import type { ActivityRingSpec } from '@/features/dashboard/activity-rings';

export interface MacroRow {
  label: string;
  cur: number;
  goal: number;
  color: string;
}

export interface RingStat {
  label: string;
  cur: number;
  goal: number;
  unit: string;
  color: string;
}

export interface WeightSummary {
  latest: number | null;
  delta: number | null;
  start: number | null;
  target: number | null;
  /** 0..1；起点=目标 或 缺点数据时为 null */
  progress: number | null;
}

export interface TodayView {
  today: string;
  dataSource: DashboardData['dataSource'];
  goalType: GoalType;
  weightKg: number;
  targetWeightKg: number | null;

  /** 能量 */
  intakeKcal: number;
  burnedKcal: number;
  targetKcal: number;
  availableKcal: number;
  remainingKcal: number;
  completion: number;
  /** 已吃 > 可摄入 */
  overBudget: boolean;
  /** 超预算时的绝对值（页面直接显示，不用再判符号） */
  remainingAbs: number;
  /** 结余标题：未超 = `今日结余`，超了 = `今日已超出`（三页共用同一句，避免各写一份） */
  remainingLabel: string;
  pct: number;
  macroRows: MacroRow[];
  macros: { proteinG: number; fatG: number; carbsG: number; carbsClamped: boolean };

  /** 三环 */
  rings: ActivityRingSpec[];
  ringStats: RingStat[];
  exerciseMin: number;
  exerciseGoalMin: number;
  steps: number;
  stepGoal: number;

  /** 体重 */
  weight: WeightSummary;

  /** 今日训练记录（已按 today 过滤） */
  todayWorkouts: WorkoutSnapshot[];
  /** 体重序列原样透出，给需要画曲线的页面用 */
  weightSeries: TrendPoint[];
}

export async function buildTodayView(data: DashboardData): Promise<TodayView> {
  const { profile, daily, nutrition, manual, workouts, weightSeries } = data;

  /* ── 能量 ───────────────────────────────────────────────────── */
  const goalType = profile.goalType as GoalType;
  const weightKg = profile.weightKg ?? 0;
  const burnedKcal = daily?.activeCalories ?? 0;

  const energy = calcTdee({
    profile: {
      weightKg,
      heightCm: profile.heightCm,
      ageYears: profile.ageYears,
      gender: profile.gender === 'female' ? 'female' : 'male',
      bodyFatPct: profile.bodyFatPct,
    },
    activityLevel: (profile.activityLevel as ActivityLevel) ?? 'moderate',
    exerciseNetCalories: Math.round(burnedKcal * 0.8),
  });
  const dailyTarget = calcDailyTarget({ tdee: energy.tdee, goalType });
  const intakeKcal = nutrition.kcal + (manual.intakeKcal ?? 0);

  const budget = calcDailyBudget({
    targetKcal: dailyTarget.targetKcal,
    intakeKcal,
    burnedKcal,
  });

  const availableKcal = Math.round(dailyTarget.targetKcal + budget.burnedKcal);
  const remainingKcal = Math.round(budget.remainingKcal);
  const completion = Math.min(1, Math.max(0, budget.completion));

  const macros = calcMacroTargets({
    weightKg,
    targetKcal: dailyTarget.targetKcal,
    goalType,
  });

  const macroRows: MacroRow[] = [
    { label: '蛋白', cur: Math.round(nutrition.protein), goal: Math.round(macros.proteinG), color: 'var(--c-key)' },
    { label: '脂肪', cur: Math.round(nutrition.fat), goal: Math.round(macros.fatG), color: 'var(--c-kcal)' },
    { label: '碳水', cur: Math.round(nutrition.carbs), goal: Math.round(macros.carbsG), color: 'var(--c-burn)' },
  ];

  /* ── 三环 ───────────────────────────────────────────────────── */
  const moveGoals = calcMoveGoals((profile.activityLevel as ActivityLevel) ?? 'moderate');
  const live = await getLiveMoveToday();
  const steps = Math.max(daily?.steps ?? 0, live.steps ?? 0);

  const todayWorkouts = workouts.filter((w) => w.startAt.slice(0, 10) === data.today);
  const recordMin = Math.round(todayWorkouts.reduce((sum, w) => sum + (w.durationS ?? 0), 0) / 60);
  const exerciseMin = Math.max(recordMin, Math.round(live.exerciseMin ?? 0));

  const rings: ActivityRingSpec[] = [
    { label: '热量', value: completion, from: 'var(--c-kcal)', to: 'color-mix(in srgb, var(--c-kcal) 45%, #fff)' },
    {
      label: '运动',
      value: exerciseMin / moveGoals.exerciseMin,
      from: 'var(--c-burn)',
      to: 'color-mix(in srgb, var(--c-burn) 45%, #fff)',
    },
    { label: '步数', value: steps / moveGoals.stepGoal, from: 'var(--c-intake)', to: 'color-mix(in srgb, var(--c-intake) 45%, #fff)' },
  ];

  const ringStats: RingStat[] = [
    { label: '热量', cur: intakeKcal, goal: availableKcal, unit: '千卡', color: 'var(--c-kcal)' },
    { label: '运动', cur: exerciseMin, goal: moveGoals.exerciseMin, unit: '分钟', color: 'var(--c-burn)' },
    { label: '步数', cur: steps, goal: moveGoals.stepGoal, unit: '步', color: 'var(--c-intake)' },
  ];

  /* ── 体重 ───────────────────────────────────────────────────── */
  const latest = weightSeries.at(-1);
  const prev = weightSeries.at(-8) ?? weightSeries[0];
  const delta = latest && prev ? latest.value - prev.value : null;
  const start = weightSeries[0]?.value ?? null;
  const targetWeightKg = profile.targetWeightKg ?? null;
  const progress =
    start != null && targetWeightKg != null && latest != null && Math.abs(start - targetWeightKg) > 0.01
      ? Math.min(1, Math.max(0, (start - latest.value) / (start - targetWeightKg)))
      : null;

  return {
    today: data.today,
    dataSource: data.dataSource,
    goalType,
    weightKg,
    targetWeightKg,
    intakeKcal,
    burnedKcal,
    targetKcal: dailyTarget.targetKcal,
    availableKcal,
    remainingKcal,
    completion,
    overBudget: budget.overBudget,
    remainingAbs: Math.abs(remainingKcal),
    remainingLabel: budget.overBudget ? '今日已超出' : '今日结余',
    pct: Math.round(completion * 100),
    macroRows,
    macros: {
      proteinG: macros.proteinG,
      fatG: macros.fatG,
      carbsG: macros.carbsG,
      carbsClamped: macros.carbsClamped,
    },
    rings,
    ringStats,
    exerciseMin,
    exerciseGoalMin: moveGoals.exerciseMin,
    steps,
    stepGoal: moveGoals.stepGoal,
    weight: {
      latest: latest?.value ?? null,
      delta,
      start,
      target: targetWeightKg,
      progress,
    },
    todayWorkouts,
    weightSeries,
  };
}