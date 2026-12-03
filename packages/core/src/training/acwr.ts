/**
 * 训练负荷与 ACWR（规格 A5 恢复与疲劳管理）
 *
 * ⚠️ 与规格原文的偏差（详见 docs/DEVIATIONS.md #1）：
 * 规格写「近 7 天负荷 / 近 28 天负荷，超出 0.8–1.3 区间提示」。但把两者都当作
 * **总量**时比值恒在 7/28 = 0.25 附近，永远落在安全区间之外，无法使用。
 * 本实现采用运动科学通行口径：**急性负荷（7 天日均） ÷ 慢性负荷（28 天日均）**，
 * 比值围绕 1.0 波动，安全区间 0.8–1.3 才有意义。
 */

import { ACWR_ACUTE_DAYS, ACWR_CHRONIC_DAYS, ACWR_SAFE_RANGE } from '../domain/constants.ts';
import type { WorkoutForStats } from '../domain/types.ts';
import { round, safeDivide } from '../units/units.ts';
import { toIsoDate } from '../format/dates.ts';

export interface LoadDay {
  /** YYYY-MM-DD（本地日） */
  date: string;
  /** 当日训练负荷 */
  load: number;
  /** 当日训练次数 */
  sessions?: number;
}

/**
 * 单次训练的负荷口径（优先级从高到低）：
 * 1. MiFitness `train_load`（最接近厂家算法，规格 A1）
 * 2. 主动消耗 kcal（通用可得的强度代理量）
 * 3. 时长 × 5 kcal/min 的粗估（仅作兜底，界面需标注为估算）
 */
export function sessionLoad(session: WorkoutForStats): number {
  if (session.trainLoad != null && Number.isFinite(session.trainLoad) && session.trainLoad > 0) {
    return session.trainLoad;
  }
  if (session.calories != null && Number.isFinite(session.calories) && session.calories > 0) {
    return session.calories;
  }
  const minutes = (session.durationS ?? 0) / 60;
  return minutes > 0 ? minutes * 5 : 0;
}

/** 把训练记录按日聚合为负荷序列（自动补零，保证 28 天窗口连续） */
export function buildLoadSeries(sessions: WorkoutForStats[], endDate: Date | string, days = ACWR_CHRONIC_DAYS): LoadDay[] {
  const end = typeof endDate === 'string' ? new Date(endDate) : new Date(endDate.getTime());
  end.setHours(0, 0, 0, 0);

  const index = new Map<string, LoadDay>();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end.getTime());
    d.setDate(d.getDate() - i);
    const key = toIsoDate(d);
    index.set(key, { date: key, load: 0, sessions: 0 });
  }

  for (const session of sessions) {
    const key = toIsoDate(new Date(session.startAt));
    const row = index.get(key);
    if (!row) continue; // 超出窗口
    row.load += sessionLoad(session);
    row.sessions = (row.sessions ?? 0) + 1;
  }

  return [...index.values()];
}

export type AcwrZone = 'insufficient' | 'undertraining' | 'optimal' | 'caution' | 'danger';

export const ACWR_ZONE_LABELS: Record<AcwrZone, string> = {
  insufficient: '数据不足',
  undertraining: '负荷偏低',
  optimal: '负荷适宜',
  caution: '负荷偏高',
  danger: '受伤风险高',
};

export const ACWR_ZONE_TONES: Record<AcwrZone, 'neutral' | 'success' | 'warning' | 'danger'> = {
  insufficient: 'neutral',
  undertraining: 'warning',
  optimal: 'success',
  caution: 'warning',
  danger: 'danger',
};

export interface AcwrResult {
  /** 近 7 天日均负荷 */
  acute: number;
  /** 近 28 天日均负荷 */
  chronic: number;
  /** ACWR 比值；慢性负荷为 0 时为 null */
  ratio: number | null;
  zone: AcwrZone;
  /** 是否有足够数据（要求 28 天内至少 4 次训练） */
  enoughData: boolean;
  /** 训练次数（窗口内） */
  sessionCount: number;
  /** 人话建议 */
  advice: string;
}

/**
 * 计算 ACWR。
 * @param days 至少需要覆盖近 28 天的连续序列（用 buildLoadSeries 生成）
 */
