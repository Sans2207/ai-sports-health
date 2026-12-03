/**
 * /api/notifications —— 通知中心（规格 §3.8 通知、§8.7）
 *
 * GET   ?unread=1  列出当前登录用户的通知（含未读数）
 * PATCH { id } 或 { all: true }  标记单条 / 全部已读
 *
 * 数据源：notification 表（type: train_remind / cycle / water / dish_request / pantry_expire）。
 * 只读写**当前登录用户自己**的通知。
 */

import { z } from 'zod';
import { fail, guarded, ok, readJson, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 通知类型 → 标题（payload 未带 title 时的兜底） */
const TYPE_TITLES: Record<string, string> = {
  train_remind: '该训练了',
  cycle: '经期提醒',
  water: '别忘了喝水',
  dish_request: '点菜互动',
  pantry_expire: '食材快过期',
};

const patchSchema = z.object({
  id: z.number().int().positive().optional(),
  all: z.boolean().optional(),
});

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    if (currentDataSource() === 'demo') {
      return ok({ items: [], unreadCount: 0 });
    }

    const unreadOnly = new URL(request.url).searchParams.get('unread') === '1';
    const { prisma } = await import('@ash/db');

    const [rows, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: BigInt(auth.userId), ...(unreadOnly ? { readAt: null } : {}) },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
      prisma.notification.count({ where: { userId: BigInt(auth.userId), readAt: null } }),
    ]);

    const items = rows.map((row) => {
      const payload = (row.payload as Record<string, unknown> | null) ?? {};
      return {
        id: Number(row.id),
        type: row.type,
        title: typeof payload.title === 'string' ? payload.title : (TYPE_TITLES[row.type] ?? '通知'),
        body: typeof payload.body === 'string' ? payload.body : null,
        read: row.readAt != null,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return ok({ items, unreadCount });
  });
}

/* ----------------------------- PATCH ----------------------------- */

export async function PATCH(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(patchSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const { id, all } = parsed.data;
    if (!all && id == null) {
      return fail('invalid_args', '请指明要标记为已读的通知', 400);
    }

    if (currentDataSource() === 'demo') {
      return ok({ updated: 0, unreadCount: 0 });
    }

    const { prisma } = await import('@ash/db');

    if (all) {
      const result = await prisma.notification.updateMany({
        where: { userId: BigInt(auth.userId), readAt: null },
        data: { readAt: new Date() },
      });
      return ok({ updated: result.count, unreadCount: 0, message: '已全部标为已读' });
    }

    const result = await prisma.notification.updateMany({
      where: { id: BigInt(id as number), userId: BigInt(auth.userId), readAt: null },
      data: { readAt: new Date() },
    });
    const unreadCount = await prisma.notification.count({
      where: { userId: BigInt(auth.userId), readAt: null },
    });

    return ok({ updated: result.count, unreadCount, message: '已标为已读' });
  });
}
