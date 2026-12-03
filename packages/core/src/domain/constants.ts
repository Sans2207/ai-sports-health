/**
 * 领域常量表
 *
 * 全部数值均来自《ai运动健康-完整规格说明 v1.2》，改动前请先核对原文：
 * - 活动系数 / 目标缺口 / 蛋白质摄入区间：规格 3.2 B1、B2
 * - 7700 kcal ≈ 1kg 脂肪：规格 3.5 B5
 * - 心率区间五分法：规格 A1「心率区间分布」
 * - 11 个营养字段键名：规格 4.9.2（Mealie 键名固定，可直接当常量）
 * - 货架分组：规格 C6
 */

/* ------------------------------------------------------------------ */
/* 身体与代谢                                                          */
/* ------------------------------------------------------------------ */

/** 活动水平 → TDEE 活动系数（规格 3.2 B2：TDEE = BMR × 活动系数 + 运动净消耗） */
export const ACTIVITY_FACTORS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  high: 1.725,
  extreme: 1.9,
} as const;

export type ActivityLevel = keyof typeof ACTIVITY_FACTORS;

export const ACTIVITY_LEVEL_LABELS: Record<ActivityLevel, string> = {
  sedentary: '久坐',
  light: '轻度活动',
  moderate: '中度活动',
  high: '高度活动',
  extreme: '极高活动',
};

/** 活动水平的展示顺序（表单下拉用） */
export const ACTIVITY_LEVEL_ORDER: ActivityLevel[] = [
  'sedentary',
  'light',
  'moderate',
  'high',
  'extreme',
];

/**
 * 活动水平 → 每日「动起来」目标（首页步数环 / 运动环的分母）。
 *
 * 之前三环用硬编码的 500 千卡 / 10000 步，与任何档案设定无关，
 * 用户反馈"圈没有代表任何东西"——改为从档案的活动水平推导：
 * 步数取常见穿戴默认目标阶梯，运动分钟对齐 WHO「成人每周 150~300 分钟
 * 中等强度」按 5 天折算（30~60 分钟/天），久坐人群从 15 分钟起步。
 * 之后若做「目标设置」页，把这里的结果当默认值即可。
 */
export interface MoveGoals {
  stepGoal: number;
  exerciseMin: number;
}

const MOVE_GOALS_BY_LEVEL: Record<ActivityLevel, MoveGoals> = {
  sedentary: { stepGoal: 4000, exerciseMin: 15 },
  light: { stepGoal: 6000, exerciseMin: 25 },
  moderate: { stepGoal: 8000, exerciseMin: 35 },
  high: { stepGoal: 10000, exerciseMin: 45 },
  extreme: { stepGoal: 12000, exerciseMin: 60 },
};

export function calcMoveGoals(activityLevel: ActivityLevel): MoveGoals {
  return MOVE_GOALS_BY_LEVEL[activityLevel] ?? MOVE_GOALS_BY_LEVEL.moderate;
}

export type Gender = 'male' | 'female';

export const GENDER_LABELS: Record<Gender, string> = {
  male: '男',
  female: '女',
};

/** 目标类型（规格 3.2 B1） */
export type GoalType = 'cut' | 'maintain' | 'bulk';

export const GOAL_TYPE_LABELS: Record<GoalType, string> = {
  cut: '减脂',
  maintain: '维持',
  bulk: '增肌',
};

/**
 * 每日热量目标相对 TDEE 的调整比例（规格 3.2 B2）：
 * 减脂 −15%~−20%，增肌 +10%~+15%，维持 0。
 * 取负值表示缺口。
 */
export const GOAL_KCAL_ADJUSTMENT: Record<GoalType, { min: number; max: number }> = {
  cut: { min: -0.2, max: -0.15 },
  maintain: { min: 0, max: 0 },
  bulk: { min: 0.1, max: 0.15 },
};

/** 蛋白质目标区间 g/kg 体重（规格 3.2 B2） */
export const PROTEIN_G_PER_KG: Record<GoalType, { min: number; max: number }> = {
  cut: { min: 1.6, max: 2.2 },
  maintain: { min: 1.6, max: 2.0 },
  bulk: { min: 1.6, max: 2.0 },
};

/** 脂肪供能占比区间（规格 3.2 B2：20%~30%） */
export const FAT_KCAL_RATIO = { min: 0.2, max: 0.3 } as const;

/** 三大营养素每克热量（Atwater 系数） */
export const KCAL_PER_GRAM = {
  protein: 4,
  fat: 9,
  carbs: 4,
} as const;

/** 1 kg 脂肪约等于 7700 kcal（规格 B5 回归分析用） */
export const KCAL_PER_KG_BODY_FAT = 7700;

/** 1 kg = 2.20462262 lb；1 lb = 0.45359237 kg */
export const KG_PER_LB = 0.45359237;

