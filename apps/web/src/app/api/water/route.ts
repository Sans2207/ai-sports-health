/**
 * /api/water —— 饮水记录（规格 §8.7 / §3.3 C8）
 *
 * GET  ?date=YYYY-MM-DD：返回该日饮水明细 + 合计 + 目标
 * POST { ml?, date? }：记录一次饮水，默认 +200ml（C8 一键 +200ml）
 */

import { z } from 'zod';
import { checkIdempotency, fail, guarded, ok, readJson, rememberIdempotency, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

/** 无个性化设置时的默认每日饮水目标（ml） */
const DEFAULT_TARGET_ML = 2000;

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const date = url.searchParams.get('date')?.trim() || todayIso();

    if (currentDataSource() === 'demo') {
      return ok({ date, totalMl: 0, targetMl: DEFAULT_TARGET_ML, entries: [] });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const day = new Date(date);
    if (Number.isNaN(day.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    const rows = await prisma.waterLog.findMany({
      where: { userId: BigInt(auth.userId), date: day },
      orderBy: { ts: 'asc' },
    });

    const totalMl = rows.reduce((sum, row) => sum + row.ml, 0);

    return ok({
      date,
      totalMl,
      targetMl: DEFAULT_TARGET_ML,
      remainingMl: Math.max(0, DEFAULT_TARGET_ML - totalMl),
      entries: rows.map((row) => ({ id: Number(row.id), ml: row.ml, ts: row.ts.toISOString() })),
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const addSchema = z.object({
  ml: z.number().int().min(1).max(5000).optional(),
  date: z.string().trim().optional(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法记录饮水', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(addSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const ml = parsed.data.ml ?? 200;
    const dateStr = parsed.data.date ?? todayIso();
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    const { prisma } = await import('@ash/db');
    const row = await prisma.waterLog.create({
      data: { userId: BigInt(auth.userId), date, ml, ts: new Date() },
    });

    const sameDay = await prisma.waterLog.findMany({
      where: { userId: BigInt(auth.userId), date },
      select: { ml: true },
    });
    const totalMl = sameDay.reduce((sum, r) => sum + r.ml, 0);

    const data = {
      id: Number(row.id),
      date: dateStr,
      ml,
      totalMl,
      targetMl: DEFAULT_TARGET_ML,
      remainingMl: Math.max(0, DEFAULT_TARGET_ML - totalMl),
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
