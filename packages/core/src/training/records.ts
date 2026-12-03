/**
 * 个人纪录 PR（规格 A4）
 *
 * 自动追踪：最大重量（各动作）、1RM 估算、最快配速、最长距离、最大训练容量。
 * 破纪录时由前端负责庆祝动效 + 推送（增强层，规格 A4 / 4.12 magicui confetti）。
 */

import type { WorkoutForStats } from '../domain/types.ts';
import { findSportType } from '../domain/sports.ts';
import { getPace, round } from '../units/units.ts';
import { bestOneRmFromSets } from './onerm.ts';
import { sessionVolume } from './volume.ts';
import { sessionLoad } from './acwr.ts';

export type PersonalRecordType =
  | '1rm'
  | 'max_weight'
  | 'best_pace'
  | 'longest_distance'
  | 'max_volume'
  | 'max_train_load';

export const PERSONAL_RECORD_LABELS: Record<PersonalRecordType, string> = {
  '1rm': '预估 1RM',
  max_weight: '最大重量',
  best_pace: '最快配速',
  longest_distance: '最长距离',
  max_volume: '最大容量',
  max_train_load: '最高训练负荷',
};

export interface PersonalRecordEntry {
  type: PersonalRecordType;
  /** 力量类纪录按动作区分；有氧类为 null */
  exerciseId?: number | null;
  exerciseName?: string | null;
  /** 数值（单位见 unit 字段） */
  value: number;
  /** 展示单位 */
  unit: 'kg' | 'sec/km' | 'km' | 'load';
  /** 达成时间（ISO 字符串） */
  achievedAt: string;
  sessionId?: number | null;
  sportType?: string;
  /** 使用哪条公式算出的 1RM（仅 type=1rm） */
  formula?: string;
}

/** 纪录的唯一键：类型 + 动作 */
export function recordKey(entry: Pick<PersonalRecordEntry, 'type' | 'exerciseId'>): string {
  return `${entry.type}:${entry.exerciseId ?? 'global'}`;
}

/** 有氧记录的最小距离门槛（低于 1km 的配速没有参考意义，避免噪声纪录） */
const MIN_DISTANCE_FOR_PACE_KM = 1;

export interface ComputeRecordsOptions {
  /** 是否计入配速类纪录（默认 true） */
  includePace?: boolean;
  /** 配速口径：每 km 或每 mi，默认 km */
  paceUnit?: 'km' | 'mi';
}

/**
 * 计算全部个人纪录（每个维度只保留最好的一条）。
 * 传入的 sessions 顺序无关。
 */
