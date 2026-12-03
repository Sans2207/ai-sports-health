/**
 * /api/pantry —— 冰箱库存（规格 §8.7 / §3.3 C7）
 *
 * GET  ?expiring=7：只返回 N 天内临期的库存（默认返回全部）
 * POST 增减库存（action=add/consume，按 (householdId, foodId) upsert）
 * PUT  直接设定库存数量（按 (householdId, foodId) upsert）
 */

import { z } from 'zod';
import { checkIdempotency, fail, guarded, ok, readJson, rememberIdempotency, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const expiringRaw = url.searchParams.get('expiring');
    const expiringDays = expiringRaw != null ? Number(expiringRaw) : null;
    if (expiringDays != null && (!Number.isFinite(expiringDays) || expiringDays < 0)) {
      return fail('invalid_args', 'expiring 应为不小于 0 的天数', 400);
    }

    if (currentDataSource() === 'demo') {
      return ok({ items: [], expiringDays });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const rows = await prisma.pantryItem.findMany({
      where: {
        householdId: BigInt(householdId),
        ...(expiringDays != null
          ? { expireAt: { not: null, lte: new Date(Date.now() + expiringDays * 86400000) } }
          : {}),
      },
      orderBy: [{ expireAt: 'asc' }, { id: 'asc' }],
    });

    const foodIds = [...new Set(rows.map((r) => r.foodId))];
    const foods = foodIds.length
      ? await prisma.food.findMany({ where: { id: { in: foodIds } }, select: { id: true, name: true, category: true } })
      : [];
    const foodMap = new Map(foods.map((f) => [Number(f.id), f]));

    const now = Date.now();
    return ok({
      expiringDays,
      items: rows.map((row) => ({
        id: Number(row.id),
        foodId: Number(row.foodId),
        foodName: foodMap.get(Number(row.foodId))?.name ?? `食材 #${row.foodId}`,
        category: foodMap.get(Number(row.foodId))?.category ?? null,
        quantity: row.quantity,
        unitId: row.unitId ? Number(row.unitId) : null,
        expireAt: row.expireAt ? row.expireAt.toISOString().slice(0, 10) : null,
        daysToExpire: row.expireAt ? Math.round((row.expireAt.getTime() - now) / 86400000) : null,
        location: row.location,
      })),
    });
  });
}

/* ----------------------------- POST ----------------------------- */

const deltaSchema = z.object({
  foodId: z.number().int().positive(),
  quantity: z.number().positive().max(100000),
  action: z.enum(['add', 'consume']).optional(),
  unitId: z.number().int().positive().optional().nullable(),
  expireAt: z.string().trim().optional().nullable(),
  location: z.string().trim().max(20).optional().nullable(),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改库存', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(deltaSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const food = await prisma.food.findFirst({ where: { id: BigInt(input.foodId), deletedAt: null }, select: { id: true } });
    if (!food) return fail('not_found', '找不到这个食材', 404);

    const existing = await prisma.pantryItem.findFirst({
      where: { householdId: BigInt(householdId), foodId: BigInt(input.foodId) },
    });

    const action = input.action ?? 'add';
    const nextQuantity = existing
      ? action === 'add'
        ? existing.quantity + input.quantity
        : Math.max(0, existing.quantity - input.quantity)
      : input.quantity;

    const row = existing
      ? await prisma.pantryItem.update({
          where: { id: existing.id },
          data: {
            quantity: nextQuantity,
            ...(input.unitId !== undefined ? { unitId: input.unitId ? BigInt(input.unitId) : null } : {}),
            ...(input.expireAt !== undefined
              ? { expireAt: input.expireAt ? new Date(input.expireAt) : null }
              : {}),
            ...(input.location !== undefined ? { location: input.location } : {}),
          },
        })
      : await prisma.pantryItem.create({
          data: {
            householdId: BigInt(householdId),
            foodId: BigInt(input.foodId),
            quantity: nextQuantity,
            unitId: input.unitId ? BigInt(input.unitId) : null,
            expireAt: input.expireAt ? new Date(input.expireAt) : null,
            location: input.location ?? null,
          },
        });

    return respondIdempotent(idem.key, mapItem(row, existing ? 'update' : 'insert'));
  });
}

/* ----------------------------- PUT ----------------------------- */

const setSchema = z.object({
  foodId: z.number().int().positive(),
  quantity: z.number().min(0).max(100000),
  unitId: z.number().int().positive().optional().nullable(),
  expireAt: z.string().trim().optional().nullable(),
  location: z.string().trim().max(20).optional().nullable(),
});

export async function PUT(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改库存', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(setSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const food = await prisma.food.findFirst({ where: { id: BigInt(input.foodId), deletedAt: null }, select: { id: true } });
    if (!food) return fail('not_found', '找不到这个食材', 404);

    const existing = await prisma.pantryItem.findFirst({
      where: { householdId: BigInt(householdId), foodId: BigInt(input.foodId) },
    });

    const row = existing
      ? await prisma.pantryItem.update({
          where: { id: existing.id },
          data: {
            quantity: input.quantity,
            ...(input.unitId !== undefined ? { unitId: input.unitId ? BigInt(input.unitId) : null } : {}),
            ...(input.expireAt !== undefined
              ? { expireAt: input.expireAt ? new Date(input.expireAt) : null }
              : {}),
            ...(input.location !== undefined ? { location: input.location } : {}),
          },
        })
      : await prisma.pantryItem.create({
          data: {
            householdId: BigInt(householdId),
            foodId: BigInt(input.foodId),
            quantity: input.quantity,
            unitId: input.unitId ? BigInt(input.unitId) : null,
            expireAt: input.expireAt ? new Date(input.expireAt) : null,
            location: input.location ?? null,
          },
        });

    return respondIdempotent(idem.key, mapItem(row, existing ? 'update' : 'insert'));
  });
}

/* ----------------------------- 工具 ----------------------------- */

function mapItem(
  row: { id: bigint; foodId: bigint; quantity: number; unitId: bigint | null; expireAt: Date | null; location: string | null },
  action: 'insert' | 'update',
) {
  return {
    id: Number(row.id),
    foodId: Number(row.foodId),
    quantity: row.quantity,
    unitId: row.unitId ? Number(row.unitId) : null,
    expireAt: row.expireAt ? row.expireAt.toISOString().slice(0, 10) : null,
    location: row.location,
    action,
  };
}

function respondIdempotent(key: string | null, data: unknown): Response {
  const body = JSON.stringify({ data });
  rememberIdempotency(key, body, 200);
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}
