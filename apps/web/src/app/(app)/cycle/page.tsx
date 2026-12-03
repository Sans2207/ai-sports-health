/**
 * 经期（2026-10-29 改版 · 模板 A）
 *
 * 服务端取当前登录用户自己的经期记录并算好预测（predictCycle）与提醒（shouldRemindCycle），
 * 交互交给 features/cycle 的客户端组件。默认私有：只有本人可读写自己的记录。
 */

import { predictCycle, shouldRemindCycle, summarizeCycleLog } from '@ash/core/cycle/index';
import { toIsoDate } from '@ash/core/format/index';
import { ErrorState } from '@ash/ui';
import { CycleTracker, type CycleLogView } from '@/features/cycle/cycle-tracker';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function CyclePage() {
  const user = await resolveCurrentUser();
  if (!user) {
    return <ErrorState what="请先登录" />;
  }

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

  // 预测需要「按时间升序」的历史
  const history = [...logs]
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((log) => ({ startDate: log.startDate, endDate: log.endDate }));

  const prediction = predictCycle(history);
  const remind = shouldRemindCycle(prediction);

  return <CycleTracker logs={logs} prediction={prediction} remind={remind} />;
}