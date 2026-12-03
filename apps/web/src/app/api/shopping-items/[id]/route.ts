/**
 * /api/shopping-items/[id] —— 购物条目勾选（规格 §8.7 / §3.3 C6）
 *
 * PATCH { checked?: boolean }：勾选 / 取消；不传 checked 则取反。
 * 记录 checkedAt（勾选时间）与 checkedBy（谁勾的，双人协作）。
 */

import { z } from 'zod';
import { checkIdempotency, fail, guarded, ok, readJson, rememberIdempotency, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

const patchSchema = z.object({
  checked: z.boolean().optional(),
});

export async function PATCH(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法勾选条目', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const itemId = Number(id);
    if (!Number.isInteger(itemId) || itemId <= 0) return fail('invalid_args', '条目编号不合法', 400);

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(patchSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const householdId = await currentHouseholdId(auth.userId);

    // 通过所属清单校验归属
    const item = await prisma.shoppingItem.findFirst({
      where: { id: BigInt(itemId), list: { householdId: BigInt(householdId) } },
    });
    if (!item) return fail('not_found', '找不到这个购物条目', 404);

    const nextChecked = parsed.data.checked ?? !item.checked;

    const updated = await prisma.shoppingItem.update({
      where: { id: item.id },
      data: {
        checked: nextChecked,
        checkedAt: nextChecked ? new Date() : null,
        checkedBy: nextChecked ? BigInt(auth.userId) : null,
      },
    });

    const data = {
      id: Number(updated.id),
      label: updated.label,
      checked: updated.checked,
      checkedAt: updated.checkedAt ? updated.checkedAt.toISOString() : null,
      checkedBy: updated.checkedBy ? Number(updated.checkedBy) : null,
    };

    const body = JSON.stringify({ data });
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
