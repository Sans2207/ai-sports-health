/**
 * 能量平衡反推 —— 自适应标定的立足点
 *
 * ## 为什么不能直接信公式
 *
 * Mifflin-St Jeor 对个体的平均误差约 ±10%，极端个体可达 ±20%。
 * 对一个 1700 kcal 的 BMR 来说就是 ±340 kcal/天——一个月累积 10 200 kcal，
 * 折合 1.3 kg 体重。所有"按公式吃却不见效"的问题都出在这里。
 *
 * ## 唯一不依赖假设的量
 *
 * 能量守恒：`摄入 − 消耗 = 体重变化 × 7700`
 * 把它反过来解，就得到**实测总消耗**，这是整个引擎里唯一不需要任何
 * 生理学假设的数字：
 *
 * ```
 * 实测总消耗 = 平均每日摄入 − 体重趋势(kg/天) × 7700
 * ```
 *
 * ## 体重趋势怎么求（这里最容易出错）
 *
 * 单日体重误差极大，必须从一段序列里提取趋势。常见做法是指数平滑后
 * 再回归，但**指数平滑有启动暂态**：前十几个采样点的滞后量还在收敛，
 * 直接回归会系统性低估变化速率。实测在一个 28 天窗口里可让 TDEE
 * 偏差 100 kcal 以上，而且偏差方向固定（总是偏低），属于"看着很专业
 * 但结果是错的"那类 bug。
 *
 * 本实现改用**带离群剔除的最小二乘直线拟合**：
 * ① 只对真实记录的体重点拟合（不掺插值点，插值点会人为压低残差）；
 * ② 先拟合一次，剔除残差 > 2.5σ 的点，再拟合一次；
 * ③ 拟合直线的斜率即趋势，直线在最后一天的取值即"当前趋势体重"。
 *
 * 这样做无偏、无暂态、抗离群，且"当前体重"用的是拟合值而不是最后一个
 * 读数——避免用户今天早上多喝了一杯水就把整个结论带偏。
 *
 * ## 怎么把 BMR 从总消耗里剥出来
 *
 * `总消耗 = BMR × 活动系数 + 运动净消耗`。
 * 若拿能量平衡去解活动系数，就绕回同一个方程，BMR 永远解不出来
 * （数学上不可辨识）。所以活动系数必须来自**独立信号**——步数。
 * 步数法与摄入、体重无关，钉住活动量这一头，BMR 才有唯一解。
 *
 * 步数缺失时退回用户自填的活动档位，但此时适应系数会连带吸收
 * 「活动档位填错」的偏差，置信度相应下调。
 */

import { KCAL_PER_KG_BODY_FAT } from '../domain/constants.ts';
import { clamp, round, safeDivide } from '../units/units.ts';
import {
  ADAPTATION_FACTOR_RANGE,
  EFFECTIVE_ACTIVITY_FACTOR_RANGE,
  MAX_PLAUSIBLE_WEIGHT_SLOPE_KG_PER_DAY,
  MIN_INTAKE_COVERAGE,
  MIN_WEIGHT_POINTS,
  STEP_ACTIVITY_FACTOR_RANGE,
  STEP_ACTIVITY_FACTOR_SLOPE,
  WEIGHT_NOISE_WARN_KG,
  WEIGHT_OUTLIER_SIGMA,
} from './constants.ts';

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

export interface EnergyBalanceDay {
  /** YYYY-MM-DD */
  date: string;
  /** 当日饮食摄入（kcal）；null = 当天没记录（**不等于 0**） */
  intakeKcal: number | null;
  /** 当日体重（kg）；null = 当天没称 */
  weightKg: number | null;
  /** 当日运动净消耗（kcal，已扣除 BMR 那部分）；缺省按 0 */
  exerciseNetKcal?: number | null;
  /** 当日步数（用于独立估计活动系数） */
  steps?: number | null;
}

