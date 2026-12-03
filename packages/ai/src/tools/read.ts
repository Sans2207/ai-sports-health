/**
 * 【读】工具 × 10（规格 §8.2）
 *
 * 全部直接执行、不落库；涉及"对方数据"的一律先过可见性过滤。
 */

import { z } from 'zod';
import {
  calcMacroTargets,
  calcTdee,
  calcAge,
  getSportLabel,
  HR_ZONE_LABELS,
  formatDuration,
  formatPace,
  type HrZone,
} from '@ash/core';
import { defineTool, type ToolResult } from './types.ts';
import { denied, ok } from './visibility.ts';

/** 日期入参的统一 schema（规格 §8.2 示例：YYYY-MM-DD，默认今天） */
const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD')
  .describe('日期，格式 YYYY-MM-DD');

/* ------------------------------------------------------------------ */

export const getProfile = defineTool({
  name: 'get_profile',
  kind: 'read',
  description:
    '获取当前用户的个人档案与目标（身高、体重、年龄、活动水平、减脂/增肌目标）。涉及任何热量、营养建议前先调用它。',
  schema: z.object({
    target: z
      .enum(['self', 'partner'])
      .default('self')
      .describe('读取谁的档案；partner 表示伴侣（需对方已开放可见性）'),
  }),
  async execute({ target }, ctx): Promise<ToolResult> {
    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组，无法读取对方的档案');

    if (target === 'partner') {
      const scope = ctx.partnerVisibility.body;
      if (scope === undefined || scope === 'private') {
        return denied('对方已将身体数据设为仅自己可见，AI 无权读取其档案');
      }
    }

    const profile = await ctx.repo.getProfile(userId);
    if (!profile) return ok(null, '该用户还没有填写个人档案，建议先引导去「身体 → 个人档案」完善');

    if (target === 'self') {
      // 顺手把 TDEE / 宏量目标算好，避免模型自己算错
      const energy =
        profile.weightKg != null
          ? calcTdee({
              profile: {
                weightKg: profile.weightKg,
                heightCm: profile.heightCm,
                ageYears: profile.ageYears,
                gender: profile.gender === 'female' ? 'female' : 'male',
                bodyFatPct: profile.bodyFatPct,
              },
              activityLevel: profile.activityLevel as never,
            })
          : null;
      const macros =
        profile.weightKg != null && energy
          ? calcMacroTargets({
              weightKg: profile.weightKg,
              targetKcal: energy.tdee,
              goalType: profile.goalType as never,
            })
          : null;
      return ok({ ...profile, tdee: energy?.tdee ?? null, macroReference: macros }, '已获取个人档案');
    }

    return ok(profile, '已获取对方档案（仅包含对方开放可见的字段）');
  },
});

/* ------------------------------------------------------------------ */

export const getDailySummary = defineTool({
  name: 'get_daily_summary',
  kind: 'read',
  description: '查询某一天的步数、主动消耗、总消耗、睡眠时长、静息心率、血氧、压力等生理指标。',
  schema: z.object({
    date: dateSchema.describe('要查询的日期，默认今天'),
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ date, target }, ctx): Promise<ToolResult> {
    if (target === 'partner') {
      const scope = ctx.partnerVisibility.body;
      if (scope === undefined || scope === 'private') {
        return denied('对方已将身体数据设为仅自己可见，AI 无权读取其当日指标');
      }
    }
    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组');

    const summary = await ctx.repo.getDailySummary(userId, date);
    if (!summary) {
      return ok(null, `${date} 没有找到生理指标数据。若刚接入小米手环，请确认是否已完成 MiFitness 数据导入。`);
    }
    return ok(
      {
        ...summary,
        sleepLabel: summary.sleepMin ? formatDuration(summary.sleepMin * 60, 'long') : null,
      },
      `已获取 ${date} 的当日汇总`,
    );
  },
});

/* ------------------------------------------------------------------ */

