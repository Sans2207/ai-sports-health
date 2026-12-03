/**
 * GET /api/mobile/workout-plans/plans —— 训练计划页（`/workouts/plans`）的取数
 *
 * ## 为什么需要这个接口
 *
 * 产品页 `app/(app)/workouts/plans/page.tsx` 是 **Server Component**：它直接
 * `await prisma.trainingPlan.findFirst(...)` 查库，把结果当 props 交给客户端组件
 * `<PlanBoard>`。APK 里没有 Node、没有 Postgres，也没有 RSC 运行时，
 * 所以「同一个页面」在本地 App 里只能拆成两半：
 *
 *   界面  = 原样复用 `<PlanBoard>`（`@/features/workouts/plan-board`）
 *   数据  = 本接口，把页面里那几段查询原样搬过来
 *
 * 页面本身**没有**把取数抽成可复用的函数（逻辑全写在 RSC 里），所以这里只能
 * 照着页面逐段搬。为了不让两边慢慢漂移，遵守两条硬规矩：
 *
 *  1. 一律调用页面用的**同一个** `@ash/core` 函数（`summarizeLastPerformance`），
 *     推算「建议重量」的 `suggestProgression` 仍然留在客户端组件里跑 —— 与网页
 *     完全相同的一行代码，不在这里重算。
 *  2. 查询条件、排序、`take`、默认骨架（`DEFAULT_NAMES`）、投影窗口（-7…+6 天）
 *     **逐字照抄**页面。任何一处改动都要同时改页面，否则手机上会少一天/多一天。
 *
 * ## 口径上的一处「已存在的怪癖」（照抄，不修）
 *
 * 页面里日历投影用的 `workoutByDate` 来自**力量训练**会话（sessions 查询带了
 * `sportType: 'strength_training'`）。也就是说：计划日当天如果只跑了步、没做
 * 力量，网页上会显示「已跳过」。这不是本接口引入的差异，是页面现状；
 * 这里保持一致，避免「手机说完成了、电脑说跳过了」。
 *
 * ## 鉴权
 *
 * 与页面一致用 `resolveUserId()`（不是 `requireUser()`）：免登录模式下它会回退到
 * 默认账号，未登录时返回 null → 页面渲染「默认骨架 + 空投影」。
 * 本地 App 的约定见 `apps/android-app/src/lib/api.ts` 文件头。
 */

import { summarizeLastPerformance } from '@ash/core/training/index';
import type { ProgressionConfig } from '@ash/core/domain/index';
import type {
  LastPerformanceView,
  PlanDayView,
  ProjectionDayView,
} from '@/features/workouts/plan-board';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 没有计划时给每一天的默认主题（与页面同名常量，逐字一致） */
const DEFAULT_NAMES: Record<number, string> = {
  1: '推',
  2: '拉',
  3: '腿',
  4: '休息',
  5: '推',
  6: '拉',
  7: '休息',
};

export interface PlansPayload {
  dataSource: 'demo' | 'database';
  days: PlanDayView[];
  exercises: Array<{ id: number; name: string }>;
  /** 键是动作 id（JSON 里是字符串键，客户端按 number 索引即可） */
  lastPerformance: Record<number, LastPerformanceView>;
  projection: ProjectionDayView[];
  hasPlan: boolean;
  planId: number | null;
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const userId = await resolveUserId();
    const { prisma } = await import('@ash/db');

    const exercises = await prisma.exercise.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 300,
    });

    const plan = userId
      ? await prisma.trainingPlan.findFirst({
          where: { userId: BigInt(userId), isActive: true },
          include: { days: { include: { slots: true } } },
          orderBy: { id: 'desc' },
        })
      : null;

    // 近 120 天力量训练（倒序）→ 每个动作取最近一次表现
    const sessions = userId
      ? await prisma.workoutSession.findMany({
          where: {
            userId: BigInt(userId),
            deletedAt: null,
            sportType: 'strength_training',
            startAt: { gte: new Date(Date.now() - 120 * 86400000) },
          },
          include: { entries: { include: { sets: true } } },
          orderBy: { startAt: 'desc' },
          take: 80,
        })
      : [];

    const lastPerformance: Record<number, LastPerformanceView> = {};
    for (const session of sessions) {
      for (const entry of session.entries) {
        if (!entry.exerciseId) continue;
        const exerciseId = Number(entry.exerciseId);
        if (lastPerformance[exerciseId]) continue;
        const summary = summarizeLastPerformance(
          entry.sets.map((set) => ({
            weightKg: set.weightKg,
            reps: set.reps,
            rir: set.rir,
            isWarmup: set.isWarmup,
          })),
        );
        if (summary) {
          lastPerformance[exerciseId] = {
            ...summary,
            rir: summary.rir ?? null,
            completedSets: summary.completedSets ?? null,
          };
        }
      }
    }

    // 周计划视图（没有计划时给默认骨架）
    const days: PlanDayView[] = [1, 2, 3, 4, 5, 6, 7].map((weekday) => {
      const found = plan?.days.find((day) => day.weekday === weekday);
      const nameById = new Map(exercises.map((exercise) => [Number(exercise.id), exercise.name]));
      const slots = (found?.slots ?? [])
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((slot) => {
          const config = (slot.progression as Partial<ProgressionConfig>) ?? {};
          return {
            key: `db-${Number(slot.id)}`,
            exerciseId: Number(slot.exerciseId),
            exerciseName: nameById.get(Number(slot.exerciseId)) ?? '未知动作',
            targetSets: slot.targetSets,
            progression: {
              type: config.type ?? 'weight',
              step: config.step ?? 2.5,
              maxReps: config.maxReps ?? null,
              minReps: config.minReps ?? null,
            } satisfies ProgressionConfig,
          };
        });
      return { weekday, name: found?.name ?? DEFAULT_NAMES[weekday] ?? '训练', slots };
    });

    // 日历投影：今天前后各 7 天
    const workoutByDate = new Map<string, number>();
    for (const session of sessions) {
      const key = isoOf(session.startAt);
      if (!workoutByDate.has(key)) workoutByDate.set(key, Number(session.id));
    }

    const projection: ProjectionDayView[] = [];
    for (let offset = -7; offset <= 6; offset++) {
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() + offset);
      const weekday = jsWeekdayToIso(date.getDay());
      const dayPlan = days.find((day) => day.weekday === weekday);
      if (!dayPlan || dayPlan.slots.length === 0) continue;

      const iso = isoOf(date);
      const workoutId = workoutByDate.get(iso) ?? null;
      const status: ProjectionDayView['status'] =
        workoutId != null ? 'done' : offset < 0 ? 'skipped' : 'pending';

      projection.push({ date: iso, weekday, dayName: dayPlan.name, status, workoutId });
    }

    const payload: PlansPayload = {
      dataSource: currentDataSource(),
      days,
      exercises: exercises.map((exercise) => ({ id: Number(exercise.id), name: exercise.name })),
      lastPerformance,
      projection,
      hasPlan: plan != null,
      planId: plan ? Number(plan.id) : null,
    };

    return ok(payload);
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** JS getDay()（0=周日）→ ISO 周编号（1=周一 … 7=周日） */
function jsWeekdayToIso(jsDay: number): number {
  return jsDay === 0 ? 7 : jsDay;
}

function isoOf(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}