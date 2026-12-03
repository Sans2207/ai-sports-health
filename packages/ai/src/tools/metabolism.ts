/**
 * 自适应代谢引擎（AME）工具 × 4（读 3 + 生成 1）
 *
 * 这一组工具回答三个问题：
 *  ① 我的基础消耗到底是多少 —— `get_metabolic_profile`
 *  ② 明天/未来几天是多少   —— `predict_metabolism`
 *  ③ 这次运动消耗了多少   —— `explain_exercise_burn`
 * 外加一个 `recalibrate_metabolism` 用于补录数据后立刻重算。
 *
 * ## 护栏说明（规格 §8.2）
 *
 * 这 4 个工具**不需要预览确认卡片**，理由与「写工具」不同：
 * 它们只做**读**与**派生计算**。`recalibrate_metabolism` 名字里带
 * "重算"听起来像写操作，但它写入的是 `metabolic_snapshot` 这张
 * **派生缓存表**——不是用户录入的数据，且：
 *   - 幂等：同一天重复算永远只写一行；
 *   - 可重算：输入不变则结果不变，输入变了重算即可；
 *   - 不影响任何用户原始记录（不会覆盖体重/饮食/运动）。
 * 因此不走「预览 → confirm → audit_log」那条链。
 * 真正的用户数据写入（记运动、记饮食）仍然必须走确认卡片。
 */

import { z } from 'zod';
import {
  calcBmr,
  estimateExerciseEnergy,
  getSportLabel,
  predictMetabolicTrend,
  type ExerciseEnergyInput,
} from '@ash/core';
import { defineTool, type ToolContext, type ToolResult } from './types.ts';
import { denied, ok } from './visibility.ts';

/** 可选日期：不传则由调用方按服务端「今天」补齐 */
const optionalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD')
  .optional()
  .describe('日期，格式 YYYY-MM-DD；不传则默认今天');

/** 解析 target → userId，并做伴侣可见性检查 */
function resolveTargetUser(
  target: 'self' | 'partner',
  ctx: ToolContext,
): { userId: number | null; deniedReason?: string } {
  if (target === 'self') return { userId: ctx.userId };
  if (ctx.partnerId == null) {
    return { userId: null, deniedReason: '当前账号还没有绑定家庭组，无法访问对方数据' };
  }
  const scope = ctx.partnerVisibility.body;
  if (scope === undefined || scope === 'private') {
    return {
      userId: null,
      deniedReason: '对方已将身体数据设为仅自己可见，AI 无权读取其代谢标定结果',
    };
  }
  return { userId: ctx.partnerId };
}

/* ------------------------------------------------------------------ */
/* ① 代谢标定结果                                                      */
/* ------------------------------------------------------------------ */

export const getMetabolicProfile = defineTool({
  name: 'get_metabolic_profile',
  kind: 'read',
  description:
    '获取自适应代谢引擎的标定结论：实测每日总消耗、**个性化基础代谢（不是公式值）**、代谢适应系数、体重趋势、每日热量目标，以及明日的预测。' +
    '只要涉及「我该怎么吃 / 吃多少算减脂 / 为什么按公式吃却不掉秤 / 我的代谢到底多少」，**必须先调用本工具再给建议**，' +
    '不要用 Mifflin 公式的估算值直接回答。',
  schema: z.object({
    date: optionalDateSchema,
    target: z.enum(['self', 'partner']).default('self').describe('读取谁的代谢数据'),
  }),
  async execute({ date, target }, ctx): Promise<ToolResult> {
    const { userId, deniedReason } = resolveTargetUser(target, ctx);
    if (userId == null) return denied(deniedReason!);
    const day = date ?? ctx.today;

    const snapshot = await ctx.repo.getMetabolicSnapshot(userId, day);
    if (!snapshot) {
      return ok(
        null,
        `${day} 还没有代谢快照。第一次访问时会自动计算；此后每天计算一次。`,
      );
    }

    // 给模型一个"口径"字段，防止它把未标定的公式值当成实测值讲出去
    return ok(
      {
        ...snapshot,
        _口径说明: snapshot.calibrated
          ? '以下数字由实测数据标定得出，可信度见 confidence 字段'
          : '⚠️ 未完成自适应标定，adaptedBmrKcal 只是公式值，measuredExpenditureKcal 为 null。'
            + '请明确告知用户"数据还不够"，不要把公式值说成实测值。',
      },
      snapshot.calibrated
        ? `已获取 ${day} 的代谢标定结果（实测总消耗 ${snapshot.measuredExpenditureKcal} kcal/天，个性化基础代谢 ${snapshot.adaptedBmrKcal} kcal/天）`
        : `${day} 尚未完成自适应标定：${snapshot.calibrationReason ?? '数据不足'}`,
    );
  },
});

