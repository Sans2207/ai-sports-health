/**
 * 【生成】工具 × 3（规格 §8.2）
 *
 * 纯生成，不落库、不需要确认：结果是草稿，用户看完可以"另存为菜谱 / 应用为计划"，
 * 那时才会走 create_recipe / update_plan 的预览确认流程。
 */

import { z } from 'zod';
import { defineTool, type ToolResult } from './types.ts';
import { ok } from './visibility.ts';

/* ------------------------------------------------------------------ */

export const generateRecipe = defineTool({
  name: 'generate_recipe',
  kind: 'generate',
  description:
    '按现有食材（或用户指定的食材）生成一道菜谱草稿。用户说"冰箱里还有鸡胸肉和西兰花，晚上吃什么"时调用，优先复用临期食材。',
  schema: z.object({
    ingredients: z.array(z.string()).min(1).describe('可用食材名列表'),
    constraints: z
      .object({
        maxMinutes: z.number().int().positive().optional().describe('总时长上限（分钟）'),
        taste: z.array(z.string()).optional().describe('口味偏好，如 清淡 / 辣'),
        avoid: z.array(z.string()).optional().describe('忌口或过敏食材，必须严格遵守'),
        targetKcalPerServing: z.number().positive().optional(),
      })
      .optional(),
    counts: z.number().int().min(1).max(5).default(1).describe('生成几道'),
  }),
  async execute(input, ctx): Promise<ToolResult> {
    // 工具本身只负责"组装上下文"：把忌口、口味、已有菜谱一并交给模型，
    // 由模型产出草稿文本（此处不落库）。真实实现见 apps/web 的 /api/ai/chat 编排。
    const memory = await ctx.repo.getProfile(ctx.userId);
    const avoid = new Set<string>([
      ...(input.constraints?.avoid ?? []),
      ...((memory?.aiMemory?.avoid as string[] | undefined) ?? []),
    ]);

    const filtered = input.ingredients.filter((i) => !avoid.has(i));

    return ok(
      {
        prompt: {
          availableIngredients: filtered,
          constraints: input.constraints ?? {},
          memory,
          counts: input.counts,
        },
        reminder: '生成结果仅为草稿，需用户确认后再通过 create_recipe 落库',
      },
      `已准备生成 ${input.counts} 道菜谱的上下文（可用食材 ${filtered.length} 种）`,
    );
  },
});

/* ------------------------------------------------------------------ */

export const generateWorkoutPlan = defineTool({
  name: 'generate_workout_plan',
  kind: 'generate',
  description:
    '生成训练计划草案（目标 + 每周天数 + 器械条件）。返回的是草稿结构，用户确认后再用 update_plan / create_recipe 类工具落库。',
  schema: z.object({
    goal: z.enum(['hypertrophy', 'cut', 'strength', 'endurance', 'general']),
    daysPerWeek: z.number().int().min(2).max(7),
    equipment: z.array(z.string()).describe('可用器械，如 barbell / dumbbell / machine / bodyweight'),
    sessionMinutes: z.number().int().min(20).max(150).default(60),
    experience: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
  }),
  async execute(input, ctx): Promise<ToolResult> {
    const profile = await ctx.repo.getProfile(ctx.userId);
    const records = await ctx.repo.getRecords(ctx.userId);

    return ok(
      {
        prompt: {
          ...input,
          baseline: {
            goalType: profile?.goalType ?? null,
            activityLevel: profile?.activityLevel ?? null,
            recentRecords: records.slice(0, 10),
          },
        },
        reminder: '生成的计划是草稿，需用户确认后写入 TrainingPlan',
      },
      `已准备生成「${input.goal}」计划（每周 ${input.daysPerWeek} 天，${input.equipment.join('/')}）`,
    );
  },
});

/* ------------------------------------------------------------------ */

export const generateReport = defineTool({
  name: 'generate_report',
  kind: 'generate',
  description: '生成健康周报/月报：运动量、营养达标率、体重变化、连续性。用户说"生成上周的健康周报"时调用。',
  schema: z.object({
    period: z.enum(['week', 'month']).default('week'),
    /** 明确结束日期，便于补生成历史周报；不填表示截至今天 */
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  }),
  async execute(input, ctx): Promise<ToolResult> {
    const days = input.period === 'week' ? 7 : 30;

    const workouts = await ctx.repo.listWorkouts(ctx.userId, shiftDays(ctx.today, -days), ctx.today);
    const trend = await ctx.repo.getTrend(ctx.userId, 'weight', days);
    const nutrition = await ctx.repo.getNutritionSummary(ctx.userId, ctx.today);

    const totalVolume = workouts.reduce((s, w) => s + w.volumeKg, 0);
    const totalDistance = workouts.reduce((s, w) => s + (w.distanceKm ?? 0), 0);
    const totalDuration = workouts.reduce((s, w) => s + (w.durationS ?? 0), 0);

    return ok(
      {
        period: input.period,
        range: { from: shiftDays(ctx.today, -days), to: ctx.today },
        stats: {
          sessions: workouts.length,
          totalVolumeKg: Math.round(totalVolume),
          totalDistanceKm: Math.round(totalDistance * 100) / 100,
          totalDurationS: totalDuration,
          weightPoints: trend,
          todayNutrition: nutrition,
        },
      },
      `已汇总 ${days} 天数据：${workouts.length} 次训练，供生成报告使用`,
    );
  },
});

/** 简易日期平移（避免在工具层引入 date-fns） */
function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const GENERATE_TOOLS = [generateRecipe, generateWorkoutPlan, generateReport] as const;
