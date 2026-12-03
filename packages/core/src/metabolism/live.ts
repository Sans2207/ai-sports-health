/**
 * 实时能量累计 —— 运动过程中按心率流滚动计算消耗
 *
 * ## 与「事后估算」的区别
 *
 * `estimateExerciseEnergy` 是拿一次运动的**汇总值**（平均心率、总时长）
 * 去套公式。实时场景下我们拿到的是**逐秒的心率流**，这时可以做一件
 * 事后估算做不到的事：**分段积分**。
 *
 * 间歇训练里心率从 90 冲到 175 再掉回 110，平均心率 135 完全掩盖了
 * 强度结构；逐秒积分则如实反映「高心率那几分钟烧得多」。
 *
 * ```
 * 净消耗 = Σ ( 该秒心率对应的 kcal/min ÷ 60 × 1秒 )
 * ```
 *
 * ## 断档处理
 *
 * 手环掉线时心率流会中断。这段时间**不能补**——宁可少算，也不要
 * 凭空给用户加几百千卡的假消耗。超过 `maxGapS` 的时间差直接丢弃。
 *
 * ## 纯函数
 *
 * 每个函数都返回新状态，不改原对象。1 Hz 的分配开销可以忽略，
 * 换来的是可测试、可回放（把同一串心率喂两遍结果一致）。
 */

import { HR_ZONE_ORDER, HR_ZONE_RATIOS, type Gender, type HrZone } from '../domain/constants.ts';
import { findSportType } from '../domain/sports.ts';
import { clamp, estimateMaxHr, round } from '../units/units.ts';
import { MINUTES_PER_DAY, PERSONAL_FACTOR_RANGE } from './constants.ts';
import { keytel, resolveVo2max } from './exercise-energy.ts';
import { dynamicMet, lookupMet } from './met-table.ts';

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

export interface LiveEnergyConfig {
  weightKg: number;
  ageYears: number;
  gender: Gender;
  /** 个性化 BMR（kcal/天）—— 没有标定结果时传公式 BMR */
  bmrKcal: number;
  restingHr?: number | null;
  maxHrRef?: number | null;
  vo2max?: number | null;
  personalFactor?: number | null;
  /** 运动类型 code，用于 MET 兜底 */
  sportCode: string;
  /**
   * 两次心率之间的最大可信间隔（秒）。
   * 超过则视为数据断档，这段时长不计入消耗。默认 30 秒。
   */
  maxGapS?: number;
}

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

export interface LiveEnergySession {
  /** 会话开始时刻（epoch ms） */
  startedAt: number;
  /** 上一个采样时刻（epoch ms），null 表示还没收到样本 */
  lastTs: number | null;
  /** 有效累计时长（秒，已剔除断档） */
  elapsedS: number;
  /** 累计净消耗（kcal，不含 EPOC） */
  netKcal: number;
  /** 累计总消耗（kcal） */
  grossKcal: number;

  hrSum: number;
  hrCount: number;
  hrMax: number | null;
  hrMin: number | null;
  /** 最近一次心率 */
  lastHr: number | null;
  /** 心率区间累计秒数 */
  zoneS: Record<HrZone, number>;
}

export interface LiveEnergySnapshot {
  elapsedS: number;
  /** 实时净消耗（kcal） */
  netKcal: number;
  grossKcal: number;
  /** 含 EPOC 估计的总净消耗 */
  netWithEpocKcal: number;
  /** 当前瞬时速率（kcal/小时） */
  currentRateKcalPerHour: number;
  /** 平均心率 */
  avgHr: number | null;
  maxHr: number | null;
  minHr: number | null;
  lastHr: number | null;
  /** 当前所处心率区间 */
  currentZone: HrZone | null;
  /** 区间累计秒数 */
  zoneS: Record<HrZone, number>;
  /** 数据置信度 0~1 */
  confidence: number;
  /** 是否有断档（用于界面提示"信号中断过"） */
  hadGap: boolean;
  /** 一句话状态，可直接展示 */
  status: string;
}

/* ------------------------------------------------------------------ */
/* 会话生命周期                                                        */
/* ------------------------------------------------------------------ */

export function createLiveEnergySession(startedAt: number): LiveEnergySession {
  return {
    startedAt,
    lastTs: null,
    elapsedS: 0,
    netKcal: 0,
    grossKcal: 0,
    hrSum: 0,
    hrCount: 0,
    hrMax: null,
    hrMin: null,
    lastHr: null,
    zoneS: emptyZones(),
  };
}

/**
 * 喂入一个心率样本，返回新会话状态。
 *
 * @param hr 心率（bpm）
 * @param ts 采样时刻（epoch ms）
 */
