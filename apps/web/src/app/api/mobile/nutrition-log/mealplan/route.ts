/**
 * GET /api/mobile/nutrition-log/mealplan —— 本地 App「备餐计划」页的服务端半边
 *
 * ## 它对应网页的哪个页面
 *
 * `apps/web/src/app/(app)/mealplan/page.tsx`（服务端组件，32 行）只做一件事：
 * 把三个 props 交给客户端组件 `@/features/recipes/mealplan-planner`（`MealplanPlanner`）——
 *   · `initialWeekStart`：本周周一（`toIsoDate(weekStart(new Date()))`）
 *   · `initialRecipes`  ：菜谱候选（来自 `getDashboardData().recipes`，只留 5 个字段）
 *   · `dataSource`      ：演示模式 / 数据库模式
 * 之后「这一周排了什么」由组件自己 `GET /api/mealplan?week=` 拉（App 里同样走那个接口）。
 *
 * 本接口就是那三行服务端代码的 HTTP 版本：**同一个 `getDashboardData()`、
 * 同一个 `currentDataSource()`、同一对 `toIsoDate`/`weekStart`**，
 * 没有第二份取数逻辑，也没有新增算法。
 *
 * ## 扩展：`weekStart` 查询参数（App 侧的"换周"不重新请求本接口）
 *
 * 网页上 `initialWeekStart` 只用于"本周"这个基准（组件内部 `shiftWeek` 自己加减 7 天）。
 * App 里也一样，所以默认不传参数即可。传 `?weekStart=YYYY-MM-DD` 时按传入的日期算那周的周一，
 * 只是让调试/深链能复现某周，正常页面不用它。
 *
 * ## 鉴权
 *
 * 与网页页面一致：不额外拦。`getDashboardData()` 内部走 `resolveUserId()`
 * （免登录模式下由 `DEFAULT_USER_EMAIL` 钉住账号），与网页同一条路径。
 */

import { toIsoDate, weekStart } from '@ash/core/format/index';
import { guarded, ok } from '@/lib/api';
import { currentDataSource, getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const rawStart = url.searchParams.get('weekStart')?.trim() || null;

    /* 页面用的是 `weekStart(new Date())`；这里允许用 weekStart 参数覆盖那一天 */
    const anchor = rawStart && !Number.isNaN(new Date(`${rawStart}T00:00:00`).getTime())
      ? new Date(`${rawStart}T00:00:00`)
      : new Date();

    const dataSource = currentDataSource();
    const { recipes } = await getDashboardData();

    return ok({
      /* 页面：`initialWeekStart={toIsoDate(weekStart(new Date()))}` */
      initialWeekStart: toIsoDate(weekStart(anchor)),
      /* 页面：`dataSource={dataSource}` */
      dataSource,
      /* 页面：`initialRecipes={recipes.map(...)}` —— 字段与组件的 RecipeOption 一致 */
      initialRecipes: recipes.map((recipe) => ({
        id: recipe.id,
        slug: recipe.slug,
        name: recipe.name,
        servings: recipe.servings,
        perServingKcal: recipe.perServingKcal,
      })),
    });
  });
}