/**
 * 每日代谢快照 —— 「每天算一次」的产物
 *
 * ## 一次计算，产出全部结论
 *
 * 调用方只需给「档案 + 一段时间的每日数据 + 力量记录」，本函数一次性产出：
 *
 *  1. 实测总消耗（能量平衡反推，无假设）
 *  2. 个性化 BMR 与代谢适应系数（从总消耗里剥离活动量）
 *  3. 明日的 BMR / 总消耗预测
 *  4. 依据标定结果修正后的每日热量目标
 *  5. 供 AI 直接引用的自然语言结论与注意事项
 *
 * ## 降级链
 *
 * 数据不足时**不硬凑数字**，按可用性逐级降级，并明确标注每一级的性质：
 *
 * ```
 * ① 标定成功   → 实测消耗 + 自适应 BMR（可信度按数据质量打分）
 * ② 标定失败   → 公式 BMR + 力量水平先验修正（标注"未标定"）
 * ③ 连体重都没有 → 只返回缺什么
 * ```
 *
 * 关键原则：**绝不用假数字冒充真结论**。AI 拿到 `calibrated: false`
 * 时应当如实告诉用户"数据还不够"，而不是把公式值当成实测值讲出去。
 */

import { calcBmr } from '../body/bmr.ts';
import { calcDailyTarget } from '../body/tdee.ts';
import {
  ACTIVITY_FACTORS,
  ACTIVITY_LEVEL_LABELS,
  type ActivityLevel,
  type Gender,
  type GoalType,
  GOAL_TYPE_LABELS,
} from '../domain/constants.ts';
import { round, clamp } from '../units/units.ts';
import { predictTomorrow, type TomorrowPrediction } from './adaptive-bmr.ts';
import { METABOLISM_MODEL_VERSION, DEFAULT_CALIBRATION_WINDOW_DAYS } from './constants.ts';
import {
  calibrateEnergyBalance,
  type ConfidenceLevel,
  type EnergyBalanceDay,
  type EnergyBalanceResult,
} from './energy-balance.ts';
import { assessStrengthLevel, type StrengthLevelResult, type StrengthLiftInput } from './strength-level.ts';

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

export interface MetabolicProfileInput {
  heightCm: number;
  ageYears: number;
  gender: Gender;
  bodyFatPct?: number | null;
  declaredActivityLevel: ActivityLevel;
  goalType: GoalType;
  targetWeightKg?: number | null;
}

export interface MetabolicSnapshotInput {
  profile: MetabolicProfileInput;
  /** 标定窗口内的每日数据，按日期升序。调用方应已剔除"今天"这类不完整的日子 */
  days: EnergyBalanceDay[];
  /** 力量记录（深蹲/卧推/硬拉等的 1RM），用于无体脂率时的先验修正 */
  lifts?: StrengthLiftInput[];
  /** 最近一次实测体重，作为"当前"基准的兜底 */
  latestWeightKg?: number | null;
  /** 静息心率（设备实测） */
  restingHr?: number | null;
  /** 最大心率参考值（历史实测最大值） */
  maxHrRef?: number | null;
  /** 最大摄氧量（若有实测） */
  vo2max?: number | null;
  /** 运动热量的个人校正系数（自学习） */
  personalFactor?: number | null;
  /** 明日预期运动净消耗（可按星期几给，缺省用窗口均值） */
  expectedExerciseNetKcal?: number | null;
  /** 是否处于持续热量缺口（决定是否应用适应漂移） */
  inDeficit?: boolean;
  /** 标定窗口天数（仅用于展示） */
  windowDays?: number;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

export type BmrSource = 'calibrated' | 'formula_with_strength_prior' | 'formula';

export interface MetabolicSnapshot {
  /** 模型版本，写入数据库便于日后区分口径 */
  modelVersion: string;
  /** 是否完成自适应标定 */
  calibrated: boolean;
  /** 未标定时的原因 */
  calibrationReason: string | null;

  /* ---- 个体参数 ---- */
  gender: Gender;
  ageYears: number;
  heightCm: number;
  bodyFatPct: number | null;
  /** 当前基准体重（优先用平滑体重） */
  referenceWeightKg: number;
  restingHr: number | null;
  maxHrRef: number | null;

