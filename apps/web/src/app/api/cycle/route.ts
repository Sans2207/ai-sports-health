/**
 * /api/cycle —— 经期记录与预测（规格 §3.6 F3、§8.7）
 *
 * GET    ?userId=  读取经期记录 + 预测（含 avgCycleLength / nextStart / ovulation /
 *                   fertileWindow / currentPhase / daysUntilNext / confidence / note /
 *                   advice / remind）。默认只读**当前登录用户自己**的记录；
 *                   读对方必须其 profile.visibility.cycle !== 'private'，否则 403。
 * POST   新增一条经期记录（仅写自己）
 * PATCH  修改自己的一条记录（按 id）
 * DELETE ?id=  删除自己的一条记录
 *
 * 预测口径一律调用 packages/core 的 predictCycle / cyclePhaseAdvice / shouldRemindCycle，
 * 本文件不重写任何计算逻辑（README §4「计算口径」）。
 */

import { z } from 'zod';
import { cyclePhaseAdvice, predictCycle, shouldRemindCycle, summarizeCycleLog } from '@ash/core/cycle/index';
import { toIsoDate } from '@ash/core/format/index';
import type { VisibilityScope } from '@ash/core/domain/index';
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
export const dynamic = 'force-dynamic';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 开始/结束日期用「当地日期的 UTC 零点」，与 @db.Date 字段一致 */
function iso(date: Date): string {
  return toIsoDate(date);
}

const createSchema = z.object({
  startDate: z.string().trim().regex(DATE_RE, '请选择经期开始的日期'),
  endDate: z.string().trim().regex(DATE_RE, '结束日期格式不正确').optional().nullable(),
  flow: z.enum(['light', 'medium', 'heavy']).optional().nullable(),
  symptoms: z.array(z.string().trim().min(1).max(20)).max(20).optional(),
  temperature: z.number().min(30, '体温看起来不正常').max(45, '体温看起来不正常').optional().nullable(),
  mood: z.string().trim().max(30).optional().nullable(),
});

const editSchema = z.object({
  id: z.number().int().positive(),
  startDate: z.string().trim().regex(DATE_RE, '请选择经期开始的日期').optional(),
  endDate: z.string().trim().regex(DATE_RE, '结束日期格式不正确').optional().nullable(),
  flow: z.enum(['light', 'medium', 'heavy']).optional().nullable(),
  symptoms: z.array(z.string().trim().min(1).max(20)).max(20).optional(),
  temperature: z.number().min(30, '体温看起来不正常').max(45, '体温看起来不正常').optional().nullable(),
  mood: z.string().trim().max(30).optional().nullable(),
});

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const targetParam = url.searchParams.get('userId');
    const targetUserId = targetParam ? Number(targetParam) : auth.userId;
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      return fail('invalid_args', '要查看的用户不正确', 400);
    }

    if (currentDataSource() === 'demo') {
      const prediction = predictCycle([]);
      return ok({
        ownerId: auth.userId,
        isSelf: true,
        scope: 'private' satisfies VisibilityScope,
        logs: [],
        prediction,
        advice: cyclePhaseAdvice(prediction.currentPhase),
        remind: false,
      });
    }

    // 读对方数据前先检查可见性：数据所有者决定「谁能看」
    let scope: VisibilityScope = 'private';
    if (targetUserId !== auth.userId) {
      const { prisma } = await import('@ash/db');
      const ownerProfile = await prisma.profile.findUnique({ where: { userId: BigInt(targetUserId) } });
      const visibility = (ownerProfile?.visibility as Record<string, string> | null) ?? null;
      scope = (visibility?.cycle as VisibilityScope) ?? 'private';
      if (scope === 'private') {
        return fail('unauthorized', '对方的经期记录设为「仅自己可见」，你无权查看', 403);
      }
    }

    const { prisma } = await import('@ash/db');
    const rows = await prisma.cycleLog.findMany({
      where: { userId: BigInt(targetUserId) },
      orderBy: { startDate: 'desc' },
    });

    const history = rows
      .map((row) => ({ startDate: iso(row.startDate), endDate: row.endDate ? iso(row.endDate) : null }))
      .reverse(); // predictCycle 内部会排序，这里保持时间升序更直观

    const prediction = predictCycle(history);
    const logs = rows.map((row) => {
      const startDate = iso(row.startDate);
      const endDate = row.endDate ? iso(row.endDate) : null;
      return {
        id: Number(row.id),
        startDate,
        endDate,
        flow: row.flow,
        symptoms: row.symptoms,
        temperature: row.temperature,
        mood: row.mood,
        summary: summarizeCycleLog({ startDate, endDate, flow: row.flow, symptoms: row.symptoms, temperature: row.temperature }),
      };
    });

    return ok({
      ownerId: targetUserId,
      isSelf: targetUserId === auth.userId,
      scope,
      logs,
      prediction,
      advice: cyclePhaseAdvice(prediction.currentPhase),
      remind: shouldRemindCycle(prediction),
    });
  });
}

