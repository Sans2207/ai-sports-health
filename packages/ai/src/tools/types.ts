/**
 * 工具基础类型
 *
 * 规格 §8.2 的核心约定（安全护栏，强制）：
 *  ① 所有**写操作**先返回「预览确认」，用户点确认后才落库；
 *  ② 全部变更写 audit_log（before/after 快照），支持"撤销上一步"；
 *  ③ 读工具按 profile.visibility 过滤——伴侣的数据若设为私有，
 *     AI 对另一人也**不可见**。
 *
 * 因此工具被分成三类：
 *  - read     ：直接执行，返回结构化数据（受可见性过滤）
 *  - write    ：**绝不落库**，只产出 ToolPreview，等 /api/ai/confirm
 *  - generate ：纯生成（不落库、不需要确认），产出文本/草稿
 */

import type { z } from 'zod';
// AME（自适应代谢引擎）的完整结论类型。既在本文件内引用，也**对外重新导出**——
// 应用层（apps/web）拿的是 @ash/ai 这一份契约，不直接依赖 @ash/core，
// 这样引擎内部字段变了只改一处，不会被两个包的版本差撕开。
import type { MetabolicSnapshot } from '@ash/core';
export type { MetabolicSnapshot };

export type ToolKind = 'read' | 'write' | 'generate';

/** 预览卡片上的一个字段，供前端渲染「将要写入什么」 */
export interface PreviewField {
  label: string;
  value: string;
  /** 单位与数值分开，便于前端做"单位降一级字号"（规格 11.2） */
  unit?: string;
  /** 该字段是 AI 估算的，界面需标注「AI 估算，待确认」（规格 3.5） */
  estimated?: boolean;
  /** 该字段匹配不到数据源，需要用户手动补（规格 C3 标黄） */
  needsAttention?: boolean;
}

/** 写操作的预览卡片 */
export interface ToolPreview {
  /** 工具名，confirm 时原样回传 */
  tool: string;
  /** 卡片标题，如「记录午餐」 */
  title: string;
  /** 一句话摘要，如「番茄炒蛋 1 份 + 米饭 1 碗」 */
  summary: string;
  /** 字段明细 */
  fields: PreviewField[];
  /** 原始参数（confirm 时原样回传，服务端二次校验） */
  args: Record<string, unknown>;
  /** 需要用户特别注意的提示（如"未匹配到食材库"） */
  warnings: string[];
}

/** 读/生成工具的统一返回 */
export interface ToolResult<T = unknown> {
  ok: boolean;
  data?: T;
  /** 给模型看的简短说明（会进入下一轮对话上下文） */
  message: string;
  /** 无权限 / 模块被设为私有时给出明确原因，避免模型"编数据" */
  denied?: boolean;
}

/** 工具执行上下文：由调用方（Route Handler）注入，工具本身不直接读库 */
export interface ToolContext {
  userId: number;
  householdId: number | null;
  partnerId: number | null;
  /** 今日日期 YYYY-MM-DD（由服务端按用户时区算好） */
  today: string;
  /** 当前用户档案的可见性设置（Profile.visibility） */
  visibility: Record<string, string>;
  /** 对方档案的可见性设置，用于判断"对方数据我能不能看" */
  partnerVisibility: Record<string, string>;
  /** 数据访问端口：由 apps/web 实现，工具只依赖接口（便于测试与替换） */
  repo: AiRepository;
}

/* ------------------------------------------------------------------ */
/* 数据访问端口                                                        */
/* ------------------------------------------------------------------ */

/**
 * 工具需要的全部数据能力。
 * 拆成接口的好处：① packages/ai 不依赖 Prisma；② 单测可以注入假实现。
 */
export interface AiRepository {
  /* 读 */
  getProfile(userId: number): Promise<ProfileSnapshot | null>;
  getDailySummary(userId: number, date: string): Promise<DailySummarySnapshot | null>;
  listWorkouts(userId: number, from: string, to: string, sport?: string): Promise<WorkoutSnapshot[]>;
  getNutritionSummary(userId: number, date: string): Promise<NutritionSummarySnapshot>;
  searchRecipes(query: string, tags: string[] | undefined, limit: number): Promise<RecipeSnapshot[]>;
  searchFoods(query: string, limit: number): Promise<FoodSnapshot[]>;
  listPantry(userId: number, householdId: number, expiringWithinDays?: number): Promise<PantrySnapshot[]>;
  getCycle(userId: number): Promise<CycleSnapshot | null>;
  getRecords(userId: number): Promise<RecordSnapshot[]>;
  /** 趋势分析：体重 / 热量缺口序列 */
  getTrend(userId: number, metric: string, days: number): Promise<TrendPoint[]>;

