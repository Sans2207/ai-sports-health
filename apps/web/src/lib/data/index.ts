/**
 * 数据访问层（服务端）
 *
 * 双数据源切换（规格 §5.2 单体 + Prisma；这里为首次运行提供 DEMO 兜底）：
 *   DATA_SOURCE=database → 走 Prisma（packages/db）
 *   其它/未设置          → 走内置演示数据
 *
 * 为什么这么设计：
 *  - 首次 clone 下来 `pnpm dev` 就能看到完整界面，不用先建库导数据；
 *  - 真实数据接入只改这一个开关，页面代码零改动（两边返回同一套 snapshot 结构）；
 *  - Prisma 客户端是**动态导入**的，未执行 prisma generate 时也不会让 dev 启动失败。
 */

import { toIsoDate } from '@ash/core/format/index';
import type { MetabolicSnapshot as MetabolicSnapshotResult } from '@ash/core/metabolism/index';
import type {
  AiRepository,
  CycleSnapshot,
  DailySummarySnapshot,
  NutritionSummarySnapshot,
  PantrySnapshot,
  ProfileSnapshot,
  RecipeSnapshot,
  RecordSnapshot,
  TrendPoint,
  WorkoutSnapshot,
} from '@ash/ai';
import type { DishRequestSnapshot, MealLogEntry, WaterSummary, DailyManualSnapshot } from './types.ts';

export * from './demo.ts';
export * from './types.ts';

export type DataSourceKind = 'demo' | 'database';

export function currentDataSource(): DataSourceKind {
  return process.env.DATA_SOURCE === 'database' && process.env.DATABASE_URL ? 'database' : 'demo';
}

export interface DashboardData {
  dataSource: DataSourceKind;
  today: string;
  profile: ProfileSnapshot;
  daily: DailySummarySnapshot | null;
  nutrition: NutritionSummarySnapshot;
  /** 首页热量卡的手动补录（今日已吃补充 / 今日运动消耗） */
  manual: DailyManualSnapshot;
  workouts: WorkoutSnapshot[];
  pantry: PantrySnapshot[];
  dishRequests: DishRequestSnapshot[];
  weightSeries: TrendPoint[];
  records: RecordSnapshot[];
  cycle: CycleSnapshot | null;
  recipes: RecipeSnapshot[];
}

/**
 * 首页数据聚合。
 * 一次取齐，避免首屏串行多次请求（3Mbps 带宽下这点很重要，规格 §10.1）。
 */
export async function getDashboardData(): Promise<DashboardData> {
  const today = toIsoDate(new Date());

  if (currentDataSource() === 'demo') {
    const demo = await import('./demo.ts');
    return {
      dataSource: 'demo',
      today,
      profile: demo.demoProfile,
      daily: demo.demoDailySummary,
      nutrition: demo.demoNutrition,
      manual: { ...demo.demoDailyManual, date: today },
      workouts: demo.demoWorkouts,
      pantry: demo.demoPantry,
      dishRequests: demo.demoDishRequests,
      weightSeries: demo.demoWeightSeries,
      records: demo.demoRecords,
      cycle: demo.demoCycle,
      recipes: demo.demoRecipes,
    };
  }

  const { getPrismaSnapshotRepository } = await import('./prisma.ts');
  const repo = await getPrismaSnapshotRepository();
  return repo.getDashboard(today);
}

/**
 * 饮食页数据（规格 §C5 饮食日志 / §C8 饮水）
 */
export interface NutritionPageData {
  dataSource: DataSourceKind;
  today: string;
  profile: ProfileSnapshot;
  meals: MealLogEntry[];
  water: WaterSummary;
}

export async function getNutritionPageData(): Promise<NutritionPageData> {
  const today = toIsoDate(new Date());

  if (currentDataSource() === 'demo') {
    const demo = await import('./demo.ts');
    return {
      dataSource: 'demo',
      today,
      profile: demo.demoProfile,
      meals: demo.demoMealLogs,
      water: demo.demoWater,
    };
  }

  const { getPrismaNutritionPage } = await import('./prisma.ts');
  return getPrismaNutritionPage(today);
}

/**
 * 运动记录列表（比首页那份更长）。
 *
 * 首页为了首屏速度只取 30 条；运动页需要能往回翻（全量导入后可能有几百条），
 * 所以单独取一次，并带上总条数用于「共 N 条」的说明。
 */
export interface WorkoutListResult {
  items: WorkoutSnapshot[];
  total: number;
}

