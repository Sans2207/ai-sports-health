/**
 * `/api/mobile/nutrition-view` —— 饮食页（`/nutrition`）整页数据。
 *
 * 配方（`_tools/PIXEL-RECIPE.md` §1 第 1 步）：本地页面只负责画界面，
 * 取数与计算全部在这里调**产品页同一批函数**，一行都不重写。
 *
 * 对应产品页 `apps/web/src/app/(app)/nutrition/page.tsx` 顶部这几行：
 *   const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
 *   const view = await buildTodayView(dashboard);
 * 顺序与参数完全一致，所以返回的 `view` 与产品页拿到的那个对象逐字段相同。
 *
 * 逐项对应：
 *   · `view`   → 热量卡（`completion`/`pct`/`remaining*`/`intakeKcal`/`availableKcal`/`targetKcal`）、
 *                宏量目标（`macros.*`，含 `carbsClamped`）、体重卡（`weight.*`）；
 *   · `meals`  → 产品页自己求和的「今日各餐营养汇总」（宏量分子）与餐次卡（`perMeal`）；
 *   · `water`  → 饮水行（`WaterSection`，它自己还有 POST /api/water 的写操作）；
 *   · `dataSource` → 演示数据角标与 `WaterSection` 的演示模式判定。
 *
 * `meals` / `water` 原样透出 `getNutritionPageData()` 的字段（`MealLogEntry` / `WaterSummary`），
 * 不裁剪、不改名 —— 产品页用的是同一份结构，裁剪只会让以后加字段时两边漂开。
 */

import { guarded, ok } from '@/lib/api';
import { getDashboardData, getNutritionPageData } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    /* ↓ 与产品页 L74-77 逐行一致（顺序都不改） */
    const [dashboard, page] = await Promise.all([getDashboardData(), getNutritionPageData()]);
    const { dataSource } = dashboard;
    const { meals, water } = page;
    const view = await buildTodayView(dashboard);

    return ok({ view, meals, water, dataSource });
  });
}