/**
 * GET /api/mobile/workout-plans/stats —— 统计页（`/stats`）的取数
 *
 * ## 为什么需要这个接口
 *
 * 产品页 `app/(app)/stats/page.tsx` 是 **Server Component**，而且它已经把
 * 「聚合」整块搬到了服务端（2026-10-30 批次 B）：页面用
 * `buildStatsPeriods()` 一次算好 3 个时间窗，客户端 `<StatsPanel>` 只负责画。
 * 这段聚合是 `/stats` 的**口径本体**，不可能在手机上再算一遍
 * （既会多背一块 `@ash/core`，也必然漂移）。
 *
 * 所以本接口做的事就是「把页面那一段原样透出来」：
 *
 *   · 复用 `@/features/workouts/stats-aggregate` 的 `buildStatsPeriods` /
 *     `summarizeExercises` —— 与页面**同一份模块、同一份代码**，不是复制品；
 *   · 查询窗口、`take`、排序、投影口径逐字照抄页面（WINDOW_DAYS=180、
 *     QUERY_DAYS=360、MAX_SESSIONS=600、倒序取）；
 *   · 页面算的那两个首屏锚点（近 7 天负荷 / 近 7 天训练次数）也一并算好下发，
 *     免得手机上再写一遍同样的过滤条件。
 *
 * ## 为什么不直接用现成的 `/api/workouts/stats`
 *
 * 那个接口是「一次一个 metric」（strength_curve / volume / weekday / acwr），
 * 每次调用自带一个 `period`，取数窗口是 `period` 天。而 `/stats` 页要的是
 * **3 个时间窗同时都在手里**（切窗零请求），并且带 E35 上一周期幽灵线
 * （需要 2× 窗口的数据）。用 `metric` 接口拼会有两个问题：
 *   1. 切一次窗就要打一次网络（6 次请求），弱网下明显卡；
 *   2. 幽灵线的「上一周期」按 `period` 截断后对不齐，图上那段会缺失 —— 而这正是
 *      页面里花了一整段注释强调的坑（见 stats-aggregate.ts 的 ghostSeries）。
 *
 * ## 与页面的已知差异（如实列出）
 *
 * · 页面在 `statsSessions.length === 0` 时直接渲染 `<EmptyState>`，「近 7 天负荷」
 *   那块锚点**不出现**；本接口返回 `empty: true`，由本地页照同样的顺序先判空。
 * · `@ash/three` 的 3D 负荷曲面（`<LoadSurfaceCard>`）仍由客户端组件自己决定
 *   画不画（能力探测 + reduced-motion），接口只给 `loadSeries` 数据。
 */

import type { WorkoutForStats } from '@ash/core/domain/index';
import {
  buildStatsPeriods,
  summarizeExercises,
  type StatsExerciseSummary,
  type StatsPeriodPayload,
} from '@/features/workouts/stats-aggregate';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 页面可选的最大时间窗（30 / 90 / 180 里的最大值） */
const WINDOW_DAYS = 180;
/** 查询窗口：当前窗口 + 紧邻的等长上一周期（幽灵线的数据来源） */
const QUERY_DAYS = WINDOW_DAYS * 2;
/** 单次最多取多少条会话（与页面同一个数：600 条 ≈ 每天 1.7 次训练） */
const MAX_SESSIONS = 600;

export interface StatsPayload {
  dataSource: 'demo' | 'database';
  /** 页面在「一条可统计的训练都没有」时的整页空态开关 */
  empty: boolean;
  /** 近 7 天负荷合计（页面首屏锚点） */
  weekLoad: number;
  /** 近 7 天训练次数（页面首屏锚点，与负荷是两个口径） */
  weekSessions: number;
  /** 近 30 天每日负荷（3D 负荷曲面输入；休息日不补 0） */
  loadSeries: Array<{ date: string; load: number }>;
  /** 3 个时间窗的全部图表数据（顺序与 STATS_PERIODS 一致） */
  periods: StatsPeriodPayload[];
  /** 动作下拉候选（按非热身组数降序、≤12 个） */
  exercises: StatsExerciseSummary[];
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const userId = await resolveUserId();
    const { prisma } = await import('@ash/db');

