/**
 * 购物清单（`/shopping`）
 *
 * `?list=<id>` 指定清单；没有清单时组件内部给「生成本周清单」主操作。
 */

import { ShoppingListView } from '@/features/recipes/shopping-list';

export const dynamic = 'force-dynamic';

export default async function ShoppingPage({ searchParams }: { searchParams: Promise<{ list?: string }> }) {
  const { list } = await searchParams;
  const parsed = Number(list);
  const initialListId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;

  return (
    <div className="space-y-3 lg:space-y-4">
      <ShoppingListView initialListId={initialListId} />
    </div>
  );
}