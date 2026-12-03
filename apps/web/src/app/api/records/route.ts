/**
 * /api/records —— 个人纪录 PR（规格 §8.7 / §4.x A4）
 *
 * GET：取力量训练记录 → 调用 @ash/core 的 computePersonalRecords → **按动作分组**返回。
 * 计算全部在 core 里完成，接口只负责取数与分组。
 */

import { computePersonalRecords } from '@ash/core/training/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return ok({ groups: [], total: 0 });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');

    const sessions = await prisma.workoutSession.findMany({
      where: { userId: BigInt(auth.userId), deletedAt: null, sportType: 'strength_training' },
      include: { entries: { include: { sets: true } } },
      orderBy: { startAt: 'desc' },
      take: 200,
    });

    // 收集动作名（ExerciseEntry 没有声明关联，单独查）
    const exerciseIds = [
      ...new Set(
        sessions
          .flatMap((session) => session.entries.map((entry) => entry.exerciseId))
          .filter((id): id is bigint => id != null),
      ),
    ];
    const exercises = exerciseIds.length
      ? await prisma.exercise.findMany({ where: { id: { in: exerciseIds } }, select: { id: true, name: true } })
      : [];
    const nameMap = new Map(exercises.map((e) => [Number(e.id), e.name]));

    const stats: WorkoutForStats[] = sessions.map((session) => ({
      id: Number(session.id),
      sportType: session.sportType,
      startAt: session.startAt,
      durationS: session.durationS,
      trainLoad: session.trainLoad,
      calories: session.calories,
      entries: session.entries.map((entry) => ({
        exerciseId: entry.exerciseId ? Number(entry.exerciseId) : null,
        exerciseName: entry.exerciseId ? (nameMap.get(Number(entry.exerciseId)) ?? null) : null,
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

    const records = computePersonalRecords(stats);

    // 按动作分组：有 exerciseId 的归到动作下，其余（容量/负荷/有氧）归到 overall
    interface Group {
      exerciseId: number | null;
      exerciseName: string | null;
      records: typeof records;
    }
    const groups = new Map<string, Group>();
    for (const record of records) {
      const key = record.exerciseId != null ? `ex:${record.exerciseId}` : 'overall';
      const group = groups.get(key) ?? {
        exerciseId: record.exerciseId ?? null,
        exerciseName: record.exerciseName ?? (record.exerciseId != null ? nameMap.get(record.exerciseId) : null) ?? null,
        records: [],
      };
      group.records.push(record);
      groups.set(key, group);
    }

    // 动作在前（按名字），总体纪录在后
    const sorted = [...groups.values()].sort((a, b) => {
      if (a.exerciseId == null) return 1;
      if (b.exerciseId == null) return -1;
      return (a.exerciseName ?? '').localeCompare(b.exerciseName ?? '');
    });

    return ok({ groups: sorted, total: records.length });
  });
}
