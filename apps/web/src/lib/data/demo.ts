/**
 * 演示数据源（DEMO 模式）
 *
 * 目的：在**没有数据库**的情况下也能把界面跑起来（首次 pnpm dev 即可看到完整 UI）。
 *
 * 切换真实数据：在 .env 里设 `DATA_SOURCE=database` 并配好 DATABASE_URL，
 * 之后所有读取都会走 Prisma（见 ./prisma.ts）。
 *
 * 这里的数据形状与 Prisma schema、@ash/ai 的 snapshot 类型完全一致，
 * 所以换成真实库时页面代码不需要任何改动。
 */

import type {
  AiRepository,
  CycleSnapshot,
  DailySummarySnapshot,
  ExerciseEnergyRequest,
  FoodSnapshot,
  MetabolicInputDay,
  MetabolicSnapshot as MetabolicSnapshotResult,
  NutritionSummarySnapshot,
  PantrySnapshot,
  ProfileSnapshot,
  RecipeSnapshot,
  RecordSnapshot,
  StrengthLiftSnapshot,
  TrendPoint,
  WorkoutSnapshot,
} from '@ash/ai';
import { buildMetabolicSnapshot } from '@ash/core/metabolism/index';
import { lastNDays, toIsoDate } from '@ash/core/format/index';
import { computePersonalRecords } from '@ash/core/training/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import type { DailyManualSnapshot, DishRequestSnapshot, MealLogEntry, WaterSummary } from './types.ts';

/* ------------------------------------------------------------------ */
/* 基础数据                                                            */
/* ------------------------------------------------------------------ */

export const DEMO_TODAY = toIsoDate(new Date());

export const demoProfile: ProfileSnapshot = {
  name: '我',
  gender: 'male',
  heightCm: 175,
  weightKg: 72.4,
  bodyFatPct: 19.5,
  ageYears: 30,
  activityLevel: 'moderate',
  goalType: 'cut',
  targetWeightKg: 69,
  aiMemory: {
    taste: ['清淡', '微辣'],
    avoid: ['香菜'],
    habit: '晚上 8 点后训练',
    equipment: ['杠铃', '哑铃', '可调卧推凳'],
  },
};

/** 体重序列（近 60 天，缓慢下降 + 轻微波动） */
export const demoWeightSeries: TrendPoint[] = lastNDays(60).map((date, index) => ({
  date,
  value: Math.round((74.2 - index * 0.03 + Math.sin(index / 4) * 0.25) * 10) / 10,
}));

/** 每日热量缺口（近 30 天） */
export const demoDeficitSeries: TrendPoint[] = lastNDays(30).map((date, index) => ({
  date,
  value: Math.round(300 + Math.cos(index / 3) * 180),
}));

export const demoDailySummary: DailySummarySnapshot = {
  date: DEMO_TODAY,
  steps: 8123,
  activeCalories: 486,
  caloriesBurned: 2310,
  sleepMin: 462,
  restingHr: 58,
  spo2: 97,
  stress: 34,
};

export const demoNutrition: NutritionSummarySnapshot = {
  date: DEMO_TODAY,
  kcal: 1508,
  protein: 104,
  fat: 52,
  carbs: 158,
  targetKcal: 2045,
  remainingKcal: 537,
};

/**
 * 首页热量卡的「手动补录」演示值。
 * intakeKcal 演示「饮食日记之外再补一笔」（与 demoNutrition.kcal 相加）；
 * exerciseKcal 演示「当天没有运动明细时手填的运动消耗」——
 * 演示数据里今天有一条 386 千卡的力量训练，所以首页会以记录汇总为准。
 */
export const demoDailyManual: DailyManualSnapshot = {
  date: DEMO_TODAY,
  intakeKcal: 260,
  exerciseKcal: 380,
};

