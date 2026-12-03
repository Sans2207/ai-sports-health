/**
 * Prisma 数据访问实现（真实数据路径）
 *
 * 启用条件：`.env` 里 `DATA_SOURCE=database` 且 `DATABASE_URL` 已配置，
 * 并且执行过 `prisma generate` + `prisma migrate deploy`。
 *
 * 两个实现：
 *  - getPrismaSnapshotRepository()：给页面用的只读聚合
 *  - getPrismaAiRepository()：给 AI 工具用的读写端口（写操作会落 audit_log）
 *
 * 口径约定（与 packages/core 保持一致）：
 *  - 运动容量 = Σ(重量 × 次数)，跳过热身组
 *  - 「当日」按用户时区的自然日（这里服务端即用户时区，两人自用足够）
 */

import { calcAge } from '@ash/core/body/index';
import { computePersonalRecords } from '@ash/core/training/index';
import { foodNutrientRows } from '@ash/core/nutrition/index';
import { predictCycle } from '@ash/core/cycle/index';
import type { WorkoutForStats } from '@ash/core/domain/index';
import type {
  AiRepository,
  CycleSnapshot,
  DailySummarySnapshot,
  FoodSnapshot,
  NutritionSummarySnapshot,
  PantrySnapshot,
  ProfileSnapshot,
  RecipeSnapshot,
  RecordSnapshot,
  TrendPoint,
  WorkoutSnapshot,
} from '@ash/ai';
import type { DashboardData, NutritionPageData, WorkoutListResult } from './index.ts';
import type { MealLogEntry, WaterSummary } from './types.ts';
import { autoIngestFoods } from '@/lib/foods/auto-ingest';
import { linkRecipeSteps, mapIngredientCreate } from '@/lib/recipes/persist';

/* ------------------------------------------------------------------ */
/* 通用：延迟加载 Prisma Client                                        */
/* ------------------------------------------------------------------ */

async function db() {
  const mod = await import('@ash/db');
  return mod.prisma;
}

/**
 * 当前用户（id + 家庭组）。
 *
 * ⚠️ 必须复用 `resolveUserId()`，不能自己"取 id 最小的账号"：
 * 页面读取与 API 写入必须认**同一个身份**。早先这里直接取第一个账号，
 * 而接口侧走的是 `resolveUserId()`（会话 Cookie → DEFAULT_USER_EMAIL → 第一个账号）；
 * 开发环境设了 `DEFAULT_USER_EMAIL=test-owner@ash.local` 时两边会指向不同用户，
 * 表现为「接口保存成功，但刷新首页数字不变」（手动录入、体测、饮食日志都会中招）。
 */
async function currentUserRow(): Promise<{ id: number; householdId: number | null } | null> {
  const prisma = await db();
  const { resolveUserId } = await import('@/lib/auth/session');
  const userId = await resolveUserId();

  if (userId != null) {
    const user = await prisma.user.findUnique({
      where: { id: BigInt(userId) },
      select: { id: true, householdId: true },
    });
    if (user) {
      return { id: Number(user.id), householdId: user.householdId ? Number(user.householdId) : null };
    }
  }

  // 兜底：强制登录模式且无会话（调用方一般已拦截），或指定账号不存在
  const fallback = await prisma.user.findFirst({
    where: { deletedAt: null },
    orderBy: { id: 'asc' },
    select: { id: true, householdId: true },
  });
  return fallback
    ? { id: Number(fallback.id), householdId: fallback.householdId ? Number(fallback.householdId) : null }
    : null;
}

/** 当前用户 id（0 = 库里没有任何账号） */
async function currentUserId(): Promise<number> {
  return (await currentUserRow())?.id ?? 0;
}

