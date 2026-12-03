/**
 * 运动热量估算 —— 多模型融合 + 个人系数自学习
 *
 * ## 为什么要多个模型
 *
 * 没有任何单一公式对所有运动都准：
 *  - 心率类公式在有氧稳态运动（跑步、骑行）表现最好，误差 ±10~15%；
 *  - 但力量训练的心率是**间歇性**的——每组冲上去、组间掉下来，
 *    用「平均心率」套稳态公式会系统性低估；
 *  - 而容量法（看举起了多少重量、多久举完）恰恰在力量训练上最稳；
 *  - 两者都没有时，只能退回 MET 人群均值。
 *
 * 所以本模块按「数据可得性」动态选模型，再按先验权重加权融合。
 *
 * ## 净消耗 vs 总消耗
 *
 * 所有对外输出都区分两者，且**以净消耗为准**：
 *  - 总消耗（gross）：这段运动的全部能量支出
 *  - 净消耗（net）：扣掉「就算躺着不动也要烧的那部分 BMR」
 *
 * 抵扣饮食预算时必须用净消耗，否则「今天运动了所以能多吃 500 kcal」
 * 里有一大半是本来就该消耗的，等于变相多吃。
 *
 * ## 个人系数
 *
 * 模型是人群均值，落到个人总有系统偏差。本模块支持传入一个从历史
 * 学习到的 `personalFactor`（设备报告值 ÷ 模型估算值 的中位数），
 * 把模型拉到个人水平上——用得越久越准。
 */

import { HR_ZONE_ORDER, type Gender, type HrZone } from '../domain/constants.ts';
import { findSportType, type SportGroup } from '../domain/sports.ts';
import { estimateMaxHr, round, clamp } from '../units/units.ts';
import {
  EPOC_HIGH_INTENSITY_ZONE_RATIO,
  EPOC_RATIO,
  EXERCISE_MODEL_LABELS,
  KCAL_PER_LITER_O2,
  MIN_SAMPLES_FOR_PERSONAL_FACTOR,
  MINUTES_PER_DAY,
  MODEL_BASE_WEIGHTS,
  PERSONAL_FACTOR_RANGE,
  STRENGTH_BASE_MET,
  STRENGTH_DENSITY_MET_BONUS_MAX,
  STRENGTH_HR_METHOD_DISCOUNT,
  VO2_REST_ML_KG_MIN,
  type ExerciseModelKey,
} from './constants.ts';
import { dynamicMet, lookupMet } from './met-table.ts';
import type { ConfidenceLevel } from './energy-balance.ts';

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

export interface ExerciseEnergyInput {
  /** 运动类型 code（domain/sports.ts 的 SPORT_TYPE_MAP 键） */
  sportCode: string;
  /** 时长（秒） */
  durationS: number;

  /* ---- 设备/记录提供的强度信号（有多少用多少）---- */
  /** 平均心率 */
  avgHr?: number | null;
  /** 本次最大心率 */
  maxHr?: number | null;
  /** 心率区间时长分布（秒），键为 warmup/fat_burn/aerobic/anaerobic/extreme */
  hrZones?: Partial<Record<HrZone, number>> | null;
  /** 距离（km） */
  distanceKm?: number | null;
  /** 平均速度（km/h） */
  avgSpeedKmh?: number | null;
  /** 训练容量（kg，Σ 重量×次数，不含热身组） */
  volumeLoadKg?: number | null;
  /** 有效组数 */
  workingSets?: number | null;
  /** 设备报告的训练负荷（MiFitness train_load），仅作参考 */
  trainLoad?: number | null;

  /* ---- 个体参数 ---- */
  weightKg: number;
  ageYears: number;
  gender: Gender;
  /**
   * 基础代谢（kcal/天）。
   * 优先传**自适应标定后**的个性化 BMR；没有标定结果时传公式 BMR。
   */
  bmrKcal: number;
  /** 静息心率（优先实测，来自 daily_summary.resting_hr） */
  restingHr?: number | null;
  /** 最大心率参考值（优先取历史实测最大值） */
  maxHrRef?: number | null;
  /** 最大摄氧量 ml/kg/min，有则启用 Keytel+VO2max 与心率储备法 */
  vo2max?: number | null;
  /** 个人校正系数（自学习），默认 1 */
  personalFactor?: number | null;
}

