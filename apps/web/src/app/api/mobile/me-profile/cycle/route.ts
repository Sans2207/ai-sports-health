/**
 * GET /api/mobile/me-profile/cycle —— 本地 App「周期」页（`/cycle`）的取数接口。
 *
 * ## 与页面 `app/(app)/cycle/page.tsx` 的关系
 *
 * 页面只有一段 server block：读当前用户的 cycle_log → `summarizeCycleLog` 算出每条
 * 的持续天数 → 转成升序历史 → `predictCycle()` / `shouldRemindCycle()`。
 * 这里**逐行搬过来**，返回的正是 `<CycleTracker logs prediction remind>` 三个 props。
 *
 * 为什么不直接复用现成的 `GET /api/cycle`：
 *   · `/api/cycle` 的 logs 里把汇总塞在 `summary: { durationDays, ... }` 里，
 *     而组件 `CycleLogView` 要的是**扁平**的 `durationDays`；
 *   · `/api/cycle` 还带 `ownerId / isSelf / scope / advice` 这一套「能看谁的」语义，
 *     周期页只读自己，用不上。
 * 转换本身没有算法，两边算 durationDays 都调 `summarizeCycleLog`（同一个函数）。
 *
 * ## 写操作不走这里
 *
 * 新增 / 编辑 / 删除都在组件里直连 `POST|PATCH|DELETE /api/cycle`（原样复用）。
 * 本文件只读。
 *
 * ## 未登录
 *
 * 页面在没用户时渲染 `<ErrorState what="请先登录" />`。这里等价地回 401
 * （`{ error: { code: 'unauthorized', message: '请先登录' } }`），
 * App 侧把 message 原样显示在错误态里。
 */

import { predictCycle, shouldRemindCycle, summarizeCycleLog } from '@ash/core/cycle/index';
import { toIsoDate } from '@ash/core/format/index';
import type { CycleLogView } from '@/features/cycle/cycle-tracker';
import { fail, guarded, ok } from '@/lib/api';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const user = await resolveCurrentUser();
    if (!user) return fail('unauthorized', '请先登录', 401);

    let logs: CycleLogView[] = [];

    if (currentDataSource() === 'database') {
      const { prisma } = await import('@ash/db');
      const rows = await prisma.cycleLog.findMany({
        where: { userId: BigInt(user.id) },
        orderBy: { startDate: 'desc' },
      });

      logs = rows.map((row) => {
        const startDate = toIsoDate(row.startDate);
        const endDate = row.endDate ? toIsoDate(row.endDate) : null;
        const summary = summarizeCycleLog({
          startDate,
          endDate,
          flow: row.flow,
          symptoms: row.symptoms,
          temperature: row.temperature,
        });
        return {
          id: Number(row.id),
          startDate,
          endDate,
          durationDays: summary.durationDays,
          flow: row.flow,
          symptoms: row.symptoms,
          temperature: row.temperature,
          mood: row.mood,
        };
      });
    }

    /* 预测需要「按时间升序」的历史（页面同款：复制一份再排序，不改 logs 顺序） */
    const history = [...logs]
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((log) => ({ startDate: log.startDate, endDate: log.endDate }));

    const prediction = predictCycle(history);
    const remind = shouldRemindCycle(prediction);

    return ok({ logs, prediction, remind, dataSource: currentDataSource() });
  });
}