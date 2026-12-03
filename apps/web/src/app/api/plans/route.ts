/**
 * /api/plans —— 训练计划（规格 §8.7、§3.1 A3）
 *
 * GET  列出当前用户的计划（含 days → slots → 动作名）
 * POST 新建计划（days 全量替换式写入）
 *
 * 说明：计划里的「自动递进」不在这里算——那是读时行为，
 * 由 `/api/plans/[id]` 结合上次表现调用 `suggestProgression` 现算，
 * 这样换了训练数据后建议立刻更新，不需要回写计划。
 */

import { z } from 'zod';
import { guarded, ok, okList, fail, readJson, validate, requireUser } from '@/lib/api';
import { progressionSchema } from '@/lib/plans/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const slotSchema = z.object({
  exerciseId: z.number().int().positive(),
  order: z.number().int().min(1),
  targetSets: z.number().int().min(1).max(20),
  progression: progressionSchema.optional(),
});

const daySchema = z.object({
  weekday: z.number().int().min(1).max(7).describe('1=周一 … 7=周日'),
  name: z.string().min(1).max(20),
  slots: z.array(slotSchema).max(30).default([]),
});

const createSchema = z.object({
  name: z.string().min(1).max(60),
  cycleType: z.enum(['hypertrophy', 'cut', 'deload', 'strength', 'endurance']).optional(),
  days: z.array(daySchema).min(1).max(7),
});

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');

    const plans = await prisma.trainingPlan.findMany({
      where: { userId: BigInt(auth.userId) },
      include: { days: { include: { slots: true }, orderBy: { weekday: 'asc' } } },
      orderBy: { id: 'desc' },
    });

    const exerciseIds = new Set<number>();
    for (const plan of plans) {
      for (const day of plan.days) {
        for (const slot of day.slots) exerciseIds.add(Number(slot.exerciseId));
      }
    }

    const exercises = exerciseIds.size
      ? await prisma.exercise.findMany({
          where: { id: { in: [...exerciseIds].map((id) => BigInt(id)) } },
          select: { id: true, name: true },
        })
      : [];
    const nameById = new Map(exercises.map((e) => [Number(e.id), e.name]));

    const items = plans.map((plan) => ({
      id: Number(plan.id),
      name: plan.name,
      cycleType: plan.cycleType,
      isActive: plan.isActive,
      days: plan.days.map((day) => ({
        weekday: day.weekday,
        name: day.name,
        slots: [...day.slots]
          .sort((a, b) => a.order - b.order)
          .map((slot) => ({
            id: Number(slot.id),
            exerciseId: Number(slot.exerciseId),
            exerciseName: nameById.get(Number(slot.exerciseId)) ?? `动作 #${slot.exerciseId}`,
            order: slot.order,
            targetSets: slot.targetSets,
            progression: slot.progression,
          })),
      })),
    }));

    return okList(items, { total: items.length, page: 1, pageSize: items.length });
  });
}

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = validate(createSchema, body.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const { prisma } = await import('@ash/db');

    // 同一天不能重复排（schema 有唯一约束，这里提前给一句人话错误）
    const weekdays = input.days.map((day) => day.weekday);
    if (new Set(weekdays).size !== weekdays.length) {
      return fail('invalid_args', '同一天只能排一个计划日', 400);
    }

    // 校验动作都存在，避免计划里引用幽灵动作
    const exerciseIds = [...new Set(input.days.flatMap((day) => day.slots.map((slot) => slot.exerciseId)))];
    if (exerciseIds.length > 0) {
      const found = await prisma.exercise.count({
        where: { id: { in: exerciseIds.map((id) => BigInt(id)) } },
      });
      if (found !== exerciseIds.length) {
        return fail('invalid_args', '计划里引用了不存在的动作，请从动作库重新选择', 400);
      }
    }

    const plan = await prisma.trainingPlan.create({
      data: {
        userId: BigInt(auth.userId),
        name: input.name,
        cycleType: input.cycleType ?? null,
        isActive: true,
        days: {
          create: input.days.map((day) => ({
            weekday: day.weekday,
            name: day.name,
            slots: {
              create: day.slots.map((slot) => ({
                exerciseId: BigInt(slot.exerciseId),
                order: slot.order,
                targetSets: slot.targetSets,
                progression: (slot.progression ?? {}) as never,
              })),
            },
          })),
        },
      },
    });

    return ok(
      {
        id: Number(plan.id),
        name: plan.name,
        message: '计划已保存。训练日到点会出现在「今日」，练完自动比对完成情况。',
      },
      201,
    );
  });
}
