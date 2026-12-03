/**
 * 经期预测（规格 F3）
 *
 * 方法：以历史周期长度的**中位数**为主（比平均数抗异常值），
 * 无足够历史时用 28 天默认值。
 * 排卵日按「下次经期前 14 天」估算，易孕期为排卵日前 5 天至后 1 天。
 *
 * ⚠️ 所有结果均为参考，不构成医疗建议（规格 F3 / 15.1）。界面上必须展示免责声明。
 */

import {
  CYCLE_DEFAULTS,
  MEDICAL_DISCLAIMER,
  type CycleFlow,
} from '../domain/constants.ts';
import type { CycleRecordInput } from '../domain/types.ts';
import { addDays, diffDays, fromIsoDate, toIsoDate } from '../format/dates.ts';
import { round } from '../units/units.ts';

export interface CycleHistoryItem {
  startDate: string;
  endDate?: string | null;
  flow?: string | null;
  symptoms?: string[] | null;
}

export type CyclePhase = 'menstrual' | 'follicular' | 'ovulation' | 'luteal' | 'unknown';

export const CYCLE_PHASE_LABELS: Record<CyclePhase, string> = {
  menstrual: '经期',
  follicular: '卵泡期',
  ovulation: '排卵期',
  luteal: '黄体期',
  unknown: '未知',
};

export interface CyclePredictionResult {
  /** 用于预测的周期长度（中位数；无历史时为默认 28） */
  avgCycleLength: number;
  /** 全部历史周期长度 */
  cycleLengths: number[];
  /** 数据来源 */
  source: 'history' | 'default';
  /** 参与计算的有效周期数 */
  validCycles: number;
  lastStart: string | null;
  lastEnd: string | null;
  nextStart: string | null;
  nextEnd: string | null;
  ovulation: string | null;
  fertileWindow: { start: string; end: string } | null;
  currentPhase: CyclePhase;
  /** 今天是本周期第几天（1 起） */
  dayOfCycle: number | null;
  /** 距下次经期还有几天（负数表示已过预测日） */
  daysUntilNext: number | null;
  /** 平均经期天数 */
  avgPeriodLength: number;
  confidence: 'low' | 'medium' | 'high';
  /** 预测可靠性说明（展示给用户，避免过度信任预测） */
  note: string;
  /** 医疗免责声明（必须展示） */
  disclaimer: string;
}

/** 从历史记录推算每次周期长度（天） */
export function extractCycleLengths(history: CycleHistoryItem[]): number[] {
  const starts = history
    .map((h) => h.startDate)
    .filter((d): d is string => typeof d === 'string' && d.length > 0)
    .sort();

  const lengths: number[] = [];
  for (let i = 1; i < starts.length; i++) {
    const len = diffDays(starts[i - 1]!, starts[i]!);
    // 过滤不合理值（规格 CYCLE_DEFAULTS）
    if (len >= CYCLE_DEFAULTS.minCycleLength && len <= CYCLE_DEFAULTS.maxCycleLength) {
      lengths.push(len);
    }
  }
  return lengths;
}

/** 中位数 */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * 预测经期。
 * @param history 全部经期记录（顺序无关）
 * @param today 参考日期，默认今天
 */