export function accumulateHr(
  session: LiveEnergySession,
  config: LiveEnergyConfig,
  hr: number,
  ts: number,
): LiveEnergySession {
  if (!Number.isFinite(hr) || hr <= 0 || !Number.isFinite(ts)) return session;

  const maxGapS = config.maxGapS ?? 30;
  const next: LiveEnergySession = {
    ...session,
    zoneS: { ...session.zoneS },
  };

  /* ---- 计算本次采样覆盖的时长 ---- */
  let dt = 0;
  if (session.lastTs != null) {
    const raw = (ts - session.lastTs) / 1000;
    if (raw > 0) {
      // 断档：超过上限的部分丢弃，不凭空补消耗
      dt = Math.min(raw, maxGapS);
    }
  }
  next.lastTs = ts;

  /* ---- 心率统计 ---- */
  next.hrSum = session.hrSum + hr;
  next.hrCount = session.hrCount + 1;
  next.hrMax = session.hrMax == null ? hr : Math.max(session.hrMax, hr);
  next.hrMin = session.hrMin == null ? hr : Math.min(session.hrMin, hr);
  next.lastHr = hr;

  /* ---- 心率区间累计 ---- */
  const zone = classifyZone(hr, resolveMaxHr(config));
  next.zoneS[zone] += dt;

  /* ---- 能量积分 ---- */
  if (dt > 0) {
    const rate = liveRatePerMinute(config, hr);
    next.grossKcal = session.grossKcal + rate.grossPerMin * (dt / 60);
    next.netKcal = session.netKcal + rate.netPerMin * (dt / 60);
    next.elapsedS = session.elapsedS + dt;
  }

  return next;
}

/**
 * 从状态导出展示用快照。
 * `hadGap` 需要调用方在累计时标记（这里通过 elapsedS 与墙钟时间的差推断）。
 */
export function liveEnergySnapshot(
  session: LiveEnergySession,
  config: LiveEnergyConfig,
  now: number,
): LiveEnergySnapshot {
  const personalFactor = clamp(
    config.personalFactor ?? 1,
    PERSONAL_FACTOR_RANGE.min,
    PERSONAL_FACTOR_RANGE.max,
  );

  const netKcal = session.netKcal * personalFactor;
  const grossKcal = session.grossKcal * personalFactor;

  // EPOC：实时阶段用保守下限，完整估算留给运动结束后
  const epocKcal = netKcal * 0.03;
  const netWithEpocKcal = netKcal + epocKcal;

  const avgHr = session.hrCount > 0 ? session.hrSum / session.hrCount : null;
  const currentZone = session.lastHr == null ? null : classifyZone(session.lastHr, resolveMaxHr(config));

  // 瞬时速率：用最近一次心率对应的模型速率
  const currentRateKcalPerHour =
    session.lastHr == null ? 0 : liveRatePerMinute(config, session.lastHr).netPerMin * 60 * personalFactor;

  // 墙钟时长 vs 有效累计时长：差得多说明中间断过
  const wallS = Math.max(0, (now - session.startedAt) / 1000);
  const hadGap = wallS - session.elapsedS > Math.max(30, wallS * 0.1);

  const confidence = scoreLiveConfidence({
    hasHr: session.hrCount > 0,
    hasVo2:
      resolveVo2max(
        config.vo2max ?? null,
        resolveMaxHr(config),
        config.restingHr ?? null,
        config.ageYears,
        config.gender,
        [],
      )?.value != null,
    hasRestingHr: validPositive(config.restingHr) != null,
    elapsedS: session.elapsedS,
    hrSamples: session.hrCount,
  });

  return {
    elapsedS: Math.round(session.elapsedS),
    netKcal: round(netKcal, 0),
    grossKcal: round(grossKcal, 0),
    netWithEpocKcal: round(netWithEpocKcal, 0),
    currentRateKcalPerHour: round(currentRateKcalPerHour, 0),
    avgHr: avgHr == null ? null : Math.round(avgHr),
    maxHr: session.hrMax,
    minHr: session.hrMin,
    lastHr: session.lastHr,
    currentZone,
    zoneS: session.zoneS,
    confidence: round(confidence, 2),
    hadGap,
    status: buildStatus(session, netKcal, currentRateKcalPerHour, currentZone, hadGap),
  };
}

/* ------------------------------------------------------------------ */
/* 瞬时速率                                                            */
/* ------------------------------------------------------------------ */

export interface LiveRate {
  /** 该心率下的总消耗速率（kcal/分钟） */
  grossPerMin: number;
  /** 净消耗速率（kcal/分钟，已扣同时段 BMR） */
  netPerMin: number;
  /** 等效 MET */
  met: number;
}

