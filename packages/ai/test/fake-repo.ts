/**
 * 测试用的假数据层（不匹配 *.test.ts，不会被当作测试文件执行）
 */

import type {
  AiRepository,
  ExerciseEnergyRequest,
  MetabolicInputDay,
  MetabolicSnapshot as MetabolicSnapshotResult,
  StrengthLiftSnapshot,
  ToolContext,
} from '../src/tools/types.ts';

export interface FakeRepoOptions {
  /** 记录所有写调用的 actor，用于断言护栏是否生效 */
  writeLog?: Array<{ method: string; actor: string; payload: Record<string, unknown> }>;
  /** AME（代谢引擎）相关的可覆写返回值 */
  metabolicSnapshot?: MetabolicSnapshotResult | null;
  metabolicInputs?: MetabolicInputDay[];
  strengthLifts?: StrengthLiftSnapshot[];
  exerciseEnergyRequest?: ExerciseEnergyRequest | null;
  /** recomputeMetabolicSnapshot 被调用后写入的快照 */
  recomputedSnapshot?: MetabolicSnapshotResult | null;
  /** 记录 recompute 被调用的次数，用于断言幂等/触发行为 */
  recomputeLog?: Array<{ userId: number; date: string }>;
}

export function createFakeRepo(options: FakeRepoOptions = {}): AiRepository {
  const log = options.writeLog ?? [];
  const recomputeLog = options.recomputeLog ?? [];

  const record =
    (method: string) =>
    async (_userId: number, payload: Record<string, unknown>, actor: 'ai' | 'user') => {
      log.push({ method, actor, payload });
      return log.length;
    };

  return {
    async getProfile() {
      return {
        name: '我',
        gender: 'male',
        heightCm: 175,
        weightKg: 70,
        bodyFatPct: 18,
        ageYears: 30,
        activityLevel: 'moderate',
        goalType: 'cut',
        targetWeightKg: 68,
        aiMemory: { taste: ['清淡'], avoid: ['香菜'] },
      };
    },
    async getDailySummary(_userId, date) {
      return {
        date,
        steps: 8123,
        activeCalories: 420,
        caloriesBurned: 2100,
        sleepMin: 462,
        restingHr: 58,
        spo2: 97,
        stress: 32,
      };
    },
    async listWorkouts() {
      return [
        {
          id: 1,
          sportType: 'strength_training',
          startAt: '2026-10-13T10:00:00.000Z',
          durationS: 3600,
          distanceKm: null,
          calories: 350,
          trainLoad: 120,
          volumeKg: 5200,
        },
        {
          id: 2,
          sportType: 'outdoor_running',
          startAt: '2026-10-12T07:00:00.000Z',
          durationS: 1650,
          distanceKm: 5,
          calories: 320,
          trainLoad: 80,
          volumeKg: 0,
        },
      ];
    },
    async getNutritionSummary(_userId, date) {
      return { date, kcal: 1500, protein: 100, fat: 50, carbs: 160, targetKcal: 2045, remainingKcal: 545 };
    },
    async searchRecipes() {
      return [
        {
          id: 1,
          slug: 'fan-qie-chao-dan',
          name: '番茄炒蛋',
          servings: 2,
          perServingKcal: 210,
          tags: ['清淡'],
          lastMadeAt: null,
        },
      ];
    },
    async searchFoods() {
      return [
        {
          id: 1,
          name: '鸡蛋',
          brand: null,
          kcal100g: 144,
          protein100g: 13.3,
          fat100g: 8.8,
          carbs100g: 2.8,
          confidence: 'confirmed',
        },
      ];
    },
    async listPantry() {
      return [
        { foodId: 1, name: '鸡蛋', quantity: 10, unit: '个', expireAt: '2026-10-20', daysToExpire: 6 },
      ];
    },
    async getCycle() {
      return {
        lastStart: '2026-09-20',
        avgCycleLength: 28,
        nextStart: '2026-10-18',
        ovulation: '2026-10-04',
        fertileWindow: { start: '2026-09-29', end: '2026-10-05' },
        currentPhase: 'luteal',
        daysUntilNext: 4,
      };
    },
    async getRecords() {
      return [
        { type: 'max_weight', exerciseName: '杠铃卧推', value: 105, unit: 'kg', achievedAt: '2026-09-15T10:00:00.000Z' },
      ];
    },
    async getTrend() {
      return [
        { date: '2026-09-15', value: 72 },
        { date: '2026-10-14', value: 70.5 },
      ];
    },

    /* ---- AME 代谢引擎 ---- */
    async getMetabolicSnapshot() {
      return options.metabolicSnapshot ?? null;
    },
    async getMetabolicInputs() {
      return options.metabolicInputs ?? [];
    },
    async getStrengthLifts() {
      return options.strengthLifts ?? [];
    },
    async getExerciseEnergyRequest() {
      return options.exerciseEnergyRequest ?? null;
    },
    async recomputeMetabolicSnapshot(userId, date) {
      recomputeLog.push({ userId, date });
      // 默认回退到静态快照，让测试能直接断言「重算后的结论」
      return options.recomputedSnapshot ?? options.metabolicSnapshot ?? buildMinimalSnapshot();
    },

    insertWorkout: record('insertWorkout'),
    insertExerciseSets: record('insertExerciseSets'),
    insertMeal: record('insertMeal'),
    insertFood: record('insertFood'),
    insertRecipe: record('insertRecipe'),
    insertShoppingItems: record('insertShoppingItems'),
    updatePantry: record('updatePantry'),
    insertDishRequest: record('insertDishRequest'),
    insertCycleLog: record('insertCycleLog'),
    upsertGoal: record('upsertGoal'),
    updatePlan: record('updatePlan'),

    async undoLast() {
      return { ok: true, table: 'meal_log', message: '已撤销上一步：删除 1 条饮食记录' };
    },
  };
}

