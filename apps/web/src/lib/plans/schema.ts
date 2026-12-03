/**
 * 训练计划的入参 schema（`/api/plans` 与 `/api/plans/[id]` 共用）
 *
 * 递进配置的形状与 `packages/core` 的 `ProgressionConfig` 一致：
 *   { type: 'weight' | 'reps' | 'rir', step, maxReps?, minReps?, maxWeightKg?, deload? }
 * 参考 wger 的 WeightConfig / RepetitionsConfig / RiRConfig（规格 §A3）。
 */

import { z } from 'zod';

export const progressionSchema = z.object({
  type: z.enum(['weight', 'reps', 'rir']),
  step: z.number().positive().max(50).describe('每次递进步长：kg 或 次数'),
  maxReps: z.number().int().min(1).max(50).optional().describe('次数上限，达到后改为加重'),
  minReps: z.number().int().min(1).max(50).optional().describe('加重后重置到的次数'),
  maxWeightKg: z.number().positive().optional().describe('器械上限，达到后不再加重'),
  deload: z.boolean().optional().describe('降载周期：重量 −10%、RIR +1'),
});

export type ProgressionInput = z.infer<typeof progressionSchema>;

/** 默认递进：加重型，每次 +2.5kg（力量训练最常见的做法） */
export const DEFAULT_PROGRESSION: ProgressionInput = { type: 'weight', step: 2.5 };