/**
 * 某一心率下的瞬时消耗速率。
 *
 * 优先 Keytel+VO2max（有静息心率就能推算摄氧量），
 * 退到 Keytel 基础式，最后退到 MET 表。
 */
export function liveRatePerMinute(config: LiveEnergyConfig, hr: number): LiveRate {
  const bmrPerMinute = config.bmrKcal / MINUTES_PER_DAY;
  const maxHr = resolveMaxHr(config);
  const vo2 = resolveVo2max(
    config.vo2max ?? null,
    maxHr,
    config.restingHr ?? null,
    config.ageYears,
    config.gender,
    [],
  );

  let grossPerMin = keytel(config.gender, hr, config.weightKg, config.ageYears, vo2?.value ?? null);

  // 力量训练的心率是间歇性的，与事后估算保持同一处理口径
  const sportDef = findSportType(config.sportCode);
  if (sportDef?.group === 'strength') grossPerMin *= 0.85;

  // 总消耗不可能低于同时段 BMR（低心率时 Keytel 会算出负值）
  grossPerMin = Math.max(grossPerMin, bmrPerMinute);

  const netPerMin = Math.max(grossPerMin - bmrPerMinute, 0);
  const met = bmrPerMinute > 0 ? grossPerMin / bmrPerMinute : 0;

  return {
    grossPerMin: round(grossPerMin, 4),
    netPerMin: round(netPerMin, 4),
    met: round(met, 2),
  };
}

/** 供 MET 兜底使用：无心率设备时的静态速率 */
export function staticRatePerMinute(config: LiveEnergyConfig, speedKmh?: number | null): LiveRate {
  const bmrPerMinute = config.bmrKcal / MINUTES_PER_DAY;
  const sportDef = findSportType(config.sportCode);
  const met = dynamicMet(config.sportCode, speedKmh) ?? lookupMet(config.sportCode, sportDef?.group).met;
  return {
    grossPerMin: round(met * bmrPerMinute, 4),
    netPerMin: round(Math.max(met - 1, 0) * bmrPerMinute, 4),
    met: round(met, 2),
  };
}

/* ------------------------------------------------------------------ */
/* 内部工具                                                            */
/* ------------------------------------------------------------------ */

function emptyZones(): Record<HrZone, number> {
  return { warmup: 0, fat_burn: 0, aerobic: 0, anaerobic: 0, extreme: 0 };
}

/** 最大心率：优先实测参考值，否则 Tanaka 公式 */
function resolveMaxHr(config: LiveEnergyConfig): number {
  return validPositive(config.maxHrRef) ?? estimateMaxHr(config.ageYears);
}

/** 心率 → 区间（按占最大心率的比例） */
export function classifyZone(hr: number, maxHr: number): HrZone {
  const ratio = maxHr > 0 ? hr / maxHr : 0;
  let zone: HrZone = 'warmup';
  for (const z of HR_ZONE_ORDER) {
    const r = HR_ZONE_RATIOS[z];
    if (ratio >= r.min) zone = z;
  }
  return zone;
}

interface LiveConfidenceInput {
  hasHr: boolean;
  hasVo2: boolean;
  hasRestingHr: boolean;
  elapsedS: number;
  hrSamples: number;
}

function scoreLiveConfidence(i: LiveConfidenceInput): number {
  let score = 0;
  if (i.hasHr) score += 0.4;
  if (i.hasVo2) score += 0.2;
  if (i.hasRestingHr) score += 0.15;
  if (i.elapsedS >= 60) score += 0.1;
  if (i.elapsedS >= 300) score += 0.1;
  // 采样密度：>=0.5 Hz 才算正常
  if (i.elapsedS > 0 && i.hrSamples / i.elapsedS >= 0.5) score += 0.05;
  return clamp(score, 0, 1);
}

function buildStatus(
  session: LiveEnergySession,
  netKcal: number,
  ratePerHour: number,
  zone: HrZone | null,
  hadGap: boolean,
): string {
  if (session.hrCount === 0) return '等待心率数据…';

  const mins = Math.floor(session.elapsedS / 60);
  const zoneLabel: Record<HrZone, string> = {
    warmup: '热身',
    fat_burn: '燃脂',
    aerobic: '有氧',
    anaerobic: '无氧',
    extreme: '极限',
  };

  const parts = [
    `已运动 ${mins} 分钟`,
    `净消耗 ${Math.round(netKcal)} kcal`,
    ratePerHour > 0 ? `当前速率 ${Math.round(ratePerHour)} kcal/小时` : '',
    zone ? `处于${zoneLabel[zone]}区间` : '',
    hadGap ? '（中途信号中断过，已跳过断档时间）' : '',
  ].filter(Boolean);

  return parts.join('，') + '。';
}

function validPositive(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}
