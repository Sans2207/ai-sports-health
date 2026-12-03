/**
 * /api/plans/[id] —— 单个训练计划（规格 §8.7）
 *
 * GET    详情；带 `?withSuggestion=1` 时，为每个槽位现算「本次建议」（规格 §A3 自动递进）
 * PUT    全量替换 days/slots（前端就是整块编辑后保存，语义比 PATCH 更清楚）
 * DELETE 停用（isActive=false）。计划是历史资产，不做物理删除。
 */

import { z } from 'zod';
import { summarizeLastPerformance, suggestProgression } from '@ash/core/training/index';
import type { ProgressionConfig } from '@ash/core/domain/index';
import { guarded, ok, fail, readJson, validate, requireUser } from '@/lib/api';
import { progressionSchema } from '@/lib/plans/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const slotSchema = z.object({
  exerciseId: z.number().int().positive(),
  order: z.number().int().min(1),
  targetSets: z.number().int().min(1).max(20),
  progression: progressionSchema.optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  cycleType: z.string().max(30).optional(),
  isActive: z.boolean().optional(),
  days: z
    .array(
      z.object({
        weekday: z.number().int().min(1).max(7),
        name: z.string().min(1).max(20),
        slots: z.array(slotSchema).max(30).default([]),
      }),
    )
    .max(7)
    .optional(),
});

async function planId(ctx: { params: Promise<{ id: string }> }): Promise<number | null> {
  const { id } = await ctx.params;
  const parsed = Number(id);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const id = await planId(ctx);
    if (id == null) return fail('invalid_args', '计划编号不正确', 400);

    const withSuggestion = new URL(request.url).searchParams.get('withSuggestion') !== '0';
    const { prisma } = await import('@ash/db');

    const plan = await prisma.trainingPlan.findFirst({
      where: { id: BigInt(id), userId: BigInt(auth.userId) },
      include: { days: { include: { slots: true }, orderBy: { weekday: 'asc' } } },
    });
    if (!plan) return fail('not_found', '找不到这个训练计划', 404);

    const exerciseIds = [
      ...new Set(plan.days.flatMap((day) => day.slots.map((slot) => Number(slot.exerciseId)))),
    ];
    const exercises = exerciseIds.length
      ? await prisma.exercise.findMany({
          where: { id: { in: exerciseIds.map((eid) => BigInt(eid)) } },
          select: { id: true, name: true },
        })
      : [];
    const nameById = new Map(exercises.map((e) => [Number(e.id), e.name]));

    // ---- 自动递进：取每个动作「最近一次」的表现，现算建议 ----
    const lastPerformance: Record<number, { weightKg: number; reps: number; rir: number | null; completedSets: number | null }> = {};
    if (withSuggestion && exerciseIds.length > 0) {
      const sessions = await prisma.workoutSession.findMany({
        where: {
          userId: BigInt(auth.userId),
          deletedAt: null,
          sportType: 'strength_training',
          startAt: { gte: new Date(Date.now() - 180 * 86400000) },
        },
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'desc' },
        take: 100,
      });

      for (const session of sessions) {
        for (const entry of session.entries) {
          if (!entry.exerciseId) continue;
          const exerciseId = Number(entry.exerciseId);
          if (lastPerformance[exerciseId]) continue;
          if (!exerciseIds.includes(exerciseId)) continue;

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
              weightKg: summary.weightKg,
              reps: summary.reps,
              rir: summary.rir ?? null,
              completedSets: summary.completedSets ?? null,
            };
          }
        }
      }
    }

    const days = plan.days.map((day) => ({
      weekday: day.weekday,
      name: day.name,
      slots: [...day.slots]
        .sort((a, b) => a.order - b.order)
        .map((slot) => {
          const exerciseId = Number(slot.exerciseId);
          const config = (slot.progression as Partial<ProgressionConfig>) ?? {};
          const last = lastPerformance[exerciseId];

          // 没有历史记录时不给建议（避免凭空造数字）
          const suggestion =
            last && config.type
              ? (() => {
                  const s = suggestProgression(
                    { weightKg: last.weightKg, reps: last.reps, rir: last.rir, completedSets: last.completedSets },
                    config as ProgressionConfig,
                    slot.targetSets,
                  );
                  return {
                    weightKg: s.weightKg,
                    reps: s.reps,
                    rir: s.rir,
                    change: s.change,
                    reason: s.reason,
                  };
                })()
              : null;

          return {
            id: Number(slot.id),
            exerciseId,
            exerciseName: nameById.get(exerciseId) ?? `动作 #${exerciseId}`,
            order: slot.order,
            targetSets: slot.targetSets,
            progression: slot.progression,
            lastPerformance: last ?? null,
            suggestion,
          };
        }),
    }));

    return ok({
      id: Number(plan.id),
      name: plan.name,
      cycleType: plan.cycleType,
      isActive: plan.isActive,
      days,
      // 提示：建议是「基于上次实际表现」现算的，不是计划里写死的
      suggestionNote: '重量/次数建议由上次实际完成情况推算，未完成的动作会保持原强度',
    });
  });
}

export async function PUT(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const id = await planId(ctx);
    if (id == null) return fail('invalid_args', '计划编号不正确', 400);

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = validate(updateSchema, body.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const { prisma } = await import('@ash/db');

    const existing = await prisma.trainingPlan.findFirst({
      where: { id: BigInt(id), userId: BigInt(auth.userId) },
      select: { id: true },
    });
    if (!existing) return fail('not_found', '找不到这个训练计划', 404);

    if (input.days) {
      const weekdays = input.days.map((day) => day.weekday);
      if (new Set(weekdays).size !== weekdays.length) {
        return fail('invalid_args', '同一天只能排一个计划日', 400);
      }
    }

    // 计划日整块替换：先删后建，避免逐条 diff 的复杂度（数据量极小）
    await prisma.$transaction(async (tx) => {
      await tx.trainingPlan.update({
        where: { id: BigInt(id) },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.cycleType !== undefined ? { cycleType: input.cycleType } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });

      if (input.days) {
        await tx.planDay.deleteMany({ where: { planId: BigInt(id) } });
        for (const day of input.days) {
          await tx.planDay.create({
            data: {
              planId: BigInt(id),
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
            },
          });
        }
      }
    });

    return ok({ id, message: '计划已更新' });
  });
}

export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const id = await planId(ctx);
    if (id == null) return fail('invalid_args', '计划编号不正确', 400);

    const { prisma } = await import('@ash/db');

    const result = await prisma.trainingPlan.updateMany({
      where: { id: BigInt(id), userId: BigInt(auth.userId) },
      data: { isActive: false },
    });
    if (result.count === 0) return fail('not_found', '找不到这个训练计划', 404);

    return ok({ id, message: '计划已停用（历史记录保留，可随时重新启用）' });
  });
}
