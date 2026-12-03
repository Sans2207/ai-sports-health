/**
 * 菜谱详情（规格 §4.9.3 四态设计、§11.9 `/recipes/[slug]`）
 *
 * 默认 VIEW；`?cook=1` 进入 COOK 烹饪模式。
 * 服务端先把**这道菜自己的**摘要递给客户端（首屏兜底 + 演示模式的演示内容），
 * 真实详情由客户端组件向 `/api/recipes/[slug]` 拉取。
 *
 * ## 首屏摘要为什么改成「按 slug 查一条」
 *
 * 原实现拿 `getDashboardData().recipes` 去找同 slug 的那一条 —— 它内部是 `take: 30`，
 * 而书稿导入后库里是 620 道：**95% 的详情页在服务端就找不到自己**，`initialRecipe`
 * 恒为 null，首屏只能空着等接口回来。这里直接按 slug 查一条（同一张表、同一个
 * household 口径），于是每一道菜都能带着菜名 / 份数 / 热量先渲染出来。
 *
 * ⚠️ 只查一条、只取摘要需要的字段：详情页的权威数据仍在 `/api/recipes/[slug]`，
 *    这里不做第二份实现（否则两边口径迟早不一致）。
 */

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { RecipeDetailView, type RecipeSummaryProp } from '@/features/recipes/recipe-detail';
import { R2_SCOPE } from '@/features/recipes/recipe-visual';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

/**
 * 动态段 `[slug]` 拿到的可能是**百分号编码**的原文（中文菜名尤其明显，如
 * `%E7%84%A6%E7%B3%96...`）。这里统一解一次码：
 *  - 服务端按 slug 查摘要能命中
 *  - 客户端拿到的是可读 slug，再 encodeURIComponent 一次刚好是单层编码，接口不会 404
 *
 * 已经解码过的字符串里没有 `%`，decodeURIComponent 是恒等变换，所以解两次也安全。
 */
function decodeSlugParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    // 畸形编码（极少见，例如名字里带裸 %）就按原样用，交给接口返回 404
    return raw;
  }
}

/**
 * 单条摘要查询（demo 模式走内置演示数据，不查库）。
 *
 * 失败一律降级成「没有摘要」：服务端渲染不该因为一次查询失败把整页 500 掉 ——
 * 客户端组件会自己再向 `/api/recipes/[slug]` 取权威数据，最差只是少一帧预渲染。
 */
async function getRecipeSummary(slug: string): Promise<RecipeSummaryProp | null> {
  if (currentDataSource() === 'demo') {
    const { getDashboardData } = await import('@/lib/data');
    const { recipes } = await getDashboardData();
    // demoRecipes 与 RecipeSummaryProp 字段逐字一致（slug/name/servings/perServingKcal/tags/lastMadeAt）
    return recipes.find((recipe) => recipe.slug === slug) ?? null;
  }

  try {
    const [{ prisma }, { resolveCurrentUser }] = await Promise.all([
      import('@ash/db'),
      import('@/lib/auth/session'),
    ]);
    // household 口径与 `/api/recipes/[slug]` 对齐：多家庭部署时不会把别人家的菜名画出来
    const identity = await resolveCurrentUser().catch(() => null);
    const householdId = identity?.householdId ?? null;

    const row = await prisma.recipe.findFirst({
      where: {
        slug,
        deletedAt: null,
        ...(householdId != null ? { householdId: BigInt(householdId) } : {}),
      },
      select: {
        slug: true,
        name: true,
        servings: true,
        lastMadeAt: true,
        tags: { select: { name: true } },
        nutrition: { select: { perServingKcal: true } },
      },
    });
    if (!row) return null;

    return {
      slug: row.slug,
      name: row.name,
      servings: row.servings,
      perServingKcal: row.nutrition?.perServingKcal ?? null,
      tags: row.tags.map((tag) => tag.name),
      lastMadeAt: row.lastMadeAt ? row.lastMadeAt.toISOString() : null,
    };
  } catch (error) {
    console.warn(
      '[recipes/[slug]] 首屏摘要查询失败，交给客户端兜底：',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

export default async function RecipeDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ cook?: string }>;
}) {
  const { slug: rawSlug } = await params;
  const slug = decodeSlugParam(rawSlug);
  const { cook } = await searchParams;
  const initialRecipe = await getRecipeSummary(slug);

  return (
    /*
      菜谱 v2 视觉层的作用域根：子树内 --c-canvas / --c-card / --c-ink-* / --c-line* 全换成暖纸色，
      已有的 Tailwind 语义类（bg-card / text-ink-2 / border-line）自动适配，不需要逐处改色。
      颜色值本身在 globals.css「菜谱 v2 视觉层」里，这里只负责挂作用域。

      返回链接也放在作用域内：它在详情页顶部，冷灰的字压暖纸的底会很显眼。
      （`.r2` 同时也在 RecipeDetailView 内部挂了一份 —— 安卓端没有这个 page.tsx，
       组件必须能自己成立；CSS 变量重复声明两次是恒等变换，没有副作用。）
    */
    <div className={`${R2_SCOPE} space-y-3 lg:space-y-4`}>
      <Link
        href="/recipes"
        className="inline-flex min-h-tap items-center gap-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        菜谱
      </Link>

      <RecipeDetailView
        slug={slug}
        cook={cook === '1'}
        initialRecipe={initialRecipe}
        dataSource={currentDataSource()}
      />
    </div>
  );
}
