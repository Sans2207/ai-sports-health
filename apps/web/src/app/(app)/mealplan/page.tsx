/**
 * 备餐计划（`/mealplan`）—— 模板 B/D 混合
 *
 * 周视图交给客户端组件：移动端是「星期 pill + 单日 4 餐」，桌面是 7 列网格。
 */

import { toIsoDate, weekStart } from '@ash/core/format/index';
import { MealplanPlanner } from '@/features/recipes/mealplan-planner';
import { currentDataSource, getDashboardData } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function MealplanPage() {
  const dataSource = currentDataSource();
  const { recipes } = await getDashboardData();

  return (
    <div className="space-y-3 lg:space-y-4">
      <MealplanPlanner
        initialWeekStart={toIsoDate(weekStart(new Date()))}
        initialRecipes={recipes.map((recipe) => ({
          id: recipe.id,
          slug: recipe.slug,
          name: recipe.name,
          servings: recipe.servings,
          perServingKcal: recipe.perServingKcal,
        }))}
        dataSource={dataSource}
      />
    </div>
  );
}