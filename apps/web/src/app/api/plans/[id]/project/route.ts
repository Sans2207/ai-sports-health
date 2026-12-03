/**
 * POST /api/plans/[id]/project —— 日历投影（规格 §8.7、§A3）
 *
 * 把周计划铺到日历上，标记每一天是「已完成 / 已跳过 / 待完成」：
 *  - 计划日 + 当天有对应训练记录      → done（带 workoutId）
 *  - 计划日 + 日期已过且没有记录      → skipped
 *  - 计划日 + 日期还没到              → pending
 *  - 非计划日                         → dayName = null，status = rest（前端按需过滤）
 *
 * 入参：{ from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }
 */

import { z } from 'zod';
import { diffDays, fromIsoDate, toIsoDate } from '@ash/core/format/index';
import { guarded, ok, fail, readJson, validate, requireUser } from '@/lib/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD'),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD'),
});

/** 把 JS 的 0=周日 转成计划里的 1=周一…7=周日 */
function isoWeekday(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await ctx.params;
    const planId = Number(id);
    if (!Number.isInteger(planId) || planId <= 0) {
      return fail('invalid_args', '计划编号不正确', 400);
    }

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = validate(bodySchema, body.body);
    if (!parsed.ok) return parsed.response;
    const { from, to } = parsed.data;

    const span = diffDays(from, to);
    if (span < 0) return fail('invalid_args', '结束日期不能早于开始日期', 400);
    if (span > 400) return fail('invalid_args', '一次最多投影 400 天', 400);

    const { prisma } = await import('@ash/db');

    const plan = await prisma.trainingPlan.findFirst({
      where: { id: BigInt(planId), userId: BigInt(auth.userId) },
      include: { days: { select: { weekday: true, name: true, slots: { select: { id: true } } } } },
    });
    if (!plan) return fail('not_found', '找不到这个训练计划', 404);

    const dayByWeekday = new Map(plan.days.map((day) => [day.weekday, day]));

    // 取区间内的训练记录（只关心"哪一天练了"）
    const workouts = await prisma.workoutSession.findMany({
      where: {
        userId: BigInt(auth.userId),
        deletedAt: null,
        startAt: { gte: fromIsoDate(from), lt: new Date(fromIsoDate(to).getTime() + 86400000) },
      },
      select: { id: true, startAt: true, sportType: true },
      orderBy: { startAt: 'asc' },
    });

    const workoutByDate = new Map<string, { id: number; sportType: string }>();
    for (const workout of workouts) {
      const key = toIsoDate(workout.startAt);
      // 同一天多次训练只记第一条（投影只需要"完成/未完成"）
      if (!workoutByDate.has(key)) {
        workoutByDate.set(key, { id: Number(workout.id), sportType: workout.sportType });
      }
    }

    const today = toIsoDate(new Date());
    const items: Array<{
      date: string;
      weekday: number;
      dayName: string | null;
      status: 'done' | 'skipped' | 'pending' | 'rest';
      workoutId: number | null;
      sportType: string | null;
      slotCount: number;
    }> = [];

    let cursor = fromIsoDate(from);
    const end = fromIsoDate(to);

    while (cursor.getTime() <= end.getTime()) {
      const date = toIsoDate(cursor);
      const weekday = isoWeekday(cursor);
      const planDay = dayByWeekday.get(weekday);
      const workout = workoutByDate.get(date);

      let status: 'done' | 'skipped' | 'pending' | 'rest';
      if (!planDay) status = 'rest';
      else if (workout) status = 'done';
      else if (date < today) status = 'skipped';
      else status = 'pending';

      items.push({
        date,
        weekday,
        dayName: planDay?.name ?? null,
        status,
        workoutId: workout?.id ?? null,
        sportType: workout?.sportType ?? null,
        slotCount: planDay?.slots.length ?? 0,
      });

      cursor = new Date(cursor.getTime() + 86400000);
    }

    const counts = items.reduce(
      (acc, item) => {
        acc[item.status] += 1;
        return acc;
      },
      { done: 0, skipped: 0, pending: 0, rest: 0 },
    );

    return ok({
      planId,
      planName: plan.name,
      from,
      to,
      counts,
      // 只统计"计划日"的完成率，休息日不参与（否则完成率会被稀释）
      completionRate:
        counts.done + counts.skipped + counts.pending > 0
          ? Math.round((counts.done / (counts.done + counts.skipped + counts.pending)) * 100) / 100
          : null,
      items,
    });
  });
}