/** 给假 repo 用的最小合法快照（未标定口径） */
function buildMinimalSnapshot(): MetabolicSnapshotResult {
  return {
    modelVersion: 'ame-1.0.0',
    calibrated: false,
    calibrationReason: '测试用最小快照',
    gender: 'male',
    ageYears: 30,
    heightCm: 175,
    bodyFatPct: null,
    referenceWeightKg: 80,
    restingHr: null,
    maxHrRef: null,
    formulaBmrKcal: 1749,
    adaptedBmrKcal: 1749,
    bmrSource: 'formula',
    measuredExpenditureKcal: null,
    adaptationFactor: 1,
    activityFactor: 1.375,
    activityFactorSource: 'declared',
    avgExerciseNetKcal: 150,
    declaredActivityLevel: 'light',
    declaredActivityLabel: '轻度活动',
    trendKgPerWeek: -0.35,
    weightNoiseKg: 0.4,
    tomorrow: null,
    dailyTargetKcal: 2400,
    formulaBasedTargetKcal: 2400,
    targetDeltaKcal: 0,
    goalType: 'cut',
    goalLabel: '减脂',
    strength: null,
    confidence: 0.25,
    confidenceLevel: 'low',
    dataDays: 28,
    weightPoints: 28,
    intakeDays: 28,
    intakeCoverage: 1,
    avgSteps: null,
    summary: '测试快照',
    warnings: [],
    facts: [],
  };
}

/** 默认上下文：伴侣全部模块开放 */
export function createContext(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    userId: 1,
    householdId: 1,
    partnerId: 2,
    today: '2026-10-14',
    visibility: { workout: 'private', body: 'private', nutrition: 'partner', cycle: 'private', dishRequest: 'shared' },
    partnerVisibility: {
      workout: 'private',
      body: 'private',
      nutrition: 'partner',
      cycle: 'private',
      dishRequest: 'shared',
    },
    repo: createFakeRepo(),
    ...overrides,
  };
}