function dayRange(date: string): { gte: Date; lt: Date } {
  const [y, m, d] = date.split('-').map(Number);
  const start = new Date(y!, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
  const end = new Date(start.getTime());
  end.setDate(end.getDate() + 1);
  return { gte: start, lt: end };
}

/* ------------------------------------------------------------------ */
/* 只读聚合                                                           */
/* ------------------------------------------------------------------ */

export async function getPrismaSnapshotRepository() {
  return {
    async getDashboard(today: string): Promise<DashboardData> {
      const prisma = await db();
      const userId = await currentUserId();
      const householdId = await currentHouseholdId();

      const [profileRow, measurement, daily, meals, workouts, workDetails, pantry, dishRequests, weights, cycleLogs, recipes, manualEntry] =
        await Promise.all([
          prisma.profile.findUnique({ where: { userId: BigInt(userId) } }),
          prisma.bodyMeasurement.findFirst({
            where: { userId: BigInt(userId) },
            orderBy: { date: 'desc' },
          }),
          prisma.dailySummary.findUnique({
            where: { userId_date: { userId: BigInt(userId), date: new Date(today) } },
          }),
          prisma.mealLog.findMany({
            where: { userId: BigInt(userId), date: new Date(today), deletedAt: null },
          }),
          prisma.workoutSession.findMany({
            where: { userId: BigInt(userId), deletedAt: null },
            orderBy: { startAt: 'desc' },
            take: 30,
          }),
          prisma.workoutSession.findMany({
            where: { userId: BigInt(userId), deletedAt: null, sportType: 'strength_training' },
            orderBy: { startAt: 'desc' },
            take: 60,
            include: { entries: { include: { sets: true } } },
          }),
          prisma.pantryItem.findMany({ where: { householdId: BigInt(householdId) } }),
          prisma.dishRequest.findMany({
            where: { status: { in: ['pending', 'accepted', 'cooking'] } },
            orderBy: { createdAt: 'desc' },
            take: 10,
          }),
          prisma.bodyMeasurement.findMany({
            where: { userId: BigInt(userId) },
            orderBy: { date: 'asc' },
            take: 180,
          }),
          prisma.cycleLog.findMany({ where: { userId: BigInt(userId) }, orderBy: { startDate: 'asc' } }),
          prisma.recipe.findMany({
            where: { householdId: BigInt(householdId), deletedAt: null },
            include: { tags: true, nutrition: true },
            orderBy: { updatedAt: 'desc' },
            take: 30,
          }),
          // 首页热量卡的手动补录（今日已吃补充 / 今日运动消耗）
          prisma.dailyManualEntry.findUnique({
            where: { userId_date: { userId: BigInt(userId), date: new Date(today) } },
          }),
        ]);

      const nutritionTotals = meals.reduce(
        (acc, meal) => ({
          kcal: acc.kcal + (meal.kcal ?? 0),
          protein: acc.protein + (meal.protein ?? 0),
          fat: acc.fat + (meal.fat ?? 0),
          carbs: acc.carbs + (meal.carbs ?? 0),
        }),
        { kcal: 0, protein: 0, fat: 0, carbs: 0 },
      );

      const profile = mapProfile(profileRow, measurement?.weightKg ?? undefined);
      /**
       * ⚠️ 2026-10-23：给统计用的训练明细补上 `volumeKg`。
       * `workDetails` 原来的用途只是算 PR / ACWR，所以没带容量；
       * 但轻量列表 `workouts` 又算不出容量（查询里没有 sets）。
       * 在这里补一次，下面用 `attachVolume()` 回填给列表 ——
       * 否则首页「容量 X 吨」会永远是 0（见 computeVolumeKg 的注释）。
       */
      const detailsForRecords = workDetails.map((row) => ({
        ...mapWorkoutForStats(row),
        volumeKg: computeVolumeKg(row.entries),
      }));

      // PantryItem 在 schema 里只有裸外键（没建到 Food / Unit 的关系）→ 批量取名，避免 N+1。
      // 与 AI 仓库的 listPantry 同一套做法；此前这里直接硬编码成「食材 #<id>」，
      // 结果首页「冰箱临期」显示的是编号而不是菜名。
      const pantryFoodIds = [...new Set(pantry.map((p) => p.foodId))];
      const pantryUnitIds = [
        ...new Set(pantry.map((p) => p.unitId).filter((id): id is bigint => id != null)),
      ];
      const [pantryFoods, pantryUnits] = await Promise.all([
        pantryFoodIds.length > 0
          ? prisma.food.findMany({ where: { id: { in: pantryFoodIds } }, select: { id: true, name: true } })
          : Promise.resolve([]),
        pantryUnitIds.length > 0
          ? prisma.unit.findMany({ where: { id: { in: pantryUnitIds } }, select: { id: true, name: true } })
          : Promise.resolve([]),
      ]);
      const pantryFoodName = new Map(pantryFoods.map((f) => [Number(f.id), f.name]));
      const pantryUnitName = new Map(pantryUnits.map((u) => [Number(u.id), u.name]));

      const cycle = cycleLogs.length > 0 ? mapCycle(cycleLogs) : null;

      return {
        dataSource: 'database',
        today,
        profile,
        daily: daily ? mapDailySummary(daily) : null,
        nutrition: {
          date: today,
          kcal: Math.round(nutritionTotals.kcal),
          protein: Math.round(nutritionTotals.protein),
          fat: Math.round(nutritionTotals.fat),
          carbs: Math.round(nutritionTotals.carbs),
          targetKcal: null,
          remainingKcal: null,
        },
        manual: {
          date: today,
          intakeKcal: manualEntry?.intakeKcal ?? null,
          exerciseKcal: manualEntry?.exerciseKcal ?? null,
        },
        workouts: attachVolume(workouts.map(mapWorkout), detailsForRecords),
        pantry: pantry.map((item) => ({
          foodId: Number(item.foodId),
          name: pantryFoodName.get(Number(item.foodId)) ?? `食材 #${item.foodId}`,
          quantity: item.quantity,
          unit: item.unitId != null ? (pantryUnitName.get(Number(item.unitId)) ?? null) : null,
          expireAt: item.expireAt ? item.expireAt.toISOString().slice(0, 10) : null,
          daysToExpire: item.expireAt
            ? Math.round((item.expireAt.getTime() - Date.now()) / 86400000)
            : null,
        })),
        dishRequests: dishRequests.map((dish) => ({
          id: Number(dish.id),
          dishName: null,
          description: dish.description,
          status: dish.status as never,
          requesterName: '她',
          createdAt: dish.createdAt.toISOString(),
        })),
        weightSeries: weights
          .filter((m) => m.weightKg != null)
          .map((m) => ({ date: m.date.toISOString().slice(0, 10), value: m.weightKg as number })),
        records: computePersonalRecords(detailsForRecords).map((r) => ({
          type: r.type,
          exerciseName: r.exerciseName ?? null,
          value: r.value,
          unit: r.unit,
          achievedAt: r.achievedAt,
        })),
        cycle,
        recipes: recipes.map((recipe) => ({
          id: Number(recipe.id),
          slug: recipe.slug,
          name: recipe.name,
          servings: recipe.servings,
          perServingKcal: recipe.nutrition?.perServingKcal ?? null,
          tags: recipe.tags.map((t) => t.name),
          lastMadeAt: recipe.lastMadeAt ? recipe.lastMadeAt.toISOString() : null,
        })),
      };
    },
  };
}

async function currentHouseholdId(): Promise<number> {
  return (await currentUserRow())?.householdId ?? 1;
}

/* ------------------------------------------------------------------ */
/* 映射：Prisma 行 → 界面快照                                          */
/* ------------------------------------------------------------------ */

function mapProfile(row: Awaited<ReturnType<Awaited<ReturnType<typeof db>>['profile']['findUnique']>>, weightKg?: number): ProfileSnapshot {
  if (!row) {
    return {
      name: '未设置',
      gender: 'male',
      heightCm: 170,
      weightKg: weightKg ?? null,
      bodyFatPct: null,
      ageYears: 30,
      activityLevel: 'moderate',
      goalType: 'maintain',
      targetWeightKg: null,
      aiMemory: {},
    };
  }

  return {
    name: '我',
    gender: row.gender,
    heightCm: row.heightCm,
    weightKg: weightKg ?? null,
    bodyFatPct: row.bodyFatPct,
    ageYears: calcAge(row.birthdate),
    activityLevel: row.activityLevel,
    goalType: row.goalType,
    targetWeightKg: row.targetWeightKg,
    aiMemory: (row.aiMemory as Record<string, unknown>) ?? {},
  };
}

function mapDailySummary(row: {
  date: Date;
  steps: number | null;
  activeCalories: number | null;
  caloriesBurned: number | null;
  sleepMin: number | null;
  restingHr: number | null;
  spo2: number | null;
  stress: number | null;
}): DailySummarySnapshot {
  return {
    date: row.date.toISOString().slice(0, 10),
    steps: row.steps,
    activeCalories: row.activeCalories,
    caloriesBurned: row.caloriesBurned,
    sleepMin: row.sleepMin,
    restingHr: row.restingHr,
    spo2: row.spo2,
    stress: row.stress,
  };
}

function mapWorkout(row: {
  id: bigint;
  sportType: string;
  startAt: Date;
  durationS: number | null;
  distanceKm: number | null;
  calories: number | null;
  avgHr: number | null;
  maxHr?: number | null;
  hrZones?: unknown;
  trainEffect?: number | null;
  trainLoad: number | null;
  trainLoadLevel?: number | null;
  recoverHours?: number | null;
  source: string;
}): WorkoutSnapshot {
  return {
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt.toISOString(),
    durationS: row.durationS,
    distanceKm: row.distanceKm,
    calories: row.calories,
    avgHr: row.avgHr,
    maxHr: row.maxHr ?? null,
    hrZones: normalizeHrZones(row.hrZones),
    trainEffect: row.trainEffect ?? null,
    trainLoad: row.trainLoad,
    trainLoadLevel: row.trainLoadLevel ?? null,
    recoverHours: row.recoverHours ?? null,
    volumeKg: 0,
    source: row.source,
  };
}

/**
 * 从嵌套的 entries/sets 算出训练容量（kg）。
 *
 * ── 为什么需要这个函数（2026-10-23 修 bug）─────────────────────────
 * `getDashboard` 里对训练的查询是**两条不同的路径**：
 *   · `workouts`     —— 轻量查询，**不带 entries/sets**，只为列表渲染（最近 30 条）
 *   · `workDetails`  —— 重量查询，带 entries+sets，用于算 PR / ACWR（最近 60 条力量训练）
 * 而列表渲染用的 `mapWorkout()` 把 `volumeKg` **写死成 0** ——
 * 于是首页「容量 X 吨」永远是 0，无论库里导入了多少训练。
 *
 * 这里把容量计算抽成一个函数，让两条路径共用同一套口径，
 * 上层再用 `attachVolume()` 把 `workDetails` 算出的容量回填到轻量列表上。
 */
function computeVolumeKg(entries: Array<{ sets: Array<{ weightKg: number | null; reps: number | null; isWarmup: boolean }> }>): number {
  let total = 0;
  for (const entry of entries) {
    for (const set of entry.sets) {
      // 热身组不计入容量：它的重量/次数不代表训练刺激，算进去会虚高
      if (set.isWarmup) continue;
      total += (set.weightKg ?? 0) * (set.reps ?? 0);
    }
  }
  return Math.round(total);
}

/**
 * 把「重量查询算出的容量」回填到轻量列表上（按 id 对齐）。
 *
 * 这样首页的「本周 N 次训练 · 容量 X 吨」才与肌肉热力图、
 * 运动详情页用的是同一份容量，不会出现「热力图有色、统计却是 0 吨」的自相矛盾。
 */
function attachVolume(
  items: WorkoutSnapshot[],
  details: Array<WorkoutForStats & { volumeKg?: number }>,
): WorkoutSnapshot[] {
  if (details.length === 0) return items;
  const byId = new Map(details.map((d) => [d.id, d.volumeKg ?? 0]));
  return items.map((item) => {
    const v = byId.get(item.id);
    return v != null && v > 0 ? { ...item, volumeKg: v } : item;
  });
}

/** 心率区间是 Json 列，取出来要兜住形状（旧数据可能缺键） */
function normalizeHrZones(
  input: unknown,
): { warmup: number; fat_burn: number; aerobic: number; anaerobic: number; extreme: number } | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const num = (key: string): number => {
    const value = raw[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  const zones = {
    warmup: num('warmup'),
    fat_burn: num('fat_burn'),
    aerobic: num('aerobic'),
    anaerobic: num('anaerobic'),
    extreme: num('extreme'),
  };
  const total = zones.warmup + zones.fat_burn + zones.aerobic + zones.anaerobic + zones.extreme;
  return total > 0 ? zones : null;
}

/** 把 Prisma 的嵌套训练记录转成 packages/core 需要的形状 */export function mapWorkoutForStats(row: {
  id: bigint;
  sportType: string;
  startAt: Date;
  durationS: number | null;
  sportType2?: never;
  trainLoad?: number | null;
  calories?: number | null;
  entries: Array<{
    exerciseId: bigint | null;
    order: number;
    sets: Array<{
      setIndex: number;
      weightKg: number | null;
      reps: number | null;
      rir: number | null;
      restS: number | null;
      isWarmup: boolean;
      setType: string;
    }>;
  }>;
}): WorkoutForStats {
  return {
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt,
    durationS: row.durationS,
    trainLoad: row.trainLoad ?? null,
    calories: row.calories ?? null,
    entries: row.entries.map((entry) => ({
      exerciseId: entry.exerciseId ? Number(entry.exerciseId) : null,
      order: entry.order,
      sets: entry.sets.map((set) => ({
        setIndex: set.setIndex,
        weightKg: set.weightKg,
        reps: set.reps,
        rir: set.rir,
        restS: set.restS,
        isWarmup: set.isWarmup,
        setType: set.setType,
      })),
    })),
  };
}

function mapCycle(rows: Array<{ startDate: Date; endDate: Date | null }>): CycleSnapshot {
  const prediction = predictCycle(
    rows.map((r) => ({
      startDate: r.startDate.toISOString().slice(0, 10),
      endDate: r.endDate ? r.endDate.toISOString().slice(0, 10) : null,
    })),
  );
  return {
    lastStart: prediction.lastStart,
    avgCycleLength: prediction.avgCycleLength,
    nextStart: prediction.nextStart,
    ovulation: prediction.ovulation,
    fertileWindow: prediction.fertileWindow,
    currentPhase: prediction.currentPhase,
    daysUntilNext: prediction.daysUntilNext,
  };
}

/* ------------------------------------------------------------------ */
/* 运动记录列表                                                        */
/* ------------------------------------------------------------------ */

/**
 * 运动记录列表（含总条数）。
 * 不带 select，取全字段 —— 列表要显示心率区间 / 训练效果 / 负荷等级，
 * 这些都是 workout_session 上的列（首页那份只取 30 条是为了首屏速度）。
 */
export async function getPrismaWorkoutList(limit: number): Promise<WorkoutListResult> {
  const prisma = await db();
  const userId = await currentUserId();
  const where = { userId: BigInt(userId), deletedAt: null };

  const [total, rows] = await Promise.all([
    prisma.workoutSession.count({ where }),
    prisma.workoutSession.findMany({ where, orderBy: { startAt: 'desc' }, take: limit }),
  ]);

  return { items: rows.map(mapWorkout), total };
}

/* ------------------------------------------------------------------ */
/* 饮食页聚合                                                          */
/* ------------------------------------------------------------------ */

export async function getPrismaNutritionPage(today: string): Promise<NutritionPageData> {
  const prisma = await db();
  const userId = await currentUserId();

  const [profileRow, measurement, meals, waterRows] = await Promise.all([
    prisma.profile.findUnique({ where: { userId: BigInt(userId) } }),
    prisma.bodyMeasurement.findFirst({ where: { userId: BigInt(userId) }, orderBy: { date: 'desc' } }),
    prisma.mealLog.findMany({
      where: { userId: BigInt(userId), date: new Date(today), deletedAt: null },
      orderBy: { id: 'asc' },
    }),
    prisma.waterLog.findMany({
      where: { userId: BigInt(userId), date: new Date(today) },
      orderBy: { ts: 'asc' },
    }),
  ]);

  // MealLog 同样只有裸外键（recipe_id / food_id），批次取名，避免每条一查。
  // 取不到名时才退回「菜谱 #id / 食材 #id」，并且那只是兜底，不是常态显示。
  const mealRecipeIds = [
    ...new Set(meals.map((m) => m.recipeId).filter((id): id is bigint => id != null)),
  ];
  const mealFoodIds = [
    ...new Set(meals.map((m) => m.foodId).filter((id): id is bigint => id != null)),
  ];
  const [mealRecipes, mealFoods] = await Promise.all([
    mealRecipeIds.length > 0
      ? prisma.recipe.findMany({ where: { id: { in: mealRecipeIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    mealFoodIds.length > 0
      ? prisma.food.findMany({ where: { id: { in: mealFoodIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  const mealRecipeName = new Map(mealRecipes.map((r) => [Number(r.id), r.name]));
  const mealFoodName = new Map(mealFoods.map((f) => [Number(f.id), f.name]));

  const mealEntries: MealLogEntry[] = meals.map((meal) => ({
    id: Number(meal.id),
    mealType: meal.mealType as MealLogEntry['mealType'],
    label:
      meal.note ??
      (meal.recipeId != null
        ? (mealRecipeName.get(Number(meal.recipeId)) ?? `菜谱 #${meal.recipeId}`)
        : meal.foodId != null
          ? (mealFoodName.get(Number(meal.foodId)) ?? `食材 #${meal.foodId}`)
          : '这一餐'),
    portionLabel: meal.servings ? `${meal.servings} 份` : meal.grams ? `${meal.grams} 克` : '1 份',
    kcal: Math.round(meal.kcal ?? 0),
    protein: meal.protein,
    fat: meal.fat,
    carbs: meal.carbs,
    estimated: meal.source === 'ai' || meal.source === 'photo',
    source: meal.source,
  }));

  const water: WaterSummary = {
    date: today,
    totalMl: waterRows.reduce((sum, row) => sum + row.ml, 0),
    targetMl: 2000,
    entries: waterRows.map((row) => ({ id: Number(row.id), ml: row.ml, ts: row.ts.toISOString() })),
  };

  return {
    dataSource: 'database',
    today,
    profile: mapProfile(profileRow, measurement?.weightKg ?? undefined),
    meals: mealEntries,
    water,
  };
}

/* ------------------------------------------------------------------ */
/* AI 读写端口                                                        */
/* ------------------------------------------------------------------ */

export async function getPrismaAiRepository(): Promise<AiRepository> {
  const prisma = await db();

  /**
   * 写操作统一包装：执行 + 落 audit_log（规格 §8.2 护栏②）
   *
   * ⚠️ 快照不是可选装饰：
   *   - insert  → 撤销 = 删除该行，不需要 before
   *   - delete  → 撤销 = 用 before 快照插回，**before 必须有**
   *   - update  → 撤销 = 用 before 快照整行回写，**before 必须有**
   *   （SQL 侧的 fn_audit_rollback 会在 before_data 缺失时直接拒绝，
   *     宁可"撤销失败"也不要整行写成 NULL）
   *
   * 多行联动变更（一次改多个槽位）用 `planSlots` 快照，由 fn_restore_plan_slots 整体还原。
   */
  async function withAudit(
    userId: number,
    tableName: string,
    action: 'insert' | 'update' | 'delete',
    actor: 'ai' | 'user',
    fn: () => Promise<bigint>,
    snapshots?: {
      before?: unknown;
      after?: unknown;
      /** 计划槽位这类"多行图"的整体快照（JSON 可序列化） */
      planSlots?: { planId: number; slots: unknown[] };
    },
  ): Promise<number> {
    const recordId = await fn();

    await prisma.auditLog.create({
      data: {
        userId: BigInt(userId),
        actor,
        tableName,
        recordId,
        action,
        beforeData:
          snapshots?.before !== undefined
            ? (snapshots.before as never)
            : snapshots?.planSlots
              ? ({ __kind: 'plan_slots', ...snapshots.planSlots } as never)
              : undefined,
        afterData:
          snapshots?.after !== undefined
            ? (snapshots.after as never)
            : snapshots?.planSlots
              ? ({ __kind: 'plan_slots', ...snapshots.planSlots } as never)
              : ({ source: actor } as never),
      },
    });

    return Number(recordId);
  }

  return {
    async getProfile(userId) {
      const row = await prisma.profile.findUnique({ where: { userId: BigInt(userId) } });
      const latest = await prisma.bodyMeasurement.findFirst({
        where: { userId: BigInt(userId) },
        orderBy: { date: 'desc' },
      });
      return mapProfile(row, latest?.weightKg ?? undefined);
    },

    async getDailySummary(userId, date) {
      const row = await prisma.dailySummary.findUnique({
        where: { userId_date: { userId: BigInt(userId), date: new Date(date) } },
      });
      return row ? mapDailySummary(row) : null;
    },

    async listWorkouts(userId, from, to, sport) {
      const rows = await prisma.workoutSession.findMany({
        where: {
          userId: BigInt(userId),
          deletedAt: null,
          startAt: { gte: dayRange(from).gte, lt: dayRange(to).lt },
          ...(sport ? { sportType: sport } : {}),
        },
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'desc' },
      });

      return rows.map((row) => {
        const volume = (row.entries ?? []).reduce(
          (sum, entry) =>
            sum +
            entry.sets.reduce(
              (s2, set) => s2 + (set.isWarmup ? 0 : (set.weightKg ?? 0) * (set.reps ?? 0)),
              0,
            ),
          0,
        );
        return { ...mapWorkout(row), volumeKg: Math.round(volume) };
      });
    },

    async getNutritionSummary(userId, date) {
      const meals = await prisma.mealLog.findMany({
        where: { userId: BigInt(userId), date: new Date(date), deletedAt: null },
      });

      const totals = meals.reduce(
        (acc, meal) => ({
          kcal: acc.kcal + (meal.kcal ?? 0),
          protein: acc.protein + (meal.protein ?? 0),
          fat: acc.fat + (meal.fat ?? 0),
          carbs: acc.carbs + (meal.carbs ?? 0),
        }),
        { kcal: 0, protein: 0, fat: 0, carbs: 0 },
      );

      return {
        date,
        kcal: Math.round(totals.kcal),
        protein: Math.round(totals.protein),
        fat: Math.round(totals.fat),
        carbs: Math.round(totals.carbs),
        targetKcal: null,
        remainingKcal: null,
      } satisfies NutritionSummarySnapshot;
    },

    async searchRecipes(query, tags, limit) {
      const rows = await prisma.recipe.findMany({
        where: {
          deletedAt: null,
          ...(query
            ? { OR: [{ name: { contains: query } }, { aliases: { has: query } }] }
            : {}),
          ...(tags?.length ? { tags: { some: { name: { in: tags } } } } : {}),
        },
        include: { tags: true, nutrition: true },
        take: limit,
        orderBy: { updatedAt: 'desc' },
      });

      return rows.map(
        (row): RecipeSnapshot => ({
          id: Number(row.id),
          slug: row.slug,
          name: row.name,
          servings: row.servings,
          perServingKcal: row.nutrition?.perServingKcal ?? null,
          tags: row.tags.map((t) => t.name),
          lastMadeAt: row.lastMadeAt ? row.lastMadeAt.toISOString() : null,
        }),
      );
    },

    async searchFoods(query, limit) {
      const rows = await prisma.food.findMany({
        where: {
          deletedAt: null,
          OR: [{ name: { contains: query } }, { aliases: { some: { alias: { contains: query } } } }],
        },
        take: limit,
      });

      return rows.map(
        (row): FoodSnapshot => ({
          id: Number(row.id),
          name: row.name,
          brand: row.brand,
          category: row.category,
          kcal100g: row.kcal100g,
          protein100g: row.protein100g,
          fat100g: row.fat100g,
          saturatedFat100g: row.saturatedFat100g,
          carbs100g: row.carbs100g,
          fiber100g: row.fiber100g,
          sugar100g: row.sugar100g,
          sodium100g: row.sodium100g,
          cholesterol100g: row.cholesterol100g,
          // 只把面板里「有值」的项目喂给模型：中国食物成分表一条有 30+ 项，
          // 全塞进上下文既贵又多是「未检测」，反而干扰判断。
          micronutrients: foodNutrientRows(row)
            .filter((r) => r.store === 'panel' && r.value != null)
            .map((r) => ({ label: r.label, value: r.value as number, unit: r.unit, group: r.group })),
          confidence: row.confidence,
        }),
      );
    },

    async listPantry(_userId, householdId, expiringWithinDays) {
      const rows = await prisma.pantryItem.findMany({
        where: {
          householdId: BigInt(householdId),
          ...(expiringWithinDays != null
            ? { expireAt: { lte: new Date(Date.now() + expiringWithinDays * 86400000) } }
            : {}),
        },
        orderBy: { expireAt: 'asc' },
      });

      // PantryItem 没有到 Food / Unit 的关系，只有裸外键 → 单独批量取名，避免 N+1
      const foodIds = [...new Set(rows.map((r) => r.foodId))];
      const unitIds = [...new Set(rows.map((r) => r.unitId).filter((id): id is bigint => id != null))];
      const [foods, units] = await Promise.all([
        foodIds.length > 0
          ? prisma.food.findMany({ where: { id: { in: foodIds } }, select: { id: true, name: true } })
          : Promise.resolve([]),
        unitIds.length > 0
          ? prisma.unit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true } })
          : Promise.resolve([]),
      ]);
      const foodName = new Map(foods.map((f) => [Number(f.id), f.name]));
      const unitName = new Map(units.map((u) => [Number(u.id), u.name]));

      return rows.map(
        (row): PantrySnapshot => ({
          foodId: Number(row.foodId),
          name: foodName.get(Number(row.foodId)) ?? `食材 #${row.foodId}`,
          quantity: row.quantity,
          unit: row.unitId != null ? (unitName.get(Number(row.unitId)) ?? null) : null,
          expireAt: row.expireAt ? row.expireAt.toISOString().slice(0, 10) : null,
          daysToExpire: row.expireAt
            ? Math.round((row.expireAt.getTime() - Date.now()) / 86400000)
            : null,
        }),
      );
    },

    async getCycle(userId) {
      const rows = await prisma.cycleLog.findMany({
        where: { userId: BigInt(userId) },
        orderBy: { startDate: 'asc' },
      });
      return rows.length > 0 ? mapCycle(rows) : null;
    },

    async getRecords(userId) {
      const rows = await prisma.workoutSession.findMany({
        where: { userId: BigInt(userId), deletedAt: null, sportType: 'strength_training' },
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'desc' },
        take: 100,
      });

      return computePersonalRecords(rows.map(mapWorkoutForStats)).map(
        (r): RecordSnapshot => ({
          type: r.type,
          exerciseName: r.exerciseName ?? null,
          value: r.value,
          unit: r.unit,
          achievedAt: r.achievedAt,
        }),
      );
    },

    async getTrend(userId, metric, days) {
      const from = new Date(Date.now() - days * 86400000);

      if (metric === 'weight') {
        const rows = await prisma.bodyMeasurement.findMany({
          where: { userId: BigInt(userId), date: { gte: from }, weightKg: { not: null } },
          orderBy: { date: 'asc' },
        });
        return rows.map(
          (r): TrendPoint => ({ date: r.date.toISOString().slice(0, 10), value: r.weightKg as number }),
        );
      }

      if (metric === 'steps' || metric === 'sleep' || metric === 'calorie_deficit') {
        const rows = await prisma.dailySummary.findMany({
          where: { userId: BigInt(userId), date: { gte: from } },
          orderBy: { date: 'asc' },
        });
        if (metric === 'steps') {
          return rows
            .filter((r) => r.steps != null)
            .map((r) => ({ date: r.date.toISOString().slice(0, 10), value: r.steps as number }));
        }
        if (metric === 'sleep') {
          return rows
            .filter((r) => r.sleepMin != null)
            .map((r) => ({ date: r.date.toISOString().slice(0, 10), value: r.sleepMin as number }));
        }
        return rows
          .filter((r) => r.activeCalories != null)
          .map((r) => ({ date: r.date.toISOString().slice(0, 10), value: r.activeCalories as number }));
      }

      // workout_volume / train_load
      const rows = await prisma.workoutSession.findMany({
        where: { userId: BigInt(userId), deletedAt: null, startAt: { gte: from } },
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'asc' },
      });

      return rows.map((row) => {
        const value =
          metric === 'train_load'
            ? (row.trainLoad ?? row.calories ?? 0)
            : row.entries.reduce(
                (sum, entry) =>
                  sum +
                  entry.sets.reduce(
                    (s2, set) => s2 + (set.isWarmup ? 0 : (set.weightKg ?? 0) * (set.reps ?? 0)),
                    0,
                  ),
                0,
              );
        return { date: row.startAt.toISOString().slice(0, 10), value: Math.round(value) };
      });
    },

    /* ---------------- AME 自适应代谢引擎 ---------------- */

    async getMetabolicSnapshot(userId, date) {
      const { readMetabolicSnapshot } = await import('@/lib/metabolism/daily');
      return readMetabolicSnapshot(userId, date);
    },

    async getMetabolicInputs(userId, _from, _to) {
      const { fetchMetabolicInputs } = await import('@/lib/metabolism/daily');
      return fetchMetabolicInputs(prisma, userId, _from, _to);
    },

    async getStrengthLifts(userId) {
      const { fetchStrengthLifts } = await import('@/lib/metabolism/daily');
      return fetchStrengthLifts(prisma, userId);
    },

    async getExerciseEnergyRequest(userId, workoutId) {
      const { fetchExerciseEnergyRequest } = await import('@/lib/metabolism/daily');
      return fetchExerciseEnergyRequest(prisma, userId, workoutId);
    },

    async recomputeMetabolicSnapshot(userId, date) {
      // 真正干活的是 daily.ts 的两遍计算；这里只做转发。
      // 动态 import 让未连数据库的演示模式不会拉进这条链路。
      const { recomputeMetabolicSnapshot: recompute } = await import('@/lib/metabolism/daily');
      return recompute(userId, date);
    },

    /* ---------------- 写操作（全部落 audit_log） ---------------- */

    async insertWorkout(userId, payload, actor) {
      const p = payload as { sportType: string; date?: string; startTime?: string; durationS: number; distanceKm?: number; avgHr?: number; calories?: number; notes?: string };
      const startAt = buildStartAt(p.date, p.startTime);
      return withAudit(userId, 'workout_session', 'insert', actor, async () => {
        const row = await prisma.workoutSession.create({
          data: {
            userId: BigInt(userId),
            sportType: p.sportType,
            startAt,
            endAt: new Date(startAt.getTime() + p.durationS * 1000),
            durationS: p.durationS,
            distanceKm: p.distanceKm ?? null,
            avgHr: p.avgHr ?? null,
            calories: p.calories ?? null,
            notes: p.notes ?? null,
            source: actor === 'ai' ? 'ai' : 'manual',
          },
        });
        return row.id;
      });
    },

    async insertExerciseSets(userId, payload, actor) {
      const p = payload as {
        sessionId: number;
        exerciseId?: number;
        exerciseName: string;
        sets: Array<{ weightKg?: number; reps?: number; rir?: number; restS?: number; isWarmup?: boolean; setType?: string }>;
      };

      return withAudit(userId, 'exercise_entry', 'insert', actor, async () => {
        // 动作不存在时按名字创建一个（AI 记录口语化动作名的兜底）
        let exerciseId = p.exerciseId;
        if (!exerciseId) {
          const existing = await prisma.exercise.findFirst({ where: { name: p.exerciseName } });
          exerciseId = existing
            ? Number(existing.id)
            : Number(
                (
                  await prisma.exercise.create({
                    data: { name: p.exerciseName, source: 'custom', primaryMuscles: [], secondaryMuscles: [], equipment: [] },
                  })
                ).id,
              );
        }

        const entry = await prisma.exerciseEntry.create({
          data: {
            sessionId: BigInt(p.sessionId),
            exerciseId: BigInt(exerciseId),
            order: 1,
            sets: {
              create: p.sets.map((set, index) => ({
                setIndex: index + 1,
                weightKg: set.weightKg ?? null,
                reps: set.reps ?? null,
                rir: set.rir ?? null,
                restS: set.restS ?? null,
                isWarmup: set.isWarmup ?? false,
                setType: set.setType ?? 'normal',
              })),
            },
          },
        });
        return entry.id;
      });
    },

    async insertMeal(userId, payload, actor) {
      const p = payload as {
        date?: string;
        mealType: string;
        items: Array<{ foodName: string; grams?: number; servings?: number; recipeId?: number; foodId?: number; kcal?: number }>;
      };
      const date = new Date(p.date ?? new Date().toISOString().slice(0, 10));

      return withAudit(userId, 'meal_log', 'insert', actor, async () => {
        const first = p.items[0]!;
        const row = await prisma.mealLog.create({
          data: {
            userId: BigInt(userId),
            date,
            mealType: p.mealType,
            recipeId: first.recipeId ? BigInt(first.recipeId) : null,
            foodId: first.foodId ? BigInt(first.foodId) : null,
            servings: first.servings ?? null,
            grams: first.grams ?? null,
            kcal: p.items.reduce((s, i) => s + (i.kcal ?? 0), 0),
            source: actor === 'ai' ? 'ai' : 'manual',
          },
        });
        return row.id;
      });
    },

    async insertFood(userId, payload, actor) {
      const p = payload as {
        name: string;
        aliases?: string[];
        category?: string;
        brand?: string;
        barcode?: string;
        kcal100g: number;
        protein100g: number;
        fat100g: number;
        carbs100g: number;
        fiber100g?: number;
        sodium100g?: number;
        isEstimated?: boolean;
      };

      return withAudit(userId, 'food', 'insert', actor, async () => {
        const row = await prisma.food.create({
          data: {
            name: p.name,
            category: p.category ?? null,
            brand: p.brand ?? null,
            barcode: p.barcode ?? null,
            kcal100g: p.kcal100g,
            protein100g: p.protein100g,
            fat100g: p.fat100g,
            carbs100g: p.carbs100g,
            fiber100g: p.fiber100g ?? null,
            sodium100g: p.sodium100g ?? null,
            source: actor === 'ai' ? 'ai_estimated' : 'manual',
            confidence: p.isEstimated ? 'ai_estimated' : 'confirmed',
            aliases: p.aliases?.length ? { create: p.aliases.map((alias) => ({ alias })) } : undefined,
          },
        });
        return row.id;
      });
    },

    async insertRecipe(userId, payload, actor) {
      const p = payload as {
        name: string;
        servings: number;
        prepMin?: number;
        cookMin?: number;
        difficulty?: string;
        cuisine?: string;
        tasteTags?: string[];
        description?: string;
        attribution?: string;
        yieldWeightG?: number;
        edition?: string;
        footnotes?: Array<{ marker: string; text: string }>;
        ingredients: Array<{
          foodName: string;
          foodId?: number;
          quantity?: number;
          unit?: string;
          amountText?: string;
          note?: string;
          section?: string;
          isRatioBase?: boolean;
        }>;
        steps: Array<string | { text: string; title?: string; linkedIngredientOrders?: number[] }>;
        source?: string;
      };

      const householdId = await currentHouseholdId();

      // 步骤统一成对象形态（老调用方传纯字符串也兼容）
      const steps = (p.steps ?? []).map((s) =>
        typeof s === 'string'
          ? { text: s, title: null as string | null, linkedIngredientOrders: [] as number[] }
          : { text: s.text, title: s.title ?? null, linkedIngredientOrders: s.linkedIngredientOrders ?? [] },
      );

      // 单位名 → unitId：查不到就留空，营养走「缺换算」提示而不是静默算错
      const unitNames = [...new Set(p.ingredients.map((i) => i.unit).filter((x): x is string => typeof x === 'string' && x.trim() !== ''))];
      const units = unitNames.length
        ? await prisma.unit.findMany({ where: { name: { in: unitNames } }, select: { id: true, name: true } })
        : [];
      const unitIdByName = new Map(units.map((u) => [u.name, u.id]));

      // AI 口述出来的菜同样可能带库里没有的食材 —— 与手工保存走同一套自动补录，
      // 否则 AI 建的菜谱永远停在「未匹配」
      const autoIngest = await autoIngestFoods(
        prisma,
        p.ingredients.filter((i) => !i.foodId).map((i) => i.foodName),
        { householdId },
      );
      const foodIdByName = new Map<string, number>();
      for (const item of [...autoIngest.linked, ...autoIngest.created]) foodIdByName.set(item.name, item.foodId);

      return withAudit(userId, 'recipe', 'insert', actor, async () => {
        const slug = `${p.name}-${Date.now().toString(36)}`;
        const row = await prisma.recipe.create({
          data: {
            householdId: BigInt(householdId),
            authorId: BigInt(userId),
            name: p.name,
            slug,
            servings: p.servings,
            prepMin: p.prepMin ?? null,
            cookMin: p.cookMin ?? null,
            difficulty: p.difficulty ?? null,
            cuisine: p.cuisine ?? null,
            tasteTags: p.tasteTags ?? [],
            description: p.description ?? null,
            source: p.source ?? (actor === 'ai' ? 'ai' : 'manual'),
            attribution: p.attribution ?? null,
            yieldWeightG: p.yieldWeightG ?? null,
            edition: p.edition ?? null,
            footnotes: p.footnotes ?? [],
            ingredients: {
              create: p.ingredients.map((ing, index) => {
                const matchedUnitId = ing.unit ? unitIdByName.get(ing.unit) : undefined;
                return mapIngredientCreate(
                  {
                    foodId: ing.foodId,
                    foodName: ing.foodName,
                    quantity: ing.quantity,
                    unitId: matchedUnitId != null ? Number(matchedUnitId) : null,
                    amountText: ing.amountText,
                    note: ing.note,
                    section: ing.section,
                    isRatioBase: ing.isRatioBase,
                    originalText: `${ing.foodName} ${ing.quantity ?? ing.amountText ?? ''} ${ing.unit ?? ''}`.trim(),
                  },
                  index,
                  foodIdByName,
                );
              }),
            },
            steps: { create: steps.map((s, index) => ({ idx: index + 1, text: s.text, title: s.title })) },
          },
        });
        // 食材建完才有 id，步骤的关联只能之后回填
        await linkRecipeSteps(prisma, row.id, steps);
        return row.id;
      });
    },

    async insertShoppingItems(_userId, householdId, payload, actor) {
      const p = payload as {
        listName?: string;
        items: Array<{ label: string; quantity?: number; unit?: string; shelfGroup?: string; foodId?: number }>;
      };

      const list =
        (await prisma.shoppingList.findFirst({ where: { householdId: BigInt(householdId) } })) ??
        (await prisma.shoppingList.create({
          data: { householdId: BigInt(householdId), name: p.listName ?? '购物清单' },
        }));

      return withAudit(_userId, 'shopping_item', 'insert', actor, async () => {
        const created = await prisma.shoppingItem.create({
          data: {
            listId: list.id,
            label: p.items[0]!.label,
            quantity: p.items[0]!.quantity ?? null,
            shelfGroup: p.items[0]!.shelfGroup ?? null,
            foodId: p.items[0]!.foodId ? BigInt(p.items[0]!.foodId) : null,
            order: 1,
          },
        });
        return created.id;
      });
    },

    async updatePantry(userId, payload, actor) {
      const p = payload as { foodId: number; quantity: number; action: 'add' | 'consume'; expireAt?: string };
      const householdId = await currentHouseholdId();

      const existing = await prisma.pantryItem.findFirst({
        where: { householdId: BigInt(householdId), foodId: BigInt(p.foodId) },
      });

      return withAudit(userId, 'pantry_item', existing ? 'update' : 'insert', actor, async () => {
        if (!existing) {
          const created = await prisma.pantryItem.create({
            data: {
              householdId: BigInt(householdId),
              foodId: BigInt(p.foodId),
              quantity: p.quantity,
              expireAt: p.expireAt ? new Date(p.expireAt) : null,
            },
          });
          return created.id;
        }

        const next = p.action === 'add' ? existing.quantity + p.quantity : Math.max(0, existing.quantity - p.quantity);
        const updated = await prisma.pantryItem.update({
          where: { id: existing.id },
          data: { quantity: next, expireAt: p.expireAt ? new Date(p.expireAt) : existing.expireAt },
        });
        return updated.id;
      });
    },

    async insertDishRequest(userId, payload, actor) {
      const p = payload as { recipeId?: number; description?: string };

      return withAudit(userId, 'dish_request', 'insert', actor, async () => {
        const row = await prisma.dishRequest.create({
          data: {
            requesterId: BigInt(userId),
            recipeId: p.recipeId ? BigInt(p.recipeId) : null,
            description: p.description ?? null,
            status: 'pending',
          },
        });
        return row.id;
      });
    },

    async insertCycleLog(userId, payload, actor) {
      const p = payload as {
        startDate: string;
        endDate?: string;
        flow?: string;
        symptoms?: string[];
        temperature?: number;
        mood?: string;
      };

      return withAudit(userId, 'cycle_log', 'insert', actor, async () => {
        const row = await prisma.cycleLog.create({
          data: {
            userId: BigInt(userId),
            startDate: new Date(p.startDate),
            endDate: p.endDate ? new Date(p.endDate) : null,
            flow: p.flow ?? null,
            symptoms: p.symptoms ?? [],
            temperature: p.temperature ?? null,
            mood: p.mood ?? null,
          },
        });
        return row.id;
      });
    },

    async upsertGoal(userId, payload, actor) {
      const p = payload as { type: string; target: unknown; period: string; shared?: boolean };
      const householdId = p.shared ? await currentHouseholdId() : null;

      return withAudit(userId, 'goal', 'insert', actor, async () => {
        const row = await prisma.goal.create({
          data: {
            userId: p.shared ? null : BigInt(userId),
            householdId: householdId ? BigInt(householdId) : null,
            type: p.type,
            target: p.target as never,
            period: p.period,
          },
        });
        return row.id;
      });
    },

    /**
     * 修改训练计划（规格 §3.1 A3）。
     *
     * 支持三种操作，都按 (planId, weekday) 定位：
     *  - add_slot    给某天加一个动作（没有该计划日就先建）
     *  - remove_slot 删掉某天的某个动作
     *  - update_slot 改目标组数 / 递进方式
     *
     * 安全：计划必须属于当前用户，否则当成"不存在"（不泄露别人的计划是否存在）。
     */
    async updatePlan(userId, payload, actor) {
      const p = payload as {
        planId: number;
        changes: Array<{
          op: 'add_slot' | 'remove_slot' | 'update_slot';
          weekday: number;
          exerciseName?: string;
          targetSets?: number;
          progression?: Record<string, unknown>;
        }>;
      };

      // 变更前的槽位快照（撤销时整体还原）
      const plan = await prisma.trainingPlan.findFirst({
        where: { id: BigInt(p.planId), userId: BigInt(userId) },
        include: { days: { include: { slots: true } } },
      });
      if (!plan) throw new Error(`找不到训练计划 ${p.planId}`);

      const beforeSlots = serializePlanSlots(plan.days);

      return withAudit(userId, 'plan_slot', 'update', actor, async () => {
        await prisma.$transaction(async (tx) => {
          for (const change of p.changes) {
            if (change.weekday < 1 || change.weekday > 7) {
              throw new Error('星期必须是 1（周一）到 7（周日）之间的数字');
            }

            // 按动作名解析出动作 id（AI 传的是名字，不是 id）
            let exerciseId: bigint | null = null;
            if (change.exerciseName) {
              const exercise = await tx.exercise.findFirst({
                where: { name: change.exerciseName },
                select: { id: true },
              });
              if (!exercise) {
                throw new Error(`动作库里没有「${change.exerciseName}」，请先从动作库选择`);
              }
              exerciseId = exercise.id;
            }

            const day = plan.days.find((d) => d.weekday === change.weekday);

            if (change.op === 'add_slot') {
              if (!exerciseId) throw new Error('新增动作必须指定动作名');
              if (!change.targetSets || change.targetSets < 1) throw new Error('新增动作必须指定目标组数');

              // 计划日不存在就先建
              const dayId =
                day?.id ??
                (
                  await tx.planDay.create({
                    data: { planId: plan.id, weekday: change.weekday, name: `周${change.weekday}` },
                  })
                ).id;

              // 同一动作不重复排
              const duplicated = await tx.planSlot.findFirst({ where: { dayId, exerciseId } });
              if (duplicated) {
                // 已存在就当作"更新组数/递进"，避免重复添加
                await tx.planSlot.update({
                  where: { id: duplicated.id },
                  data: {
                    ...(change.targetSets ? { targetSets: change.targetSets } : {}),
                    ...(change.progression ? { progression: change.progression as never } : {}),
                  },
                });
                continue;
              }

              const maxOrder = await tx.planSlot.aggregate({
                where: { dayId },
                _max: { order: true },
              });

              await tx.planSlot.create({
                data: {
                  dayId,
                  exerciseId,
                  order: (maxOrder._max.order ?? 0) + 1,
                  targetSets: change.targetSets,
                  progression: (change.progression ?? { type: 'weight', step: 2.5 }) as never,
                },
              });
              continue;
            }

            if (!day) {
              throw new Error(`这个计划在周${change.weekday}没有安排，无需修改`);
            }

            if (change.op === 'remove_slot') {
              if (!exerciseId) throw new Error('删除动作必须指定动作名');
              const removed = await tx.planSlot.deleteMany({ where: { dayId: day.id, exerciseId } });
              if (removed.count === 0) {
                throw new Error(`周${change.weekday}本来就没有安排「${change.exerciseName}」`);
              }
              continue;
            }

            // update_slot
            const slot = await tx.planSlot.findFirst({
              where: { dayId: day.id, ...(exerciseId ? { exerciseId } : {}) },
              orderBy: { order: 'asc' },
            });
            if (!slot) {
              throw new Error(
                exerciseId ? `周${change.weekday}没有安排这个动作` : `周${change.weekday}没有可修改的动作`,
              );
            }

            await tx.planSlot.update({
              where: { id: slot.id },
              data: {
                ...(change.targetSets ? { targetSets: change.targetSets } : {}),
                ...(change.progression ? { progression: change.progression as never } : {}),
              },
            });
          }
        });

        return plan.id;
      }, {
        planSlots: { planId: p.planId, slots: beforeSlots },
      });
    },

    async undoLast(userId) {
      const last = await prisma.auditLog.findFirst({
        where: { userId: BigInt(userId), actor: 'ai', undone: false },
        orderBy: { createdAt: 'desc' },
      });

      if (!last) return { ok: false, table: null, message: '没有可撤销的 AI 变更' };

      // 多行联动变更（训练计划槽位）：按快照整体还原
      const before = last.beforeData as { __kind?: string; planId?: number; slots?: unknown[] } | null;
      if (before?.__kind === 'plan_slots' && before.planId && Array.isArray(before.slots)) {
        try {
          await prisma.$executeRaw`SELECT fn_restore_plan_slots(${BigInt(before.planId)}, ${JSON.stringify(before.slots)}::jsonb)`;
          await prisma.auditLog.update({ where: { id: last.id }, data: { undone: true } });

          return {
            ok: true,
            table: last.tableName,
            message: `已撤销上一步：训练计划恢复到变更前的 ${before.slots.length} 个动作`,
          };
        } catch (error) {
          return {
            ok: false,
            table: last.tableName,
            message: `撤销失败：${error instanceof Error ? error.message : '未知错误'}`,
          };
        }
      }

      try {
        await prisma.$executeRaw`SELECT fn_audit_rollback(${last.id}, ${BigInt(userId)})`;
      } catch (error) {
        // SQL 侧会拒绝"缺快照"的整行回滚——这里如实告诉用户，不要假装撤销成功
        return {
          ok: false,
          table: last.tableName,
          message: `撤销失败：${error instanceof Error ? error.message : '未知错误'}`,
        };
      }

      return {
        ok: true,
        table: last.tableName,
        message: `已撤销上一步：回滚 ${last.tableName} 的 ${last.action} 操作`,
      };
    },
  };
}

/** 把「日期 + HH:mm」拼成本地 Date；缺时间时默认 19:00（晚饭后训练是高频场景） */
function buildStartAt(date?: string, time?: string): Date {
  const day = date ?? new Date().toISOString().slice(0, 10);
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = (time ?? '19:00').split(':').map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1, hh ?? 19, mm ?? 0, 0, 0);
}

/* ------------------------------------------------------------------ */
/* 肌群负荷（驱动增强层的肌肉热力图，规格 §4.10.2 / §16.2 S4）           */
/* ------------------------------------------------------------------ */

/**
 * 统计近 N 天各肌群的训练容量。
 *
 * 口径说明：
 *  一次动作的容量会**同时**计入它的主肌肉与次要肌肉，但次要肌肉按 50% 折算 ——
 *  卧推主要练胸，三头只是参与；等权重会让"手臂"看起来很忙，图就失真了。
 *  这与 wger 的 primary/secondary 语义一致（规格 §7.2 的 primaryMuscles/secondaryMuscles）。
 */
export async function getPrismaMuscleLoad(
  userId: number,
  days = 7,
): Promise<Array<{ muscle: string; volumeKg: number }>> {
  const detail = await getPrismaMuscleDetail(userId, days);
  return detail.map(({ muscle, volumeKg }) => ({ muscle, volumeKg }));
}

/** 单个肌群的训练明细（鼠标悬停/点击时展示"练了什么动作"） */
export interface MuscleExerciseStat {
  /** 动作名（如"杠铃卧推"） */
  name: string;
  /** 该动作对这个肌群贡献的容量（已按主/次肌肉折算） */
  volumeKg: number;
  /** 该动作做了几组（非热身） */
  sets: number;
  /** 是否为主练肌群（否则是协同参与，按 50% 折算） */
  primary: boolean;
}

export interface MuscleDetail {
  muscle: string;
  volumeKg: number;
  /** 贡献最大的前几个动作，按容量降序 */
  exercises: MuscleExerciseStat[];
  /** 这个肌群一共被多少个不同动作练到 */
  exerciseCount: number;
}

/**
 * 与 `getPrismaMuscleLoad` 同一套口径，但额外带回「每个肌群由哪些动作贡献」。
 *
 * 为什么单独开一个函数而不是改原函数：
 *  - 热力图着色只需要 `volumeKg`，多余的动作明细会增加服务端序列化体积；
 *  - 但用户点开某块肌肉时需要知道"练了什么"，这部分明细刚好复用同一轮查询，
 *    再跑一次数据库没有意义。所以让两者共享同一个实现，各取所需。
 */
export async function getPrismaMuscleDetail(
  userId: number,
  days = 7,
): Promise<MuscleDetail[]> {
  const prisma = await db();

  const sessions = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      sportType: 'strength_training',
      startAt: { gte: new Date(Date.now() - days * 86400000) },
    },
    include: { entries: { include: { sets: true } } },
  });

  const exerciseIds = new Set<number>();
  for (const session of sessions) {
    for (const entry of session.entries) {
      if (entry.exerciseId) exerciseIds.add(Number(entry.exerciseId));
    }
  }

  if (exerciseIds.size === 0) return [];

  const exercises = await prisma.exercise.findMany({
    where: { id: { in: [...exerciseIds].map((id) => BigInt(id)) } },
    select: { id: true, name: true, primaryMuscles: true, secondaryMuscles: true },
  });
  const muscleById = new Map(
    exercises.map((ex) => [
      Number(ex.id),
      {
        name: ex.name,
        primary: ex.primaryMuscles,
        secondary: ex.secondaryMuscles,
      },
    ]),
  );

  /**
   * 累加器：muscle → action 名 → { 容量, 组数, 是否主练 }
   * 用嵌套 Map 而不是数组，方便同一个动作在多天重复出现时合并。
   */
  const totals = new Map<string, Map<string, { volumeKg: number; sets: number; primary: boolean }>>();

  const addTo = (
    muscle: string,
    actionName: string,
    volume: number,
    sets: number,
    primary: boolean,
  ) => {
    let byAction = totals.get(muscle);
    if (!byAction) {
      byAction = new Map();
      totals.set(muscle, byAction);
    }
    const prev = byAction.get(actionName);
    if (prev) {
      prev.volumeKg += volume;
      prev.sets += sets;
      // 只要有一次是主练，就标为主练（主练的说明性更强）
      prev.primary = prev.primary || primary;
    } else {
      byAction.set(actionName, { volumeKg: volume, sets, primary });
    }
  };

  for (const session of sessions) {
    for (const entry of session.entries) {
      if (!entry.exerciseId) continue;
      const mapping = muscleById.get(Number(entry.exerciseId));
      if (!mapping) continue;

      // 容量只统计非热身组（与 packages/core 的口径保持一致）
      const workingSets = entry.sets.filter((set) => !set.isWarmup);
      const volume = workingSets.reduce(
        (sum, set) => sum + (set.weightKg ?? 0) * (set.reps ?? 0),
        0,
      );
      if (volume <= 0) continue;
      const setCount = workingSets.length;

      for (const muscle of mapping.primary) {
        addTo(muscle, mapping.name, volume, setCount, true);
      }
      for (const muscle of mapping.secondary) {
        addTo(muscle, mapping.name, volume * 0.5, setCount, false);
      }
    }
  }

  return [...totals.entries()]
    .map(([muscle, byAction]) => {
      const list: MuscleExerciseStat[] = [...byAction.entries()]
        .map(([name, v]) => ({
          name,
          volumeKg: Math.round(v.volumeKg),
          sets: v.sets,
          primary: v.primary,
        }))
        .sort((a, b) => b.volumeKg - a.volumeKg);
      const volumeKg = Math.round(list.reduce((s, x) => s + x.volumeKg, 0));
      return {
        muscle,
        volumeKg,
        // 只回传前 6 个动作：再多也看不完，而且会让首页 JSON 膨胀
        exercises: list.slice(0, 6),
        exerciseCount: list.length,
      };
    })
    .sort((a, b) => b.volumeKg - a.volumeKg);
}

/* ------------------------------------------------------------------ */
/* 轨迹（规格 §3.1 A6 路线地图与轨迹）                                  */
/* ------------------------------------------------------------------ */

// A6：热力图与运动详情页的轨迹数据都从这里出。

export interface RouteSessionRow {
  id: number;
  sportType: string;
  startAt: string;
  durationS: number | null;
  distanceKm: number | null;
  /** 数据库里的原始 route_geojson（形状未归一，由 features/map/route-geo 处理） */
  routeGeojson: unknown;
}

/**
 * 取指定用户**所有带轨迹**的运动会话（热力图用，规格 §3.1 A6）。
 *
 * ⚠️ 只在服务端调用（Prisma 不进客户端 bundle）。
 * 按时间倒序取，`take` 限量——历史轨迹点动辄上万，全量拉会把浏览器拖死。
 * `route_geojson` 只判 `not: null`，空数组/空 FeatureCollection 由上层归一化时过滤。
 */
export async function getPrismaRouteSessions(
  userId: number,
  take = 200,
): Promise<RouteSessionRow[]> {
  // Prisma 走动态 import（README §4 数据源约定）；Prisma.DbNull 也要从同一个模块取，
  // 顶层静态 import 会把 Prisma Client 拖进任何引用本文件的 bundle
  const { prisma, Prisma } = await import('@ash/db');

  const rows = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      routeGeojson: { not: Prisma.DbNull },
    },
    orderBy: { startAt: 'desc' },
    take: Math.min(Math.max(take, 1), 500),
    select: {
      id: true,
      sportType: true,
      startAt: true,
      durationS: true,
      distanceKm: true,
      routeGeojson: true,
    },
  });

  return rows.map((row) => ({
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt.toISOString(),
    durationS: row.durationS,
    distanceKm: row.distanceKm,
    routeGeojson: row.routeGeojson,
  }));
}