/* ------------------------------------------------------------------ */
/* ② 明日/未来预测                                                     */
/* ------------------------------------------------------------------ */

export const predictMetabolism = defineTool({
  name: 'predict_metabolism',
  kind: 'read',
  description:
    '预测未来若干天的基础代谢、每日总消耗与体重走向。用户问"明天我能吃多少""下周代谢会怎么变""照这个速度多久能到目标体重"时调用。' +
    '预测基于已验证的标定结果，最多 30 天——超过这个范围的水分与节日扰动无法建模，不给结论。',
  schema: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(7)
      .describe('预测天数，1 = 只预测明天；默认 7'),
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ days, target }, ctx): Promise<ToolResult> {
    const { userId, deniedReason } = resolveTargetUser(target, ctx);
    if (userId == null) return denied(deniedReason!);

    const snapshot = await ctx.repo.getMetabolicSnapshot(userId, ctx.today);
    if (!snapshot) {
      return ok(null, '还没有代谢快照，无法预测。先在应用里访问一次「今日」页触发计算。');
    }

    const trend = predictMetabolicTrend({
      baseline: {
        adaptedBmrKcal: snapshot.adaptedBmrKcal,
        formulaBmrKcal: snapshot.formulaBmrKcal,
        currentWeightKg: snapshot.referenceWeightKg,
        trendKgPerWeek: snapshot.trendKgPerWeek,
        adaptationFactor: snapshot.adaptationFactor,
        activityFactor: snapshot.activityFactor,
        avgExerciseNetKcal: snapshot.avgExerciseNetKcal,
        calibrationConfidence: snapshot.confidence,
      },
      profile: {
        heightCm: snapshot.heightCm,
        ageYears: snapshot.ageYears,
        gender: snapshot.gender,
        bodyFatPct: snapshot.bodyFatPct,
      },
      horizonDays: days,
      fromDate: ctx.today,
      inDeficit: snapshot.goalType === 'cut',
    });

    return ok(
      {
        calibrated: snapshot.calibrated,
        goalType: snapshot.goalType,
        goalLabel: snapshot.goalLabel,
        trendKgPerWeek: snapshot.trendKgPerWeek,
        dailyTargetKcal: snapshot.dailyTargetKcal,
        tomorrowBmrKcal: snapshot.tomorrow?.predictedBmrKcal ?? null,
        tomorrowTdeeKcal: snapshot.tomorrow?.predictedTdeeKcal ?? null,
        forecast: trend,
        warnings: snapshot.warnings,
      },
      snapshot.calibrated
        ? `已预测未来 ${trend.length} 天：基础代谢从 ${trend[0]!.predictedBmrKcal} 到 ${trend[trend.length - 1]!.predictedBmrKcal} kcal/天，体重从 ${trend[0]!.predictedWeightKg} 到 ${trend[trend.length - 1]!.predictedWeightKg} kg`
        : '尚未完成标定，以下预测按公式口径推算，仅供参考',
    );
  },
});

/* ------------------------------------------------------------------ */
/* ③ 单次运动消耗解释                                                  */
/* ------------------------------------------------------------------ */