  /* ---- 能量结论 ---- */
  /** 公式 BMR（对照基线） */
  formulaBmrKcal: number;
  /** **个性化 BMR** —— 用户要的"我的基础消耗热量" */
  adaptedBmrKcal: number;
  /** BMR 的来源，必须如实标注 */
  bmrSource: BmrSource;
  /** **实测每日总消耗** */
  measuredExpenditureKcal: number | null;
  /** 代谢适应系数 */
  adaptationFactor: number;
  /** 非运动活动系数 */
  activityFactor: number;
  activityFactorSource: 'steps' | 'declared';
  /** 标定窗口内的日均运动净消耗（kcal）；未标定或窗口无运动时为 0 */
  avgExerciseNetKcal: number;
  declaredActivityLevel: ActivityLevel;
  declaredActivityLabel: string;

  /* ---- 趋势 ---- */
  trendKgPerWeek: number;
  weightNoiseKg: number;

  /* ---- 预测 ---- */
  tomorrow: TomorrowPrediction | null;

  /* ---- 目标 ---- */
  /** 按标定后的消耗重算的每日热量目标 */
  dailyTargetKcal: number;
  /** 按**公式**消耗算的目标，用于对比"用公式会吃多少" */
  formulaBasedTargetKcal: number;
  /** 两者之差：正值 = 标定后可以多吃 */
  targetDeltaKcal: number;
  goalType: GoalType;
  goalLabel: string;

  /* ---- 力量 ---- */
  strength: StrengthLevelResult | null;
  /**
   * 运动热量的个人校正系数（从历史「设备报告 vs 模型估算」学来）。
   * null 表示对照样本不足，此时运动估算按人群均值，尚有个体系统偏差。
   */
  exercisePersonalFactor: number | null;

  /* ---- 数据质量 ---- */
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  dataDays: number;
  weightPoints: number;
  intakeDays: number;
  intakeCoverage: number;
  avgSteps: number | null;

  /* ---- 供 AI 直接引用 ---- */
  summary: string;
  warnings: string[];
  /** 供 AI 逐条解释的要点 */
  facts: string[];
}

/* ------------------------------------------------------------------ */
/* 主函数                                                              */
/* ------------------------------------------------------------------ */

export function buildMetabolicSnapshot(input: MetabolicSnapshotInput): MetabolicSnapshot {
  const { profile } = input;
  const declaredFactor = ACTIVITY_FACTORS[profile.declaredActivityLevel] ?? ACTIVITY_FACTORS.sedentary;

  /* ---- 1. 确定基准体重 ---- */
  const weightsInWindow = input.days
    .map((d) => d.weightKg)
    .filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0);
  const referenceWeightKg =
    validPositive(input.latestWeightKg) ??
    (weightsInWindow.length > 0 ? weightsInWindow[weightsInWindow.length - 1]! : 0);

  /* ---- 2. 公式 BMR（按基准体重） ---- */
  const formulaBmrKcal = referenceWeightKg > 0
    ? calcBmr({
        weightKg: referenceWeightKg,
        heightCm: profile.heightCm,
        ageYears: profile.ageYears,
        gender: profile.gender,
        bodyFatPct: profile.bodyFatPct ?? null,
      }).value
    : 0;

  /* ---- 3. 力量水平（无体脂率时作为先验） ---- */
  const strength =
    input.lifts && input.lifts.length > 0 && referenceWeightKg > 0
      ? assessStrengthLevel({
          lifts: input.lifts,
          weightKg: referenceWeightKg,
          gender: profile.gender,
        })
      : null;

  /* ---- 4. 没有体重 → 只能说明缺什么 ---- */
  if (referenceWeightKg <= 0) {
    return emptySnapshot(input, formulaBmrKcal, strength, declaredFactor);
  }

  /* ---- 5. 能量平衡标定 ---- */
  const calibration = calibrateEnergyBalance({
    days: input.days,
    formulaBmr: formulaBmrKcal,
    declaredActivityFactor: declaredFactor,
  });

  /* ---- 6. 按标定结果决定 BMR 口径 ---- */
  const hasBodyFat = profile.bodyFatPct != null && profile.bodyFatPct > 0 && profile.bodyFatPct < 70;
  let adaptedBmrKcal: number;
  let bmrSource: BmrSource;

