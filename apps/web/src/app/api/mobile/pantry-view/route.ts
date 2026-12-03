/**
 * /api/mobile/pantry-view —— 冰箱库存页需要的整页服务端数据。
 *
 * 产品页 `apps/web/src/app/(app)/pantry/page.tsx` L13-22 只做两件事：
 *
 *   const { pantry, dataSource } = await getDashboardData();
 *   const initialItems: PantryRow[] = pantry.map((item) => ({ ... }));
 *
 * 本接口**逐行照抄这两步**，把 `initialItems` 与 `dataSource` 一次返回。
 * 客户端页面（`apps/android-app/src/pages/nutrition-lib/pantry.tsx`）拿到后
 * 直接 `<PantryBoard initialItems={...} dataSource={...} />`，与产品页的 JSX 一致。
 *
 * ## 为什么首屏必须由服务端给（而不是让组件自己拉）
 *
 * `<PantryBoard>` 挂载后确实会自己打一次 `/api/pantry`（数据库模式），但那是**替换**首屏：
 *   · 演示模式下 `/api/pantry` 返回空，而 `<PantryBoard>` 在 `dataSource==='demo'` 时
 *     **根本不会发那次请求** —— 没有 initialItems 就是一台空冰箱；
 *   · 数据库模式下少了它会先闪一帧「冰箱还是空的」。
 *
 * `daysToExpire` 由 `getDashboardData()` 算好（与首页「临期食材」同源），这里不重算 ——
 * 重算就会出现"首页说 2 天、冰箱说 3 天"。
 */

import { guarded, ok } from '@/lib/api';
import { getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const { pantry, dataSource } = await getDashboardData();

    /* ↓ 与 `pantry/page.tsx` L15-22 逐字段一致 */
    const items = pantry.map((item) => ({
      foodId: item.foodId,
      name: item.name,
      quantity: item.quantity,
      unit: item.unit ?? null,
      expireAt: item.expireAt ?? null,
      daysToExpire: item.daysToExpire ?? null,
    }));

    return ok({ items, dataSource });
  });
}