export const demoWorkouts: WorkoutSnapshot[] = [
  {
    id: 101,
    sportType: 'strength_training',
    startAt: `${DEMO_TODAY}T19:10:00+08:00`,
    durationS: 3720,
    distanceKm: null,
    calories: 386,
    // 力量训练通常不记心率（手录）→ null，心率山脊会跳过这一天
    avgHr: null,
    maxHr: null,
    hrZones: null,
    trainEffect: null,
    trainLoad: 132,
    trainLoadLevel: null,
    recoverHours: null,
    volumeKg: 6480,
    source: 'manual',
  },
  {
    id: 102,
    sportType: 'climbing_machine',
    startAt: new Date(Date.now() - 86400000).toISOString(),
    durationS: 1500,
    distanceKm: null,
    calories: 210,
    avgHr: 138,
    maxHr: 156,
    // 五区间时长加总 = durationS（1500）
    hrZones: { warmup: 240, fat_burn: 480, aerobic: 600, anaerobic: 150, extreme: 30 },
    trainEffect: 2.6,
    trainLoad: 68,
    trainLoadLevel: 2,
    recoverHours: 8,
    volumeKg: 0,
    source: 'mifitness',
  },
  {
    id: 103,
    sportType: 'outdoor_running',
    startAt: new Date(Date.now() - 2 * 86400000).toISOString(),
    durationS: 1650,
    distanceKm: 5.02,
    calories: 318,
    avgHr: 152,
    maxHr: 171,
    // 加总 = 1650
    hrZones: { warmup: 180, fat_burn: 300, aerobic: 900, anaerobic: 240, extreme: 30 },
    trainEffect: 3.4,
    trainLoad: 86,
    trainLoadLevel: 3,
    recoverHours: 14,
    volumeKg: 0,
    source: 'mifitness',
  },
  {
    id: 104,
    sportType: 'rope_skipping',
    startAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    durationS: 900,
    distanceKm: null,
    calories: 168,
    avgHr: 145,
    maxHr: 168,
    // 加总 = 900
    hrZones: { warmup: 120, fat_burn: 240, aerobic: 420, anaerobic: 90, extreme: 30 },
    trainEffect: 3.0,
    trainLoad: 42,
    trainLoadLevel: 3,
    recoverHours: 10,
    volumeKg: 0,
    source: 'mifitness',
  },
  {
    id: 105,
    sportType: 'strength_training',
    startAt: new Date(Date.now() - 4 * 86400000).toISOString(),
    durationS: 3480,
    distanceKm: null,
    calories: 352,
    avgHr: null,
    maxHr: null,
    hrZones: null,
    trainEffect: null,
    trainLoad: 124,
    trainLoadLevel: null,
    recoverHours: null,
    volumeKg: 5980,
    source: 'manual',
  },
];

/** 用于容量 / PR / ACWR 计算的原始训练（与 demoWorkouts 对齐） */
export const demoWorkoutDetails: WorkoutForStats[] = [
  {
    id: 101,
    sportType: 'strength_training',
    startAt: `${DEMO_TODAY}T19:10:00+08:00`,
    durationS: 3720,
    trainLoad: 132,
    entries: [
      {
        exerciseId: 1,
        exerciseName: '杠铃卧推',
        sets: [
          { setIndex: 1, weightKg: 60, reps: 10, isWarmup: true },
          { setIndex: 2, weightKg: 95, reps: 6, rir: 2 },
          { setIndex: 3, weightKg: 95, reps: 6, rir: 1 },
          { setIndex: 4, weightKg: 90, reps: 8, rir: 1 },
        ],
      },
      {
        exerciseId: 3,
        exerciseName: '杠铃深蹲',
        sets: [
          { setIndex: 1, weightKg: 80, reps: 8, isWarmup: true },
          { setIndex: 2, weightKg: 120, reps: 6, rir: 2 },
          { setIndex: 3, weightKg: 120, reps: 6, rir: 1 },
          { setIndex: 4, weightKg: 120, reps: 5, rir: 0 },
        ],
      },
      {
        exerciseId: 8,
        exerciseName: '杠铃划船',
        sets: [
          { setIndex: 1, weightKg: 70, reps: 10, rir: 2 },
          { setIndex: 2, weightKg: 70, reps: 9, rir: 1 },
        ],
      },
    ],
  },
  {
    id: 105,
    sportType: 'strength_training',
    startAt: new Date(Date.now() - 4 * 86400000).toISOString(),
    durationS: 3480,
    trainLoad: 124,
    entries: [
      {
        exerciseId: 1,
        exerciseName: '杠铃卧推',
        sets: [
          { setIndex: 1, weightKg: 92, reps: 8, rir: 2 },
          { setIndex: 2, weightKg: 92, reps: 7, rir: 1 },
          { setIndex: 3, weightKg: 92, reps: 6, rir: 0 },
        ],
      },
      {
        exerciseId: 3,
        exerciseName: '杠铃深蹲',
        sets: [
          { setIndex: 1, weightKg: 115, reps: 6, rir: 2 },
          { setIndex: 2, weightKg: 115, reps: 6, rir: 2 },
          { setIndex: 3, weightKg: 115, reps: 6, rir: 1 },
        ],
      },
    ],
  },
];

