/**
 * 记录运动（`/workouts/new` · 模板 D）
 *
 * Server Component：只负责取「动作库」候选（给力量训练的 datalist 用），
 * 交互全部在 <WorkoutWizard>（客户端）里，页面本身不加 'use client'。
 */

import { WorkoutWizard, type ExerciseOption } from '@/features/workouts/workout-wizard';

export const dynamic = 'force-dynamic';

async function loadExercises(): Promise<ExerciseOption[]> {
  const { prisma } = await import('@ash/db');
  const rows = await prisma.exercise.findMany({
    select: { id: true, name: true, category: true },
    orderBy: { name: 'asc' },
    take: 300,
  });
  return rows.map((row) => ({ id: Number(row.id), name: row.name, category: row.category }));
}

export default async function NewWorkoutPage() {
  const exercises = await loadExercises();

  return <WorkoutWizard exercises={exercises} />;
}