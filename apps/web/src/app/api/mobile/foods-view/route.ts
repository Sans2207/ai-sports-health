/**
 * /api/mobile/foods-view —— 食材库页需要的整页服务端数据。
 *
 * 产品页 `apps/web/src/app/(app)/foods/page.tsx` 的取数部分只有三行（L61-63）：
 *
 *   const { q, category } = await searchParams;
 *   const dataSource = currentDataSource();
 *   const initialFoods = dataSource === 'demo' ? fromDemo() : [];
 *
 * 下面把 `fromDemo()` / `demoPanel()` **逐字照抄**（它们是页面级私有纯映射，
 * 不是查询也不是算法；没有导出，无法 import）。检索条件 `q` / `category` 不从
 * 服务端来 —— 本地 App 的查询串在 hash 里（`#/foods?q=鸡蛋`），由页面自己读，
 * 再原样作为 `<FoodLibrary initialQuery initialCategory />` 的两个 prop。
 *
 * ## 为什么这段"看起来什么都没干"的接口是必需的
 *
 * `<FoodLibrary>` 在 `dataSource === 'demo'` 时**不会**自己发请求（它认为
 * `initialFoods` 已经是全部数据）；数据库模式下没有这份首屏数据会先闪一帧空态。
 * 也就是说：真实检索仍由组件打 `/api/foods` 完成，这个接口只解决"首屏 props"。
 *
 * ## 消除这份复制的正解
 *
 * 把 `fromDemo()` 提到 `@/lib/data` 供两边共用。但那要改产品侧文件，
 * 本轮只允许新增 `api/mobile/**`，所以先照抄，并在页面文件头留了说明。
 */

import { FOOD_NUTRIENT_FIELDS } from '@ash/core/nutrition/index';
import type { FoodNutrientPanel, FoodPanelKey, FoodPanelValues } from '@ash/core/nutrition/index';
import { guarded, ok } from '@/lib/api';
import { currentDataSource, demoFoods } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 演示数据里的 micronutrients 只有中英文标签，按 core 的字典折回面板键 */
function demoPanel(food: (typeof demoFoods)[number]): FoodNutrientPanel | null {
  if (food.micronutrients.length === 0) return null;
  const values: FoodPanelValues = {};
  for (const item of food.micronutrients) {
    const field = FOOD_NUTRIENT_FIELDS.find((f) => f.label === item.label && f.store === 'panel');
    if (field) values[field.key as FoodPanelKey] = item.value;
  }
  return Object.keys(values).length > 0 ? { source: 'demo', values } : null;
}

/** 演示数据形状 → 统一的食材形状（缺失字段补空，保证界面不崩） */
function fromDemo() {
  return demoFoods.map((food) => ({
    id: food.id,
    name: food.name,
    category: food.category,
    brand: food.brand ?? null,
    barcode: null,
    nutrition: {
      kcal100g: food.kcal100g ?? null,
      protein100g: food.protein100g ?? null,
      fat100g: food.fat100g ?? null,
      saturatedFat100g: food.saturatedFat100g ?? null,
      carbs100g: food.carbs100g ?? null,
      fiber100g: food.fiber100g ?? null,
      sugar100g: food.sugar100g ?? null,
      sodium100g: food.sodium100g ?? null,
      cholesterol100g: food.cholesterol100g ?? null,
    },
    nutrients: demoPanel(food),
    sourceRef: null,
    confidence: food.confidence,
    source: 'manual',
    aliases: [],
    conversions: [],
  }));
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const dataSource = currentDataSource();
    const initialFoods = dataSource === 'demo' ? fromDemo() : [];

    return ok({ foods: initialFoods, dataSource });
  });
}