export function computePersonalRecords(
  sessions: WorkoutForStats[],
  options: ComputeRecordsOptions = {},
): PersonalRecordEntry[] {
  const paceUnit = options.paceUnit ?? 'km';
  const includePace = options.includePace ?? true;

  /** key → 当前最好纪录 */
  const best = new Map<string, PersonalRecordEntry>();

  const consider = (entry: PersonalRecordEntry, direction: 'higher' | 'lower' = 'higher') => {
    const key = recordKey(entry);
    const current = best.get(key);
    if (!current) {
      best.set(key, entry);
      return true;
    }
    const better = direction === 'higher' ? entry.value > current.value : entry.value < current.value;
    if (better) {
      best.set(key, entry);
      return true;
    }
    return false;
  };

  for (const session of sessions) {
    const achievedAt = new Date(session.startAt).toISOString();
    const sessionId = session.id ?? null;

    // ---------- 力量类：逐动作 ----------
    for (const entry of session.entries ?? []) {
      const working = entry.sets.filter((s) => !s.isWarmup);
      if (working.length === 0) continue;

      const topWeight = Math.max(...working.map((s) => s.weightKg ?? 0));
      if (topWeight > 0) {
        consider({
          type: 'max_weight',
          exerciseId: entry.exerciseId ?? null,
          exerciseName: entry.exerciseName ?? null,
          value: round(topWeight, 1),
          unit: 'kg',
          achievedAt,
          sessionId,
          sportType: session.sportType,
        });
      }

      const oneRm = bestOneRmFromSets(working, 'average');
      if (oneRm) {
        consider({
          type: '1rm',
          exerciseId: entry.exerciseId ?? null,
          exerciseName: entry.exerciseName ?? null,
          value: oneRm.oneRm,
          unit: 'kg',
          achievedAt,
          sessionId,
          sportType: session.sportType,
          formula: 'average(Brzycki/Epley)',
        });
      }
    }

    // ---------- 单次训练：容量 / 负荷 ----------
    const volume = sessionVolume(session);
    if (volume > 0) {
      consider({
        type: 'max_volume',
        exerciseId: null,
        exerciseName: null,
        value: round(volume, 0),
        unit: 'kg',
        achievedAt,
        sessionId,
        sportType: session.sportType,
      });
    }

    const load = sessionLoad(session);
    if (load > 0) {
      consider({
        type: 'max_train_load',
        exerciseId: null,
        exerciseName: null,
        value: round(load, 1),
        unit: 'load',
        achievedAt,
        sessionId,
        sportType: session.sportType,
      });
    }

    // ---------- 有氧类：距离 / 配速 ----------
    const sport = findSportType(session.sportType);
    const distanceKm = session.distanceKm ?? 0;

    if (distanceKm > 0 && (sport?.tracksDistance ?? true)) {
      consider({
        type: 'longest_distance',
        exerciseId: null,
        exerciseName: null,
        value: round(distanceKm, 2),
        unit: 'km',
        achievedAt,
        sessionId,
        sportType: session.sportType,
      });

      if (includePace && distanceKm >= MIN_DISTANCE_FOR_PACE_KM && session.durationS) {
        const pace = getPace(distanceKm, session.durationS, paceUnit);
        if (pace != null) {
          consider(
            {
              type: 'best_pace',
              exerciseId: null,
              exerciseName: null,
              value: round(pace, 0),
              unit: 'sec/km',
              achievedAt,
              sessionId,
              sportType: session.sportType,
            },
            'lower', // 配速越小越好
          );
        }
      }
    }
  }

  return [...best.values()].sort((a, b) => a.type.localeCompare(b.type) || b.value - a.value);
}

/**
 * 对比新旧纪录，挑出被刷新的条目（用于「破纪录庆祝」与推送，规格 A4）。
 */
export function findNewRecords(
  previous: PersonalRecordEntry[],
  current: PersonalRecordEntry[],
): PersonalRecordEntry[] {
  const prevMap = new Map(previous.map((e) => [recordKey(e), e]));

  return current.filter((entry) => {
    const prev = prevMap.get(recordKey(entry));
    if (!prev) return false; // 首次建立纪录不算"破纪录"
    if (prev.sessionId === entry.sessionId) return false; // 同一次训练内的重复计算
    return entry.type === 'best_pace' ? entry.value < prev.value : entry.value > prev.value;
  });
}

/** 力量曲线的数据点：某动作 1RM 随时间变化（规格 A4 recharts 折线） */
export interface StrengthCurvePoint {
  /** YYYY-MM-DD */
  date: string;
  oneRm: number;
  weightKg: number;
  reps: number;
}

export function buildStrengthCurve(
  sessions: WorkoutForStats[],
  exerciseId: number,
): StrengthCurvePoint[] {
  const points: StrengthCurvePoint[] = [];

  for (const session of sessions) {
    for (const entry of session.entries ?? []) {
      if (entry.exerciseId !== exerciseId) continue;
      const best = bestOneRmFromSets(entry.sets, 'average');
      if (!best) continue;
      points.push({
        date: new Date(session.startAt).toISOString().slice(0, 10),
        oneRm: best.oneRm,
        weightKg: best.weightKg,
        reps: best.reps,
      });
    }
  }

  // 同一天多次训练取当天最高
  const byDate = new Map<string, StrengthCurvePoint>();
  for (const p of points) {
    const existing = byDate.get(p.date);
    if (!existing || p.oneRm > existing.oneRm) byDate.set(p.date, p);
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