export async function getWorkoutList(limit = 120): Promise<WorkoutListResult> {
  if (currentDataSource() === 'demo') {
    const demo = await import('./demo.ts');
    return { items: demo.demoWorkouts, total: demo.demoWorkouts.length };
  }
  const { getPrismaWorkoutList } = await import('./prisma.ts');
  return getPrismaWorkoutList(limit);
}

/**
 * 运动历史**全量**（「运动记录」卡的四个口径合计、`/workouts/all` 用）。
 *
 * 与 getWorkoutList 只差「拿多少」，但意图不同：这里要的是能算「累计」的完整集合。
 * 聚合放在前端（core 的 training/history.ts）而不是 SQL，是为了让
 * 「周 / 月 / 年 / 总」的分桶口径只有一份——个人库实测约 200 条，一次取回毫无压力。
 */
export async function getWorkoutHistory(): Promise<WorkoutListResult> {
  return getWorkoutList(5000);
}

/**
 * 个人纪录（PR）—— 只取纪录，不拉整个 dashboard。
 *
 * 为什么要单独开一个：`/workouts/all` 已经有全量历史查询了，
 * 如果为了拿「个人纪录」再去调 `getDashboardData()`，首页那十几张表的查询
 * 会在这里白跑一遍（而 `/workouts/all` 一个都用不上）。
 * 这里只走 repository 的 `getRecords()`，命中 `strength_training` + 组明细，
 * 与首页那份「个人纪录」同源同口径（都是 `computePersonalRecords`）。
 */
export async function getPersonalRecords(): Promise<RecordSnapshot[]> {
  if (currentDataSource() === 'demo') {
    const demo = await import('./demo.ts');
    return demo.demoRecords;
  }
  // getRecords 挂在 AI 仓储上（见 packages/ai 的 AiRepository），
  // 不是 snapshot 仓储 —— 后者只暴露 getDashboard。
  const { getPrismaAiRepository } = await import('./prisma.ts');
  const { resolveUserId } = await import('@/lib/auth/session');
  const userId = await resolveUserId();
  // 无登录模式也可能拿不到用户（首次冷启动、库里还没有账号）。
  // 此时返回空纪录而不是抛错：个人纪录是"锦上添花"的展示，不该让整页 500。
  if (userId == null) return [];
  const repo = await getPrismaAiRepository();
  return repo.getRecords(userId);
}

/**
 * 取得 AI 工具用的数据端口（供 /api/ai/* 使用）。
 */
export async function getAiRepository(): Promise<AiRepository> {
  if (currentDataSource() === 'demo') {
    const demo = await import('./demo.ts');
    return demo.createDemoAiRepository();
  }
  const { getPrismaAiRepository } = await import('./prisma.ts');
  return getPrismaAiRepository();
}

/**
 * 肌群训练负荷（近 N 天），**带动作明细**。
 *
 * 供增强层的肌肉热力图使用（规格 §4.10.2：点肌肉筛动作 / 训练热力图）。
 * 这里只做"取数"，负荷归一化交给 `@ash/three` 的 `normalizeMuscleLoad`，
 * 保证 2D 与 3D 两种呈现算出来的是同一件事。
 *
 * 2026-10-23：返回值增加了 `exercises` / `exerciseCount` ——
 * 用户点开某块肌肉时要能看到"这周这块肌肉是被哪些动作练到的"。
 * 这些明细和容量来自**同一轮数据库查询**，不额外增加一次查询成本。
 */
export async function getMuscleLoad(days = 7): Promise<
  Array<{
    muscle: string;
    volumeKg: number;
    exercises?: Array<{ name: string; volumeKg: number; sets: number; primary: boolean }>;
    exerciseCount?: number;
  }>