export const demoRecipes: RecipeSnapshot[] = [
  {
    id: 1,
    slug: 'fan-qie-chao-dan',
    name: '番茄炒蛋',
    servings: 2,
    perServingKcal: 212,
    tags: ['清淡', '高蛋白'],
    lastMadeAt: new Date(Date.now() - 6 * 86400000).toISOString(),
  },
  {
    id: 2,
    slug: 'ji-xiong-rou-xi-lan-hua',
    name: '鸡胸肉炒西兰花',
    servings: 2,
    perServingKcal: 268,
    tags: ['高蛋白', '低卡'],
    lastMadeAt: new Date(Date.now() - 2 * 86400000).toISOString(),
  },
  {
    id: 3,
    slug: 'niu-rou-chao-qing-jiao',
    name: '牛肉炒青椒',
    servings: 2,
    perServingKcal: 305,
    tags: ['高蛋白'],
    lastMadeAt: null,
  },
  {
    id: 4,
    slug: 'mai-pian-niu-nai-zao-can',
    name: '燕麦牛奶早餐碗',
    servings: 1,
    perServingKcal: 386,
    tags: ['清淡', '早餐'],
    lastMadeAt: new Date(Date.now() - 86400000).toISOString(),
  },
  {
    id: 5,
    slug: 'fanzhou-suancai-tang',
    name: '番茄酸菜汤',
    servings: 3,
    perServingKcal: 96,
    tags: ['清淡', '低卡'],
    lastMadeAt: null,
  },
];

export const demoFoods: FoodSnapshot[] = [
  { id: 1, name: '鸡蛋', brand: null, category: '蛋类及制品', kcal100g: 144, protein100g: 13.3, fat100g: 8.8, saturatedFat100g: 2.5, carbs100g: 2.8, fiber100g: 0, sugar100g: 0, sodium100g: 131.5, cholesterol100g: 585, confidence: 'confirmed', micronutrients: [{ label: '钙', value: 56, unit: 'mg', group: '矿物质' }, { label: '维生素A', value: 234, unit: 'μg', group: '维生素' }] },
  { id: 2, name: '鸡胸肉', brand: null, category: '禽肉类及制品', kcal100g: 133, protein100g: 19.4, fat100g: 5, saturatedFat100g: 1.4, carbs100g: 2.5, fiber100g: 0, sugar100g: 0, sodium100g: 63.3, cholesterol100g: 82, confidence: 'confirmed', micronutrients: [{ label: '烟酸', value: 10.8, unit: 'mg', group: '维生素' }, { label: '硒', value: 10.5, unit: 'μg', group: '矿物质' }] },
  { id: 3, name: '米饭', brand: null, category: '谷类及制品', kcal100g: 116, protein100g: 2.6, fat100g: 0.3, saturatedFat100g: 0.1, carbs100g: 25.9, fiber100g: 0.3, sugar100g: 0, sodium100g: 2.5, cholesterol100g: 0, confidence: 'confirmed', micronutrients: [] },
  { id: 4, name: '西兰花', brand: null, category: '蔬菜类及制品', kcal100g: 36, protein100g: 4.1, fat100g: 0.6, saturatedFat100g: 0.1, carbs100g: 4.3, fiber100g: 1.6, sugar100g: 0, sodium100g: 18.8, cholesterol100g: 0, confidence: 'confirmed', micronutrients: [{ label: '维生素C', value: 51, unit: 'mg', group: '维生素' }, { label: '钙', value: 67, unit: 'mg', group: '矿物质' }] },
  { id: 5, name: '燕麦片', brand: null, category: '速食食品', kcal100g: 377, protein100g: 15, fat100g: 6.7, saturatedFat100g: 1.2, carbs100g: 61.6, fiber100g: 5.3, sugar100g: 0, sodium100g: 3.7, cholesterol100g: 0, confidence: 'confirmed', micronutrients: [{ label: '铁', value: 7, unit: 'mg', group: '矿物质' }] },
  { id: 6, name: '某品牌蛋白棒', brand: '示例品牌', category: null, kcal100g: 380, protein100g: 32, fat100g: 9, saturatedFat100g: null, carbs100g: 40, fiber100g: null, sugar100g: null, sodium100g: null, cholesterol100g: null, confidence: 'ai_estimated', micronutrients: [] },
];