export function calcAcwr(days: LoadDay[], today: Date | string = new Date()): AcwrResult {
  const todayKey = toIsoDate(typeof today === 'string' ? new Date(today) : today);

  // 只取今天及以前
  const sorted = [...days].filter((d) => d.date <= todayKey).sort((a, b) => a.date.localeCompare(b.date));

  const acuteWindow = sorted.slice(-ACWR_ACUTE_DAYS);
  const chronicWindow = sorted.slice(-ACWR_CHRONIC_DAYS);

  const acute = mean(acuteWindow.map((d) => d.load));
  const chronic = mean(chronicWindow.map((d) => d.load));
  const sessionCount = chronicWindow.reduce((s, d) => s + (d.sessions ?? 0), 0);

  const ratio = safeDivide(acute, chronic);
  const enoughData = chronicWindow.length >= ACWR_CHRONIC_DAYS && sessionCount >= 4 && chronic > 0;

  const zone: AcwrZone = !enoughData
    ? 'insufficient'
    : ratio == null
      ? 'insufficient'
      : ratio < ACWR_SAFE_RANGE.min
        ? 'undertraining'
        : ratio <= ACWR_SAFE_RANGE.max
          ? 'optimal'
          : ratio <= 1.5
            ? 'caution'
            : 'danger';

  return {
    acute: round(acute, 1),
    chronic: round(chronic, 1),
    ratio: ratio == null ? null : round(ratio, 2),
    zone,
    enoughData,
    sessionCount,
    advice: buildAdvice(zone, ratio),
  };
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function buildAdvice(zone: AcwrZone, ratio: number | null): string {
  switch (zone) {
    case 'insufficient':
      return '训练数据还不足以判断负荷趋势，继续保持记录';
    case 'undertraining':
      return `负荷比 ${ratio?.toFixed(2) ?? '--'}，低于安全区下限 0.8：可以适当加量或加练一次`;
    case 'optimal':
      return `负荷比 ${ratio?.toFixed(2) ?? '--'}，处在 0.8–1.3 安全区间：按计划推进即可`;
    case 'caution':
      return `负荷比 ${ratio?.toFixed(2) ?? '--'}，已高于 1.3：建议本周不再加量，注意睡眠与恢复`;
    case 'danger':
      return `负荷比 ${ratio?.toFixed(2) ?? '--'}，突增明显（>1.5）：受伤风险高，建议主动降载或安排休息日`;
  }
}

/* ------------------------------------------------------------------ */
/* 今日建议强度（规格 A5：结合静息心率、睡眠、HRV）                      */
/* ------------------------------------------------------------------ */

export type IntensityLevel = 'rest' | 'light' | 'moderate' | 'hard';

export const INTENSITY_LEVEL_LABELS: Record<IntensityLevel, string> = {
  rest: '休息',
  light: '轻量',
  moderate: '常规',
  hard: '加强',
};

export interface DailyIntensityInput {
  acwr: AcwrResult;
  /** 昨夜睡眠时长（分钟） */
  sleepMin?: number | null;
  /** 今日/晨起静息心率 */
  restingHr?: number | null;
  /** 近 30 天静息心率基线 */
  baselineRestingHr?: number | null;
  /** 恢复剩余时间（小时，MiFitness recover_time） */
  recoverHours?: number | null;
}

export interface DailyIntensityResult {
  level: IntensityLevel;
  /** 判定依据（每一条都会展示给用户，避免"黑箱建议"） */
  reasons: string[];
}

/**
 * 给出「今日建议强度」。
 * 规则全部为启发式（非医疗建议），任意一项触发即降档。
 */
export function suggestDailyIntensity(input: DailyIntensityInput): DailyIntensityResult {
  const reasons: string[] = [];
  let level: IntensityLevel = 'moderate';

  if (input.acwr.zone === 'danger') {
    level = 'rest';
    reasons.push(`训练负荷比 ${input.acwr.ratio ?? '--'} 明显偏高，建议休息或仅做拉伸`);
  } else if (input.acwr.zone === 'caution') {
    level = 'light';
    reasons.push('本周训练负荷偏高，建议降低强度');
  } else if (input.acwr.zone === 'undertraining') {
    level = 'hard';
    reasons.push('近期负荷偏低，可以适当加强');
  }

  if (typeof input.recoverHours === 'number' && input.recoverHours > 12 && level !== 'rest') {
    level = level === 'hard' ? 'moderate' : 'light';
    reasons.push(`手表建议还需恢复约 ${Math.round(input.recoverHours)} 小时`);
  }

  if (typeof input.sleepMin === 'number' && input.sleepMin > 0 && input.sleepMin < 360) {
    level = level === 'hard' ? 'moderate' : level === 'moderate' ? 'light' : level;
    reasons.push(`昨夜睡眠仅 ${Math.floor(input.sleepMin / 60)} 小时 ${input.sleepMin % 60} 分，低于 6 小时`);
  }

  if (
    typeof input.restingHr === 'number' &&
    typeof input.baselineRestingHr === 'number' &&
    input.baselineRestingHr > 0 &&
    input.restingHr - input.baselineRestingHr >= 5
  ) {
    level = level === 'hard' ? 'moderate' : level === 'moderate' ? 'light' : level;
    reasons.push(
      `静息心率比基线高 ${Math.round(input.restingHr - input.baselineRestingHr)} 次/分，可能存在疲劳累积`,
    );
  }

  if (reasons.length === 0) reasons.push('各项指标正常，按计划训练即可');

  return { level, reasons };
}