> {
  if (currentDataSource() === 'demo') {
    // 演示数据：与 demoWorkoutDetails 里那两次力量训练一致
    return [
      { muscle: 'chest', volumeKg: 6480, exercises: [{ name: '杠铃卧推', volumeKg: 6480, sets: 12, primary: true }], exerciseCount: 1 },
      { muscle: 'triceps', volumeKg: 3240, exercises: [{ name: '杠铃卧推', volumeKg: 3240, sets: 12, primary: false }], exerciseCount: 1 },
      { muscle: 'shoulders', volumeKg: 1620 }, 
      { muscle: 'quads', volumeKg: 5980, exercises: [{ name: '杠铃深蹲', volumeKg: 5980, sets: 12, primary: true }], exerciseCount: 1 },
      { muscle: 'glutes', volumeKg: 2990, exercises: [{ name: '杠铃深蹲', volumeKg: 2990, sets: 12, primary: false }], exerciseCount: 1 },
      { muscle: 'back', volumeKg: 2740 },
      { muscle: 'biceps', volumeKg: 1370 },
    ];
  }

  const { getPrismaMuscleDetail } = await import('./prisma.ts');
  /*
   * ⚠️ 必须用 `resolveUserId()`，不能 `getCurrentUser()?.id ?? 1`。
   *
   * 2026-11-03 实测的 bug：免登录环境（`REQUIRE_LOGIN=false` + `ASH_ALLOW_ANON_FALLBACK=1`）
   * 下 `getCurrentUser()` 返回 null，于是 `?? 1` 把所有查询固定指向 **user 1**。
   * 而真实数据在 `DEFAULT_USER_EMAIL` 对应的账号（user 11，260 条记录）——
   * 症状是运动页「练到哪儿了」整块空白、3D 人形图全灰，但「最近记录」正常
   * （那些走的是 `resolveUserId()`）。两块数据指向不同用户，界面上就是自相矛盾。
   *
   * 同一个文件里 `getLiveMoveToday` / `getLatestBandHeartRate` / `getMetabolicSnapshotToday`
   * 都已经改用 `resolveUserId()`，只有这里漏了。
   */
  const { resolveUserId } = await import('@/lib/auth/session');

  const userId = (await resolveUserId()) ?? 1;

  return getPrismaMuscleDetail(userId, days);
}

/**
 * 取「今天」的代谢快照（AME）。没有就算一次并落库——这就是「每天计算一次」。
 *
 * 演示模式返回一份用演示数据现场算出来的快照，与真实模式口径一致。
 *
 * ⚠️ 计算失败（例如刚建表还没跑 migrate）时**返回 null 而不是抛错**：
 *    代谢是增强信息，AI 上下文里没有它照样能工作，不该因为这块拖垮整个对话。
 */
export async function getMetabolicSnapshotToday(
  today = toIsoDate(new Date()),
): Promise<MetabolicSnapshotResult | null> {
  try {
    if (currentDataSource() === 'demo') {
      const demo = await import('./demo.ts');
      return demo.getDemoMetabolicSnapshot();
    }

    const { ensureMetabolicSnapshot } = await import('@/lib/metabolism/daily');
    const { resolveUserId } = await import('@/lib/auth/session');
    const userId = (await resolveUserId()) ?? 1;
    return await ensureMetabolicSnapshot(userId, today);
  } catch (err) {
    console.warn('[metabolism] 今日快照获取失败，AI 上下文将不含代谢数据：', err);
    return null;
  }
}

/**
 * 今日手环实时流的步数 / 运动分钟（首页三环的数据源之一）。
 * 演示模式没有实时流，返回 null 让三环回退到 daily_summary / 训练记录。
 */
export async function getLiveMoveToday(): Promise<{ steps: number | null; exerciseMin: number | null }> {
  if (currentDataSource() === 'demo') return { steps: null, exerciseMin: null };

  const { getPrismaLiveMoveToday } = await import('./prisma.ts');
  // ⚠️ 必须用 resolveUserId（会话 → DEFAULT_USER_EMAIL → 第一个账号），
  // 不能 getCurrentUser() ?? 1：桥侧入库走的是 resolveUserId，
  // 免登录时两者会指向不同用户，表现为「数据明明入库了，首页三环却是 0」。
  const { resolveUserId } = await import('@/lib/auth/session');

  const userId = (await resolveUserId()) ?? 1;

  return getPrismaLiveMoveToday(userId);
}

/**
 * 最近一次「手环 / 手机中继」心率（首页「实时心率」的服务端兜底）。
 *
 * 浏览器 SSE（lib/band/store）是**真·实时**通道，但只有用户在 `/band` 点过连接才开；
 * 没开时首页至少显示设备桥 / 手机中继最近入库的那个值（页面带"几小时前"标注），而不是一片空白。
 *
 * `source`/`deviceId` 原样透传（交接 §7.1）：两条实时流在展示上合并成"同一个人的当前心率"，
 * 但来源必须可分辨——首页据此显示「设备桥」还是「手机中继」。
 * 演示模式无实时流，返回 null。
 */
export interface LatestBandHeartRate {
  hr: number;
  ts: string;
  /** 入库来源：band_live（设备桥）| phone_relay（手机中继） */
  source: string;
  deviceId: string;
}

export async function getLatestBandHeartRate(
  windowMin = 24 * 60,
): Promise<LatestBandHeartRate | null> {
  if (currentDataSource() === 'demo') return null;

  const { getPrismaLatestHeartRate } = await import('./prisma.ts');
  const { resolveUserId } = await import('@/lib/auth/session');

  const userId = (await resolveUserId()) ?? 1;

  return getPrismaLatestHeartRate(userId, windowMin);
}
