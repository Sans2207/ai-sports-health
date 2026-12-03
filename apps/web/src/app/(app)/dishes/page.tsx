/**
 * 点菜（`/dishes`）
 *
 * 服务端取家庭组内的点菜请求（含可执行动作表），交互交给 features/dishes 的客户端组件。
 */

import { DISH_REQUEST_TRANSITIONS } from '@ash/core/domain/index';
import type { DishRequestStatus } from '@ash/core/domain/index';
import { ErrorState } from '@ash/ui';
import { DishBoard, type DishRequestView } from '@/features/dishes/dish-board';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function DishesPage() {
  const user = await resolveCurrentUser();
  if (!user) {
    return <ErrorState what="请先登录" />;
  }

  let items: DishRequestView[] = [];

  if (currentDataSource() === 'database') {
    const { prisma } = await import('@ash/db');
    const me = await prisma.user.findUnique({ where: { id: BigInt(user.id) }, select: { householdId: true } });
    const householdId = me?.householdId ?? null;

    const members = householdId
      ? await prisma.user.findMany({
          where: { householdId, deletedAt: null },
          select: { id: true, name: true },
        })
      : [];
    const memberIds = members.map((m) => m.id);
    const memberName = new Map(members.map((m) => [Number(m.id), m.name]));

    const rows = await prisma.dishRequest.findMany({
      where: { requesterId: { in: memberIds.length ? memberIds : [BigInt(user.id)] } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    const recipeIds = [...new Set(rows.map((r) => r.recipeId).filter((x): x is bigint => x != null))];
    const recipes = recipeIds.length
      ? await prisma.recipe.findMany({ where: { id: { in: recipeIds } }, select: { id: true, name: true } })
      : [];
    const recipeName = new Map(recipes.map((r) => [Number(r.id), r.name]));

    items = rows.map((row) => {
      const status = row.status as DishRequestStatus;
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
        nextStatuses: DISH_REQUEST_TRANSITIONS[status],
      };
    });
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      <DishBoard initialItems={items} me={{ id: user.id, name: user.name }} />
    </div>
  );
}