/* ------------------------------------------------------------------ */
/* 输出                                                                */
/* ------------------------------------------------------------------ */

export interface ModelEstimate {
  model: ExerciseModelKey;
  label: string;
  /** 总消耗（kcal） */
  grossKcal: number;
  /** 净消耗（kcal，已扣除同时段 BMR） */
  netKcal: number;
  /** 归一化后的融合权重 0~1 */
  weight: number;
  available: boolean;
  /** 不可用原因，或对该模型估值的说明 */
  note?: string;
}

export interface ExerciseEnergyResult {
  /** **最终净消耗**（kcal）—— 抵扣饮食预算用这个 */
  netKcal: number;
  /** 最终总消耗（kcal） */
  grossKcal: number;
  /** 运动后过量氧耗（kcal，已包含在 netKcal 内） */
  epocKcal: number;
  /** 运动期净消耗（不含 EPOC） */
  activeNetKcal: number;
  /** 各模型明细，供 AI 解释「为什么是这个数」 */
  models: ModelEstimate[];
  /** 权重最高的模型 */
  primaryModel: ExerciseModelKey;
  /** 估算置信度 0~1 */
  confidence: number;
  confidenceLevel: ConfidenceLevel;
  /** 实际生效的个人校正系数 */
  personalFactor: number;
  /** 每小时净消耗（kcal/h），便于横向比较不同运动 */
  netKcalPerHour: number;
  /** 等效 MET（总消耗 ÷ 同时段 BMR） */
  equivalentMet: number;
  /** 估出的 VO2max（若本次是推算出来的，标注来源） */
  vo2maxUsed: { value: number; source: 'given' | 'estimated_from_hr' | 'none' } | null;
  /** 一句话结论 */
  summary: string;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* 主函数                                                              */
/* ------------------------------------------------------------------ */

export function estimateExerciseEnergy(input: ExerciseEnergyInput): ExerciseEnergyResult {
  const warnings: string[] = [];
  const minutes = Math.max(0, input.durationS) / 60;
  const durationHours = minutes / 60;

  if (minutes <= 0) {
    return emptyResult(input, '运动时长为 0，无法估算消耗');
  }

  const sportDef = findSportType(input.sportCode);
  const sportGroup: SportGroup | undefined = sportDef?.group;
  const isStrength = sportGroup === 'strength';

  /** 同时段的 BMR（净消耗要从总消耗里扣掉它） */
  const bmrPerMinute = input.bmrKcal / MINUTES_PER_DAY;
  const bmrForDuration = bmrPerMinute * minutes;

  /* ---- 心率基准 ---- */
  const maxHrRef = input.maxHrRef ?? input.maxHr ?? estimateMaxHr(input.ageYears);
  const restingHr = input.restingHr ?? null;

  /* ---- VO2max：优先用给定值，否则由心率比推算 ---- */
  const vo2 = resolveVo2max(input.vo2max, maxHrRef, restingHr, input.ageYears, input.gender, warnings);

  /* ---- 逐个模型算 ---- */
  const models: ModelEstimate[] = [];

  // ① Keytel + VO2max（最贴合个体）
  models.push(
    keytelModel('keytel_vo2max', input, minutes, bmrForDuration, vo2?.value ?? null, warnings),
  );
  // ② 心率储备法
  models.push(hrReserveModel(input, minutes, bmrForDuration, vo2?.value ?? null, restingHr, maxHrRef, warnings));
  // ③ Keytel 基础式
  models.push(keytelModel('keytel', input, minutes, bmrForDuration, null, warnings));
  // ④ 力量容量法（仅力量类运动）
  models.push(strengthVolumeModel(input, minutes, bmrForDuration, bmrPerMinute, isStrength, warnings));
  // ⑤ MET 法（永远可用，兜底）
  models.push(metModel(input, minutes, bmrForDuration, bmrPerMinute, sportGroup, warnings));

  /* ---- 融合 ---- */
  const available = models.filter((m) => m.available);
  const totalWeight = available.reduce((s, m) => s + MODEL_BASE_WEIGHTS[m.model], 0);
  let fusedNet = 0;
  for (const m of available) {
    m.weight = round(MODEL_BASE_WEIGHTS[m.model] / totalWeight, 3);
    fusedNet += m.netKcal * m.weight;
  }

  const primary = available.reduce((best, m) => (m.weight > best.weight ? m : best), available[0]!);

  /* ---- EPOC ---- */
  // 等效 MET 必须在加 EPOC **之前**算：它描述的是「这次运动本身的强度」，
  // 把运动后那部分也算进去会虚高（瑜伽会被算成 2.55 而不是 2.5）。
  const activeNetKcal = fusedNet;
  const equivalentMet = bmrForDuration > 0 ? (fusedNet + bmrForDuration) / bmrForDuration : 0;

  const epocRatio = estimateEpocRatio(input.hrZones, equivalentMet);
  const epocKcal = fusedNet * epocRatio;

  /* ---- 个人校正 ---- */
  const personalFactor = clamp(
    input.personalFactor ?? 1,
    PERSONAL_FACTOR_RANGE.min,
    PERSONAL_FACTOR_RANGE.max,
  );

  const netKcal = (fusedNet + epocKcal) * personalFactor;
  const grossKcal = netKcal + bmrForDuration;

  /* ---- 派生指标 ---- */
  const netKcalPerHour = durationHours > 0 ? netKcal / durationHours : 0;

  /* ---- 置信度 ---- */
  const confidence = scoreExerciseConfidence({
    hasHr: validPositive(input.avgHr) != null,
    hasVo2: vo2 != null,
    hasRestingHr: restingHr != null,
    hasStrengthSignal: validPositive(input.volumeLoadKg) != null && isStrength,
    hasZoneBreakdown: hasZoneBreakdown(input.hrZones),
    durationMinutes: minutes,
    primaryWeight: primary.weight,
  });
  const confidenceLevel: ConfidenceLevel =
    confidence >= 0.7 ? 'high' : confidence >= 0.4 ? 'medium' : 'low';

  if (!validPositive(input.avgHr)) {
    warnings.push('这次运动没有心率数据，只能按运动类型的人群均值估算，误差会明显更大');
  }
  if (input.personalFactor == null || Math.abs(personalFactor - 1) < 0.005) {
    warnings.push('还没有足够的设备对照数据来校准个人系数，当前用的是人群均值');
  }

  /* ---- 结论 ---- */
  const netPerHour = Math.round(netKcalPerHour);
  const summary =
    `${formatMinutes(minutes)}的${sportDef?.label ?? '运动'}，净消耗约 ${Math.round(netKcal)} kcal` +
    `（${netPerHour} kcal/小时，等效 ${round(equivalentMet, 1)} MET）` +
    `，其中运动后额外消耗（EPOC）约 ${Math.round(epocKcal)} kcal。` +
    `主用模型：${EXERCISE_MODEL_LABELS[primary.model]}（权重 ${Math.round(primary.weight * 100)}%）。`;

  return {
    netKcal: round(netKcal, 0),
    grossKcal: round(grossKcal, 0),
    epocKcal: round(epocKcal, 0),
    activeNetKcal: round(activeNetKcal, 0),
    models,
    primaryModel: primary.model,
    confidence: round(confidence, 2),
    confidenceLevel,
    personalFactor: round(personalFactor, 3),
    netKcalPerHour: round(netKcalPerHour, 0),
    equivalentMet: round(equivalentMet, 2),
    vo2maxUsed: vo2,
    summary,
    warnings,
  };
}

/* ------------------------------------------------------------------ */
/* 模型 ① / ③：Keytel 心率法                                           */
/* ------------------------------------------------------------------ */

/**
 * Keytel et al. (2005) 心率-能耗回归式。
 *
 * 含 VO2max 版本对个体有氧能力敏感，精度更高；
 * 不含 VO2max 版本只靠心率+体重+年龄，人群平均误差约 ±20%。
 *
 * 原始式单位为 kcal/min 的「总消耗」，需减去同时段 BMR 得净消耗。
 */
export function keytel(
  gender: Gender,
  hr: number,
  weightKg: number,
  ageYears: number,
  vo2max: number | null,
): number {
  if (gender === 'male') {
    return vo2max == null
      ? (-55.0969 + 0.6309 * hr + 0.1988 * weightKg + 0.2017 * ageYears) / 4.184
      : (-95.7735 + 0.634 * hr + 0.404 * vo2max + 0.394 * weightKg + 0.271 * ageYears) / 4.184;
  }
  return vo2max == null
    ? (-20.4022 + 0.4472 * hr - 0.1263 * weightKg + 0.074 * ageYears) / 4.184
    : (-59.3954 + 0.45 * hr + 0.38 * vo2max + 0.103 * weightKg + 0.274 * ageYears) / 4.184;
}

function keytelModel(
  model: 'keytel' | 'keytel_vo2max',
  input: ExerciseEnergyInput,
  minutes: number,
  bmrForDuration: number,
  vo2max: number | null,
  warnings: string[],
): ModelEstimate {
  const label = EXERCISE_MODEL_LABELS[model];
  const hr = validPositive(input.avgHr);

  if (hr == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少平均心率' };
  }
  if (model === 'keytel_vo2max' && vo2max == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少最大摄氧量' };
  }

  const perMin = keytel(input.gender, hr, input.weightKg, input.ageYears, vo2max);
  let gross = perMin * minutes;

  // 心率法在力量训练上会低估：组间休息时心率掉得快，平均心率代表的实际强度偏低。
  // 这里按经验系数下调，把偏差往正确方向拉一点。
  const sportDef = findSportType(input.sportCode);
  if (sportDef?.group === 'strength') {
    gross *= STRENGTH_HR_METHOD_DISCOUNT;
    warnings.push('力量训练的心率是间歇性的，心率法估值已按经验下调，仍可能偏低');
  }

  // 总消耗不可能低于同时段的纯 BMR（心率法在低心率时会算出负值）
  const floor = bmrForDuration;
  if (gross < floor) {
    gross = floor;
    warnings.push(`${label} 在本次心率下算出低于基础代谢的值，已按基础代谢下限修正`);
  }

  return {
    model,
    label,
    grossKcal: round(gross, 1),
    netKcal: round(gross - bmrForDuration, 1),
    weight: 0,
    available: true,
  };
}

/* ------------------------------------------------------------------ */
/* 模型 ②：心率储备法                                                   */
/* ------------------------------------------------------------------ */

/**
 * 心率储备法（Karvonen 思路的能耗化版本）：
 *
 *   %HRR = (HR − HRrest) / (HRmax − HRrest)
 *   VO2  = %HRR × (VO2max − VO2rest) + VO2rest      [ml/kg/min]
 *   能耗 = VO2 × 体重 / 1000 × 5 × 分钟数            [kcal]
 *
 * 相比 Keytel，它对**静息心率与最大心率**敏感，所以这两个值越准，
 * 结果越好——静息心率优先取设备实测值，最大心率优先取历史实测最大值。
 */
function hrReserveModel(
  input: ExerciseEnergyInput,
  minutes: number,
  bmrForDuration: number,
  vo2max: number | null,
  restingHr: number | null,
  maxHrRef: number,
  warnings: string[],
): ModelEstimate {
  const model: ExerciseModelKey = 'hr_reserve';
  const label = EXERCISE_MODEL_LABELS[model];
  const hr = validPositive(input.avgHr);

  if (hr == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少平均心率' };
  }
  if (restingHr == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少静息心率' };
  }
  if (vo2max == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少最大摄氧量' };
  }
  if (maxHrRef <= restingHr) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '最大心率不高于静息心率，数据异常' };
  }

  const hrr = clamp((hr - restingHr) / (maxHrRef - restingHr), 0, 1.2);
  const vo2 = hrr * (vo2max - VO2_REST_ML_KG_MIN) + VO2_REST_ML_KG_MIN;
  const gross = ((vo2 * input.weightKg) / 1000) * KCAL_PER_LITER_O2 * minutes;

  return {
    model,
    label,
    grossKcal: round(gross, 1),
    netKcal: round(Math.max(gross - bmrForDuration, 0), 1),
    weight: 0,
    available: true,
    note: `按 %HRR ${Math.round(hrr * 100)}% 折算`,
  };
}

