/**
 * /api/shopping-lists/[id] —— 购物清单读写（规格 §8.7 / §3.3 C6）
 *
 * GET 返回清单（含条目，按货架分组顺序）
 * PUT 修改清单名称 / 批量更新条目（数量、标签、货架分组）
 */

import { z } from 'zod';
import { checkIdempotency, fail, guarded, ok, readJson, rememberIdempotency, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

/* ----------------------------- GET ----------------------------- */

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('not_found', '当前为演示模式（未连接数据库），无法读取购物清单', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const listId = Number(id);
    if (!Number.isInteger(listId) || listId <= 0) return fail('invalid_args', '清单编号不合法', 400);

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const list = await prisma.shoppingList.findFirst({
      where: { id: BigInt(listId), householdId: BigInt(householdId) },
      include: { items: { include: { unit: true }, orderBy: { order: 'asc' } } },
    });
    if (!list) return fail('not_found', '找不到这份购物清单', 404);

    return ok({
      id: Number(list.id),
      name: list.name,
      items: list.items.map((item) => ({
        id: Number(item.id),
        foodId: item.foodId ? Number(item.foodId) : null,
        label: item.label,
        quantity: item.quantity,
        unitId: item.unitId ? Number(item.unitId) : null,
        unitName: item.unit?.name ?? null,
        shelfGroup: item.shelfGroup,
        checked: item.checked,
        checkedAt: item.checkedAt ? item.checkedAt.toISOString() : null,
        checkedBy: item.checkedBy ? Number(item.checkedBy) : null,
        sourceRecipeIds: item.sourceRecipeIds.map((x) => Number(x)),
      })),
    });
  });
}

/* ----------------------------- PUT ----------------------------- */

const putSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  items: z
    .array(
      z.object({
        id: z.number().int().positive(),
        label: z.string().trim().min(1).max(100).optional(),
        quantity: z.number().finite().nullable().optional(),
        shelfGroup: z.string().trim().max(20).nullable().optional(),
      }),
    )
    .max(300)
    .optional(),
});

export async function PUT(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改购物清单', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const listId = Number(id);
    if (!Number.isInteger(listId) || listId <= 0) return fail('invalid_args', '清单编号不合法', 400);

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(putSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    const list = await prisma.shoppingList.findFirst({
      where: { id: BigInt(listId), householdId: BigInt(householdId) },
      select: { id: true },
    });
    if (!list) return fail('not_found', '找不到这份购物清单', 404);

    await prisma.$transaction(async (tx) => {
      if (input.name) {
        await tx.shoppingList.update({ where: { id: list.id }, data: { name: input.name } });
      }
      for (const item of input.items ?? []) {
        await tx.shoppingItem.updateMany({
          where: { id: BigInt(item.id), listId: list.id },
          data: {
            ...(item.label !== undefined ? { label: item.label } : {}),
            ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
            ...(item.shelfGroup !== undefined ? { shelfGroup: item.shelfGroup } : {}),
          },
        });
      }
    });

    const updated = await prisma.shoppingList.findUniqueOrThrow({
      where: { id: list.id },
      include: { items: { include: { unit: true }, orderBy: { order: 'asc' } } },
    });

    const body = JSON.stringify({
      data: {
        id: Number(updated.id),
        name: updated.name,
        items: updated.items.map((item) => ({
          id: Number(item.id),
          label: item.label,
          quantity: item.quantity,
          shelfGroup: item.shelfGroup,
          checked: item.checked,
        })),
      },
    });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

async function currentHouseholdId(userId: number): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { id: BigInt(userId) }, select: { householdId: true } });
  return user?.householdId ? Number(user.householdId) : 1;
}