export const queryWorkouts = defineTool({
  name: 'query_workouts',
  kind: 'read',
  description:
    '按时间范围（可选运动类型）查询运动记录，返回每次运动的时长、距离、配速、心率、消耗与训练容量。用户问"这周练了几次""最近跑了多少公里"时调用。',
  schema: z.object({
    from: dateSchema.describe('起始日期（含）'),
    to: dateSchema.describe('结束日期（含）'),
    sport: z.string().optional().describe('运动类型 code，例如 outdoor_running、strength_training；不传表示全部'),
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ from, to, sport, target }, ctx): Promise<ToolResult> {
    if (target === 'partner') {
      const scope = ctx.partnerVisibility.workout;
      if (scope === undefined || scope === 'private') {
        return denied('对方已将运动记录设为仅自己可见，AI 无权读取');
      }
    }
    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组');

    const sessions = await ctx.repo.listWorkouts(userId, from, to, sport);

    const totalDurationS = sessions.reduce((s, w) => s + (w.durationS ?? 0), 0);
    const totalDistanceKm = sessions.reduce((s, w) => s + (w.distanceKm ?? 0), 0);
    const totalVolumeKg = sessions.reduce((s, w) => s + w.volumeKg, 0);
    const totalCalories = sessions.reduce((s, w) => s + (w.calories ?? 0), 0);

    return ok(
      {
        count: sessions.length,
        totals: {
          durationS: totalDurationS,
          durationLabel: formatDuration(totalDurationS, 'long'),
          distanceKm: Math.round(totalDistanceKm * 100) / 100,
          volumeKg: Math.round(totalVolumeKg),
          calories: Math.round(totalCalories),
        },
        sessions: sessions.map((w) => ({
          ...w,
          sportLabel: getSportLabel(w.sportType),
        })),
      },
      `${from} 至 ${to} 共 ${sessions.length} 次训练`,
    );
  },
});

/* ------------------------------------------------------------------ */

export const getNutritionSummary = defineTool({
  name: 'get_nutrition_summary',
  kind: 'read',
  description:
    '查询某天已摄入的热量与三大营养素，以及当日目标与剩余额度。用户问"我今天热量够了吗""蛋白质够了吗"时调用。',
  schema: z.object({
    date: dateSchema.describe('要查询的日期，默认今天'),
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ date, target }, ctx): Promise<ToolResult> {
    if (target === 'partner') {
      const scope = ctx.partnerVisibility.nutrition;
      if (scope === undefined || scope === 'private') {
        return denied('对方已将饮食记录设为仅自己可见，AI 无权读取');
      }
    }
    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组');

    const summary = await ctx.repo.getNutritionSummary(userId, date);
    return ok(summary, `已获取 ${date} 的营养摄入汇总`);
  },
});

/* ------------------------------------------------------------------ */

export const searchRecipes = defineTool({
  name: 'search_recipes',
  kind: 'read',
  description:
    '按关键词或标签检索菜谱库（RAG + 结构化混合检索）。用户说"有什么鸡胸肉的菜""想吃清淡的"时先调用它。',
  schema: z.object({
    query: z.string().min(1).describe('关键词，可以是菜名、食材名或描述'),
    tags: z.array(z.string()).optional().describe('口味/适用标签，如 清淡、高蛋白、辣'),
    limit: z.number().int().min(1).max(20).default(5).describe('返回条数上限'),
  }),
  async execute({ query, tags, limit }, ctx): Promise<ToolResult> {
    const recipes = await ctx.repo.searchRecipes(query, tags, limit);
    return ok(
      { count: recipes.length, recipes },
      recipes.length > 0 ? `找到 ${recipes.length} 道相关菜谱` : '菜谱库中没有匹配结果，可以考虑用 generate_recipe 新建',
    );
  },
});

/* ------------------------------------------------------------------ */

export const searchFoods = defineTool({
  name: 'search_foods',
  kind: 'read',
  description:
    '检索食材库（支持别名与模糊匹配），返回每 100g 营养值。记录饮食前必须先调用它把口语化的食材名匹配到库内食材。',
  schema: z.object({
    query: z.string().min(1).describe('食材名，如"鸡蛋""西红柿"'),
    limit: z.number().int().min(1).max(20).default(5),
  }),
  async execute({ query, limit }, ctx): Promise<ToolResult> {
    const foods = await ctx.repo.searchFoods(query, limit);
    return ok(
      { count: foods.length, foods },
      foods.length > 0
        ? `匹配到 ${foods.length} 个食材`
        : '食材库中没有匹配结果，需先 add_food_to_library 补录，或标记为「AI 估算，待确认」',
    );
  },
});

/* ------------------------------------------------------------------ */

export const getPantry = defineTool({
  name: 'get_pantry',
  kind: 'read',
  description: '查询冰箱/储物库存，可选只看临期食材。用户问"冰箱里还有什么""有什么快过期了"时调用。',
  schema: z.object({
    expiringSoon: z.boolean().default(false).describe('是否只返回临期（默认 7 天内过期）'),
    withinDays: z.number().int().min(1).max(30).default(7).describe('临期判定的天数窗口'),
  }),
  async execute({ expiringSoon, withinDays }, ctx): Promise<ToolResult> {
    if (ctx.householdId == null) return denied('当前账号还没有家庭组，库存是家庭共享数据');
    const items = await ctx.repo.listPantry(ctx.userId, ctx.householdId, expiringSoon ? withinDays : undefined);
    return ok(
      { count: items.length, items },
      items.length > 0 ? `库存共 ${items.length} 项` : '库存是空的，可以引导用户先录入常吃的食材',
    );
  },
});