/* ------------------------------------------------------------------ */
/* 模型 ④：力量训练容量法                                               */
/* ------------------------------------------------------------------ */

/**
 * 力量训练专用：用**组密度**（单位时间举起的重量）修正基准 MET。
 *
 * 为什么不看心率：力量训练心率是脉冲式的，组内冲到 150、组间掉到 90，
 * 平均值既不代表峰值强度也不代表恢复强度，套稳态公式必然失真。
 * 而「总共举起多少重量 / 用了多少时间」是这次训练真实做功的直接度量。
 *
 *   density = 容量(kg) / (体重(kg) × 分钟数)      —— 无量纲的"相对做功速率"
 *   MET     = 基准 3.5 + 密度修正(上限 +2.0)
 *
 * 典型值参考：70kg 的人 45 分钟做 3000kg 容量 → density ≈ 0.95 → MET ≈ 4.9。
 */
function strengthVolumeModel(
  input: ExerciseEnergyInput,
  minutes: number,
  bmrForDuration: number,
  bmrPerMinute: number,
  isStrength: boolean,
  warnings: string[],
): ModelEstimate {
  const model: ExerciseModelKey = 'strength_volume';
  const label = EXERCISE_MODEL_LABELS[model];

  if (!isStrength) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '仅适用于力量类运动' };
  }
  const volume = validPositive(input.volumeLoadKg);
  if (volume == null) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '缺少训练容量（需记录组次与重量）' };
  }
  if (minutes <= 0) {
    return { model, label, grossKcal: 0, netKcal: 0, weight: 0, available: false, note: '时长无效' };
  }

  const density = volume / (input.weightKg * minutes);
  const bonus = clamp(density * 1.5, 0, STRENGTH_DENSITY_MET_BONUS_MAX);
  const met = STRENGTH_BASE_MET + bonus;

  // 净消耗 = (MET − 1) × BMR/1440 × 分钟
  const net = (met - 1) * bmrPerMinute * minutes;
  const gross = met * bmrPerMinute * minutes;

  if (input.workingSets == null) {
    warnings.push('力量训练缺少组数记录，容量法只能按时长与总容量估算');
  }

  return {
    model,
    label,
    grossKcal: round(gross, 1),
    netKcal: round(Math.max(net, 0), 1),
    weight: 0,
    available: true,
    note: `组密度 ${round(density, 2)} → 等效 ${round(met, 1)} MET`,
  };
}