  if (calibration.ok) {
    adaptedBmrKcal = calibration.adaptedBmrKcal;
    bmrSource = 'calibrated';
  } else if (!hasBodyFat && strength?.enoughData) {
    // 未标定 + 无体脂率：用力量水平做**小幅**先验修正。
    // 系数刻意压得很小（±8% 上限）——这是趋势修正，不是测量。
    const leanRatio = strength.leanMassRatio;
    const adjust = clamp((leanRatio - 0.75) * 0.15, -0.08, 0.08);
    adaptedBmrKcal = formulaBmrKcal * (1 + adjust);
    bmrSource = 'formula_with_strength_prior';
  } else {
    adaptedBmrKcal = formulaBmrKcal;
    bmrSource = 'formula';
  }

  const activityFactor = calibration.ok ? calibration.activityFactor : declaredFactor;
  const activityFactorSource = calibration.ok ? calibration.activityFactorSource : 'declared';
  const adaptationFactor = formulaBmrKcal > 0 ? adaptedBmrKcal / formulaBmrKcal : 1;

  /* ---- 7. 明日预测 ---- */
  const trendKgPerWeek = calibration.trendKgPerWeek;
  const tomorrow =
    calibration.ok || referenceWeightKg > 0
      ? predictTomorrow({
          baseline: {
            adaptedBmrKcal,
            formulaBmrKcal,
            currentWeightKg: currentWeightFromCalibration(calibration, referenceWeightKg),
            trendKgPerWeek,
            adaptationFactor,
            activityFactor,
            avgExerciseNetKcal: calibration.ok ? calibration.avgExerciseNetKcal : 0,
            calibrationConfidence: calibration.ok ? calibration.confidence : 0.25,
          },
          profile: {
            heightCm: profile.heightCm,
            ageYears: profile.ageYears,
            gender: profile.gender,
            bodyFatPct: profile.bodyFatPct ?? null,
          },
          expectedExerciseNetKcal: input.expectedExerciseNetKcal ?? null,
          inDeficit: input.inDeficit ?? profile.goalType === 'cut',
        })
      : null;

  /* ---- 8. 每日目标：用标定后的消耗重算 ---- */
  const measuredExpenditure = calibration.ok ? calibration.measuredExpenditureKcal : null;
  const effectiveExpenditure = measuredExpenditure ?? adaptedBmrKcal * activityFactor;
  const dailyTargetKcal = calcDailyTarget({
    tdee: effectiveExpenditure,
    goalType: profile.goalType,
  }).targetKcal;
  const formulaBasedTargetKcal = calcDailyTarget({
    tdee: formulaBmrKcal * declaredFactor,
    goalType: profile.goalType,
  }).targetKcal;

  /* ---- 9. 组装 ---- */
  const facts = buildFacts({
    calibration,
    adaptedBmrKcal,
    formulaBmrKcal,
    bmrSource,
    activityFactor,
    activityFactorSource,
    adaptationFactor,
    dailyTargetKcal,
    formulaBasedTargetKcal,
    tomorrow,
    strength,
  });

  const summary = buildSummary({
    calibration,
    adaptedBmrKcal,
    formulaBmrKcal,
    bmrSource,
    adaptationFactor,
    dailyTargetKcal,
    formulaBasedTargetKcal,
    goalLabel: GOAL_TYPE_LABELS[profile.goalType],
    tomorrow,
  });

  return {
    modelVersion: METABOLISM_MODEL_VERSION,
    calibrated: calibration.ok,
    calibrationReason: calibration.reason,

    gender: profile.gender,
    ageYears: profile.ageYears,
    heightCm: profile.heightCm,
    bodyFatPct: profile.bodyFatPct ?? null,
    referenceWeightKg: round(referenceWeightKg, 2),
    restingHr: input.restingHr ?? null,
    maxHrRef: input.maxHrRef ?? null,

    formulaBmrKcal: round(formulaBmrKcal, 0),
    adaptedBmrKcal: round(adaptedBmrKcal, 0),
    bmrSource,
    measuredExpenditureKcal: measuredExpenditure == null ? null : round(measuredExpenditure, 0),
    adaptationFactor: round(adaptationFactor, 3),
    activityFactor: round(activityFactor, 3),
    activityFactorSource,
    avgExerciseNetKcal: calibration.ok ? calibration.avgExerciseNetKcal : 0,
    declaredActivityLevel: profile.declaredActivityLevel,
    declaredActivityLabel: ACTIVITY_LEVEL_LABELS[profile.declaredActivityLevel] ?? '未设置',

    trendKgPerWeek: round(trendKgPerWeek, 2),
    weightNoiseKg: calibration.weightNoiseKg,

    tomorrow,

    dailyTargetKcal: round(dailyTargetKcal, 0),
    formulaBasedTargetKcal: round(formulaBasedTargetKcal, 0),
    targetDeltaKcal: round(dailyTargetKcal - formulaBasedTargetKcal, 0),
    goalType: profile.goalType,
    goalLabel: GOAL_TYPE_LABELS[profile.goalType] ?? '维持',

    strength,
    exercisePersonalFactor: input.personalFactor ?? null,

    confidence: calibration.confidence,
    confidenceLevel: calibration.confidenceLevel,
    dataDays: calibration.windowDays || input.windowDays || DEFAULT_CALIBRATION_WINDOW_DAYS,
    weightPoints: calibration.weightPoints,
    intakeDays: calibration.intakeDays,
    intakeCoverage: calibration.intakeCoverage,
    avgSteps: calibration.avgSteps,

    summary,
    warnings: calibration.warnings,
    facts,
  };
}