/** 取单次运动的原始轨迹（详情页用，规格 §3.1 A6） */
export async function getPrismaWorkoutRoute(userId: number, sessionId: number): Promise<unknown | null> {
  const prisma = await db();
  const row = await prisma.workoutSession.findFirst({
    where: { id: BigInt(sessionId), userId: BigInt(userId), deletedAt: null },
    select: { routeGeojson: true },
  });
  return row?.routeGeojson ?? null;
}

/**
 * 把计划的槽位序列化成可回滚的 JSON 快照。
 *
 * 只留回滚必需的字段：槽位 id、所属计划日、动作 id、顺序、组数、递进配置。
 * JSONB 的 key 用驼峰，读取侧（fn_restore_plan_slots）按同样的名字取值。
 */
function serializePlanSlots(
  days: Array<{
    id: bigint;
    slots: Array<{
      id: bigint;
      exerciseId: bigint;
      order: number;
      targetSets: number;
      progression: unknown;
    }>;
  }>,
): unknown[] {
  return days.flatMap((day) =>
    day.slots.map((slot) => ({
      id: Number(slot.id),
      dayId: Number(day.id),
      exerciseId: Number(slot.exerciseId),
      order: slot.order,
      targetSets: slot.targetSets,
      progression: (slot.progression as Record<string, unknown>) ?? {},
    })),
  );
}