export const demoPantry: PantrySnapshot[] = [
  { foodId: 1, name: '鸡蛋', quantity: 8, unit: '个', expireAt: new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10), daysToExpire: 6 },
  { foodId: 2, name: '鸡胸肉', quantity: 600, unit: '克', expireAt: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), daysToExpire: 2 },
  { foodId: 4, name: '西兰花', quantity: 400, unit: '克', expireAt: new Date(Date.now() + 1 * 86400000).toISOString().slice(0, 10), daysToExpire: 1 },
  { foodId: 100, name: '牛奶', quantity: 1, unit: '盒', expireAt: new Date(Date.now() + 12 * 86400000).toISOString().slice(0, 10), daysToExpire: 12 },
];

export const demoCycle: CycleSnapshot = {
  lastStart: new Date(Date.now() - 18 * 86400000).toISOString().slice(0, 10),
  avgCycleLength: 28,
  nextStart: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
  ovulation: new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10),
  fertileWindow: {
    start: new Date(Date.now() - 9 * 86400000).toISOString().slice(0, 10),
    end: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10),
  },
  currentPhase: 'luteal',
  daysUntilNext: 10,
};

export const demoDishRequests: DishRequestSnapshot[] = [
  {
    id: 1,
    dishName: '番茄炒蛋',
    status: 'pending',
    requesterName: '她',
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    description: null,
  },
  {
    id: 2,
    dishName: '燕麦牛奶早餐碗',
    status: 'done',
    requesterName: '她',
    createdAt: new Date(Date.now() - 3 * 86400000).toISOString(),
    description: null,
  },
  {
    id: 3,
    dishName: null,
    description: '想吃点清淡的减脂餐',
    status: 'pending',
    requesterName: '她',
    createdAt: new Date(Date.now() - 7200_000).toISOString(),
  },
];

/** 由原始训练算出个人纪录（复用 packages/core，保证与真实数据口径一致） */
export const demoRecords: RecordSnapshot[] = computePersonalRecords(demoWorkoutDetails).map((r) => ({
  type: r.type,
  exerciseName: r.exerciseName ?? null,
  value: r.value,
  unit: r.unit,
  achievedAt: r.achievedAt,
}));

/* ------------------------------------------------------------------ */
/* 饮食日志与饮水（饮食页用，规格 §C5 / §C8）                            */
/* ------------------------------------------------------------------ */

export const demoMealLogs: MealLogEntry[] = [
  {
    id: 1,
    mealType: 'breakfast',
    label: '燕麦牛奶早餐碗',
    portionLabel: '1 份',
    kcal: 386,
    protein: 18,
    fat: 9,
    carbs: 58,
    estimated: false,
    source: 'manual',
  },
  {
    id: 2,
    mealType: 'lunch',
    label: '鸡胸肉炒西兰花',
    portionLabel: '1 份',
    kcal: 268,
    protein: 34,
    fat: 9,
    carbs: 12,
    estimated: false,
    source: 'manual',
  },
  {
    id: 3,
    mealType: 'lunch',
    label: '米饭',
    portionLabel: '1 碗（150 克）',
    kcal: 174,
    protein: 4,
    fat: 0,
    carbs: 39,
    estimated: false,
    source: 'manual',
  },
  {
    id: 4,
    mealType: 'snack',
    label: '某品牌蛋白棒',
    portionLabel: '1 根（60 克）',
    kcal: 228,
    protein: 19,
    fat: 5,
    carbs: 24,
    estimated: true,
    source: 'photo',
  },
  {
    id: 5,
    mealType: 'dinner',
    label: '番茄炒蛋',
    portionLabel: '1 份',
    kcal: 212,
    protein: 14,
    fat: 13,
    carbs: 8,
    estimated: false,
    source: 'manual',
  },
  {
    id: 6,
    mealType: 'dinner',
    label: '米饭',
    portionLabel: '1 碗（150 克）',
    kcal: 174,
    protein: 4,
    fat: 0,
    carbs: 39,
    estimated: false,
    source: 'manual',
  },
];