/* ------------------------------------------------------------------ */
/* 模型 ⑤：MET 代谢当量法                                               */
/* ------------------------------------------------------------------ */

/**
 * `净消耗 = (MET − 1) × BMR/1440 × 分钟数`
 *
 * 用**个性化 BMR** 而不是「1 kcal/kg/h」的参考人体重式：
 * 1 MET 的定义就是静息代谢率，用标定过的 BMR 当 1 MET 更贴合本人。
 *
 * 有速度数据时优先用 ACSM 动态方程（跑步/走路/骑行），比静态 MET 表准。
 */
function metModel(
  input: ExerciseEnergyInput,
  minutes: number,
  bmrForDuration: number,
  bmrPerMinute: number,
  sportGroup: SportGroup | undefined,
  warnings: string[],
): ModelEstimate {
  const model: ExerciseModelKey = 'met';
  const label = EXERCISE_MODEL_LABELS[model];

  // 速度修正优先；无速度时查静态 MET 表
  const speed = validPositive(input.avgSpeedKmh) ?? speedFromDistance(input.distanceKm, input.durationS);
  const dynamic = dynamicMet(input.sportCode, speed);
  const fallback = lookupMet(input.sportCode, sportGroup);
  const met = dynamic ?? fallback.met;

  if (!fallback.known && dynamic == null) {
    warnings.push(`运动类型「${input.sportCode}」不在 MET 表中，按分组均值 ${met} 估算`);
  }

  const net = (met - 1) * bmrPerMinute * minutes;
  const gross = met * bmrPerMinute * minutes;

  return {
    model,
    label,
    grossKcal: round(gross, 1),
    netKcal: round(Math.max(net, 0), 1),
    weight: 0,
    available: true,
    note: dynamic != null ? `按速度 ${round(speed!, 1)} km/h 用 ACSM 方程得 ${round(met, 1)} MET` : `静态表 ${met} MET`,
  };
}

