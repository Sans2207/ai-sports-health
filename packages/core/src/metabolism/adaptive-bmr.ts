/**
 * 自适应 BMR 与「明日预测」
 *
 * ## 为什么 BMR 会变
 *
 * BMR 不是一个常数，它随两件事漂移：
 *
 * 1. **体重/体成分**：体重每变化 1 kg，Mifflin 式里 BMR 变化约 10 kcal。
 *    掉 5 kg 就是 −50 kcal/天，一个月下来差 1500 kcal，不能忽略。
 *
 * 2. **代谢适应（adaptive thermogenesis）**：长期热量缺口下，身体会
 *    主动下调静息代谢（甲状腺激素、交感张力、瘦体重流失），
 *    使实测 BMR 低于公式预测。这正是「减着减着就不掉了」的主因。
 *    本模块用标定得到的 `adaptationFactor` 来度量它。
 *
 * ## 预测口径
 *
 * ```
 * 明日体重    = 当前平滑体重 + 日趋势
 * 明日公式BMR = 按明日体重重算同一公式
 * 明日个性化BMR = 今日个性化BMR × (明日公式BMR / 今日公式BMR) × (1 + 适应漂移)
 * 明日总消耗  = 明日个性化BMR × 活动系数 + 预期运动净消耗
 * ```
 *
 * 用**比例**缩放而不是重新标定，是因为标定需要 14 天以上的新数据，
 * 而体重变化在一天内是确定的——比例缩放既保留了已标定的个体偏移，
 * 又正确反映了体重带来的变化。
 */

import { calcBmr } from '../body/bmr.ts';
import type { Gender } from '../domain/constants.ts';
import { round, clamp } from '../units/units.ts';
import {
  ADAPTATION_DRIFT_DAILY_CAP,
  ADAPTATION_DRIFT_RATE,
  BMR_WEIGHT_ELASTICITY_KCAL_PER_KG,
} from './constants.ts';

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

export interface MetabolicBaseline {
  /** 自适应标定出的个性化 BMR（kcal/天） */
  adaptedBmrKcal: number;
  /** 同一时点的公式 BMR（kcal/天），作为缩放基准 */
  formulaBmrKcal: number;
  /** 当前平滑体重（kg） */
  currentWeightKg: number;
  /** 体重趋势（kg/周，负 = 掉秤） */
  trendKgPerWeek: number;
  /** 代谢适应系数 = 个性化BMR / 公式BMR */
  adaptationFactor: number;
  /** 非运动活动系数（步数法或自填） */
  activityFactor: number;
  /** 窗口内日均运动净消耗（kcal） */
  avgExerciseNetKcal: number;
  /** 标定可信度 0~1 */
  calibrationConfidence: number;
  /**
   * 代谢适应每天的漂移比例。调用方通常不必显式传——`predictTomorrow` /
   * `predictMetabolicTrend` 会按 `adaptationFactor` 与缺口状态自行推导并覆盖，
   * 这里保留字段是为了让 `predictDay` 保持纯函数、不重复推导。
   */
  adaptationDriftPerDay?: number;
}

/** 未来某一天的预测值（紧凑版，供多日趋势绘制与 AI 引用） */
export interface TrendPrediction {
  /** 距今天的天数（1 = 明天） */
  offsetDays: number;
  /** YYYY-MM-DD */
  date: string;
  /** 预测体重（kg） */
  predictedWeightKg: number;
  /** 预测公式 BMR（kcal/天） */
  predictedFormulaBmrKcal: number;
  /** **预测个性化 BMR**（kcal/天） */
  predictedBmrKcal: number;
  /** 相对今天个性化 BMR 的变化（kcal/天） */
  bmrDeltaKcal: number;
  /** 预测总消耗（不含运动，kcal/天） */
  predictedTdeeKcal: number;
  /** 预测总消耗（含预期运动，kcal/天） */
  predictedTdeeWithExerciseKcal: number;
}

export interface PredictionProfile {
  heightCm: number;
  ageYears: number;
  gender: Gender;
  /** 有体脂率时公式会切到 Katch-McArdle，缩放需保持同一口径 */
  bodyFatPct?: number | null;
}

