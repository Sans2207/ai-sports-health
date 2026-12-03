/**
 * /api/workouts/stats —— 训练统计聚合（规格 §3.1 A4 / A5 / §8.7）
 *
 * GET ?metric&period&sport&exerciseId
 *   metric=strength_curve  某动作 1RM 随时间（需要 exerciseId）
 *   metric=volume          每周训练容量（柱状图数据）
 *   metric=weekday         按星期几分布的训练容量
 *   metric=acwr            近 N 天 ACWR 趋势（含当前值与人话建议）
 *   （缺省）               summary：区间总览
 *
 * 所有指标一律调用 packages/core（buildStrengthCurve / weeklyVolume / calcAcwr / sessionVolume）。
 */

import { buildLoadSeries, buildStrengthCurve, calcAcwr, sessionVolume, weeklyVolume } from '@ash/core/training/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const metric = url.searchParams.get('metric')?.trim() || 'summary';
    const sport = url.searchParams.get('sport')?.trim() || null;
    const exerciseIdRaw = url.searchParams.get('exerciseId');
    const exerciseId = exerciseIdRaw && Number.isInteger(Number(exerciseIdRaw)) ? Number(exerciseIdRaw) : null;
    const period = clampInt(url.searchParams.get('period'), 7, 730, 90);

    if (currentDataSource() === 'demo') {
      return ok({ metric, period, sport, series: [], summary: null });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const to = new Date();
    const from = new Date(to.getTime() - period * 86400000);

    const rows = await prisma.workoutSession.findMany({
      where: {
        userId: BigInt(auth.userId),
        deletedAt: null,
        startAt: { gte: from, lte: to },
        ...(sport ? { sportType: sport } : {}),
      },
      include: { entries: { include: { sets: true } } },
      orderBy: { startAt: 'asc' },
    });

    const sessions: WorkoutForStats[] = rows.map((row) => ({
      id: Number(row.id),
      sportType: row.sportType,
      startAt: row.startAt,
      durationS: row.durationS,
      distanceKm: row.distanceKm,
      trainLoad: row.trainLoad,
      calories: row.calories,
      entries: row.entries.map((entry) => ({
        exerciseId: entry.exerciseId ? Number(entry.exerciseId) : null,
        order: entry.order,
        sets: entry.sets.map((set) => ({
          setIndex: set.setIndex,
          weightKg: set.weightKg,
          reps: set.reps,
          rir: set.rir,
          restS: set.restS,
          isWarmup: set.isWarmup,
          setType: set.setType,
        })),
      })),
    }));

    if (metric === 'strength_curve') {
      if (exerciseId == null) return ok({ metric, period, sport, series: [], summary: null });
      const points = buildStrengthCurve(sessions, exerciseId);
      return ok({
        metric,
        period,
        sport,
        exerciseId,
        series: points.map((p) => ({ date: p.date, value: p.oneRm, weightKg: p.weightKg, reps: p.reps })),
        summary: points.length
          ? { first: points[0]!.oneRm, last: points[points.length - 1]!.oneRm, points: points.length }
          : null,
      });
    }

    if (metric === 'volume') {
      const weeks = weeklyVolume(sessions);
      return ok({
        metric,
        period,
        sport,
        series: weeks.map((w) => ({ date: w.weekStart, value: w.volumeKg, sessions: w.sessions })),
        summary: { totalKg: Math.round(weeks.reduce((s, w) => s + w.volumeKg, 0)), weeks: weeks.length },
      });
    }

    if (metric === 'weekday') {
      const buckets = WEEKDAY_LABELS.map((label) => ({ label, value: 0, sessions: 0 }));
      for (const session of sessions) {
        const weekday = new Date(session.startAt).getDay();
        const bucket = buckets[weekday];
        if (!bucket) continue;
        bucket.value += sessionVolume(session);
        bucket.sessions += 1;
      }
      return ok({
        metric,
        period,
        sport,
        series: buckets.map((b, index) => ({ date: WEEKDAY_LABELS[index]!, value: Math.round(b.value), sessions: b.sessions })),
        summary: { totalKg: Math.round(buckets.reduce((s, b) => s + b.value, 0)) },
      });
    }

    if (metric === 'acwr') {
      // 逐日回溯 ACWR（近 28 天窗口），给出趋势线；最后一天即"当前"
      const series: Array<{ date: string; value: number }> = [];
      for (let offset = Math.min(period, 60) - 1; offset >= 0; offset--) {
        const day = new Date(to.getTime() - offset * 86400000);
        const loadSeries = buildLoadSeries(sessions, day, 28);
        const result = calcAcwr(loadSeries, day);
        if (result.ratio != null) series.push({ date: isoOf(day), value: result.ratio });
      }
      const current = calcAcwr(buildLoadSeries(sessions, to, 28), to);
      return ok({
        metric,
        period,
        sport,
        series,
        summary: {
          ratio: current.ratio,
          zone: current.zone,
          acute: current.acute,
          chronic: current.chronic,
          advice: current.advice,
          enoughData: current.enoughData,
        },
      });
    }

    // 缺省：区间总览
    const totalVolume = sessions.reduce((sum, session) => sum + sessionVolume(session), 0);
    const totalDuration = sessions.reduce((sum, session) => sum + (session.durationS ?? 0), 0);
    const totalDistance = sessions.reduce((sum, session) => sum + (session.distanceKm ?? 0), 0);
    const acwr = calcAcwr(buildLoadSeries(sessions, to, 28), to);

    return ok({
      metric: 'summary',
      period,
      sport,
      series: [],
      summary: {
        sessions: sessions.length,
        volumeKg: Math.round(totalVolume),
        durationS: totalDuration,
        distanceKm: Math.round(totalDistance * 100) / 100,
        acwrRatio: acwr.ratio,
        acwrZone: acwr.zone,
      },
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

function clampInt(raw: string | null, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

function isoOf(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