    const since = new Date(Date.now() - QUERY_DAYS * 86400000);

    const sessions = userId
      ? await prisma.workoutSession.findMany({
          where: { userId: BigInt(userId), deletedAt: null, startAt: { gte: since } },
          // 只取渲染与算法真正用到的字段：轨迹/心率区间这类大 JSON 不下发
          select: {
            id: true,
            sportType: true,
            startAt: true,
            durationS: true,
            distanceKm: true,
            trainLoad: true,
            calories: true,
            entries: {
              select: {
                exerciseId: true,
                order: true,
                sets: {
                  select: {
                    setIndex: true,
                    weightKg: true,
                    reps: true,
                    rir: true,
                    isWarmup: true,
                    setType: true,
                  },
                },
              },
            },
          },
          // 倒序 + 截断 = 丢的是最老的一段，不是最近的一段
          orderBy: { startAt: 'desc' },
          take: MAX_SESSIONS,
        })
      : [];

    const exercises = await prisma.exercise.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 300,
    });
    const nameById = new Map(exercises.map((item) => [Number(item.id), item.name]));

    /* ── 一次性转成 `@ash/core` 的输入形状（startAt 用 ISO 字符串）── */
    const statsSessions: WorkoutForStats[] = sessions
      .map((session) => ({
        id: Number(session.id),
        sportType: session.sportType,
        startAt: session.startAt.toISOString(),
        durationS: session.durationS,
        distanceKm: session.distanceKm,
        trainLoad: session.trainLoad,
        calories: session.calories,
        entries: session.entries.map((entry) => ({
          exerciseId: entry.exerciseId == null ? null : Number(entry.exerciseId),
          exerciseName: entry.exerciseId
            ? (nameById.get(Number(entry.exerciseId)) ?? '未知动作')
            : '未命名动作',
          sets: entry.sets
            .slice()
            .sort((a, b) => a.setIndex - b.setIndex)
            .map((set) => ({
              setIndex: set.setIndex,
              weightKg: set.weightKg,
              reps: set.reps,
              rir: set.rir,
              isWarmup: set.isWarmup,
              setType: set.setType,
            })),
        })),
      }))
      // 聚合函数都按时间正序推理（力量曲线、周分组、ACWR 回算），这里补上顺序
      .sort((a, b) => (String(a.startAt) < String(b.startAt) ? -1 : 1));

    /* ── 近 30 天每日负荷（3D 负荷曲面用；休息日不补 0）── */
    const loadByDate = new Map<string, number>();
    for (const session of statsSessions) {
      const date = String(session.startAt).slice(0, 10);
      const load = session.trainLoad ?? session.calories ?? 0;
      loadByDate.set(date, (loadByDate.get(date) ?? 0) + load);
    }
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const loadSeries = [...loadByDate.entries()]
      .filter(([date, load]) => date >= cutoff && load > 0)
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, load]) => ({ date, load }));

    const base = {
      dataSource: currentDataSource() as 'demo' | 'database',
      loadSeries,
    };

    if (statsSessions.length === 0) {
      const emptyPayload: StatsPayload = {
        ...base,
        empty: true,
        weekLoad: 0,
        weekSessions: 0,
        periods: [],
        exercises: [],
      };
      return ok(emptyPayload);
    }

    /* ── 三个时间窗的全部图表数据（含 E35 上一周期）── */
    const exerciseOptions = summarizeExercises(statsSessions);
    const periods = buildStatsPeriods(statsSessions, exerciseOptions);

    /*
      近 7 天锚点：与页面同一套过滤（先按 loadSeries 求和，再统计会话条数）。
      两个数字口径不同（负荷 vs 次数），所以都给。
    */
    const weekCutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const weekPoints = loadSeries.filter((point) => point.date >= weekCutoff);
    const weekLoad = weekPoints.reduce((sum, point) => sum + point.load, 0);
    const weekSessions = statsSessions.filter(
      (session) => String(session.startAt).slice(0, 10) >= weekCutoff,
    ).length;

    const payload: StatsPayload = {
      ...base,
      empty: false,
      weekLoad,
      weekSessions,
      periods,
      exercises: exerciseOptions,
    };

    return ok(payload);
  });
}