export const demoWater: WaterSummary = {
  date: DEMO_TODAY,
  totalMl: 1200,
  targetMl: 2000,
  entries: [
    { id: 1, ml: 200, ts: `${DEMO_TODAY}T08:10:00+08:00` },
    { id: 2, ml: 200, ts: `${DEMO_TODAY}T10:30:00+08:00` },
    { id: 3, ml: 200, ts: `${DEMO_TODAY}T12:40:00+08:00` },
    { id: 4, ml: 200, ts: `${DEMO_TODAY}T15:20:00+08:00` },
    { id: 5, ml: 200, ts: `${DEMO_TODAY}T18:00:00+08:00` },
    { id: 6, ml: 200, ts: `${DEMO_TODAY}T20:15:00+08:00` },
  ],
};

/* ------------------------------------------------------------------ */
/* AME 演示快照（没有数据库时也真的算一次，保证 AI 工具可用）           */
/* ------------------------------------------------------------------ */

/**
 * 用演示数据现场跑一遍代谢标定，而不是写死一个数字。
 *
 * 这样演示模式下的 AI 输出与真实模式口径完全一致；万一引擎公式改了，
 * 演示数据会跟着变，不会出现"演示一个数、库里另一个数"的割裂。
 */
function buildDemoMetabolicDays(): MetabolicInputDay[] {
  const weightByDate = new Map(demoWeightSeries.map((p) => [p.date, p.value]));
  const deficitByDate = new Map(demoDeficitSeries.map((p) => [p.date, p.value]));

  const exerciseByDate = new Map<string, number>();
  for (const w of demoWorkouts) {
    const d = w.startAt.slice(0, 10);
    exerciseByDate.set(d, (exerciseByDate.get(d) ?? 0) + (w.calories ?? 0));
  }

  // 窗口以昨天结尾（含），29 天里取前 28 天
  return lastNDays(29)
    .slice(0, -1)
    .map((date) => ({
      date,
      // 摄入 = 目标 + 缺口，与 demoDeficitSeries 的口径自洽
      intakeKcal: (demoNutrition.targetKcal ?? 2045) + (deficitByDate.get(date) ?? 300),
      weightKg: weightByDate.get(date) ?? null,
      exerciseNetKcal: exerciseByDate.get(date) ?? 0,
      steps: demoDailySummary.steps,
    }));
}

/** 演示用的力量记录（从个人纪录导，单位 kg 的才算） */
function buildDemoStrengthLifts(): StrengthLiftSnapshot[] {
  return demoRecords
    .filter((r) => r.unit === 'kg' && r.exerciseName != null)
    .map((r) => ({ exerciseName: r.exerciseName, standardKey: null, oneRmKg: r.value }));
}

/** 演示快照缓存 */
let demoMetabolicSnapshotCache: MetabolicSnapshotResult | null = null;

/** 演示代谢快照（惰性算一次，模块内复用） */
export function getDemoMetabolicSnapshot(): MetabolicSnapshotResult {
  demoMetabolicSnapshotCache ??= buildMetabolicSnapshot({
    profile: {
      heightCm: demoProfile.heightCm,
      ageYears: demoProfile.ageYears,
      gender: demoProfile.gender === 'female' ? 'female' : 'male',
      bodyFatPct: demoProfile.bodyFatPct,
      declaredActivityLevel: demoProfile.activityLevel as never,
      goalType: demoProfile.goalType as never,
      targetWeightKg: demoProfile.targetWeightKg,
    },
    days: buildDemoMetabolicDays(),
    latestWeightKg: demoProfile.weightKg,
    restingHr: demoDailySummary.restingHr,
    lifts: buildDemoStrengthLifts(),
    // 演示数据没有"设备报告 vs 模型估算"的历史对照，学不出个人系数
    personalFactor: null,
  });
  return demoMetabolicSnapshotCache;
}

