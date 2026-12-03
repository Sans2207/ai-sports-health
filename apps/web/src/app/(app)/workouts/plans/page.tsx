/**
 * 训练计划与递进（规格 §11.9 `/workouts/plans`、§3.1 A3）
 *
 * Server Component：取当前计划、动作库、各动作上次表现、最近两周日历投影，
 * 交给 <PlanBoard>（客户端）做排期与递进建议展示。
 */

import { summarizeLastPerformance } from '@ash/core/training/index';
import type { ProgressionConfig } from '@ash/core/domain/index';
import {
  PlanBoard,
  type LastPerformanceView,
  type PlanDayView,
  type ProjectionDayView,
} from '@/features/workouts/plan-board';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

const DEFAULT_NAMES: Record<number, string> = { 1: '推', 2: '拉', 3: '腿', 4: '休息', 5: '推', 6: '拉', 7: '休息' };

export default async function PlansPage() {
  const userId = await resolveUserId();
  const { prisma } = await import('@ash/db');

  const exercises = await prisma.exercise.findMany({
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
    take: 300,
  });

  const plan = userId
    ? await prisma.trainingPlan.findFirst({
        where: { userId: BigInt(userId), isActive: true },
        include: { days: { include: { slots: true } } },
        orderBy: { id: 'desc' },
      })
    : null;

  // 近 120 天力量训练（倒序）→ 每个动作取最近一次表现
  const sessions = userId
    ? await prisma.workoutSession.findMany({
        where: {
          userId: BigInt(userId),
          deletedAt: null,
          sportType: 'strength_training',
          startAt: { gte: new Date(Date.now() - 120 * 86400000) },
        },
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'desc' },
        take: 80,
      })
    : [];

  const lastPerformance: Record<number, LastPerformanceView> = {};
  for (const session of sessions) {
    for (const entry of session.entries) {
      if (!entry.exerciseId) continue;
      const exerciseId = Number(entry.exerciseId);
      if (lastPerformance[exerciseId]) continue;
      const summary = summarizeLastPerformance(
        entry.sets.map((set) => ({
          weightKg: set.weightKg,
          reps: set.reps,
          rir: set.rir,
          isWarmup: set.isWarmup,
        })),
      );
      if (summary) {
        lastPerformance[exerciseId] = {
          ...summary,
          rir: summary.rir ?? null,
          completedSets: summary.completedSets ?? null,
        };
      }
    }
  }

  // 周计划视图（没有计划时给默认骨架）
  const days: PlanDayView[] = [1, 2, 3, 4, 5, 6, 7].map((weekday) => {
    const found = plan?.days.find((day) => day.weekday === weekday);
    const nameById = new Map(exercises.map((exercise) => [Number(exercise.id), exercise.name]));
    const slots = (found?.slots ?? [])
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((slot) => {
        const config = (slot.progression as Partial<ProgressionConfig>) ?? {};
        return {
          key: `db-${Number(slot.id)}`,
          exerciseId: Number(slot.exerciseId),
          exerciseName: nameById.get(Number(slot.exerciseId)) ?? '未知动作',
          targetSets: slot.targetSets,
          progression: {
            type: config.type ?? 'weight',
            step: config.step ?? 2.5,
            maxReps: config.maxReps ?? null,
            minReps: config.minReps ?? null,
          } satisfies ProgressionConfig,
        };
      });
    return { weekday, name: found?.name ?? DEFAULT_NAMES[weekday] ?? '训练', slots };
  });

  // 日历投影：今天前后各 7 天
  const workoutByDate = new Map<string, number>();
  for (const session of sessions) {
    const key = isoOf(session.startAt);
    if (!workoutByDate.has(key)) workoutByDate.set(key, Number(session.id));
  }

  const projection: ProjectionDayView[] = [];
  for (let offset = -7; offset <= 6; offset++) {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + offset);
    const weekday = jsWeekdayToIso(date.getDay());
    const dayPlan = days.find((day) => day.weekday === weekday);
    if (!dayPlan || dayPlan.slots.length === 0) continue;

    const iso = isoOf(date);
    const workoutId = workoutByDate.get(iso) ?? null;
    const status: ProjectionDayView['status'] =
      workoutId != null ? 'done' : offset < 0 ? 'skipped' : 'pending';

    projection.push({ date: iso, weekday, dayName: dayPlan.name, status, workoutId });
  }

  return (
    <PlanBoard
      initialDays={days}
      exercises={exercises.map((exercise) => ({ id: Number(exercise.id), name: exercise.name }))}
      lastPerformance={lastPerformance}
      projection={projection}
      hasPlan={plan != null}
      planId={plan ? Number(plan.id) : null}
    />
  );
}

/* ----------------------------- 工具 ----------------------------- */

/** JS getDay()（0=周日）→ ISO 周编号（1=周一 … 7=周日） */
function jsWeekdayToIso(jsDay: number): number {
  return jsDay === 0 ? 7 : jsDay;
}

function isoOf(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