/* ------------------------------------------------------------------ */
/* 结论文案组装                                                        */
/* ------------------------------------------------------------------ */

interface FactsInput {
  calibration: EnergyBalanceResult;
  adaptedBmrKcal: number;
  formulaBmrKcal: number;
  bmrSource: BmrSource;
  activityFactor: number;
  activityFactorSource: 'steps' | 'declared';
  adaptationFactor: number;
  dailyTargetKcal: number;
  formulaBasedTargetKcal: number;
  tomorrow: TomorrowPrediction | null;
  strength: StrengthLevelResult | null;
}

/** 逐条事实，便于 AI 引用与解释，避免它自己编数字 */
function buildFacts(i: FactsInput): string[] {
  const facts: string[] = [];

  facts.push(
    `公式基础代谢（${i.bmrSource === 'calibrated' ? 'Mifflin/Katch' : '公式'}）= ${Math.round(i.formulaBmrKcal)} kcal/天`,
  );

  if (i.bmrSource === 'calibrated') {
    facts.push(
      `实测每日总消耗 = ${Math.round(i.calibration.measuredExpenditureKcal)} kcal（由 ${i.calibration.windowDays} 天摄入与体重趋势反推）`,
    );
    facts.push(
      `个性化基础代谢 = ${Math.round(i.adaptedBmrKcal)} kcal/天（代谢适应系数 ${round(i.adaptationFactor, 2)}，即${
        i.adaptationFactor < 1 ? '低于' : '高于'
      }公式预测 ${Math.abs(Math.round((i.adaptationFactor - 1) * 100))}%）`,
    );
    facts.push(
      `日常活动系数 ${round(i.activityFactor, 2)}（${i.activityFactorSource === 'steps' ? `由平均 ${i.calibration.avgSteps} 步/天推出` : '取用户自填档位'}）`,
    );
    facts.push(
      `窗口内平均每日运动净消耗 = ${Math.round(i.calibration.avgExerciseNetKcal)} kcal`,
    );
    facts.push(
      `体重趋势 = ${round(i.calibration.trendKgPerWeek, 2)} kg/周；日间体重波动 ±${i.calibration.weightNoiseKg} kg`,
    );
  } else if (i.bmrSource === 'formula_with_strength_prior') {
    facts.push(
      `尚未完成标定（${i.calibration.reason ?? '数据不足'}），基础代谢用公式值并按力量水平做了小幅修正（±8% 以内）`,
    );
  } else {
    facts.push('尚未完成标定，基础代谢为纯公式值，未经个体数据校准');
  }

  facts.push(
    `每日热量目标 = ${Math.round(i.dailyTargetKcal)} kcal；若按公式口径则为 ${Math.round(i.formulaBasedTargetKcal)} kcal，相差 ${Math.round(i.dailyTargetKcal - i.formulaBasedTargetKcal)} kcal`,
  );

  if (i.tomorrow) {
    facts.push(
      `明日预测：体重 ${i.tomorrow.predictedWeightKg} kg，基础代谢 ${i.tomorrow.predictedBmrKcal} kcal/天，总消耗 ${i.tomorrow.predictedTdeeKcal} kcal`,
    );
  }

  if (i.strength?.enoughData) {
    facts.push(
      `力量水平：${i.strength.levelLabel}（${i.strength.lifts.map((l) => `${l.label} ${l.oneRmKg}kg`).join('、')}）`,
    );
  }

  return facts;
}