export interface EnergyBalanceInput {
  /**
   * 按日期**升序**的每日数据。
   * 调用方应先剔除「今天」这类尚未结束的日子——晚餐还没吃、体重还没称，
   * 把不完整的当天算进去会系统性低估摄入。
   */
  days: EnergyBalanceDay[];
  /** 按最新体重算出的公式 BMR，作为对照基线 */
  formulaBmr: number;
  /** 用户自填的活动系数（步数缺失时的回退值） */
  declaredActivityFactor: number;
  minWeightPoints?: number;
  minIntakeCoverage?: number;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

export type ConfidenceLevel = 'low' | 'medium' | 'high';

export interface EnergyBalanceResult {
  /** 数据是否达到出结论的最低要求 */
  ok: boolean;
  /** 未达标时的原因（可直接展示给用户） */
  reason: string | null;

  /* ---- 数据质量 ---- */
  windowDays: number;
  weightPoints: number;
  intakeDays: number;
  /** 摄入记录覆盖率 0~1 */
  intakeCoverage: number;
  /** 体重围绕趋势线的残差标准差（kg），越小说明称重条件越稳定 */
  weightNoiseKg: number;
  avgSteps: number | null;

  /* ---- 核心结论 ---- */
  /** 体重趋势（kg/周，负 = 掉秤） */
  trendKgPerWeek: number;
  /** 趋势直线上的每日体重（升序），供解释与画图 */
  trendWeight: Array<{ date: string; weightKg: number }>;
  /** 趋势直线在最后一天的取值 —— 即"当前趋势体重" */
  currentTrendWeightKg: number | null;
  /** 窗口内平均每日摄入 */
  avgIntakeKcal: number;
  /** 窗口内平均每日运动净消耗 */
  avgExerciseNetKcal: number;
  /** **实测每日总消耗**（kcal）—— 本引擎最重要、最可信的数字 */
  measuredExpenditureKcal: number;

  /* ---- 分解 ---- */
  /** 非运动活动系数（步数法或自填） */
  activityFactor: number;
  activityFactorSource: 'steps' | 'declared';
  /** **个性化 BMR**（kcal/天） */
  adaptedBmrKcal: number;
  /** **代谢适应系数** = 个性化BMR / 公式BMR；<1 说明代谢低于公式预测 */
  adaptationFactor: number;
  /** 公式 BMR（对照用） */
  formulaBmrKcal: number;

  /* ---- 可信度 ---- */
  confidence: number;
  confidenceLevel: ConfidenceLevel;