export function predictCycle(
  history: CycleHistoryItem[],
  today: Date | string = new Date(),
): CyclePredictionResult {
  const sorted = [...history]
    .filter((h) => h.startDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  const last = sorted[sorted.length - 1] ?? null;
  const cycleLengths = extractCycleLengths(sorted);
  const validCycles = cycleLengths.length;

  const source: 'history' | 'default' = validCycles > 0 ? 'history' : 'default';
  const cycleLength =
    validCycles > 0 ? Math.round(median(cycleLengths)) : CYCLE_DEFAULTS.cycleLength;

  // 平均经期天数（有 endDate 的记录才有值）
  const periodLengths = sorted
    .filter((h) => h.endDate)
    .map((h) => diffDays(h.startDate, h.endDate as string) + 1)
    .filter((n) => n >= 1 && n <= 12);
  const avgPeriodLength =
    periodLengths.length > 0
      ? Math.round(periodLengths.reduce((s, v) => s + v, 0) / periodLengths.length)
      : 5;

  if (!last) {
    return {
      avgCycleLength: cycleLength,
      cycleLengths,
      source: 'default',
      validCycles: 0,
      lastStart: null,
      lastEnd: null,
      nextStart: null,
      nextEnd: null,
      ovulation: null,
      fertileWindow: null,
      currentPhase: 'unknown',
      dayOfCycle: null,
      daysUntilNext: null,
      avgPeriodLength,
      confidence: 'low',
      note: '还没有经期记录，先记录一次开始日期即可开始预测',
      disclaimer: MEDICAL_DISCLAIMER,
    };
  }

  const lastStartDate = fromIsoDate(last.startDate);
  const nextStartDate = addDays(lastStartDate, cycleLength);
  const nextEndDate = addDays(nextStartDate, avgPeriodLength - 1);

  // 排卵日 = 下次经期前 14 天
  const ovulationDate = addDays(nextStartDate, -CYCLE_DEFAULTS.lutealLength);
  const fertileStart = addDays(ovulationDate, -5);
  const fertileEnd = addDays(ovulationDate, 1);

  const dayOfCycle = diffDays(lastStartDate, today) + 1;
  const lastEndDate = last.endDate ? fromIsoDate(last.endDate) : addDays(lastStartDate, avgPeriodLength - 1);

  let currentPhase: CyclePhase = 'unknown';
  if (dayOfCycle >= 1 && dayOfCycle <= avgPeriodLength && diffDays(lastStartDate, today) >= 0) {
    currentPhase = 'menstrual';
  } else if (dayOfCycle > avgPeriodLength) {
    const daysToOvulation = Math.abs(diffDays(today, ovulationDate));
    if (daysToOvulation <= 1) {
      currentPhase = 'ovulation';
    } else if (diffDays(today, ovulationDate) > 0) {
      currentPhase = 'follicular';
    } else {
      currentPhase = 'luteal';
    }
  }

  const confidence = validCycles >= 6 ? 'high' : validCycles >= 3 ? 'medium' : 'low';
  const note = buildNote(confidence, validCycles, cycleLength);

  return {
    avgCycleLength: cycleLength,
    cycleLengths,
    source,
    validCycles,
    lastStart: toIsoDate(lastStartDate),
    lastEnd: toIsoDate(lastEndDate),
    nextStart: toIsoDate(nextStartDate),
    nextEnd: toIsoDate(nextEndDate),
    ovulation: toIsoDate(ovulationDate),
    fertileWindow: { start: toIsoDate(fertileStart), end: toIsoDate(fertileEnd) },
    currentPhase,
    dayOfCycle,
    daysUntilNext: diffDays(today, nextStartDate),
    avgPeriodLength,
    confidence,
    note,
    disclaimer: MEDICAL_DISCLAIMER,
  };
}

function buildNote(confidence: CyclePredictionResult['confidence'], validCycles: number, cycleLength: number): string {
  if (confidence === 'high') {
    return `基于 ${validCycles} 个历史周期（中位 ${cycleLength} 天）预测，误差通常在 ±3 天内`;
  }
  if (confidence === 'medium') {
    return `基于 ${validCycles} 个历史周期预测，周期数偏少，误差可能超过 3 天`;
  }
  if (validCycles > 0) {
    return `仅有 ${validCycles} 个历史周期，预测误差较大；继续记录可显著提高准确度`;
  }
  return '暂无历史周期，按 28 天通用周期推测';
}

/* ------------------------------------------------------------------ */
/* 与训练 / 饮食联动（规格 F3）                                          */
/* ------------------------------------------------------------------ */

export interface CycleAdvice {
  phase: CyclePhase;
  /** 建议训练强度档位，可直接喂给 suggestDailyIntensity 的结论 */
  trainingLevel: 'light' | 'moderate' | 'hard';
  trainingTip: string;
  nutritionTip: string;
}

/** 按周期阶段给出训练与饮食提示（非医疗建议） */
export function cyclePhaseAdvice(phase: CyclePhase): CycleAdvice {
  switch (phase) {
    case 'menstrual':
      return {
        phase,
        trainingLevel: 'light',
        trainingTip: '经期建议降低强度，以拉伸、瑜伽、散步为主，避免大重量与高冲击动作',
        nutritionTip: '注意补充铁与水分，可适当增加优质蛋白',
      };
    case 'follicular':
      return {
        phase,
        trainingLevel: 'hard',
        trainingTip: '卵泡期通常体感最好，适合安排大重量或高强度训练',
        nutritionTip: '碳水利用率较高，可适度提高训练日碳水',
      };
    case 'ovulation':
      return {
        phase,
        trainingLevel: 'hard',
        trainingTip: '排卵期力量表现通常较好，但注意关节稳定性，充分热身',
        nutritionTip: '注意抗氧化营养素（维 C、维 E）与水分补充',
      };
    case 'luteal':
      return {
        phase,
        trainingLevel: 'moderate',
        trainingTip: '黄体期体温升高、恢复变慢，建议降低训练量，保留主项强度',
        nutritionTip: '经前期食欲波动属正常现象，可用高纤维与优质蛋白增加饱腹感',
      };
    default:
      return {
        phase: 'unknown',
        trainingLevel: 'moderate',
        trainingTip: '按常规计划训练即可',
        nutritionTip: '保持均衡饮食',
      };
  }
}

/** 经期前一天提醒（规格 F3：经期前 2 天推送） */
export function shouldRemindCycle(prediction: CyclePredictionResult, leadDays = 2): boolean {
  return prediction.daysUntilNext != null && prediction.daysUntilNext <= leadDays && prediction.daysUntilNext >= 0;
}

/* ------------------------------------------------------------------ */
/* 记录整理                                                            */
/* ------------------------------------------------------------------ */

/** 汇总一次经期记录的关键信息（列表展示用） */
export interface CycleLogSummary {
  startDate: string;
  endDate: string | null;
  /** 持续天数；未填结束日时为 null */
  durationDays: number | null;
  flow: CycleFlow | null;
  symptoms: string[];
  temperature: number | null;
}

export function summarizeCycleLog(record: CycleRecordInput): CycleLogSummary {
  const durationDays = record.endDate ? round(diffDays(record.startDate, record.endDate) + 1, 0) : null;
  return {
    startDate: record.startDate,
    endDate: record.endDate ?? null,
    durationDays,
    flow: (record.flow as CycleFlow | null) ?? null,
    symptoms: record.symptoms ?? [],
    temperature: record.temperature ?? null,
  };
}
