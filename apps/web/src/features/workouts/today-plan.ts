/**
 * 训练计划 → 「今天该练什么」。
 *
 * ## 为什么单独一个模块
 *
 * 这份查询原本只存在于 `app/api/mobile/workout-plans/plans/route.ts` 里
 * （返回整周七天 + 全部动作 + 最近表现 + 日历投影，一个很大的 payload）。
 * 但运动概览页只需要其中**一天**：今天练什么、几个动作、各几组。
 *
 * 三条路都不合适：
 *  · 让概览页 fetch 那个接口 → 服务端组件里套一层 HTTP 自调用，多一次序列化，
 *    还得把 `PlansPayload` 整个塞进 props；
 *  · 把 `PlansPayload` 的形状抄一份 → 抄的那一刻就埋下"两边慢慢长歪"的种子；
 *  · 在页面里直接写 prisma 查询 → 页面就开始管数据了，与 `/api/mobile` 那份
 *    必然不同步（今天的 `weight × reps` 建议逻辑改一处、漏一处）。
 *
 * 所以：**只把"取今天这一天"抽出来**，返回最小的、只够概览页用的形状。
 * 计划页那边仍然用它自己那份完整查询（它需要七天 + 投影，不该被这里收缩）。
 *
 * ## 没有计划时返回什么
 *
 * `null` + `plannedWeekdays: []`。概览页据此渲染"这周还没排计划 / 去排计划"，
 * **不编造**"推 / 拉 / 腿"这种默认分区 —— 默认分区是计划页的引导骨架，
 * 不是用户真的排过的内容，放到概览页会变成谎报。
 */

import { summarizeLastPerformance } from '@ash/core/training/index';
import { currentDataSource } from '@/lib/data';

export interface TodayPlanExercise {
  name: string;
  sets: number;
  reps: number;
}

export interface TodayPlan {
  /** 今天这一天在计划里的名字（"推" / "拉" / "腿"…） */
  planLabel: string;
  /** 今天要做的动作（已按 order 排好、已带上次表现的建议参数） */
  exercises: TodayPlanExercise[];
  /** 本周哪几天排了训练（0=周一 … 6=周日），概览的周节奏条要用 */
  plannedWeekdays: number[];
}

/** ISO 日期 → 「周一=0 … 周日=6」 */
function isoWeekdayIndex(iso: string): number {
  const date = new Date(`${iso}T00:00:00`);
  return (date.getDay() + 6) % 7;
}

/**
 * 取「今天」那一天的训练计划。
 *
 * @param today ISO 日期（`YYYY-MM-DD`）
 */
export async function loadTodayPlan(today: string): Promise<TodayPlan | null> {
  if (currentDataSource() === 'demo') return null;

  const { prisma } = await import('@ash/db');
  const { resolveUserId } = await import('@/lib/auth/session');
  const userId = await resolveUserId();
  if (!userId) return null;

  const plan = await prisma.trainingPlan.findFirst({
    where: { userId: BigInt(userId), isActive: true },
    include: { days: { include: { slots: { orderBy: { order: 'asc' } } } } },
    orderBy: { id: 'desc' },
  });
  if (!plan) return null;

  /* 本周排了训练的日子（有 slot 才算，"休息"那天不算） */
  const plannedWeekdays = plan.days
    .filter((day) => day.slots.length > 0)
    .map((day) => day.weekday - 1)
    .filter((index) => index >= 0 && index <= 6);

  /* Prisma 的 weekday 是 1–7（周一=1）；今天对应哪一个 */
  const todayWeekday = isoWeekdayIndex(today) + 1;
  const day = plan.days.find((item) => item.weekday === todayWeekday);
  if (!day || day.slots.length === 0) {
    return { planLabel: day?.name ?? '休息', exercises: [], plannedWeekdays };
  }

  /* 动作名 */
  const exerciseIds = day.slots.map((slot) => slot.exerciseId);
  const exercises = await prisma.exercise.findMany({
    where: { id: { in: exerciseIds } },
    select: { id: true, name: true },
  });
  const nameById = new Map(exercises.map((item) => [Number(item.id), item.name]));

  /*
   * 每个动作"上次做到多少" → 建议重量与次数。
   *
   * 与 `/api/mobile/workout-plans/plans` 用的是同一个 `summarizeLastPerformance`，
   * 口径必然一致；只是这里只取今天这 2–5 个动作，不回溯全部 20 个动作的历史。
   */
  const recent = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      sportType: 'strength_training',
      startAt: { gte: new Date(Date.now() - 120 * 86400000) },
    },
    include: { entries: { include: { sets: true } } },
    orderBy: { startAt: 'desc' },
    take: 40,
  });

  const lastByExercise = new Map<number, ReturnType<typeof summarizeLastPerformance>>();
  for (const session of recent) {
    for (const entry of session.entries) {
      if (!entry.exerciseId) continue;
      const id = Number(entry.exerciseId);
      if (!exerciseIds.some((wanted) => Number(wanted) === id)) continue;
      if (lastByExercise.has(id)) continue;
      lastByExercise.set(
        id,
        summarizeLastPerformance(
          entry.sets.map((set) => ({
            weightKg: set.weightKg,
            reps: set.reps,
            rir: set.rir,
            isWarmup: set.isWarmup,
          })),
        ),
      );
    }
  }

  const list: TodayPlanExercise[] = day.slots.map((slot) => {
    const suggestion = lastByExercise.get(Number(slot.exerciseId));
    return {
      name: nameById.get(Number(slot.exerciseId)) ?? '未知动作',
      sets: slot.targetSets,
      /* 没有历史时给 8 次这个中性默认值（与计划页一致），有历史就用上次的 */
      reps: suggestion?.reps ?? 8,
    };
  });

  return { planLabel: day.name, exercises: list, plannedWeekdays };
}