interface SummaryInput {
  calibration: EnergyBalanceResult;
  adaptedBmrKcal: number;
  formulaBmrKcal: number;
  bmrSource: BmrSource;
  adaptationFactor: number;
  dailyTargetKcal: number;
  formulaBasedTargetKcal: number;
  goalLabel: string;
  tomorrow: TomorrowPrediction | null;
}

function buildSummary(i: SummaryInput): string {
  if (i.bmrSource !== 'calibrated') {
    return (
      `还没完成自适应标定（${i.calibration.reason ?? '数据不足'}）。` +
      `当前基础代谢 ${Math.round(i.adaptedBmrKcal)} kcal/天 来自公式` +
      (i.bmrSource === 'formula_with_strength_prior' ? '并按你的力量水平做了小幅修正' : '') +
      `，仅供粗略参考。继续记录体重与饮食，累积到 14 天以上就会自动开始标定。`
    );
  }

  const diff = Math.round(i.adaptedBmrKcal - i.formulaBmrKcal);
  const diffText =
    Math.abs(diff) < 20
      ? '与公式预测接近'
      : `${diff > 0 ? '高于' : '低于'}公式预测 ${Math.abs(diff)} kcal/天`;

  return (
    `已完成自适应标定：你的基础代谢约 ${Math.round(i.adaptedBmrKcal)} kcal/天（${diffText}）。` +
    `按${i.goalLabel}目标，每日热量目标 ${Math.round(i.dailyTargetKcal)} kcal，` +
    `比直接用公式算的 ${Math.round(i.formulaBasedTargetKcal)} kcal ` +
    `${i.dailyTargetKcal >= i.formulaBasedTargetKcal ? '多' : '少'} ${Math.abs(Math.round(i.dailyTargetKcal - i.formulaBasedTargetKcal))} kcal。` +
    (i.tomorrow ? `明日基础代谢预计 ${i.tomorrow.predictedBmrKcal} kcal/天。` : '')
  );
}

/* ------------------------------------------------------------------ */
/* 边界情况                                                            */
/* ------------------------------------------------------------------ */

function emptySnapshot(
  input: MetabolicSnapshotInput,
  formulaBmrKcal: number,
  strength: StrengthLevelResult | null,
  declaredFactor: number,
): MetabolicSnapshot {
  const { profile } = input;
  return {
    modelVersion: METABOLISM_MODEL_VERSION,
    calibrated: false,
    calibrationReason: '没有体重数据，无法做任何能量推算',
    gender: profile.gender,
    ageYears: profile.ageYears,
    heightCm: profile.heightCm,
    bodyFatPct: profile.bodyFatPct ?? null,
    referenceWeightKg: 0,
    restingHr: input.restingHr ?? null,
    maxHrRef: input.maxHrRef ?? null,
    formulaBmrKcal: round(formulaBmrKcal, 0),
    adaptedBmrKcal: 0,
    bmrSource: 'formula',
    measuredExpenditureKcal: null,
    adaptationFactor: 1,
    activityFactor: declaredFactor,
    activityFactorSource: 'declared',
    avgExerciseNetKcal: 0,
    declaredActivityLevel: profile.declaredActivityLevel,
    declaredActivityLabel: ACTIVITY_LEVEL_LABELS[profile.declaredActivityLevel] ?? '未设置',
    trendKgPerWeek: 0,
    weightNoiseKg: 0,
    tomorrow: null,
    dailyTargetKcal: 0,
    formulaBasedTargetKcal: 0,
    targetDeltaKcal: 0,
    goalType: profile.goalType,
    goalLabel: GOAL_TYPE_LABELS[profile.goalType] ?? '维持',
    strength,
    exercisePersonalFactor: input.personalFactor ?? null,
    confidence: 0,
    confidenceLevel: 'low',
    dataDays: input.windowDays ?? 0,
    weightPoints: 0,
    intakeDays: 0,
    intakeCoverage: 0,
    avgSteps: null,
    summary: '还没有体重记录，先记录一次体重就能开始估算基础代谢。',
    warnings: ['缺少体重数据'],
    facts: ['缺少体重数据，无法推算'],
  };
}

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

/** 取趋势直线在最后一天的取值作为"当前"；没有则退回最新实测 */
function currentWeightFromCalibration(calibration: EnergyBalanceResult, fallback: number): number {
  return calibration.currentTrendWeightKg ?? fallback;
}

function validPositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