/* ----------------------------- POST ----------------------------- */

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法记录经期', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(createSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const input = parsed.data;
    if (input.endDate && input.endDate < input.startDate) {
      return fail('invalid_args', '结束日期不能早于开始日期', 400);
    }

    const { prisma } = await import('@ash/db');
    const row = await prisma.cycleLog.create({
      data: {
        userId: BigInt(auth.userId), // 只写当前登录用户自己的记录
        startDate: new Date(input.startDate),
        endDate: input.endDate ? new Date(input.endDate) : null,
        flow: input.flow ?? null,
        symptoms: input.symptoms ?? [],
        temperature: input.temperature ?? null,
        mood: input.mood ?? null,
      },
    });

    const data = {
      id: Number(row.id),
      startDate: iso(row.startDate),
      endDate: row.endDate ? iso(row.endDate) : null,
      flow: row.flow,
      symptoms: row.symptoms,
      temperature: row.temperature,
      mood: row.mood,
      message: '已记录一次经期',
    };

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- PATCH ----------------------------- */

export async function PATCH(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(editSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const { id, ...patch } = parsed.data;

    if (patch.endDate && patch.startDate && patch.endDate < patch.startDate) {
      return fail('invalid_args', '结束日期不能早于开始日期', 400);
    }

    const { prisma } = await import('@ash/db');
    const existing = await prisma.cycleLog.findFirst({ where: { id: BigInt(id), userId: BigInt(auth.userId) } });
    if (!existing) return fail('not_found', '没有找到这条经期记录', 404);

    const row = await prisma.cycleLog.update({
      where: { id: existing.id },
      data: {
        ...(patch.startDate ? { startDate: new Date(patch.startDate) } : {}),
        ...(patch.endDate !== undefined ? { endDate: patch.endDate ? new Date(patch.endDate) : null } : {}),
        ...(patch.flow !== undefined ? { flow: patch.flow } : {}),
        ...(patch.symptoms !== undefined ? { symptoms: patch.symptoms } : {}),
        ...(patch.temperature !== undefined ? { temperature: patch.temperature } : {}),
        ...(patch.mood !== undefined ? { mood: patch.mood } : {}),
      },
    });

    return ok({
      id: Number(row.id),
      startDate: iso(row.startDate),
      endDate: row.endDate ? iso(row.endDate) : null,
      message: '已更新',
    });
  });
}

/* ---------------------------- DELETE ---------------------------- */

export async function DELETE(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法删除', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const id = new URL(request.url).searchParams.get('id');
    const recordId = Number(id);
    if (!id || !Number.isInteger(recordId) || recordId <= 0) {
      return fail('invalid_args', '缺少要删除的记录', 400);
    }

    const { prisma } = await import('@ash/db');
    // 只允许删自己的，避免越权
    const result = await prisma.cycleLog.deleteMany({ where: { id: BigInt(recordId), userId: BigInt(auth.userId) } });
    if (result.count === 0) return fail('not_found', '没有找到这条经期记录', 404);

    return ok({ id: recordId, message: '已删除' });
  });
}