/* ------------------------------------------------------------------ */

export const getCycleInfo = defineTool({
  name: 'get_cycle_info',
  kind: 'read',
  description:
    '查询经期状态与预测（下次经期、排卵日、易孕期、当前阶段）。⚠️ 该模块默认私有，必须先确认用户已授权可见；拒绝时不要编造数据。',
  schema: z.object({
    target: z.enum(['self', 'partner']).default('self').describe('查询谁的经期信息'),
  }),
  async execute({ target }, ctx): Promise<ToolResult> {
    if (target === 'partner') {
      // 规格 §8.2：读工具按 visibility 过滤，伴侣私有数据对另一人不可见
      const scope = ctx.partnerVisibility.cycle;
      if (scope === undefined || scope === 'private') {
        return denied(
          '经期记录属于对方的私密数据，对方未开放可见，AI 不能读取也不能推测。请直接询问对方本人。',
        );
      }
    }

    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组');

    const cycle = await ctx.repo.getCycle(userId);
    if (!cycle) return ok(null, '还没有经期记录，无法给出预测');

    return ok(
      {
        ...cycle,
        disclaimer: '以上为基于历史周期的估算，不构成医疗建议。',
      },
      '已获取经期状态与预测（非医疗建议）',
    );
  },
});

/* ------------------------------------------------------------------ */

export const analyzeTrend = defineTool({
  name: 'analyze_trend',
  kind: 'read',
  description:
    '分析某项指标随时间的变化趋势（体重、热量缺口、训练容量、步数等）。用户问"我最近体重怎么变的""最近练得怎么样"时调用。',
  schema: z.object({
    metric: z
      .enum(['weight', 'calorie_deficit', 'workout_volume', 'steps', 'sleep', 'train_load'])
      .describe('要分析的指标'),
    days: z.number().int().min(7).max(365).default(30).describe('回看天数'),
  }),
  async execute({ metric, days }, ctx): Promise<ToolResult> {
    const points = await ctx.repo.getTrend(ctx.userId, metric, days);
    if (points.length < 2) {
      return ok({ metric, points, enough: false }, `${days} 天内 ${metric} 的有效数据不足，暂时无法给出趋势结论`);
    }

    const first = points[0]!;
    const last = points[points.length - 1]!;
    const delta = last.value - first.value;

    return ok(
      {
        metric,
        days,
        points,
        first,
        last,
        delta: Math.round(delta * 100) / 100,
        enough: true,
      },
      `${days} 天内 ${metric} 从 ${first.value} 变为 ${last.value}（变化 ${delta > 0 ? '+' : ''}${Math.round(delta * 100) / 100}）`,
    );
  },
});

/* ------------------------------------------------------------------ */

export const getRecords = defineTool({
  name: 'get_records',
  kind: 'read',
  description: '查询个人纪录（各动作最大重量与 1RM 估算、最快配速、最长距离、最大训练容量）。用户问"我的最好成绩"时调用。',
  schema: z.object({
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ target }, ctx): Promise<ToolResult> {
    if (target === 'partner') {
      const scope = ctx.partnerVisibility.workout;
      if (scope === undefined || scope === 'private') {
        return denied('对方已将运动记录设为仅自己可见，AI 无权读取其个人纪录');
      }
    }
    const userId = target === 'partner' ? ctx.partnerId : ctx.userId;
    if (userId == null) return denied('当前账号还没有家庭组');

    const records = await ctx.repo.getRecords(userId);
    return ok({ count: records.length, records }, records.length > 0 ? '已获取个人纪录' : '还没有可统计的纪录');
  },
});

/* ------------------------------------------------------------------ */

/** 供心率区间展示用的小工具（被多个工具复用） */
export function hrZoneBreakdownText(zones: Record<string, number> | null): string | null {
  if (!zones) return null;
  return Object.entries(zones)
    .filter(([, seconds]) => seconds > 0)
    .map(([key, seconds]) => `${HR_ZONE_LABELS[key as HrZone] ?? key} ${formatDuration(seconds, 'short')}`)
    .join(' · ');
}

/** 供配速展示用（保持与前端一致的格式） */
export { formatPace };

/** 年龄计算复用（档案里没存年龄，只有出生日期） */
export { calcAge };

export const READ_TOOLS = [
  getProfile,
  getDailySummary,
  queryWorkouts,
  getNutritionSummary,
  searchRecipes,
  searchFoods,
  getPantry,
  getCycleInfo,
  analyzeTrend,
  getRecords,
] as const;
