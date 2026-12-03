/**
 * 统计（`/stats` · 模板 A · 4 卡 + 时间窗分段）
 *
 * ── 2026-10-30 批次 B（预算收口）：聚合上移到本文件（RSC）──────────────────
 * 改前本页只把 400 条 session 交给 `<StatsPanel>`（客户端），由浏览器把
 * `@ash/core` 的聚合函数再跑一遍 —— `/stats` 因此有一块 **12.2 KB gz 的独有 chunk**。
 * 现在：一次算好 3 个时间窗，只下发**画图要用的行**。
 *
 * ⚠️ 查询窗口必须 = 最大时间窗 × 2（360 天）。只看 180 天的话，
 * 180 天档的"上一周期"（E35 幽灵线）没有数据可对齐，那三张图的幽灵线会永远不出现。
 *
 * 3D 负荷曲面仍然是条件渲染（3D 关闭 / 能力不足 / 无数据时整块不出现）。
 */

import Link from 'next/link';
import { BarChart3, Plus } from 'lucide-react';
import { Button, Card, EmptyState } from '@ash/ui';
import type { WorkoutForStats } from '@ash/core/domain/index';
import { StatsPanel } from '@/features/workouts/stats-panel';
import { buildStatsPeriods, summarizeExercises } from '@/features/workouts/stats-aggregate';
import { LoadSurfaceCard } from '@/features/workouts/load-surface-card';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

/** 页面可选的最大时间窗（30 / 90 / 180 里的最大值） */
const WINDOW_DAYS = 180;
/** 查询窗口：当前窗口 + 紧邻的等长上一周期（幽灵线的数据来源） */
const QUERY_DAYS = WINDOW_DAYS * 2;
/**
 * 单次最多取多少条会话。
 *
 * 原来 400 条覆盖 180 天够用；窗口翻倍后要跟着放大，否则**最近**的训练会被截掉
 * （这比丢掉老数据严重得多）。同时改成按开始时间倒序取，保证被截掉的永远是
 * 最老的那一段。600 条 ≈ 每天 1.7 次训练，正常使用不会触顶。
 */
const MAX_SESSIONS = 600;

export default async function StatsPage() {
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
                select: { setIndex: true, weightKg: true, reps: true, rir: true, isWarmup: true, setType: true },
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

  /* ── 一次性转成 `@ash/core` 的输入形状（startAt 用 ISO 字符串，core 内部再解析）── */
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
        exerciseName: entry.exerciseId ? (nameById.get(Number(entry.exerciseId)) ?? '未知动作') : '未命名动作',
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

  if (statsSessions.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<BarChart3 className="h-7 w-7" strokeWidth={1.5} />}
          title="还没有可统计的训练"
          description="统计基于已完成的运动记录；记一次或同步手环后，这里会出现趋势与个人纪录。"
          actionLabel="记录"
          actionHref="/workouts/new"
        />
      </Card>
    );
  }

  /* ── 三个时间窗的全部图表数据（含 E35 上一周期，覆盖不足时对应项为 null）── */
  const exerciseOptions = summarizeExercises(statsSessions);
  const periods = buildStatsPeriods(statsSessions, exerciseOptions);

  /*
    近 7 天锚点：评审第 2 条对 /stats 的判定是「**无锚点** —— 首屏直接是图表，
    无标题级数字」。纯图表首屏没有任何"先看这个数"的东西，读者不知道该关注什么。
    这里补的量就是下面那张曲面图在说的同一件事 —— 只是先给一个**可读的量级**，
    图表负责"怎么分布"。训练次数作为副指标（次数与负荷是两种口径，都给比只给一个诚实）。
  */
  const weekCutoff = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const weekPoints = loadSeries.filter((point) => point.date >= weekCutoff);
  const weekLoad = weekPoints.reduce((sum, point) => sum + point.load, 0);
  const weekSessions = statsSessions.filter(
    (session) => String(session.startAt).slice(0, 10) >= weekCutoff,
  ).length;

  return (
    <div className="space-y-3 lg:space-y-4">
      <div className="flex items-end justify-between gap-3">
        <p className="text-200 font-semibold tracking-title text-ink">训练统计</p>
        <Button size="sm" asChild>
          <Link href="/workouts/new">
            <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            记录
          </Link>
        </Button>
      </div>

      <div className="flex items-baseline justify-between gap-3">
        <div>
          <p className="text-100 font-medium text-ink-2">近 7 天负荷</p>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="tnum text-hero font-semibold leading-none tracking-tight text-ink">
              {weekLoad.toLocaleString('zh-CN')}
            </span>
            <span className="text-200 font-medium text-ink-3">负荷</span>
          </div>
        </div>
        <p className="tnum text-100 text-ink-3">{weekSessions} 次训练</p>
      </div>

      <LoadSurfaceCard series={loadSeries} />

      <StatsPanel periods={periods} exercises={exerciseOptions} />
    </div>
  );
}