/* ------------------------------------------------------------------ */
/* 训练                                                                */
/* ------------------------------------------------------------------ */

/** 心率五区间（规格 A1：热身 / 燃脂 / 有氧 / 无氧 / 极限），值为占最大心率的比例区间 */
export const HR_ZONE_RATIOS = {
  warmup: { min: 0, max: 0.6 },
  fat_burn: { min: 0.6, max: 0.7 },
  aerobic: { min: 0.7, max: 0.8 },
  anaerobic: { min: 0.8, max: 0.9 },
  extreme: { min: 0.9, max: 1 },
} as const;

export type HrZone = keyof typeof HR_ZONE_RATIOS;

export const HR_ZONE_LABELS: Record<HrZone, string> = {
  warmup: '热身',
  fat_burn: '燃脂',
  aerobic: '有氧',
  anaerobic: '无氧',
  extreme: '极限',
};

export const HR_ZONE_ORDER: HrZone[] = ['warmup', 'fat_burn', 'aerobic', 'anaerobic', 'extreme'];

/** 组类型（规格 A2：超级组 / 递减组 / 力竭组） */
export const SET_TYPES = ['normal', 'superset', 'dropset', 'failure'] as const;
export type SetType = (typeof SET_TYPES)[number];

export const SET_TYPE_LABELS: Record<SetType, string> = {
  normal: '常规组',
  superset: '超级组',
  dropset: '递减组',
  failure: '力竭组',
};

/**
 * ACWR 安全区间（规格 A5）。
 * ⚠️ 偏差说明：规格原文写「近 7 天负荷 / 近 28 天负荷」，但两者同为**总量**时
 * 比值必然在 0.25 附近，永远落在 0.8–1.3 之外，属于原文笔误。
 * 本实现采用运动科学通行口径：急性负荷（7 天日均）÷ 慢性负荷（28 天日均），
 * 比值天然围绕 1.0 波动。详见 docs/DEVIATIONS.md #1。
 */
export const ACWR_SAFE_RANGE = { min: 0.8, max: 1.3 } as const;
export const ACWR_ACUTE_DAYS = 7;
export const ACWR_CHRONIC_DAYS = 28;

/** 训练容量单位提示（用于 UI 展示：kg 或 t） */
export const VOLUME_TON_THRESHOLD_KG = 1000;

/* ------------------------------------------------------------------ */
/* 饮食与营养                                                          */
/* ------------------------------------------------------------------ */

/** 餐次（规格 C5） */
export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type MealType = (typeof MEAL_TYPES)[number];

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  snack: '加餐',
};

/**
 * 营养字段键名（规格 4.9.2，Mealie 原键名，固定不变）。
 * Mealie 只存字符串不计算；本项目一律按**数值 + 每 100g** 存储。
 */
export const NUTRIENT_KEYS = [
  'calories',
  'proteinContent',
  'fatContent',
  'saturatedFatContent',
  'transFatContent',
  'unsaturatedFatContent',
  'carbohydrateContent',
  'sugarContent',
  'fiberContent',
  'sodiumContent',
  'cholesterolContent',
] as const;

export type NutrientKey = (typeof NUTRIENT_KEYS)[number];

/** 营养字段中文名 */
export const NUTRIENT_LABELS: Record<NutrientKey, string> = {
  calories: '能量',
  proteinContent: '蛋白质',
  fatContent: '脂肪',
  saturatedFatContent: '饱和脂肪',
  transFatContent: '反式脂肪',
  unsaturatedFatContent: '不饱和脂肪',
  carbohydrateContent: '碳水',
  sugarContent: '糖',
  fiberContent: '膳食纤维',
  sodiumContent: '钠',
  cholesterolContent: '胆固醇',
};

/** 营养字段单位（质量类为 g，钠/胆固醇为 mg，能量为 kcal） */
export const NUTRIENT_UNITS: Record<NutrientKey, 'kcal' | 'g' | 'mg'> = {
  calories: 'kcal',
  proteinContent: 'g',
  fatContent: 'g',
  saturatedFatContent: 'g',
  transFatContent: 'g',
  unsaturatedFatContent: 'g',
  carbohydrateContent: 'g',
  sugarContent: 'g',
  fiberContent: 'g',
  sodiumContent: 'mg',
  cholesterolContent: 'mg',
};

/** 三大营养素宏量键（营养环形图只画这三项） */
export const MACRO_KEYS = ['proteinContent', 'fatContent', 'carbohydrateContent'] as const;
export type MacroKey = (typeof MACRO_KEYS)[number];

export const MACRO_LABELS: Record<MacroKey, string> = {
  proteinContent: '蛋白质',
  fatContent: '脂肪',
  carbohydrateContent: '碳水',
};

