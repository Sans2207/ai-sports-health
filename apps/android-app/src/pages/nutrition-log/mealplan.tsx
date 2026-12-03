/**
 * 备餐计划（`/mealplan`）—— 本地 App 版
 *
 * ## 搬法
 *
 *   产品页：`apps/web/src/app/(app)/mealplan/page.tsx`（32 行，服务端组件）
 *     只做一件事：把三个 props 交给客户端组件 `@/features/recipes/mealplan-planner`
 *     （`MealplanPlanner`）——
 *       `initialWeekStart`（本周周一）/ `initialRecipes`（来自 `getDashboardData().recipes`）
 *       / `dataSource`。
 *   本页：这三样改由 `GET /api/mobile/nutrition-log/mealplan` 提供
 *     （路由内部就是 `getDashboardData()` + `currentDataSource()` + `toIsoDate/weekStart`，
 *      与页面逐行同源），本地只渲染同一个 `MealplanPlanner`。
 *
 * ## 交互全部在产品组件里（本页不写业务）
 *
 * 换周 / 点格子排菜 / 清空某餐 / 「生成本周清单」，都是 `MealplanPlanner` 自己的事：
 *   · 读计划：`GET /api/mealplan?week=YYYY-Www`
 *   · 排 / 清：`POST /api/mealplan`（带 `Idempotency-Key`，弱网双击不会重复排）
 *   · 生成采购清单：`POST /api/mealplan/shopping-list`
 * 这些相对路径请求由 App 级补丁 `lib/install-fetch-base.ts` 翻译到数据服务器，**接口与网页完全相同**。
 *
 * 生成本周清单成功后，组件里那个「打开清单」链接指向 `/shopping?list=<id>`，
 * 由菜谱/采购组的页面承接（不在本组范围）。
 */

import { MealplanPlanner } from '@/features/recipes/mealplan-planner';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { apiGet } from '../../lib/api';
import { PageError, PageLoading, RefreshBanner } from './page-states';

/* ------------------------------------------------------------------ */
/* 接口契约（与 apps/web/src/app/api/mobile/nutrition-log/mealplan/route.ts 一一对应） */
/* ------------------------------------------------------------------ */

/** 与组件内部 `RecipeOption` 结构一致（那个 interface 没有导出，这里只描述形状） */
interface RecipeOption {
  id: number;
  slug: string;
  name: string;
  servings: number;
  perServingKcal: number | null;
}

interface MealplanPayload {
  initialWeekStart: string;
  dataSource: 'demo' | 'database';
  initialRecipes: RecipeOption[];
}

const ENDPOINT = '/api/mobile/nutrition-log/mealplan';

async function loadMealplan(): Promise<MealplanPayload> {
  const payload = await apiGet<MealplanPayload>(ENDPOINT);
  /* 形状不对就当失败：宁可显示"重试"，也不要让组件拿到空 week 算出错误的日期列 */
  if (!payload || typeof payload.initialWeekStart !== 'string' || !Array.isArray(payload.initialRecipes)) {
    throw new Error('服务端返回的数据不完整（缺 initialWeekStart / initialRecipes）');
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

export function MealplanPage() {
  const refresh = useRefreshSignal();
  const { data, loading, error, reload } = useApi<MealplanPayload>(loadMealplan, [refresh]);

  if (loading && !data) return <PageLoading label="正在加载备餐计划" rows={2} />;
  if (!data) return <PageError what="备餐计划没能加载" detail={error} onRetry={reload} />;

  return (
    /* 包裹层与产品 page.tsx 逐字一致（`lg:space-y-4` 在手机宽度上不生效，但不能漏） */
    <div className="space-y-3 lg:space-y-4">
      <RefreshBanner error={error} onRetry={reload} />

      {/* 产品组件原样渲染：props 与网页 page.tsx 传的三个完全一致 */}
      <MealplanPlanner
        key={refresh}
        initialWeekStart={data.initialWeekStart}
        initialRecipes={data.initialRecipes}
        dataSource={data.dataSource}
      />
    </div>
  );
}