/**
 * GET /api/mobile/nutrition-lib/recipes/[slug] —— 菜谱详情页的**首屏摘要**（App 用）
 *
 * ## 它只解决一件事：把服务端组件里"服务端先取一份摘要递给客户端"那一步搬过来
 *
 * 产品页 `apps/web/src/app/(app)/recipes/[slug]/page.tsx` 的写法是：
 *
 *   const { recipes, dataSource } = await getDashboardData();
 *   const matched = recipes.find((recipe) => recipe.slug === slug);
 *   const initialRecipe = matched ? { slug, name, servings, perServingKcal, tags, lastMadeAt } : null;
 *   <RecipeDetailView slug={slug} cook={...} initialRecipe={initialRecipe} dataSource={dataSource} />
 *
 * 真正的**详情**（食材 / 步骤 / 比例 / 营养）由客户端组件自己向 `/api/recipes/[slug]` 拉，
 * 这一层不需要、也不应该重复实现（那会变成第二份详情口径）。
 *
 * 所以本接口只返回「摘要 + dataSource」，让 App 能把 `<RecipeDetailView>` 的 props 照抄。
 *
 * ## 演示模式的意义
 *
 * 演示模式下 `/api/recipes/[slug]` 直接 404，`RecipeDetailView` 靠 `initialRecipe`
 * 现场构造一份演示详情（见 recipe-detail.tsx:374-383）。所以 `initialRecipe` 在演示
 * 模式下**不是可选的锦上添花，而是页面能不能出内容的前提** —— 这里必须照原样给出。
 *
 * ## slug 的百分号编码
 *
 * 动态段拿到的可能是百分号编码的中文（`%E7%84%A6%E7%B3%96...`）。
 * 产品页在 page.tsx:24-31 里 `decodeURIComponent` 一次再比；这里做同一件事，
 * 否则中文菜名永远命中不了（`recipes.find` 比的是解码后的 slug）。
 */

import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource, getDashboardData } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ slug: string }> };

/** 与 `recipes/[slug]/page.tsx:24-31` 的 `decodeSlugParam` 同义（畸形编码按原样用） */
function decodeSlugParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() !== 'demo') {
      const auth = await requireUser();
      if (!auth.ok) return auth.response;
    }

    const { slug: rawSlug } = await context.params;
    const slug = decodeSlugParam(rawSlug);

    const { recipes, dataSource } = await getDashboardData();
    const matched = recipes.find((recipe) => recipe.slug === slug);

    return ok({
      dataSource,
      /** App 侧把 `?cook=1` 从 hash 查询串读出来，这里回显解码后的 slug 供页面标题/兜底用 */
      slug,
      /** 与 page.tsx 的 `RecipeSummaryProp` 字段逐字一致；找不到就是 null（详情页自己走错误态） */
      recipe: matched
        ? {
            slug: matched.slug,
            name: matched.name,
            servings: matched.servings,
            perServingKcal: matched.perServingKcal,
            tags: matched.tags,
            lastMadeAt: matched.lastMadeAt,
          }
        : null,
    });
  });
}