/* ------------------------------------------------------------------ */
/* VO2max 推算                                                         */
/* ------------------------------------------------------------------ */

/**
 * 最大摄氧量。
 *
 * 没有直接测量值时，用 Uth-Sørensen-Overgaard-Pedersen 心率比公式推算：
 *   `VO2max ≈ 15.3 × (HRmax / HRrest)`
 * 该式只需两个心率，误差约 ±10%，是消费级设备最常用的估算口径。
 *
 * 静息心率必须来自设备实测（daily_summary.resting_hr）——用自报值
 * 这个公式会失真得很厉害。
 */
export function resolveVo2max(
  given: number | null | undefined,
  maxHrRef: number,
  restingHr: number | null,
  ageYears: number,
  gender: Gender,
  warnings: string[],
): { value: number; source: 'given' | 'estimated_from_hr' | 'none' } | null {
  const g = validPositive(given);
  if (g != null) return { value: round(g, 1), source: 'given' };

  if (restingHr != null && restingHr > 0 && maxHrRef > restingHr) {
    const ratio = maxHrRef / restingHr;
    // 心率比超过 5.0 时该式外推失真（通常意味着静息心率测得太低）
    if (ratio <= 5.0) {
      return { value: round(15.3 * ratio, 1), source: 'estimated_from_hr' };
    }
    warnings.push(`最大/静息心率比 ${round(ratio, 1)} 偏高，摄氧量推算不可靠，已忽略`);
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* EPOC                                                                */
/* ------------------------------------------------------------------ */

/**
 * 运动后过量氧耗比例。
 *
 * 优先用心率区间分布判断无氧程度（最直接）；没有区间数据时，
 * 用**等效 MET**（运动本身的强度，不含 EPOC）反推——强度越高，后燃占比越大。
 */
function estimateEpocRatio(
  hrZones: Partial<Record<HrZone, number>> | null | undefined,
  equivalentMet: number,
): number {
  const span = EPOC_RATIO.max - EPOC_RATIO.min;

  if (hasZoneBreakdown(hrZones)) {
    const total = HR_ZONE_ORDER.reduce((s, z) => s + (hrZones![z] ?? 0), 0);
    const high = (hrZones!.anaerobic ?? 0) + (hrZones!.extreme ?? 0);
    const highRatio = total > 0 ? high / total : 0;
    const t = clamp(highRatio / EPOC_HIGH_INTENSITY_ZONE_RATIO, 0, 1);
    return EPOC_RATIO.min + span * t;
  }

  // 无区间数据：用等效 MET 近似强度
  // 3 MET 以下按最低档，10 MET 以上按最高档，中间线性
  const t = clamp((equivalentMet - 3) / 7, 0, 1);
  return EPOC_RATIO.min + span * t;
}

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

function hasZoneBreakdown(zones: Partial<Record<HrZone, number>> | null | undefined): boolean {
  if (!zones) return false;
  return HR_ZONE_ORDER.some((z) => (zones[z] ?? 0) > 0);
}

function speedFromDistance(distanceKm: number | null | undefined, durationS: number): number | null {
  const d = validPositive(distanceKm);
  if (d == null || durationS <= 0) return null;
  return (d / durationS) * 3600;
}

function validPositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

interface ExerciseConfidenceInput {
  hasHr: boolean;
  hasVo2: boolean;
  hasRestingHr: boolean;
  hasStrengthSignal: boolean;
  hasZoneBreakdown: boolean;
  durationMinutes: number;
  primaryWeight: number;
}

function scoreExerciseConfidence(i: ExerciseConfidenceInput): number {
  let score = 0;
  if (i.hasHr) score += 0.35; // 有实测心率是最大的一块
  if (i.hasVo2) score += 0.2; // 摄氧量让心率法贴合个体
  if (i.hasRestingHr) score += 0.1; // 静息心率让 %HRR 可用
  if (i.hasZoneBreakdown) score += 0.1; // 区间分布让 EPOC 有据可依
  if (i.hasStrengthSignal) score += 0.15; // 力量训练有容量数据
  // 时长太短（<5 分钟）估算不稳定
  if (i.durationMinutes >= 5) score += 0.05;
  if (i.durationMinutes >= 15) score += 0.05;
  // 主模型权重越高，说明分歧越小
  score *= clamp(0.7 + i.primaryWeight * 0.3, 0.7, 1);
  return clamp(score, 0, 1);
}

function emptyResult(input: ExerciseEnergyInput, reason: string): ExerciseEnergyResult {
  return {
    netKcal: 0,
    grossKcal: 0,
    epocKcal: 0,
    activeNetKcal: 0,
    models: [],
    primaryModel: 'met',
    confidence: 0,
    confidenceLevel: 'low',
    personalFactor: 1,
    netKcalPerHour: 0,
    equivalentMet: 0,
    vo2maxUsed: null,
    summary: reason,
    warnings: [reason],
  };
}

/* ------------------------------------------------------------------ */
/* 个人校正系数的学习                                                  */
/* ------------------------------------------------------------------ */

export interface PersonalFactorSample {
  /** 模型估算的净消耗 */
  estimatedNetKcal: number;
  /** 设备报告的净消耗（若设备只报总消耗，调用方需先扣 BMR） */
  reportedNetKcal: number;
}

export interface PersonalFactorResult {
  /** 可用的校正系数；样本不足时为 null */
  factor: number | null;
  samples: number;
  /** 样本离散度（四分位距 / 中位数），越小越可信 */
  dispersion: number | null;
  note: string;
}

/**
 * 从历史对照样本中学习个人校正系数。
 *
 * 用**中位数**而不是均值：设备偶尔会抽风（比如把总消耗当主动消耗报出来），
 * 均值会被这类离群点带偏，中位数不会。
 *
 * 样本不足时返回 null，由调用方退回 1.0（即完全信任模型）。
 */
export function learnPersonalFactor(samples: PersonalFactorSample[]): PersonalFactorResult {
  const ratios = samples
    .map((s) => {
      const est = validPositive(s.estimatedNetKcal);
      const rep = validPositive(s.reportedNetKcal);
      if (est == null || rep == null) return null;
      // 估算值太小（<20 kcal）时比值噪声极大，直接丢弃
      if (est < 20) return null;
      return rep / est;
    })
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);

  if (ratios.length < MIN_SAMPLES_FOR_PERSONAL_FACTOR) {
    return {
      factor: null,
      samples: ratios.length,
      dispersion: null,
      note: `对照样本只有 ${ratios.length} 条，累积到 ${MIN_SAMPLES_FOR_PERSONAL_FACTOR} 条后开始自动校准`,
    };
  }

  const median = quantile(ratios, 0.5);
  const q1 = quantile(ratios, 0.25);
  const q3 = quantile(ratios, 0.75);
  const dispersion = median > 0 ? (q3 - q1) / median : null;

  // 离散度太大说明样本互相矛盾（设备口径不稳定），不采纳
  if (dispersion != null && dispersion > 0.5) {
    return {
      factor: null,
      samples: ratios.length,
      dispersion: round(dispersion, 3),
      note: `设备报告值之间差异过大（离散度 ${round(dispersion, 2)}），暂不采用校正系数`,
    };
  }

  const clamped = clamp(median, PERSONAL_FACTOR_RANGE.min, PERSONAL_FACTOR_RANGE.max);
  return {
    factor: round(clamped, 3),
    samples: ratios.length,
    dispersion: dispersion == null ? null : round(dispersion, 3),
    note:
      Math.abs(clamped - 1) < 0.03
        ? `模型与你的设备基本吻合（系数 ${round(clamped, 2)}），无需校正`
        : `已按 ${ratios.length} 条对照把模型校准到你的设备口径（系数 ${round(clamped, 2)}）`,
  };
}

/** 分位数（线性插值），输入需已升序 */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * clamp(q, 0, 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}
