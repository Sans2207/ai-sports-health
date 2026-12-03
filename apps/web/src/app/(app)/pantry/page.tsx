/**
 * 冰箱库存（`/pantry`）
 *
 * 顶部分段控件 `食材库 / 冰箱库存` 由 `<PantryBoard>` 内部渲染（与 `/foods` 共用）。
 */

import { PantryBoard, type PantryRow } from '@/features/foods/pantry-board';
import { getDashboardData } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function PantryPage() {
  const { pantry, dataSource } = await getDashboardData();

  const initialItems: PantryRow[] = pantry.map((item) => ({
    foodId: item.foodId,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit ?? null,
    expireAt: item.expireAt ?? null,
    daysToExpire: item.daysToExpire ?? null,
  }));

  return (
    <div className="space-y-3 lg:space-y-4">
      <PantryBoard initialItems={initialItems} dataSource={dataSource} />
    </div>
  );
}