  /* ---- 读 · 自适应代谢引擎（AME）---- */
  /** 读某一天的代谢快照（标定结论 + 明日预测） */
  getMetabolicSnapshot(userId: number, date: string): Promise<MetabolicSnapshot | null>;
  /**
   * 读标定窗口的每日输入（摄入 / 体重 / 运动净消耗 / 步数）。
   * 摄入与体重为 null 表示「当天无记录」，调用方**不得**当作 0 处理。
   */
  getMetabolicInputs(userId: number, from: string, to: string): Promise<MetabolicInputDay[]>;
  /** 读力量记录（用于达成标定所需的力量水平评估） */
  getStrengthLifts(userId: number): Promise<StrengthLiftSnapshot[]>;
  /** 组装某次运动的能量估算所需输入 */
  getExerciseEnergyRequest(userId: number, workoutId: number): Promise<ExerciseEnergyRequest | null>;
  /** 强制重算某一天的代谢快照（幂等；底层走惰性计算，不是普通写入） */
  recomputeMetabolicSnapshot(userId: number, date: string): Promise<MetabolicSnapshot>;

  /* 写（只被 /api/ai/confirm 调用，工具执行路径不触碰） */
  insertWorkout(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertExerciseSets(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertMeal(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertFood(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertRecipe(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertShoppingItems(userId: number, householdId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  updatePantry(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertDishRequest(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  insertCycleLog(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  upsertGoal(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  updatePlan(userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user'): Promise<number>;
  /** 撤销上一步（读 audit_log 回放，规格 §8.2 护栏②） */
  undoLast(userId: number): Promise<{ ok: boolean; table: string | null; message: string }>;
}

/* ------------------------------------------------------------------ */
/* 快照类型（只读视图）                                                */
/* ------------------------------------------------------------------ */

export interface ProfileSnapshot {
  name: string;
  gender: string;
  heightCm: number;
  weightKg: number | null;
  bodyFatPct: number | null;
  ageYears: number;
  activityLevel: string;
  goalType: string;
  targetWeightKg: number | null;
  aiMemory: Record<string, unknown>;
}

export interface DailySummarySnapshot {
  date: string;
  steps: number | null;
  activeCalories: number | null;
  caloriesBurned: number | null;
  sleepMin: number | null;
  restingHr: number | null;
  spo2: number | null;
  stress: number | null;
}

export interface WorkoutSnapshot {
  id: number;
  sportType: string;
  startAt: string;
  durationS: number | null;
  distanceKm: number | null;
  calories: number | null;
  /** 平均心率（bpm）；MiFitness / GPX 导入才有，手录通常没有 */
  avgHr: number | null;
  /** 最大心率（bpm） */
  maxHr: number | null;
  /**
   * 心率五区间时长（秒）：热身 / 燃脂 / 有氧 / 无氧 / 极限。
   * MiFitness 导入的记录几乎 100% 带这个字段，是判断「练得偏有氧还是偏无氧」的主要依据。
   */
  hrZones: { warmup: number; fat_burn: number; aerobic: number; anaerobic: number; extreme: number } | null;
  /** 训练效果 0~5（MiFitness train_effect，越高代表这次练得越到位） */
  trainEffect: number | null;
  trainLoad: number | null;
  /** 训练负荷等级（MiFitness train_load_level，0~5） */
  trainLoadLevel: number | null;
  /** 建议恢复小时数（MiFitness recover_time） */
  recoverHours: number | null;
  volumeKg: number;
  /** 数据来源：manual / mifitness / gpx / ai —— 界面上会标注「导入」 */
  source: string;
}

export interface NutritionSummarySnapshot {
  date: string;
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  targetKcal: number | null;
  remainingKcal: number | null;
}

export interface RecipeSnapshot {
  id: number;
  slug: string;
  name: string;
  servings: number;
  perServingKcal: number | null;
  tags: string[];
  lastMadeAt: string | null;
}

export interface FoodSnapshot {
  id: number;
  name: string;
  brand: string | null;
  /** 来源分类（中国食物成分表的主类，如「蔬菜类及制品」） */
  category: string | null;
  kcal100g: number | null;
  protein100g: number | null;
  fat100g: number | null;
  saturatedFat100g: number | null;
  carbs100g: number | null;
  fiber100g: number | null;
  sugar100g: number | null;
  /** 毫克 / 100g */
  sodium100g: number | null;
  /** 毫克 / 100g */
  cholesterol100g: number | null;
  /**
   * 宏量之外的其他营养项（维生素 / 矿物质 / 脂肪酸占比），**只带有值的**。
   * 数据来自中国食物成分表，键名与单位见 core 的 FoodNutrientPanel。
   */
  micronutrients: Array<{ label: string; value: number; unit: string; group: string }>;
  confidence: string;
}

export interface PantrySnapshot {
  foodId: number;
  name: string;
  quantity: number;
  unit: string | null;
  expireAt: string | null;
  daysToExpire: number | null;
}

export interface CycleSnapshot {
  lastStart: string | null;
  avgCycleLength: number;
  nextStart: string | null;
  ovulation: string | null;
  fertileWindow: { start: string; end: string } | null;
  currentPhase: string;
  daysUntilNext: number | null;
}

/** 个人纪录条目 */
export interface RecordSnapshot {
  type: string;
  exerciseName: string | null;
  value: number;
  unit: string;
  achievedAt: string;
}

export interface TrendPoint {
  date: string;
  value: number;
}

/* ------------------------------------------------------------------ */
/* 自适应代谢引擎（AME）专用快照类型                                    */
/* ------------------------------------------------------------------ */

/**
 * 标定窗口里某一天的输入。
 *
 * ⚠️ `intakeKcal` / `weightKg` 为 null 表示「当天没有记录」，
 * **不等于 0**。把无记录当成 0 会把平均摄入拉低，直接推出一个
 * 偏低的 TDEE，用户会越吃越少却越不掉秤。任何消费方都必须守住这条。
 */
export interface MetabolicInputDay {
  date: string;
  intakeKcal: number | null;
  weightKg: number | null;
  /** 当日运动净消耗合计（kcal）；无运动记录为 0 */
  exerciseNetKcal: number;
  /** 当日步数 */
  steps: number | null;
}

/** 一条力量记录（用于按标准动作匹配 1RM） */
export interface StrengthLiftSnapshot {
  exerciseName: string | null;
  /** 若已能归一到标准动作（squat/bench_press/deadlift/overhead_press/pull_up） */
  standardKey: string | null;
  /** 1RM（kg） */
  oneRmKg: number;
}

/** 组装运动能量估算所需的一切 */
export interface ExerciseEnergyRequest {
  /** 当前体重（kg）。由数据层解析好（档案 → 最近一次体测），避免工具判空 */
  weightKg: number;
  /** 运动记录摘要（给模型看上下文用） */
  workout: {
    id: number;
    sportType: string;
    startAt: string;
    durationS: number | null;
    avgHr: number | null;
    maxHr: number | null;
    distanceKm: number | null;
    /** 设备报告的主动消耗（kcal），用于学习个人校正系数 */
    calories: number | null;
    /** 心率五区间时长（秒） */
    hrZones: { warmup: number; fat_burn: number; aerobic: number; anaerobic: number; extreme: number } | null;
    /** 训练容量（kg，Σ 重量×次数） */
    volumeKg: number;
    source: string;
  };
  /** 当前档案 */
  profile: ProfileSnapshot;
  /** 自适应标定出的个性化 BMR；未标定时为 null（工具会退回公式口径） */
  adaptedBmrKcal: number | null;
  /** 静息心率（设备实测） */
  restingHr: number | null;
  /** 最大心率（历史实测最大值） */
  maxHrRef: number | null;
  /** 运动热量个人校正系数；样本不足时为 null */
  personalFactor: number | null;
}

/* ------------------------------------------------------------------ */
/* 工具定义                                                            */
/* ------------------------------------------------------------------ */

/**
 * 工具定义。
 *
 * ⚠️ 泛型在 schema 上而不是在"输入类型"上，是为了让 `execute` 拿到的是
 * zod 的 **输出** 类型（`z.output`）——也就是 `.default()` / `.transform()`
 * 生效之后的类型。否则像 `.default(5)` 这样的字段在 execute 里会被推断成
 * `number | undefined`，用起来到处要判空。
 */
export interface AshTool<TSchema extends z.ZodTypeAny = z.ZodTypeAny, TOutput = unknown> {
  name: string;
  /** 描述会直接提供给模型，必须写清"什么时候调用"（规格 §8.2 示例风格） */
  description: string;
  kind: ToolKind;
  schema: TSchema;
  execute: (input: z.output<TSchema>, ctx: ToolContext) => Promise<TOutput>;
}

/** 构造工具（仅做类型收敛，运行时无副作用） */
export function defineTool<TSchema extends z.ZodTypeAny, TOutput>(
  tool: AshTool<TSchema, TOutput>,
): AshTool<TSchema, TOutput> {
  return tool;
}