/* ------------------------------------------------------------------ */
/* AI 数据端口实现（演示）                                             */
/* ------------------------------------------------------------------ */

export function createDemoAiRepository(): AiRepository {
  return {
    async getProfile() {
      return demoProfile;
    },
    async getDailySummary(_userId, date) {
      return { ...demoDailySummary, date };
    },
    async listWorkouts(_userId, from, to, sport) {
      return demoWorkouts.filter(
        (w) => w.startAt.slice(0, 10) >= from && w.startAt.slice(0, 10) <= to && (!sport || w.sportType === sport),
      );
    },
    async getNutritionSummary(_userId, date) {
      return { ...demoNutrition, date };
    },
    async searchRecipes(query, tags, limit) {
      return demoRecipes
        .filter((r) => (query ? r.name.includes(query) || r.tags.some((t) => t.includes(query)) : true))
        .filter((r) => (tags?.length ? tags.some((t) => r.tags.includes(t)) : true))
        .slice(0, limit);
    },
    async searchFoods(query, limit) {
      return demoFoods.filter((f) => f.name.includes(query) || (query.includes(f.name) && f.name.length > 1)).slice(0, limit);
    },
    async listPantry(_userId, _householdId, expiringWithinDays) {
      if (expiringWithinDays == null) return demoPantry;
      return demoPantry.filter((p) => (p.daysToExpire ?? 999) <= expiringWithinDays);
    },
    async getCycle() {
      return demoCycle;
    },
    async getRecords() {
      return demoRecords;
    },
    async getTrend(_userId, metric, days) {
      if (metric === 'weight') return demoWeightSeries.slice(-days);
      if (metric === 'calorie_deficit') return demoDeficitSeries.slice(-days);
      if (metric === 'workout_volume') {
        return lastNDays(days).map((date, index) => ({ date, value: index % 3 === 0 ? 6480 : 0 }));
      }
      return lastNDays(days).map((date) => ({ date, value: 8000 }));
    },

    /* ---- AME 代谢引擎 ---- */
    async getMetabolicSnapshot() {
      return getDemoMetabolicSnapshot();
    },
    async getMetabolicInputs() {
      return buildDemoMetabolicDays();
    },
    async getStrengthLifts() {
      return buildDemoStrengthLifts();
    },
    async getExerciseEnergyRequest(_userId, workoutId) {
      const w = demoWorkouts.find((x) => x.id === workoutId);
      if (!w) return null;
      const request: ExerciseEnergyRequest = {
        weightKg: demoProfile.weightKg ?? 70,
        workout: {
          id: w.id,
          sportType: w.sportType,
          startAt: w.startAt,
          durationS: w.durationS,
          avgHr: w.avgHr,
          maxHr: w.maxHr,
          distanceKm: w.distanceKm,
          calories: w.calories,
          hrZones: w.hrZones ?? null,
          volumeKg: 0,
          source: w.source,
        },
        profile: demoProfile,
        adaptedBmrKcal: getDemoMetabolicSnapshot().adaptedBmrKcal,
        restingHr: demoDailySummary.restingHr,
        maxHrRef: null,
        personalFactor: null,
      };
      return request;
    },
    async recomputeMetabolicSnapshot() {
      // 演示数据是静态的，重算结果不变，直接返回同一份
      return getDemoMetabolicSnapshot();
    },

    // 演示模式下写操作只记录日志，不真的落库
    async insertWorkout() {
      return 9001;
    },
    async insertExerciseSets() {
      return 9002;
    },
    async insertMeal() {
      return 9003;
    },
    async insertFood() {
      return 9004;
    },
    async insertRecipe() {
      return 9005;
    },
    async insertShoppingItems() {
      return 9006;
    },
    async updatePantry() {
      return 9007;
    },
    async insertDishRequest() {
      return 9008;
    },
    async insertCycleLog() {
      return 9009;
    },
    async upsertGoal() {
      return 9010;
    },
    async updatePlan() {
      return 9011;
    },
    async undoLast() {
      return { ok: false, table: null, message: '演示模式不会真的写库，因此没有可撤销的变更' };
    },
  };
}
