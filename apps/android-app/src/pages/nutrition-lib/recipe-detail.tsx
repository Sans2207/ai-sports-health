/**
 * `/recipes/:slug` —— 菜谱详情 / 烹饪模式（本地 App 版）
 *
 * 对应产品页：`apps/web/src/app/(app)/recipes/[slug]/page.tsx`（70 行）
 *
 * ## 产品页做了什么（本页照搬，一行逻辑都没改）
 *
 *   const { slug } = await params;                     // 解码一次（中文菜名）
 *   const { cook }  = await searchParams;              // ?cook=1 进 COOK 模式
 *   const { recipes, dataSource } = await getDashboardData();
 *   const matched = recipes.find((r) => r.slug === slug);
 *   const initialRecipe = matched ? {…摘要…} : null;   // 演示模式的兜底内容
 *   <RecipeDetailView slug={slug} cook={cook === '1'} initialRecipe={initialRecipe} dataSource={dataSource} />
 *
 * 本地版把中间那三行换成 `GET /api/mobile/nutrition-lib/recipes/[slug]`
 * （那个接口内部调的就是同一个 `getDashboardData()`），然后把同样的 props
 * 递给**同一个** `<RecipeDetailView>`。
 *
 * 真正的详情（食材 / 步骤 / 比例 / 营养 / 收藏 / 记入饮食）全部由产品组件自己
 * 向 `/api/recipes/[slug]`、`/api/meal-logs` 等接口取，本页不参与 —— 那是产品的
 * 唯一实现，重写一份必然两边不一致。
 *
 * ## `?cook=1`
 *
 * 本地 hash 路由的查询串在 `#/recipes/xxx?cook=1` 里，`useSearchParams()` 读的就是它。
 * 进入 COOK 模式后组件会申请屏幕常亮（`navigator.wakeLock`），WebView 不支持时静默降级
 * （产品组件自带这个判断，本页不用管）。
 */

import { Skeleton } from '@ash/ui';
import { RecipeDetailView } from '@/features/recipes/recipe-detail';
import type { RecipeSummaryProp } from '@/features/recipes/recipe-detail';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { useSearchParams } from '../../lib/next-navigation';
import type { PageProps } from '../../routes/types';
import { DataGate } from './shared';
import { RecipeSubPage } from './recipe-sub-page';

/* ------------------------------------------------------------------ */
/* 接口契约（与 apps/web/src/app/api/mobile/nutrition-lib/recipes/[slug] 对应） */
/* ------------------------------------------------------------------ */

interface RecipeSeedPayload {
  dataSource: 'demo' | 'database';
  slug: string;
  recipe: RecipeSummaryProp | null;
}

async function loadRecipeSeed(slug: string): Promise<RecipeSeedPayload> {
  const payload = await apiGet<RecipeSeedPayload>(
    `/api/mobile/nutrition-lib/recipes/${encodeURIComponent(slug)}`,
  );
  if (!payload) throw new Error('服务端返回的数据不完整（缺 recipe / dataSource）');
  return payload;
}

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

export function RecipeDetailPage({ params }: PageProps) {
  /* App 的路由已经把 `:slug` 解过码（lib/router.ts 的 matchPath），所以这里直接用；
     再编码一次交给接口，正好是单层编码（与产品页 page.tsx 的注释同一个道理）。 */
  const slug = params.slug ?? '';
  const search = useSearchParams();
  const cook = search.get('cook') === '1';

  const state = useApi<RecipeSeedPayload>(() => loadRecipeSeed(slug), [slug]);

  return (
    <RecipeSubPage>
      <DataGate
        state={state}
        what="菜谱没能打开"
        skeleton={
          <div className="space-y-3">
            <div className="rounded-lg bg-card p-4 shadow-1">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="mt-3 h-3 w-24" />
              <div className="mt-4 grid grid-cols-3 gap-3">
                <Skeleton className="h-8" />
                <Skeleton className="h-8" />
                <Skeleton className="h-8" />
              </div>
            </div>
            <div className="rounded-lg bg-card p-4 shadow-1">
              <Skeleton className="h-3 w-16" />
              <div className="mt-3 space-y-2">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-4 w-full" />
                ))}
              </div>
            </div>
          </div>
        }
      >
        {(payload) => (
          <RecipeDetailView
            slug={slug}
            cook={cook}
            initialRecipe={payload.recipe}
            dataSource={payload.dataSource}
          />
        )}
      </DataGate>
    </RecipeSubPage>
  );
}