/**
 * 训练容量（规格 A2：`volume = Σ(重量 × 次数)`）
 *
 * 只统计**非热身组**（热身组不计入容量，否则数据会被稀释）。
 */

import type { WorkoutEntryForStats, WorkoutForStats, WorkoutSetInput } from '../domain/types.ts';
import { VOLUME_TON_THRESHOLD_KG } from '../domain/constants.ts';
import { round } from '../units/units.ts';
import { toIsoDate, weekStart } from '../format/dates.ts';

/** 单组容量 */
export function setVolume(set: WorkoutSetInput): number {
  if (set.isWarmup) return 0;
  const w = set.weightKg ?? 0;
  const r = set.reps ?? 0;
  if (w <= 0 || r <= 0) return 0;
  return w * r;
}

/** 动作容量 */
export function entryVolume(entry: WorkoutEntryForStats): number {
  return entry.sets.reduce((sum, s) => sum + setVolume(s), 0);
}

/** 单次训练容量（Σ 全部动作） */
export function sessionVolume(session: WorkoutForStats): number {
  if (!session.entries || session.entries.length === 0) return 0;
  return session.entries.reduce((sum, e) => sum + entryVolume(e), 0);
}

/** 总次数（非热身组） */
export function sessionTotalReps(session: WorkoutForStats): number {
  if (!session.entries) return 0;
  return session.entries.reduce(
    (sum, e) => sum + e.sets.reduce((s2, s) => s2 + (s.isWarmup ? 0 : (s.reps ?? 0)), 0),
    0,
  );
}

/** 总组数（非热身组） */
export function sessionWorkingSets(session: WorkoutForStats): number {
  if (!session.entries) return 0;
  return session.entries.reduce((sum, e) => sum + e.sets.filter((s) => !s.isWarmup).length, 0);
}

/** 按动作汇总容量，用于「本周各动作容量」柱状图 */
export interface ExerciseVolumeRow {
  exerciseId: number | null;
  exerciseName: string;
  volumeKg: number;
  sets: number;
  reps: number;
  /** 该动作的最大重量 */
  topWeightKg: number;
}

export function volumeByExercise(sessions: WorkoutForStats[]): ExerciseVolumeRow[] {
  const map = new Map<string, ExerciseVolumeRow>();

  for (const session of sessions) {
    for (const entry of session.entries ?? []) {
      const key = entry.exerciseId == null ? `name:${entry.exerciseName ?? '未命名'}` : `id:${entry.exerciseId}`;
      const existing = map.get(key) ?? {
        exerciseId: entry.exerciseId ?? null,
        exerciseName: entry.exerciseName ?? '未命名动作',
        volumeKg: 0,
        sets: 0,
        reps: 0,
        topWeightKg: 0,
      };

      for (const set of entry.sets) {
        if (set.isWarmup) continue;
        existing.volumeKg += (set.weightKg ?? 0) * (set.reps ?? 0);
        existing.sets += 1;
        existing.reps += set.reps ?? 0;
        existing.topWeightKg = Math.max(existing.topWeightKg, set.weightKg ?? 0);
      }

      map.set(key, existing);
    }
  }

  return [...map.values()]
    .map((row) => ({ ...row, volumeKg: round(row.volumeKg, 0) }))
    .sort((a, b) => b.volumeKg - a.volumeKg);
}

/**
 * 容量文本。
 * 默认在 ≥1000kg 时自动换算为吨（大重量训练容量用 kg 读起来太长）；
 * 传 `forceUnit` 可强制指定单位。
 */
export function formatVolume(kg: number, forceUnit?: 'kg' | 't'): string {
  if (!Number.isFinite(kg) || kg <= 0) return forceUnit === 't' ? '0 t' : '0 kg';
  const useTon = forceUnit === 't' || (forceUnit === undefined && kg >= VOLUME_TON_THRESHOLD_KG);
  return useTon ? `${round(kg / 1000, 2)} t` : `${Math.round(kg)} kg`;
}

/** 按周聚合容量（力量曲线 / 周报用） */
export interface WeeklyVolumeRow {
  /** ISO 周起始日 YYYY-MM-DD（周一） */
  weekStart: string;
  volumeKg: number;
  sessions: number;
}

/** 取某日期所在周的周一（本地时区，ISO 周） */
export function weekStartOf(date: Date | string): string {
  return toIsoDate(weekStart(date));
}

/** 按周聚合训练容量 */
export function weeklyVolume(sessions: WorkoutForStats[]): WeeklyVolumeRow[] {
  const map = new Map<string, WeeklyVolumeRow>();

  for (const session of sessions) {
    const key = weekStartOf(session.startAt);
    const row = map.get(key) ?? { weekStart: key, volumeKg: 0, sessions: 0 };
    row.volumeKg += sessionVolume(session);
    row.sessions += 1;
    map.set(key, row);
  }

  return [...map.values()]
    .map((r) => ({ ...r, volumeKg: round(r.volumeKg, 0) }))
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}