export const explainExerciseBurn = defineTool({
  name: 'explain_exercise_burn',
  kind: 'read',
  description:
    '解释某一次运动到底消耗了多少热量。会列出「心率法 / MET 法 / 力量容量法」各自算出多少、最终采信了谁、为什么，' +
    '并区分净消耗与总消耗、加上后燃（EPOC）与个人校正系数。' +
    '用户问"这次练了多少卡""为什么手表上的数字和你说的不一样""力量训练到底消耗多少"时调用。',
  schema: z.object({
    workoutId: z.number().int().positive().describe('运动记录 ID'),
    target: z.enum(['self', 'partner']).default('self'),
  }),
  async execute({ workoutId, target }, ctx): Promise<ToolResult> {
    const { userId, deniedReason } = resolveTargetUser(target, ctx);
    if (userId == null) return denied(deniedReason!);

    const req = await ctx.repo.getExerciseEnergyRequest(userId, workoutId);
    if (!req) {
      return ok(null, `没找到 ID 为 ${workoutId} 的运动记录。可先用 query_workouts 查到正确的 ID。`);
    }

    const w = req.workout;
    const energyInput: ExerciseEnergyInput = {
      sportCode: w.sportType,
      durationS: w.durationS ?? 0,
      avgHr: w.avgHr,
      maxHr: w.maxHr,
      hrZones: w.hrZones,
      distanceKm: w.distanceKm,
      volumeLoadKg: w.volumeKg > 0 ? w.volumeKg : null,
      weightKg: req.weightKg,
      ageYears: req.profile.ageYears,
      gender: req.profile.gender === 'female' ? 'female' : 'male',
      bmrKcal: req.adaptedBmrKcal ?? calcBmr({
        weightKg: req.weightKg,
        heightCm: req.profile.heightCm,
        ageYears: req.profile.ageYears,
        gender: req.profile.gender === 'female' ? 'female' : 'male',
        bodyFatPct: req.profile.bodyFatPct,
      }).value,
      restingHr: req.restingHr,
      maxHrRef: req.maxHrRef,
      vo2max: null,
      personalFactor: req.personalFactor,
    };

    const result = estimateExerciseEnergy(energyInput);

    return ok(
      {
        workout: {
          id: w.id,
          sportType: w.sportType,
          sportLabel: getSportLabel(w.sportType),
          startAt: w.startAt,
          durationS: w.durationS,
          source: w.source,
        },
        /** 设备报告的主动消耗；与模型估算值一起返回，便于解释差异 */
        deviceReportedKcal: w.calories,
        /**
         * 设备值与模型值的偏差比例。
         * >1 且明显偏高时，通常说明设备把含 BMR 的总消耗当成了主动消耗——
         * 这是「手表显示 500 千卡，我说 220」这类问题的标准答案。
         */
        deviceVsModelRatio:
          w.calories != null && result.netKcal > 20
            ? Math.round((w.calories / result.netKcal) * 100) / 100
            : null,
        result,
      },
      result.summary,
    );
  },
});

/* ------------------------------------------------------------------ */
/* ④ 重算                                                              */
/* ------------------------------------------------------------------ */

export const recalibrateMetabolism = defineTool({  name: 'recalibrate_metabolism',
  kind: 'generate',
  description:
    '用最新数据**立即重算一次**代谢标定，不等每天一次的自动计算。' +
    '用户刚补录了体重或饮食、想马上看到新结论时调用。' +
    '注意：本工具只重算派生结论，不会改写任何原始记录，也不需要用户确认。',
  schema: z.object({
    date: optionalDateSchema,
  }),
  async execute({ date }, ctx): Promise<ToolResult> {
    const day = date ?? ctx.today;
    const snapshot = await ctx.repo.recomputeMetabolicSnapshot(ctx.userId, day);

    return ok(
      snapshot,
      snapshot.calibrated
        ? `已重算：实测总消耗 ${snapshot.measuredExpenditureKcal} kcal/天，个性化基础代谢 ${snapshot.adaptedBmrKcal} kcal/天`
        : `已重算，但数据仍不足：${snapshot.calibrationReason ?? '请补充体重与饮食记录'}`,
    );
  },
});

/* ------------------------------------------------------------------ */
/* 导出                                                               */
/* ------------------------------------------------------------------ */

/**
 * AME 工具清单（读 3 + 生成 1）。
 * 单列成数组，不并进 READ_TOOLS / GENERATE_TOOLS——规格的 24 个基础工具
 * 是需求基线，AME 是后加的引擎层，分开计数便于一眼看出两者都没漏。
 */
export const METABOLISM_TOOLS = [
  getMetabolicProfile,
  predictMetabolism,
  explainExerciseBurn,
  recalibrateMetabolism,
] as const;
