/**
 * /api/daily-manual —— 首页热量卡的「手动补录」（规格 §11.9 首页）
 *
 * 首页顶部只显示三个数：基础代谢（档案自动算）· 今日已吃 · 今日运动消耗。
 * 后两个由用户自己填，本接口就是它们的落库处：
 *  - `intakeKcal`  手动补充的「今日已吃」，与饮食日记汇总**相加**；
 *  - `exerciseKcal` 手动填的「今日运动消耗」，当天**没有**运动明细记录时生效
 *                  （有运动记录时首页以记录汇总为准，见 `(app)/page.tsx`）。
 *
 * GET  ?date=YYYY-MM-DD ：读取当天补录（没有则回 null）
 * POST { date?, intakeKcal?, exerciseKcal? } ：按 (userId, date) **幂等 upsert**
 */

import { z } from 'zod';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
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
    const dateStr = url.searchParams.get('date')?.trim() || todayIso();
    const date = parseDate(dateStr);
    if (!date) return fail('invalid_args', '日期格式应为 YYYY-MM-DD', 400);

    if (currentDataSource() === 'demo') {
      return ok({ date: dateStr, intakeKcal: null, exerciseKcal: null });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const row = await prisma.dailyManualEntry.findUnique({
      where: { userId_date: { userId: BigInt(auth.userId), date } },
    });

    return ok({
      date: dateStr,
      intakeKcal: row?.intakeKcal ?? null,
      exerciseKcal: row?.exerciseKcal ?? null,
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const manualSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD').optional(),
    /** 今日已吃（手动补充）；传 null 表示清除这一项 */
    intakeKcal: z.number().min(0).max(20000).nullable().optional(),
    /** 今日运动消耗；传 null 表示清除这一项 */
    exerciseKcal: z.number().min(0).max(20000).nullable().optional(),
  })
  .refine((v) => v.intakeKcal !== undefined || v.exerciseKcal !== undefined, {
    message: '至少填写「今日已吃」或「今日运动消耗」',
  });

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存手动录入', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(manualSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const dateStr = input.date ?? todayIso();
    const date = parseDate(dateStr);
    if (!date) return fail('invalid_args', '日期格式不正确', 400);

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);

    // 同一日期只保留一条（与 body_measurement 同款幂等策略）
    const row = await prisma.dailyManualEntry.upsert({
      where: { userId_date: { userId, date } },
      create: {
        userId,
        date,
        intakeKcal: input.intakeKcal ?? null,
        exerciseKcal: input.exerciseKcal ?? null,
      },
      update: {
        ...(input.intakeKcal !== undefined ? { intakeKcal: input.intakeKcal } : {}),
        ...(input.exerciseKcal !== undefined ? { exerciseKcal: input.exerciseKcal } : {}),
      },
    });

    const body = JSON.stringify({
      data: {
        date: dateStr,
        intakeKcal: row.intakeKcal,
        exerciseKcal: row.exerciseKcal,
      },
    });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** @db.Date：按 UTC 零点解析，避免本地时区把日期挪一天 */
function parseDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
