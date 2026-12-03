/**
 * /api/body/measurements —— 体重 / 体脂 / 围度（规格 §3.2 B3 / §8.7）
 *
 * GET  ?from&to：按日期升序返回体测记录（默认近 90 天）
 * POST 写入一条体测；**幂等**：按 (userId, date) upsert，同一日期重复提交只更新不新增（规格 §9.3）
 */

import { z } from 'zod';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
  readDateRange,
  readJson,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    /* 日期参数必须校验，理由同 workouts：Invalid Date 进 Prisma 直接 500 */
    const range = readDateRange(url, { from: addDaysIso(todayIso(), -89), to: todayIso() });
    if (!range.ok) return range.response;
    const { from, to } = range;

    if (currentDataSource() === 'demo') {
      return ok({ from, to, items: [] });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const rows = await prisma.bodyMeasurement.findMany({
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
        id: Number(row.id),
        date: row.date.toISOString().slice(0, 10),
        weightKg: row.weightKg,
        bodyFatPct: row.bodyFatPct,
        girths: (row.girths as Record<string, number>) ?? {},
        source: row.source,
      })),
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const measurementSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD').optional(),
    weightKg: z.number().min(20).max(400).nullable().optional(),
    bodyFatPct: z.number().min(3).max(70).nullable().optional(),
    girths: z.record(z.string(), z.number().min(0).max(300)).optional(),
  })
  .refine((v) => v.weightKg != null || v.bodyFatPct != null || (v.girths && Object.keys(v.girths).length > 0), {
    message: '至少填写体重、体脂率或一项围度',
  });

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法记录身体数据', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(measurementSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const dateStr = input.date ?? todayIso();
    // @db.Date：日期字符串按 UTC 零点解析，避免本地时区把日期挪一天
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return fail('invalid_args', '日期格式不正确', 400);

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);

    // 同一日期只保留一条（规格 §9.3 去重键 userId + date）
    const row = await prisma.bodyMeasurement.upsert({
      where: { userId_date: { userId, date } },
      create: {
        userId,
        date,
        weightKg: input.weightKg ?? null,
        bodyFatPct: input.bodyFatPct ?? null,
        girths: input.girths ?? {},
        source: 'manual',
      },
      update: {
        ...(input.weightKg !== undefined ? { weightKg: input.weightKg } : {}),
        ...(input.bodyFatPct !== undefined ? { bodyFatPct: input.bodyFatPct } : {}),
        ...(input.girths !== undefined ? { girths: input.girths } : {}),
      },
    });

    const data = {
      id: Number(row.id),
      date: dateStr,
      weightKg: row.weightKg,
      bodyFatPct: row.bodyFatPct,
      girths: (row.girths as Record<string, number>) ?? {},
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