export interface TomorrowPredictionInput {
  baseline: MetabolicBaseline;
  profile: PredictionProfile;
  /**
   * 预期明日运动净消耗（kcal）。
   * 调用方可按星期几的历史均值给（比全局均值准），缺省则用基线均值。
   */
  expectedExerciseNetKcal?: number | null;
  /**
   * 是否处于持续热量缺口。
   * 只有在缺口状态下才应用「继续下调」的适应漂移；
   * 增肌/维持期不做负向漂移。
   */
  inDeficit?: boolean;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

export interface TomorrowPrediction {
  /** 预测明日体重（kg） */
  predictedWeightKg: number;
  /** 预测明日公式 BMR（kcal/天） */
  predictedFormulaBmrKcal: number;
  /** **预测明日个性化 BMR**（kcal/天）—— 核心输出 */
  predictedBmrKcal: number;
  /** 相对今日个性化 BMR 的变化（kcal/天） */
  bmrDeltaKcal: number;
  /** 其中由体重变化贡献的部分 */
  bmrDeltaFromWeightKcal: number;
  /** 其中由代谢适应漂移贡献的部分 */
  bmrDeltaFromAdaptationKcal: number;
  /** 预测明日总消耗（不含运动，kcal/天） */
  predictedTdeeKcal: number;
  /** 预测明日总消耗（含预期运动，kcal/天） */
  predictedTdeeWithExerciseKcal: number;
  /** 预期运动净消耗 */
  expectedExerciseNetKcal: number;
  /** 预测可信度 0~1（继承标定可信度，并因外推长度打折） */
  confidence: number;
  /** 一句话结论 */
  summary: string;
  /** 需要注意的点 */
  notes: string[];
}

/* ------------------------------------------------------------------ */
/* 单日预测                                                            */
/* ------------------------------------------------------------------ */

/** 预测某一天（第 offsetDays 天）的中间量，被单日与多日预测共用 */
function predictDay(
  baseline: MetabolicBaseline,
  profile: PredictionProfile,
  offsetDays: number,
  dailyTrendKg: number,
): {
  predictedWeightKg: number;
  predictedFormulaBmrKcal: number;
  /** 按体重比例缩放后的 BMR（未计适应漂移） */
  bmrByWeightKcal: number;
  /** 当日承受的适应漂移比例（累计） */
  driftRatio: number;
} {
  const predictedWeightKg = baseline.currentWeightKg + dailyTrendKg * offsetDays;

  const predictedFormulaBmrKcal = calcBmr({
    weightKg: predictedWeightKg,
    heightCm: profile.heightCm,
    ageYears: profile.ageYears,
    gender: profile.gender,
    bodyFatPct: profile.bodyFatPct ?? null,
  }).value;

  const formulaRatio =
    baseline.formulaBmrKcal > 0 ? predictedFormulaBmrKcal / baseline.formulaBmrKcal : 1;
  const bmrByWeightKcal = baseline.adaptedBmrKcal * formulaRatio;

  // 适应漂移随天数**线性**累计（第 N 天 = 当日速率 × N）。
  // 刻意不用复利：这是方向性修正，不是趋势外推，复利会让预测在两周内跑飞。
  const driftRatio = (baseline.adaptationDriftPerDay ?? 0) * offsetDays;

  return {
    predictedWeightKg,
    predictedFormulaBmrKcal,
    bmrByWeightKcal,
    driftRatio,
  };
}

/**
 * 代谢趋势预测：一次性给出未来 N 天的基础代谢与总消耗。
 *
 * 与单日预测共用同一个 `predictDay`，保证「明天」和「后 7 天」永远同口径。
 */
export function predictMetabolicTrend(
  input: TomorrowPredictionInput & { horizonDays: number; fromDate?: Date | string },
): TrendPrediction[] {
  const { baseline, profile } = input;
  const horizon = Math.min(Math.max(Math.round(input.horizonDays), 1), 30);
  const dailyTrendKg = baseline.trendKgPerWeek / 7;
  const from = input.fromDate ?? new Date();

  // 当日漂移速率：仅缺口期生效（增肌/维持期不做负向漂移）
  const driftPerDay = input.inDeficit ?? false
    ? clamp(
        (baseline.adaptationFactor - 1) * ADAPTATION_DRIFT_RATE,
        -ADAPTATION_DRIFT_DAILY_CAP,
        ADAPTATION_DRIFT_DAILY_CAP,
      )
    : 0;

  const scaledBaseline: MetabolicBaseline = { ...baseline, adaptationDriftPerDay: driftPerDay };
  const expectedExerciseNetKcal =
    input.expectedExerciseNetKcal ?? baseline.avgExerciseNetKcal;

  const out: TrendPrediction[] = [];
  for (let d = 1; d <= horizon; d++) {
    const day = predictDay(scaledBaseline, profile, d, dailyTrendKg);
    const predictedBmrKcal = day.bmrByWeightKcal * (1 + day.driftRatio);
    const predictedTdeeKcal = predictedBmrKcal * baseline.activityFactor;

    out.push({
      offsetDays: d,
      date: addDaysDate(from, d),
      predictedWeightKg: round(day.predictedWeightKg, 2),
      predictedFormulaBmrKcal: round(day.predictedFormulaBmrKcal, 0),
      predictedBmrKcal: round(predictedBmrKcal, 0),
      /** 相对今天的个性化 BMR 变化 */
      bmrDeltaKcal: round(predictedBmrKcal - baseline.adaptedBmrKcal, 1),
      predictedTdeeKcal: round(predictedTdeeKcal, 0),
      predictedTdeeWithExerciseKcal: round(
        predictedTdeeKcal + Math.max(0, expectedExerciseNetKcal),
        0,
      ),
    });
  }
  return out;
}

/** 本地加天数（不引依赖，保持 core 零依赖） */
function addDaysDate(date: Date | string, days: number): string {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ------------------------------------------------------------------ */
/* 原单日预测（保留完整注释与结论文本）                                 */
/* ------------------------------------------------------------------ */

export function predictTomorrow(input: TomorrowPredictionInput): TomorrowPrediction {
  const { baseline, profile } = input;
  const notes: string[] = [];

  /* ---- 1. 明日体重 / 公式 BMR / 个性化 BMR ---- */
  const dailyTrendKg = baseline.trendKgPerWeek / 7;
  const driftPerDay = input.inDeficit ?? false
    ? clamp(
        (baseline.adaptationFactor - 1) * ADAPTATION_DRIFT_RATE,
        -ADAPTATION_DRIFT_DAILY_CAP,
        ADAPTATION_DRIFT_DAILY_CAP,
      )
    : 0;

  const day = predictDay(
    { ...baseline, adaptationDriftPerDay: driftPerDay },
    profile,
    1,
    dailyTrendKg,
  );
  const predictedWeightKg = day.predictedWeightKg;
  const predictedFormulaBmrKcal = day.predictedFormulaBmrKcal;
  const bmrByWeight = day.bmrByWeightKcal;
  const predictedBmrKcal = bmrByWeight * (1 + day.driftRatio);

  /* ---- 2. 变化拆解 ---- */
  const bmrDeltaFromWeightKcal = bmrByWeight - baseline.adaptedBmrKcal;
  const bmrDeltaFromAdaptationKcal = predictedBmrKcal - bmrByWeight;
  const bmrDeltaKcal = predictedBmrKcal - baseline.adaptedBmrKcal;

  /* ---- 3. 总消耗 ---- */
  const expectedExerciseNetKcal =
    input.expectedExerciseNetKcal ?? baseline.avgExerciseNetKcal;
  const predictedTdeeKcal = predictedBmrKcal * baseline.activityFactor;
  const predictedTdeeWithExerciseKcal = predictedTdeeKcal + Math.max(0, expectedExerciseNetKcal);

  /* ---- 4. 可信度：只预测 1 天，衰减很小；主要继承标定可信度 ---- */
  const confidence = clamp(baseline.calibrationConfidence * 0.95, 0, 1);

  /* ---- 5. 结论 ---- */
  if (Math.abs(bmrDeltaKcal) < 3) {
    notes.push('明日基础代谢与今天基本持平');
  }
  if (baseline.calibrationConfidence < 0.4) {
    notes.push('标定数据还不足，明日预测的参考价值有限，优先看实测值');
  }
  if (Math.abs(dailyTrendKg) > 0.1) {
    notes.push(
      `体重趋势 ${round(baseline.trendKgPerWeek, 2)} kg/周 偏快，若持续掉秤过快建议上调摄入`,
    );
  }

  const deltaText =
    Math.abs(bmrDeltaKcal) < 3
      ? '与今天基本持平'
      : `比今天${bmrDeltaKcal > 0 ? '高' : '低'} ${Math.abs(Math.round(bmrDeltaKcal))} kcal`;

  const summary =
    `按当前体重趋势（${round(baseline.trendKgPerWeek, 2)} kg/周），` +
    `预测明日体重 ${round(predictedWeightKg, 1)} kg，` +
    `基础代谢约 ${Math.round(predictedBmrKcal)} kcal/天（${deltaText}）；` +
    `叠加日常活动后总消耗约 ${Math.round(predictedTdeeKcal)} kcal` +
    (expectedExerciseNetKcal > 0
      ? `，若再练一场（预计净消耗 ${Math.round(expectedExerciseNetKcal)} kcal）则约 ${Math.round(predictedTdeeWithExerciseKcal)} kcal`
      : '') +
    '。';

  return {
    predictedWeightKg: round(predictedWeightKg, 2),
    predictedFormulaBmrKcal: round(predictedFormulaBmrKcal, 0),
    predictedBmrKcal: round(predictedBmrKcal, 0),
    bmrDeltaKcal: round(bmrDeltaKcal, 1),
    bmrDeltaFromWeightKcal: round(bmrDeltaFromWeightKcal, 1),
    bmrDeltaFromAdaptationKcal: round(bmrDeltaFromAdaptationKcal, 1),
    predictedTdeeKcal: round(predictedTdeeKcal, 0),
    predictedTdeeWithExerciseKcal: round(predictedTdeeWithExerciseKcal, 0),
    expectedExerciseNetKcal: round(Math.max(0, expectedExerciseNetKcal), 0),
    confidence: round(confidence, 2),
    summary,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* 无标定数据时的降级预测                                              */
/* ------------------------------------------------------------------ */

/**
 * 还没有累积够标定数据时，至少能按体重趋势给出公式口径的预测。
 * 明确标注为「未标定」，避免和真正的自适应预测混为一谈。
 */
export function predictTomorrowFallback(
  profile: PredictionProfile & { currentWeightKg: number; trendKgPerWeek: number; activityFactor: number },
): TomorrowPrediction {
  const todayBmr = calcBmr({
    weightKg: profile.currentWeightKg,
    heightCm: profile.heightCm,
    ageYears: profile.ageYears,
    gender: profile.gender,
    bodyFatPct: profile.bodyFatPct ?? null,
  }).value;

  const prediction = predictTomorrow({
    baseline: {
      adaptedBmrKcal: todayBmr,
      formulaBmrKcal: todayBmr,
      currentWeightKg: profile.currentWeightKg,
      trendKgPerWeek: profile.trendKgPerWeek,
      adaptationFactor: 1,
      activityFactor: profile.activityFactor,
      avgExerciseNetKcal: 0,
      // 未标定 → 可信度给低值
      calibrationConfidence: 0.25,
    },
    profile,
    expectedExerciseNetKcal: 0,
    inDeficit: false,
  });

  return {
    ...prediction,
    summary:
      '还没累积够标定数据，以下预测直接用公式口径推算，仅供大致参考。' + prediction.summary,
    notes: [...prediction.notes, '未完成自适应标定，建议至少连续记录 14 天体重与饮食'],
  };
}

/* ------------------------------------------------------------------ */
/* 体重弹性：给 AI 解释「为什么 BMR 会变」用                            */
/* ------------------------------------------------------------------ */

/**
 * 体重每变化 1 kg 对 BMR 的影响（kcal/天）。
 * 有体脂率走 Katch-McArdle（21.6 × 瘦体重变化比例），否则走 Mifflin 的 10。
 */
export function bmrWeightElasticity(bodyFatPct?: number | null): number {
  if (bodyFatPct != null && bodyFatPct > 0 && bodyFatPct < 70) {
    // Katch-McArdle: 21.6 × ΔLBM；ΔLBM = Δ体重 × (1 − 体脂率)
    return 21.6 * (1 - bodyFatPct / 100);
  }
  return BMR_WEIGHT_ELASTICITY_KCAL_PER_KG;
}
