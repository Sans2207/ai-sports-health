/**
 * /api/daily-summary —— 每日聚合（步数 / 睡眠 / 静息心率 / 血氧 / 压力 / 消耗）
 *                     规格 §3.2 B4 / §8.7 端点总表
 *
 * GET ?from&to：按日期升序返回区间内的日聚合（默认近 30 天）。
 * 数据来自 MiFitness「aggregated_fitness_data」导入物化后的 daily_summary。
 */

import { guarded, ok, readDateRange, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    /* 日期参数必须校验：Invalid Date 传进 Prisma 的 where 会直接 500
       （eadDefaultFrom 只负责算默认区间，不做格式校验） */
    const fallbackTo = todayIso();
    const fallbackFrom = readDefaultFrom(url, fallbackTo);
    const range = readDateRange(url, { from: fallbackFrom, to: fallbackTo });
    if (!range.ok) return range.response;
    const { from, to } = range;

    if (currentDataSource() === 'demo') {
      return ok({ from, to, items: [] });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const rows = await prisma.dailySummary.findMany({
      where: {
        userId: BigInt(auth.userId),
        date: { gte: new Date(from), lte: new Date(to) },
      },
      orderBy: { date: 'asc' },
    });

    return ok({
      from,
      to,
      items: rows.map((row) => ({
        date: row.date.toISOString().slice(0, 10),
        steps: row.steps,
        activeCalories: row.activeCalories,
        caloriesBurned: row.caloriesBurned,
        sleepMin: row.sleepMin,
        restingHr: row.restingHr,
        spo2: row.spo2,
        stress: row.stress,
        standCount: row.standCount,
        source: row.source,
      })),
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** 未显式传 from 时按 ?days=N 回推（默认 30 天） */
function readDefaultFrom(url: URL, to: string): string {
  const days = Number(url.searchParams.get('days') ?? 30);
  const span = Number.isFinite(days) && days > 0 ? Math.min(days, 730) : 30;
  const d = new Date(`${to}T00:00:00`);
  d.setDate(d.getDate() - (span - 1));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