/** 购物清单货架分组（规格 C6：按超市货架分类排序） */
export const SHELF_GROUPS = ['蔬果', '肉蛋', '乳制品', '调味', '冷冻', '日用品'] as const;
export type ShelfGroup = (typeof SHELF_GROUPS)[number];

/** 菜谱难度（规格 C1） */
export const RECIPE_DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type RecipeDifficulty = (typeof RECIPE_DIFFICULTIES)[number];

export const RECIPE_DIFFICULTY_LABELS: Record<RecipeDifficulty, string> = {
  easy: '简单',
  medium: '中等',
  hard: '较难',
};

/** 食材来源（规格 D1） */
export const FOOD_SOURCES = [
  'manual',
  'usda',
  'off',
  'china_table',
  'ai_estimated',
] as const;
export type FoodSource = (typeof FOOD_SOURCES)[number];

/**
 * 食材可信度（规格 3.5 闭环学习）：
 * - confirmed：人工确认 / 来自权威库，可直接采用
 * - ai_estimated：AI 估算，界面必须显示「AI估算，待确认」
 */
export const FOOD_CONFIDENCE = ['confirmed', 'ai_estimated'] as const;
export type FoodConfidence = (typeof FOOD_CONFIDENCE)[number];

/** 数据录入来源（运动 / 饮食 / 菜谱通用） */
export const DATA_SOURCES = ['manual', 'voice', 'photo', 'ai', 'import'] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

/* ------------------------------------------------------------------ */
/* 双人协作（规格 F1–F5）                                              */
/* ------------------------------------------------------------------ */

/** 数据可见性三档（规格 F5 / FitTrackee 三级可见性） */
export const VISIBILITY_SCOPES = ['private', 'partner', 'shared'] as const;
export type VisibilityScope = (typeof VISIBILITY_SCOPES)[number];

export const VISIBILITY_LABELS: Record<VisibilityScope, string> = {
  private: '仅自己可见',
  partner: '对方可见',
  shared: '共享可编辑',
};

/** 受可见性控制的模块（写入 Profile.visibility 的键） */
export const VISIBILITY_MODULES = [
  'workout',
  'body',
  'nutrition',
  'cycle',
  'dishRequest',
] as const;
export type VisibilityModule = (typeof VISIBILITY_MODULES)[number];

export const VISIBILITY_MODULE_LABELS: Record<VisibilityModule, string> = {
  workout: '运动记录',
  body: '身体数据',
  nutrition: '饮食记录',
  cycle: '经期记录',
  dishRequest: '点菜互动',
};

/** 点菜状态机（规格 F2） */
export const DISH_REQUEST_STATUSES = [
  'pending',
  'accepted',
  'cooking',
  'done',
  'cancelled',
  'deferred',
] as const;
export type DishRequestStatus = (typeof DISH_REQUEST_STATUSES)[number];

export const DISH_REQUEST_STATUS_LABELS: Record<DishRequestStatus, string> = {
  pending: '待接单',
  accepted: '已接单',
  cooking: '制作中',
  done: '已完成',
  cancelled: '已取消',
  deferred: '改天',
};

/** 允许的状态迁移（规格 F2 状态机），用于前后端共同校验 */
export const DISH_REQUEST_TRANSITIONS: Record<DishRequestStatus, DishRequestStatus[]> = {
  pending: ['accepted', 'cancelled', 'deferred'],
  accepted: ['cooking', 'done', 'cancelled', 'deferred'],
  cooking: ['done', 'cancelled'],
  done: [],
  cancelled: [],
  deferred: [],
};

/* ------------------------------------------------------------------ */
/* 经期（规格 F3）                                                     */
/* ------------------------------------------------------------------ */

export const CYCLE_DEFAULTS = {
  /** 无历史数据时的默认周期长度（天） */
  cycleLength: 28,
  /** 无历史数据时的默认黄体期长度（天），用于排卵日估算 */
  lutealLength: 14,
  /** 生理上可行的周期长度下限 */
  minCycleLength: 21,
  /** 生理上可行的周期长度上限 */
  maxCycleLength: 40,
} as const;

export const CYCLE_FLOW_LEVELS = ['light', 'medium', 'heavy'] as const;
export type CycleFlow = (typeof CYCLE_FLOW_LEVELS)[number];

export const CYCLE_FLOW_LABELS: Record<CycleFlow, string> = {
  light: '少',
  medium: '中',
  heavy: '多',
};

export const CYCLE_SYMPTOMS = ['腹痛', '头痛', '情绪波动', '腰酸', '乳房胀痛', '乏力'] as const;

/** 医疗免责声明（规格 F3 / 15.1：必须可见） */
export const MEDICAL_DISCLAIMER =
  '所有周期预测与健康建议均为参考，不构成医疗建议，不能用于诊断或治疗。如有健康问题请咨询专业医生。';
