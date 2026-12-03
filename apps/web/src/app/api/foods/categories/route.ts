/**
 * /api/foods/categories —— 食材库的可用分类（供筛选下拉）
 *
 * 全量导入中国食物成分表后库里有 1400+ 条，单靠搜索不够用，
 * 所以把实际存在的分类列出来做筛选。只统计公开库 + 本人家庭库，与列表接口口径一致。
 */

import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') return ok<string[]>([]);

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const user = await prisma.user.findUnique({
      where: { id: BigInt(auth.userId) },
      select: { householdId: true },
    });
    const householdId = user?.householdId ?? BigInt(1);

    const rows = await prisma.food.groupBy({
      by: ['category'],
      where: {
        deletedAt: null,
        category: { not: null },
        OR: [{ householdId: null }, { householdId }],
      },
      _count: { _all: true },
      orderBy: { _count: { category: 'desc' } },
    });

    return ok(rows.map((row) => row.category).filter((c): c is string => c != null));
  });
}
