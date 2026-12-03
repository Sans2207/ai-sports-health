/**
 * /api/dish-requests —— 点菜（规格 §3.6 F2、§8.7）
 *
 * GET   列出家庭组内的点菜请求（含状态、评价、可执行动作）+ 统计
 * POST  她点菜：从菜谱库选（recipeId）或一句话描述（description）
 * PATCH 状态机流转 { id, status?, rating?, review? }
 *       每次流转都必须通过 DISH_REQUEST_TRANSITIONS 校验，非法迁移返回 400 并说明原因
 *
 * 点菜是家庭组内的双人互动：状态变化会给对方写一条 notification（"你收到推送"）。
 */

import { z } from 'zod';
import { DISH_REQUEST_STATUS_LABELS, DISH_REQUEST_TRANSITIONS } from '@ash/core/domain/index';
import { toIsoDate } from '@ash/core/format/index';
import type { DishRequestStatus } from '@ash/core/domain/index';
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

const STATUSES = ['pending', 'accepted', 'cooking', 'done', 'cancelled', 'deferred'] as const;

const createSchema = z
  .object({
    recipeId: z.number().int().positive().optional().nullable(),
    description: z.string().trim().max(200).optional().nullable(),
  })
  .refine((value) => value.recipeId != null || (value.description != null && value.description.length > 0), {
    message: '请从菜谱库选一道菜，或写一句想吃什么',
  });

const patchSchema = z.object({
  id: z.number().int().positive(),
  status: z.enum(STATUSES).optional(),
  rating: z.number().int().min(1, '评分是 1~5 星').max(5, '评分是 1~5 星').optional(),
  review: z.string().trim().max(300).optional(),
});

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    if (currentDataSource() === 'demo') {
      return ok({ items: [], stats: { pendingCount: 0, doneThisMonth: 0, total: 0 } });
    }

    const { prisma } = await import('@ash/db');
    const householdId = await householdOf(auth.userId);
    const members = await prisma.user.findMany({
      where: { householdId: BigInt(householdId), deletedAt: null },
      select: { id: true, name: true },
    });
    const memberName = new Map(members.map((m) => [Number(m.id), m.name]));
    const memberIds = members.map((m) => m.id);

    const url = new URL(request.url);
    const statusFilter = url.searchParams.get('status')?.trim();
    const where = {
      requesterId: { in: memberIds.length ? memberIds : [BigInt(auth.userId)] },
      ...(statusFilter && STATUSES.includes(statusFilter as DishRequestStatus)
        ? { status: statusFilter }
        : {}),
    };

    const rows = await prisma.dishRequest.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });

    // 关联菜谱名（schema 里 DishRequest 只有 recipeId 标量，需单独查）
    const recipeIds = [...new Set(rows.map((r) => r.recipeId).filter((x): x is bigint => x != null))];
    const recipes = recipeIds.length
      ? await prisma.recipe.findMany({ where: { id: { in: recipeIds } }, select: { id: true, name: true } })
      : [];
    const recipeName = new Map(recipes.map((r) => [Number(r.id), r.name]));

    const monthPrefix = toIsoDate(new Date()).slice(0, 7);
    let doneThisMonth = 0;
    let pendingCount = 0;

    const items = rows.map((row) => {
      const status = row.status as DishRequestStatus;
      if (status === 'pending') pendingCount += 1;
      if (status === 'done' && row.completedAt && toIsoDate(row.completedAt).startsWith(monthPrefix)) {
        doneThisMonth += 1;
      }
      return {
        id: Number(row.id),
        recipeId: row.recipeId ? Number(row.recipeId) : null,
        recipeName: row.recipeId ? (recipeName.get(Number(row.recipeId)) ?? null) : null,
        description: row.description,
        status,
        requesterId: Number(row.requesterId),
        requesterName: memberName.get(Number(row.requesterId)) ?? '她',
        assigneeId: row.assigneeId ? Number(row.assigneeId) : null,
        assigneeName: row.assigneeId ? (memberName.get(Number(row.assigneeId)) ?? null) : null,
        rating: row.rating,
        review: row.review,
        createdAt: row.createdAt.toISOString(),
        acceptedAt: row.acceptedAt ? row.acceptedAt.toISOString() : null,
        cookingAt: row.cookingAt ? row.cookingAt.toISOString() : null,
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
        /** 该状态可迁移到的下一步（前端按钮直接用这张表，保证与服务端一致） */
        nextStatuses: DISH_REQUEST_TRANSITIONS[status],
      };
    });

    return ok({
      items,
      me: { id: auth.userId, name: memberName.get(auth.userId) ?? '我' },
      stats: { pendingCount, doneThisMonth, total: rows.length },
    });
  });
}

