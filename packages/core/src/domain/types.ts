/**
 * 跨模块共享的领域类型（与 Prisma schema 对应但**不依赖 Prisma 生成物**，
 * 便于 packages/core 保持零依赖、可被移动端与脚本直接引用）。
 */

import type { Gender, GoalType, ActivityLevel, NutrientKey } from './constants.ts';

/* ------------------------------------------------------------------ */
/* 身体                                                                */
/* ------------------------------------------------------------------ */

/** 计算 BMR/TDEE 所需的最小档案信息（规格 3.2 B1） */
export interface BodyProfileInput {
  heightCm: number;
  birthdate: Date | string;
  gender: Gender;
  /** 当前体重（kg） */
  weightKg: number;
  /** 体脂率 %，可选；提供时 BMR 改用 Katch-McArdle */
  bodyFatPct?: number | null;
  activityLevel: ActivityLevel;
  goalType: GoalType;
}

/** 单日身体测量记录（对应 BodyMeasurement） */
export interface BodyMeasurementInput {
  date: string;
  weightKg?: number | null;
  bodyFatPct?: number | null;
  girths?: Record<string, number> | null;
}

/* ------------------------------------------------------------------ */
/* 营养                                                                */
/* ------------------------------------------------------------------ */

/** 每 100g 营养值（对应 Food 表的 *100g 字段，规格 D1） */
export type NutritionPer100g = Partial<Record<NutrientKey, number | null>>;

/** 一次单位换算结果：该食材在这个单位下 1 单位等于多少克 */
export interface UnitConversion {
  unitId: number;
  unitName: string;
  /** 1 单位 = grams 克 */
  grams: number;
}

/**
 * 菜谱食材行（对应 RecipeIngredient）。
 * `quantity` + `unitId` 需要经过单位换算才能得到 grams。
 */
export interface IngredientLine {
  id?: number;
  foodId?: number | null;
  /** 食材名（foodId 为空时用于展示与提示补录） */
  foodName?: string | null;
  quantity?: number | null;
  unitId?: number | null;
  unitName?: string | null;
  /** 该食材单位换算表：unitId → 每单位克数 */
  conversions?: UnitConversion[] | null;
  /** 直接给定克数时优先用它（选食材按克录入的场景，规格 C5） */
  grams?: number | null;
  /** 该食材的每 100g 营养值（foodId 命中的库内数据） */
  nutrition?: NutritionPer100g | null;
  isSubRecipe?: boolean;
  /** 子菜谱引用（子菜谱营养按整份折算） */
  subRecipe?: SubRecipeLine | null;
  /** 比例基准（烘焙比例法）：这一行是 100%，其余行按它的克数取百分比 */
  isRatioBase?: boolean;
}

/**
 * 单行食材的换算结果 —— 菜谱排版里的「比例」列。
 *
 * 口径 = 烘焙比例法：基准行（isRatioBase）＝100%，
 * 其余行 ＝ 本行克数 ÷ 基准克数 × 100%（所以会出现 500% 这种值）。
 */
export interface IngredientRatio {
  /** 对应 RecipeIngredient.id（尚未落库的草稿行没有 id） */
  id?: number;
  /** 换算出的克数；无法换算时为 null */
  grams: number | null;
  /** 占基准的百分比；没有基准或本行无法换算时为 null */
  ratioPercent: number | null;
  /** 本行是否为比例基准（含"没勾选时按第一条可换算食材兜底"选中的那行） */
  isBase: boolean;
}

/** 子菜谱行：把一道菜当成一个"食材"（规格 4.9.1 ③ 子菜谱） */
export interface SubRecipeLine {
  recipeId: number;
  /** 该子菜谱整份的克重（无数据时按 servings 估算） */
  totalWeightG?: number | null;
  /** 该子菜谱整份的营养 */
  totalNutrition?: NutritionPer100g | null;
  /** 本菜谱用了这个子菜谱的几份 */
  servings?: number | null;
}

/** 菜谱营养计算结果（对应 RecipeNutrition 物化表，规格 C3） */
export interface RecipeNutritionResult {
  /** 全部食材总营养（未折算份数） */
  total: Record<NutrientKey, number>;
  /** 每份营养 = total / servings */
  perServing: Record<NutrientKey, number>;
  /** 每 100g 成品营养（需要总克重，缺失时为 null） */
  per100g: Record<NutrientKey, number> | null;
  /** 可用于换算的总克重；若存在无法换算的食材，会在 missing 里体现 */
  totalWeightG: number;
  /** 每行食材的克数与「比例」列（菜谱排版用） */
  perIngredient: IngredientRatio[];
  /** 未匹配食材库的食材（界面标黄提示补录，规格 C3） */
  missing: MissingIngredient[];
  /** 无法做单位换算（有数量但无换算表）的食材 */
  unconvertible: MissingIngredient[];
  /** 是否所有食材都能换算，用于判断 per100g 是否可靠 */
  complete: boolean;
}

export interface MissingIngredient {
  ingredientId?: number;
  name: string;
  reason: 'food_not_matched' | 'no_conversion' | 'no_quantity';
  hint: string;
}

/* ------------------------------------------------------------------ */
/* 训练                                                                */
/* ------------------------------------------------------------------ */

/** 一条组记录（对应 WorkoutSet，规格 A2） */
export interface WorkoutSetInput {
  setIndex: number;
  weightKg?: number | null;
  reps?: number | null;
  /** Reps In Reserve，力竭前还能做的次数 */
  rir?: number | null;
  restS?: number | null;
  isWarmup?: boolean;
  setType?: string;
}

/** 一次训练（含动作与组）用于容量 / 1RM / ACWR / PR 计算 */
export interface WorkoutForStats {
  id?: number;
  sportType: string;
  startAt: Date | string;
  durationS?: number | null;
  /** 距离（km），有氧类记录才有值 */
  distanceKm?: number | null;
  /** 训练负荷（优先读 MiFitness train_load） */
  trainLoad?: number | null;
  /** 主动消耗 kcal，作为负荷的兜底口径 */
  calories?: number | null;
  entries?: WorkoutEntryForStats[];
}

export interface WorkoutEntryForStats {
  id?: number;
  exerciseId?: number | null;
  exerciseName?: string | null;
  order?: number;
  sets: WorkoutSetInput[];
}

/** 训练递进配置（对应 PlanSlot.progression，规格 A3 / wger slot_entry 移植） */
export interface ProgressionConfig {
  /** 递进维度 */
  type: 'weight' | 'reps' | 'rir';
  /** 每次递进步长（kg 或 次数） */
  step: number;
  /** reps 递进时的上限，达到后改为加重 */
  maxReps?: number | null;
  /** 加重后重置到的次数 */
  minReps?: number | null;
  /** 重量上限（无器械可无限加载时留空） */
  maxWeightKg?: number | null;
  /** 本次是否降低强度（deload 周期） */
  deload?: boolean;
}

/* ------------------------------------------------------------------ */
/* 经期                                                                */
/* ------------------------------------------------------------------ */

export interface CycleRecordInput {
  startDate: string;
  endDate?: string | null;
  flow?: string | null;
  symptoms?: string[] | null;
  mood?: string | null;
  temperature?: number | null;
}