/**
 * 今日「手环实时流」聚合（health_sample，source='band_live'）：
 * 步数与运动分钟都取当日**最大快照**（上报是累计值，max 即最新进度）。
 * 首页三环用它让「步数环 / 运动环」跟着手环真实动，而不是永远 0。
 */
export async function getPrismaLiveMoveToday(
  userId: number,
): Promise<{ steps: number | null; exerciseMin: number | null }> {
  const prisma = await db();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const rows = await prisma.healthSample.findMany({
    where: {
      userId: BigInt(userId),
      source: 'band_live',
      metric: { in: ['steps', 'exercise_minutes'] },
      ts: { gte: startOfDay },
    },
    select: { metric: true, value: true },
  });

  let steps: number | null = null;
  let exerciseMin: number | null = null;
  for (const row of rows) {
    const v = (row.value as { v?: number } | null)?.v;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    if (row.metric === 'steps') steps = steps == null ? v : Math.max(steps, v);
    else exerciseMin = exerciseMin == null ? v : Math.max(exerciseMin, v);
  }
  return { steps, exerciseMin };
}

/**
 * 最近一次「手环 / 手机中继」心率（health_sample）。
 *
 * ## 为什么是这三个 source
 *
 *  · `band_live`    —— 设备桥推的实时流；
 *  · `phone_relay`  —— 手机壳收 0x180D 后 POST 入库的实时流（交接 §7.1）；
 *  · `band_direct`  —— App 内「一键同步 / 手环直连」直接写库的心率。
 *
 * 三者都是**同一个人的当前心率**，只是采集端不同。
 * 而 `daily_summary` 是导入脚本物化的日汇总，可能滞后好几天；
 * 这里取所有流里 ts 最新的那条，并在返回值里带上 `source`/`deviceId`，
 * 让界面能标出"这条是设备桥还是手机中继"（来源可分辨，数字可合并）。
 *
 * ## 2026-11-04 修：`band_direct` 之前是漏的
 *
 * 原来的白名单只有 `band_live` / `phone_relay`。而 App 内「一键同步手环」
 * 写入的 source 是 **`band_direct`** —— 于是用户当天用 App 同步了心率，
 * 所有调这个函数的地方（运动概览的手环条、首页心率、AI 上下文）全部返回 null，
 * 界面上写「还没连手环」，可库里刚有一分钟前的样本。
 *
 * 实测（2026-11-04）：`heart_rate` 各 source 的样本数与最新时间 ——
 *   mifitness 352607 (09-28) / **band_direct 632 (今天 11:41)** /
 *   gb_huami 571 (10-21) / band_live 374 (10-16)
 * 也就是说"当前能读到的最新心率"完全来自 `band_direct`，它却被白名单挡掉了。
 *
 * ## 仍然排除的两个 source
 *
 *  · `mifitness` —— 导入的历史心率，那是"过去某天的心率"，
 *    拿它填「当前心率」就是把旧数据伪装成实时；
 *  · `gb_huami`  —— Zepp/华米导入，同样是历史批处理。
 *
 * 时效口径：默认只认 24 小时内的样本，且页面会带上"几分/几小时前"的标注 ——
 * 采集端断连后残留的旧值必须能被看出来是旧的，不能冒充实时。
 * 超窗口返回 null，让首页回退到日汇总的静息心率。
 */
export async function getPrismaLatestHeartRate(
  userId: number,
  windowMin = 24 * 60,
): Promise<{ hr: number; ts: string; source: string; deviceId: string } | null> {
  const prisma = await db();
  const since = new Date(Date.now() - windowMin * 60_000);

  const row = await prisma.healthSample.findFirst({
    where: {
      userId: BigInt(userId),
      source: { in: ['band_live', 'phone_relay', 'band_direct'] },
      metric: 'heart_rate',
      ts: { gte: since },
    },
    orderBy: { ts: 'desc' },
    select: { ts: true, value: true, source: true, deviceId: true },
  });
  if (!row) return null;

  const v = (row.value as { v?: number } | null)?.v;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;

  return { hr: v, ts: row.ts.toISOString(), source: row.source, deviceId: row.deviceId };
}