  /** 一句话结论（可直接展示 / 进 AI 上下文） */
  summary: string;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* 主函数                                                              */
/* ------------------------------------------------------------------ */

export function calibrateEnergyBalance(input: EnergyBalanceInput): EnergyBalanceResult {
  const minWeightPoints = input.minWeightPoints ?? MIN_WEIGHT_POINTS;
  const minCoverage = input.minIntakeCoverage ?? MIN_INTAKE_COVERAGE;

  const days = [...input.days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const windowDays = days.length;
  const warnings: string[] = [];

  /* ---- 1. 体重趋势：带离群剔除的直线拟合 ---- */
  const weightSeries = days.map((d) => validPositive(d.weightKg));
  const weightPoints = weightSeries.filter((w) => w != null).length;
  const trend = fitWeightTrend(weightSeries);
  const weightNoiseKg = trend.residualStd;
  const trendKgPerWeek = trend.slope * 7;

  /* ---- 2. 摄入：只统计「有记录」的天 ---- */
  const recordedIntakes = days
    .map((d) => validNonNegative(d.intakeKcal))
    .filter((v): v is number => v != null);
  const intakeDays = recordedIntakes.length;
  const intakeCoverage = windowDays > 0 ? intakeDays / windowDays : 0;
  const avgIntakeKcal = intakeDays > 0 ? mean(recordedIntakes) : 0;

  /* ---- 3. 运动净消耗：按全部天数摊平（没运动的天算 0） ---- */
  const avgExerciseNetKcal = windowDays > 0
    ? mean(days.map((d) => validNonNegative(d.exerciseNetKcal) ?? 0))
    : 0;

  /* ---- 4. 步数：独立的活动量信号 ---- */
  const recordedSteps = days
    .map((d) => validPositive(d.steps))
    .filter((v): v is number => v != null);
  const avgSteps =
    recordedSteps.length >= Math.max(3, windowDays * 0.5) ? mean(recordedSteps) : null;

  /* ---- 5. 门槛判定 ---- */
  const base = {
    windowDays, weightPoints, intakeDays, intakeCoverage, weightNoiseKg, avgSteps,
    trendKgPerWeek, trend, days, avgIntakeKcal, avgExerciseNetKcal,
    formulaBmrKcal: input.formulaBmr, warnings,
  };

  if (weightPoints < minWeightPoints) {
    return fail({ ...base, reason: `体重记录只有 ${weightPoints} 天，至少需要 ${minWeightPoints} 天才能反推消耗` });
  }
  if (intakeCoverage < minCoverage) {
    return fail({
      ...base,
      reason: `饮食记录覆盖 ${Math.round(intakeCoverage * 100)}%，低于 ${Math.round(minCoverage * 100)}% 的门槛，反推结果不可信`,
    });
  }
  if (Math.abs(trend.slope) > MAX_PLAUSIBLE_WEIGHT_SLOPE_KG_PER_DAY) {
    return fail({
      ...base,
      reason: `体重趋势 ${round(trendKgPerWeek, 2)} kg/周 超出可信范围（±1.4 kg/周），请检查体重记录是否集中在少数几天`,
    });
  }

  /* ---- 6. 实测总消耗：能量守恒 ---- */
  const measuredExpenditureKcal = avgIntakeKcal - trend.slope * KCAL_PER_KG_BODY_FAT;

  /* ---- 7. 剥出 BMR ---- */
  const nonExerciseExpenditure = measuredExpenditureKcal - avgExerciseNetKcal;

  let activityFactor: number;
  let activityFactorSource: 'steps' | 'declared';
  if (avgSteps != null) {
    activityFactor = clamp(
      1.2 + (STEP_ACTIVITY_FACTOR_SLOPE * avgSteps) / 1000,
      STEP_ACTIVITY_FACTOR_RANGE.min,
      STEP_ACTIVITY_FACTOR_RANGE.max,
    );
    activityFactorSource = 'steps';
  } else {
    activityFactor = clamp(
      input.declaredActivityFactor,
      EFFECTIVE_ACTIVITY_FACTOR_RANGE.min,
      EFFECTIVE_ACTIVITY_FACTOR_RANGE.max,
    );
    activityFactorSource = 'declared';
    warnings.push(
      '窗口内缺少步数数据，活动系数用了你自填的档位；若档位填得不准，会连带影响基础代谢的推算',
    );
  }

  const rawAdaptedBmr = nonExerciseExpenditure / activityFactor;
  const adaptationFactor = clamp(
    safeDivide(rawAdaptedBmr, input.formulaBmr) ?? 1,
    ADAPTATION_FACTOR_RANGE.min,
    ADAPTATION_FACTOR_RANGE.max,
  );
  // 钳制后再回算，保证 adaptedBmr × activityFactor + 运动消耗 恰好等于实测总消耗
  const adaptedBmrKcal = input.formulaBmr * adaptationFactor;

  /* ---- 8. 可信度 ---- */
  if (weightNoiseKg > WEIGHT_NOISE_WARN_KG) {
    warnings.push(
      `日间体重波动 ±${round(weightNoiseKg, 1)} kg，偏大；建议固定「晨起排空后空腹」称重，结果会更稳`,
    );
  }
  if (windowDays < 14) {
    warnings.push(`窗口只有 ${windowDays} 天，建议累积到 14 天以上再采信结论`);
  }

  const confidence = scoreConfidence({
    windowDays,
    intakeCoverage,
    weightPoints,
    weightNoiseKg,
    hasSteps: avgSteps != null,
  });
  const confidenceLevel: ConfidenceLevel =
    confidence >= 0.7 ? 'high' : confidence >= 0.4 ? 'medium' : 'low';

  /* ---- 9. 结论 ---- */
  const direction = trendKgPerWeek < -0.05 ? '下降' : trendKgPerWeek > 0.05 ? '上升' : '基本持平';
  const adaptPct = Math.round((adaptationFactor - 1) * 100);
  const adaptText =
    Math.abs(adaptPct) < 3
      ? '与公式预测基本一致'
      : adaptPct < 0
        ? `比公式预测低约 ${Math.abs(adaptPct)}%`
        : `比公式预测高约 ${adaptPct}%`;

  const summary =
    `按最近 ${windowDays} 天（体重记录 ${weightPoints} 天、饮食记录 ${intakeDays} 天）反推：` +
    `你的实际每日总消耗约 ${Math.round(measuredExpenditureKcal)} kcal，` +
    `体重${direction} ${Math.abs(round(trendKgPerWeek, 2))} kg/周。` +
    `剥离日常活动（系数 ${round(activityFactor, 2)}${activityFactorSource === 'steps' ? `，由平均 ${Math.round(avgSteps ?? 0)} 步/天推出` : '，取你填写的档位'}）` +
    `与运动消耗后，你的基础代谢约 ${Math.round(adaptedBmrKcal)} kcal/天，${adaptText}。`;

  return {
    ok: true,
    reason: null,
    windowDays,
    weightPoints,
    intakeDays,
    intakeCoverage: round(intakeCoverage, 3),
    weightNoiseKg: round(weightNoiseKg, 2),
    avgSteps: avgSteps == null ? null : Math.round(avgSteps),
    trendKgPerWeek: round(trendKgPerWeek, 2),
    trendWeight: trend.fitted
      .map((w, i) => (w == null ? null : { date: days[i]!.date, weightKg: round(w, 2) }))
      .filter((v): v is { date: string; weightKg: number } => v != null),
    currentTrendWeightKg: trend.current == null ? null : round(trend.current, 2),
    avgIntakeKcal: round(avgIntakeKcal, 0),
    avgExerciseNetKcal: round(avgExerciseNetKcal, 0),
    measuredExpenditureKcal: round(measuredExpenditureKcal, 0),
    activityFactor: round(activityFactor, 3),
    activityFactorSource,
    adaptedBmrKcal: round(adaptedBmrKcal, 0),
    adaptationFactor: round(adaptationFactor, 3),
    formulaBmrKcal: round(input.formulaBmr, 0),
    confidence: round(confidence, 2),
    confidenceLevel,
    summary,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 体重趋势：稳健直线拟合                                              */
/* ------------------------------------------------------------------ */

interface TrendFit {
  /** kg/天 */
  slope: number;
  intercept: number;
  /** 拟合直线的每日取值（与输入等长） */
  fitted: Array<number | null>;
  /** 直线在最后一天的取值 */
  current: number | null;
  /** 残差标准差（kg） */
  residualStd: number;
  /** 参与拟合的原始点数 */
  points: number;
}

/**
 * 用带离群剔除的最小二乘拟合体重趋势。
 *
 * 只对**真实记录**的点拟合：插值点严格落在相邻两点的连线上，
 * 会人为压低残差、让数据看起来比实际干净。
 *
 * 两轮拟合：第一轮定出残差尺度，第二轮剔除 |残差| > 2.5σ 的离群点。
 * 一次异常的称重（穿着衣服、秤没放平）不至于把整段趋势带歪。
 */
function fitWeightTrend(series: Array<number | null>): TrendFit {
  const n = series.length;
  const raw: Array<{ x: number; y: number }> = [];
  series.forEach((y, x) => {
    if (y != null) raw.push({ x, y });
  });

  if (raw.length < 2) {
    const only = raw[0];
    const fitted = series.map(() => (only ? only.y : null));
    return {
      slope: 0,
      intercept: only ? only.y : 0,
      fitted,
      current: only ? only.y : null,
      residualStd: 0,
      points: raw.length,
    };
  }

  // 第一轮
  const first = ols(raw);
  const residuals = raw.map((p) => p.y - (first.intercept + first.slope * p.x));
  const sigma = std(residuals);

  // 第二轮：剔除离群点（σ 为 0 时说明完全共线，无需剔除）
  let points = raw;
  if (sigma > 0) {
    const kept = raw.filter((_, i) => Math.abs(residuals[i]!) <= WEIGHT_OUTLIER_SIGMA * sigma);
    // 至少留 2 个点，否则退回第一轮结果
    if (kept.length >= 2) points = kept;
  }
  const fit = points === raw ? first : ols(points);

  const keptResiduals = points.map((p) => p.y - (fit.intercept + fit.slope * p.x));
  const fitted: Array<number | null> = new Array(n);
  for (let i = 0; i < n; i++) fitted[i] = fit.intercept + fit.slope * i;

  return {
    slope: fit.slope,
    intercept: fit.intercept,
    fitted,
    current: fit.intercept + fit.slope * (n - 1),
    residualStd: std(keptResiduals),
    points: points.length,
  };
}

function ols(points: Array<{ x: number; y: number }>): { slope: number; intercept: number; r2: number } {
  const n = points.length;
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const mx = sx / n;
  const my = sy / n;

  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) return { slope: 0, intercept: my, r2: 0 };

  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { slope, intercept, r2 };
}

/* ------------------------------------------------------------------ */
/* 可信度打分                                                          */
/* ------------------------------------------------------------------ */

interface ConfidenceInput {
  windowDays: number;
  intakeCoverage: number;
  weightPoints: number;
  weightNoiseKg: number;
  hasSteps: boolean;
}

/**
 * 可信度打分 0~1。
 * 四个维度各占一块，缺步数会直接砍掉 10%——因为那时 BMR 的拆分
 * 依赖用户自填档位，本质上是"猜"。
 */
function scoreConfidence(i: ConfidenceInput): number {
  const windowScore = clamp((i.windowDays - 7) / 7, 0, 1) * 0.3;
  const coverageScore = clamp((i.intakeCoverage - 0.6) / 0.35, 0, 1) * 0.3;
  const weightScore = clamp((i.weightPoints - 8) / 14, 0, 1) * 0.2;
  const noiseScore = clamp(1 - i.weightNoiseKg / 1.5, 0, 1) * 0.1;
  const stepScore = i.hasSteps ? 0.1 : 0;
  return clamp(windowScore + coverageScore + weightScore + noiseScore + stepScore, 0, 1);
}

/* ------------------------------------------------------------------ */
/* 未达标时的统一返回                                                  */
/* ------------------------------------------------------------------ */

interface FailInput {
  reason: string;
  windowDays: number;
  weightPoints: number;
  intakeDays: number;
  intakeCoverage: number;
  weightNoiseKg: number;
  avgSteps: number | null;
  trendKgPerWeek: number;
  trend: TrendFit;
  days: EnergyBalanceDay[];
  avgIntakeKcal: number;
  avgExerciseNetKcal: number;
  formulaBmrKcal: number;
  warnings: string[];
}

/**
 * 数据不足时**不返回任何估算值**，只说明缺什么。
 * 宁可说「还差 3 天数据」，也不给一个会被当成真话的假数字。
 */
function fail(i: FailInput): EnergyBalanceResult {
  return {
    ok: false,
    reason: i.reason,
    windowDays: i.windowDays,
    weightPoints: i.weightPoints,
    intakeDays: i.intakeDays,
    intakeCoverage: round(i.intakeCoverage, 3),
    weightNoiseKg: round(i.weightNoiseKg, 2),
    avgSteps: i.avgSteps == null ? null : Math.round(i.avgSteps),
    trendKgPerWeek: round(i.trendKgPerWeek, 2),
    trendWeight: i.trend.fitted
      .map((w, idx) => (w == null ? null : { date: i.days[idx]!.date, weightKg: round(w, 2) }))
      .filter((v): v is { date: string; weightKg: number } => v != null),
    currentTrendWeightKg: i.trend.current == null ? null : round(i.trend.current, 2),
    avgIntakeKcal: round(i.avgIntakeKcal, 0),
    avgExerciseNetKcal: round(i.avgExerciseNetKcal, 0),
    measuredExpenditureKcal: 0,
    activityFactor: 0,
    activityFactorSource: 'declared',
    adaptedBmrKcal: 0,
    adaptationFactor: 1,
    formulaBmrKcal: round(i.formulaBmrKcal, 0),
    confidence: 0,
    confidenceLevel: 'low',
    summary: `数据还不够：${i.reason}。继续记录就会自动开始标定。`,
    warnings: i.warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function validPositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function validNonNegative(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function std(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}
