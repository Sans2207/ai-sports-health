/**
 * 食材库（规格 §3.4 D1、§11.9 路由表 `/foods`）
 *
 * 服务端只做一件事：把演示数据或真实数据的形状对齐，交给客户端组件渲染与增删改。
 * 页面本身保持 Server Component，交互全部收敛到 <FoodLibrary />。
 */

import { FOOD_NUTRIENT_FIELDS } from '@ash/core/nutrition/index';
import type { FoodNutrientPanel, FoodPanelKey, FoodPanelValues } from '@ash/core/nutrition/index';
import { FoodLibrary } from '@/features/foods/food-library';
import { currentDataSource, demoFoods } from '@/lib/data';
import type { FoodItem } from '@/features/foods/food-constants';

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
function fromDemo(): FoodItem[] {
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

export default async function FoodsPage({
  searchParams,
}: {
  /** `?q=` / `?category=`：分享链接或后退回来时，首屏直接呈现那次检索的结果 */
  searchParams: Promise<{ q?: string; category?: string }>;
}) {
  const { q, category } = await searchParams;
  const dataSource = currentDataSource();
  const initialFoods = dataSource === 'demo' ? fromDemo() : [];

  return (
    <FoodLibrary
      initialFoods={initialFoods}
      dataSource={dataSource}
      initialQuery={typeof q === 'string' ? q : ''}
      initialCategory={typeof category === 'string' ? category : ''}
    />
  );
}