/* ----------------------------- POST ----------------------------- */

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法点菜', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(createSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');

    let recipeName: string | null = null;
    if (parsed.data.recipeId) {
      const recipe = await prisma.recipe.findUnique({ where: { id: BigInt(parsed.data.recipeId) } });
      if (!recipe || recipe.deletedAt) return fail('not_found', '没找到这道菜谱', 404);
      recipeName = recipe.name;
    }

    const row = await prisma.dishRequest.create({
      data: {
        requesterId: BigInt(auth.userId),
        recipeId: parsed.data.recipeId ? BigInt(parsed.data.recipeId) : null,
        description: parsed.data.description ?? null,
        status: 'pending',
      },
    });

    const dishLabel = recipeName ?? parsed.data.description ?? '一道菜';
    await notifyPartner(auth.userId, {
      title: '收到新的点菜',
      body: `她点了：${dishLabel}`,
      dishId: Number(row.id),
    });

    const data = {
      id: Number(row.id),
      recipeId: parsed.data.recipeId ?? null,
      recipeName,
      description: row.description,
      status: row.status,
      message: '已下单，等对方接单',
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
      return fail('conflict', '当前为演示模式（未连接数据库），无法更新', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(patchSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const { id, status, rating, review } = parsed.data;

    const { prisma } = await import('@ash/db');
    const row = await prisma.dishRequest.findUnique({ where: { id: BigInt(id) } });
    if (!row) return fail('not_found', '没有找到这条点菜记录', 404);

    // 仅家庭组成员可操作
    const householdId = await householdOf(auth.userId);
    const rowHousehold = await prisma.user.findUnique({ where: { id: row.requesterId }, select: { householdId: true } });
    if (!rowHousehold?.householdId || Number(rowHousehold.householdId) !== householdId) {
      return fail('unauthorized', '这条点菜不属于你的家庭组', 403);
    }

    const current = row.status as DishRequestStatus;
    const update: Record<string, unknown> = {};
    let notice = '已更新';
    let notify: { title: string; body: string } | null = null;

    if (status) {
      // 核心：状态机校验（前后端使用同一张表）
      const allowed = DISH_REQUEST_TRANSITIONS[current];
      if (!allowed.includes(status)) {
        const from = DISH_REQUEST_STATUS_LABELS[current];
        const to = DISH_REQUEST_STATUS_LABELS[status];
        const hint =
          allowed.length === 0
            ? `「${from}」已经是终态，不能再变成「${to}」`
            : `「${from}」只能变成：${allowed.map((s) => DISH_REQUEST_STATUS_LABELS[s]).join('、')}`;
        return fail('invalid_args', `不允许的状态变更：${hint}`, 400);
      }

      update.status = status;
      if (status === 'accepted') {
        update.acceptedAt = row.acceptedAt ?? new Date();
        update.assigneeId = row.assigneeId ?? BigInt(auth.userId);
        notice = '已接单';
        notify = { title: '点菜已接单', body: '对方已经接单，稍后下厨' };
      } else if (status === 'cooking') {
        update.cookingAt = row.cookingAt ?? new Date();
        if (!row.assigneeId) update.assigneeId = BigInt(auth.userId);
        notice = '已开始制作';
        notify = { title: '开始做啦', body: '对方正在下厨' };
      } else if (status === 'done') {
        update.completedAt = new Date();
        if (!row.assigneeId) update.assigneeId = BigInt(auth.userId);
        notice = '已完成，等她评价';
        notify = { title: '菜做好啦', body: '快来尝尝，记得评价' };
      } else if (status === 'cancelled') {
        notice = '已取消';
        notify = { title: '点菜已取消', body: '这一单取消了' };
      } else if (status === 'deferred') {
        notice = '已改天';
        notify = { title: '改天再做', body: '这单被顺延到改天' };
      }
    } else {
      // 只评价：必须处于已完成
      if (current !== 'done') {
        return fail('invalid_args', '只有「已完成」的点菜才能评价', 400);
      }
      if (rating != null) update.rating = rating;
      if (review !== undefined) update.review = review;
      notice = '谢谢你的评价';
      notify = { title: '收到评价', body: rating ? `她给了 ${rating} 星` : '她留了言' };
    }

    const updated = await prisma.dishRequest.update({ where: { id: row.id }, data: update as never });

    if (notify) {
      await notifyCounterpart(auth.userId, row.requesterId, {
        ...notify,
        dishId: Number(row.id),
      });
    }

    return ok({
      id: Number(updated.id),
      status: updated.status,
      rating: updated.rating,
      review: updated.review,
      message: notice,
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

async function householdOf(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}

/** 给家庭组里的“对方”写一条通知 */
async function notifyPartner(actorId: number, payload: { title: string; body: string; dishId: number }): Promise<void> {
  const { prisma } = await import('@ash/db');
  const householdId = await householdOf(actorId);
  const partner = await prisma.user.findFirst({
    where: { householdId: BigInt(householdId), deletedAt: null, id: { not: BigInt(actorId) } },
    select: { id: true },
  });
  if (!partner) return;
  await prisma.notification.create({
    data: { userId: partner.id, type: 'dish_request', payload },
  });
}

/** 给指定的对方写通知（点菜发起人 或 接单人，取决于动作由谁触发） */
async function notifyCounterpart(
  actorId: number,
  requesterId: bigint,
  payload: { title: string; body: string; dishId: number },
): Promise<void> {
  const target = Number(requesterId) === actorId ? null : Number(requesterId);
  // 若动作本身就是发起人做的，则通知接单人（此处取家庭组里的另一个成员）
  const targets = target != null ? [target] : await otherMemberIds(actorId);
  if (targets.length === 0) return;
  const { prisma } = await import('@ash/db');
  await prisma.notification.createMany({
    data: targets.map((userId) => ({ userId: BigInt(userId), type: 'dish_request', payload })),
  });
}

async function otherMemberIds(actorId: number): Promise<number[]> {
  const { prisma } = await import('@ash/db');
  const householdId = await householdOf(actorId);
  const members = await prisma.user.findMany({
    where: { householdId: BigInt(householdId), deletedAt: null, id: { not: BigInt(actorId) } },
    select: { id: true },
  });
  return members.map((m) => Number(m.id));
}
