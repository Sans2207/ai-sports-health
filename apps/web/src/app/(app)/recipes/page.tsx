/**
 * 菜谱库 · 列表页（服务端组件）—— v2 版面
 *
 * 这一页的东西全部来自数据库（`@/lib/data/recipes` 的 `getRecipeLibrary`），
 * 所以它是服务端组件：620 道书稿菜谱不该整体下发到浏览器再筛。
 *
 * ── 为什么所有状态都在 URL 里 ──────────────────────────────────────
 * `q / form / cuisine / time / kcal / flavor / technique / dietary / equipment /
 * portion / sort / page` 是这一页的全部状态（九个筛选维度 + 搜索 + 排序 + 分页）。
 * 好处是三条：可分享（把链接发给自己就是同一屏）、可后退（浏览器历史天然成立）、
 * 以及**服务端分页不需要任何客户端 state**（点「加载更多」= 换一个 URL）。
 * 筛选面板也只是"一个把 URL 改掉的组件"（`recipe-filters.tsx`），没有第二份状态。
 *
 * ── 版面为什么长这样（v2）──────────────────────────────────────────
 *  1. 报头是"一卷书"的封面语：eyebrow（厨房手册 · 第 N 卷）+ 衬线大标题 +
 *     620 道的大数字 + 组块/原料/步骤三个**真实统计** + 来源行。
 *     全部数字来自 `stats`，一个都不写死（书会继续导入，写死的数字三天就过期）。
 *  2. 桌面端左侧固定筛选栏、右侧 4 列网格；手机端筛选收进底部抽屉（2 列网格）。
 *  3. 封面网格是「索引页」：类型淡色底 + 抽象几何构成，靠色相分块而不是照片。
 *  4. 语义色只出现在一个地方：卡片上的 kcal 徽标。它是真数据。
 *
 * ── 为什么 `.r2` 与 `.r2-grain` 分两层 ─────────────────────────────
 * `.r2` 是暖纸调性的作用域根（把 `--c-*` 在这棵子树里整套换成暖色）。
 * `.r2-grain` 的 CSS 选择器是 `.r2 .r2-grain`（**后代**选择器），
 * 两个类写在同一个元素上不会命中 —— 所以必须嵌套一层，纸纹才真的盖上去。
 * 这是这一版唯一一个"看起来多余"的 div，别合并。
 *
 * ── `.r2` 现在到底还剩什么（2026-11-11 收敛后）──────────────────────
 *
 * 这套作用域原来把 `--c-*`（canvas / card / ink / **accent**）整组换掉，
 * 其中 accent 换成了砖红 #a23e22。后果是：同一个"这是可点的"语义，
 * 在菜谱里是砖红、在其它 35 页是中性墨 —— 跨 Tab 切换时观感割裂。
 *
 * 现在收敛为"**只保留书卷味，不动交互语义**"：
 *   · `--c-canvas/card/ink` 仍偏暖，但饱和度压到与全站同族（黄味减半）；
 *   · `--c-accent` 退回暖中性墨，与全站 accent 语义一致；
 *   · 砖红没删，退成私有令牌 `--r2-seal`，只给卷次标记这类点缀用。
 *
 * 真正承载"一本书"的东西其实不是底色，而是这三样 —— 都完整保留：
 *   `SERIF`（衬线标题）、`typeClass`（12 类食材色相编码）、`GRAIN`（纸纹）。
 *
 * ⚠️ 别把 `.r2` 套到 `/mealplan`、`/shopping`、`/dishes`、`/foods` 上。
 *    那几个是**功能性操作页**，没有"分卷索引"的需求，用全站中性卡流
 *    才是对的。它们的分类属性由各自的语义色表达，不靠纸调子。
 */

import Link from 'next/link';
import { ChefHat, Plus, Search } from 'lucide-react';
import { Button, EmptyState, cn } from '@ash/ui';
import {
  getRecipeLibrary,
  readRecipeLibraryQuery,
  type RecipeSort,
} from '@/lib/data/recipes';
import { RecipeCard } from '@/features/recipes/recipe-card';
import { RecipeFilterRail, RecipeFilterSheet } from '@/features/recipes/recipe-filters';
import { RECIPE_FILTER_DEFS } from '@/lib/recipes/filter-defs';
import { SERIF } from '@/features/recipes/recipe-visual';
import { buildQuery, formatCount } from '@/lib/utils';

/** 排序选项（书序是默认：这一册书的天然目录就是卷 → 页） */
const SORT_OPTIONS: ReadonlyArray<{ value: RecipeSort; label: string }> = [
  { value: 'book', label: '按书序' },
  { value: 'kcal', label: '按热量' },
  { value: 'name', label: '按名称' },
];

export default async function RecipesPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = (await searchParams) ?? {};

  /*
    把 Next 给的 params 对象转回 URLSearchParams，交给数据层**同一份解析函数**。
    为什么不在这里自己读 `params.q / params.form`：网页和 App 的数据入口是
    `/api/mobile/recipes-view`，两边一旦各解析一遍，`page` 的换算口径就会分叉
    （表现是"手机翻到第 2 屏有 120 条，网页只有 60 条"）。
  */
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string' && value !== '') search.set(key, value);
  }
  const query = readRecipeLibraryQuery(search);

  const data = await getRecipeLibrary(query);
  const { items, total, facets, stats, hasMore } = data;

  /* 当前生效的筛选（URL 参数名 → 值），原样交给面板做"已选项 / 选中态" */
  const selected = Object.fromEntries(
    RECIPE_FILTER_DEFS.flatMap((def) => {
      const value = search.get(def.param);
      return value ? [[def.param, value]] : [];
    }),
  ) as Record<string, string>;

  const hasFilters = Object.keys(selected).length > 0 || Boolean(query.query);

  /**
   * 保留其它参数、只改指定的几个 —— 所有链接与表单都用它，避免手拼查询串。
   * `undefined` / `''` 表示"删掉这个参数"。
   */
  const href = (next: Record<string, string | number | undefined>): string => {
    const merged = new URLSearchParams(search.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined || value === '') merged.delete(key);
      else merged.set(key, String(value));
    }
    return `/recipes${buildQuery(Object.fromEntries(merged))}`;
  };

  const clearFiltersHref = href({
    ...Object.fromEntries(RECIPE_FILTER_DEFS.map((def) => [def.param, undefined])),
    page: undefined,
  });

  /*
    报头的卷号**不是写死的**：`stats.volumeMax` 是 SQL 从 `attribution`
    （`《现代主义烹调》第2卷第176页`）里解析出来的最大卷号，跟着书稿走。
    解析不出来（没有 attribution 的行）时它会是 null，那就只写「厨房手册」，
    不硬凑一个卷号 —— 报头写错了比没有更难看。
  */
  const eyebrowVolume =
    stats.volumeMax != null ? `厨房手册 · 第 ${stats.volumeMax} 卷` : '厨房手册';

  const sourceLine = [
    stats.volumes > 0 ? `${stats.volumes} 卷` : null,
    stats.volumeMin != null && stats.volumeMax != null
      ? `第 ${stats.volumeMin}–${stats.volumeMax} 卷`
      : null,
    '《现代主义烹调》书稿',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    /* `.r2` = 暖纸作用域；内层 `.r2-grain` = 纸纹覆盖层（选择器要求它是后代，见文件头） */
    <div className="r2 -mx-4 min-h-[70dvh] px-4">
      <div className="r2-grain">
        {/* ---------- 报头 ---------- */}
        <header className="border-b border-line pb-5 pt-1">
          <p className="text-nano tracking-label uppercase text-ink-3">{eyebrowVolume}</p>

          <div className="mt-2 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            {/*
              这一块是"书封"，视觉上比正文标题大，但语义上**不是**页面标题 ——
              页面的 h1 是 AppHeader 里的「菜谱」（全局壳负责，每页一个）。

              原来这里写的是 `<h1>`，导致 /recipes 页面上有两个 h1：
                · 壳里的「菜谱」(22.4px)
                · 这里的「菜谱库」(28px)
              两个都在 <header> 里，屏幕阅读器的标题大纲会读成两级页面标题，
              而且 axe 的 page-has-heading-one 检查会报 H1_2。

              改用 `<h2>` 后大纲变成  h1「菜谱」→ h2「菜谱库」，
              语义正确，`text-num` 的视觉尺寸一点都不变。
              ⚠️ 这不是"降级"—— 它就是二级标题，只是长得很醒目。
            */}
            <h2 className={cn(SERIF, 'text-num leading-tight text-ink')}>菜谱库</h2>

            <p className="flex items-baseline gap-1.5 text-ink-2">
              <span
                className={cn(
                  SERIF,
                  'text-num leading-none tabular-nums text-ink lg:text-hero',
                )}
              >
                {formatCount(stats.recipes)}
              </span>
              <span className="text-100">道书稿配方</span>
            </p>
          </div>

          {/* 三个真实统计：组块 / 原料 / 步骤（全部来自 stats） */}
          <dl className="mt-5 grid grid-cols-3 gap-4 border-t border-line pt-4">
            {[
              { label: '组块', value: stats.blocks },
              { label: '原料', value: stats.ingredients },
              { label: '步骤', value: stats.steps },
            ].map((stat) => (
              <div key={stat.label}>
                <dt className="text-nano tracking-label text-ink-3">{stat.label}</dt>
                <dd className={cn(SERIF, 'mt-1 text-450 tabular-nums leading-none text-ink')}>
                  {formatCount(stat.value)}
                </dd>
              </div>
            ))}
          </dl>

          <p className="mt-3 text-75 text-ink-3">来源：{sourceLine}</p>
        </header>

        {/* ---------- 主体：左栏筛选 + 右栏网格 ---------- */}
        <div className="pt-5 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6">
          <aside className="hidden lg:sticky lg:top-4 lg:block">
            <RecipeFilterRail facets={facets} selected={selected} total={total} />
          </aside>

          <div className="min-w-0">
            {/* ---------- 工具条：搜索 + 排序 + 筛选入口 ---------- */}
            {/*
              手机端两行（搜索一整行；筛选 + 排序一行），桌面端一行。
              不能让搜索框和排序挤在同一行：390px 下输入框会被压成一条缝，
              连 placeholder 都看不见（实测截图确认过）。
            */}
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
              <form
                action="/recipes"
                method="get"
                role="search"
                className="flex min-w-0 gap-2 lg:flex-1"
              >
                {/* 搜索时保留九个维度的筛选（否则一搜索就把条件丢了） */}
                {Object.entries(selected).map(([key, value]) => (
                  <input key={key} type="hidden" name={key} value={value} />
                ))}
                {query.sort !== 'book' ? (
                  <input type="hidden" name="sort" value={query.sort} />
                ) : null}

                <label className="relative flex min-w-0 flex-1 items-center">
                  <span className="sr-only">搜索菜谱</span>
                  <Search
                    aria-hidden
                    className="pointer-events-none absolute left-3 h-4 w-4 text-ink-3"
                    strokeWidth={1.75}
                  />
                  <input
                    type="search"
                    name="q"
                    defaultValue={search.get('q') ?? ''}
                    placeholder="搜菜名、食材、标签…"
                    className="h-tap w-full min-w-0 rounded-md border border-line bg-card pl-9 pr-3 text-100 text-ink placeholder:text-ink-3"
                  />
                </label>
                <Button type="submit" variant="outline" size="sm" className="shrink-0">
                  搜索
                </Button>
              </form>

              <div className="flex items-center justify-between gap-2 lg:justify-end">
                {/* 移动端：筛选入口（抽屉） */}
                <div className="lg:hidden">
                  <RecipeFilterSheet facets={facets} selected={selected} total={total} />
                </div>

                {/* 排序：保持为链接（服务端切换，不引入客户端状态） */}
                <div
                  role="group"
                  aria-label="排序"
                  className="flex shrink-0 gap-0.5 rounded-md bg-canvas-2 p-0.5"
                >
                  {SORT_OPTIONS.map((option) => {
                    const active = query.sort === option.value;
                    return (
                      <Link
                        key={option.value}
                        href={href({
                          sort: option.value === 'book' ? undefined : option.value,
                          page: undefined,
                        })}
                        aria-current={active ? 'true' : undefined}
                        className={cn(
                          'rounded-sm px-2.5 py-1.5 text-75 transition-colors duration-fast',
                          active
                            ? 'bg-card font-medium text-ink shadow-1'
                            : 'text-ink-3 hover:text-ink',
                        )}
                      >
                        {option.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* ---------- 结果计数行 ---------- */}
            <div className="mt-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-3">
              <p className="text-100 text-ink-2">
                {hasFilters ? null : '共 '}
                <span className={cn(SERIF, 'mx-1 text-400 tabular-nums text-ink')}>
                  {formatCount(total)}
                </span>
                {hasFilters ? '道符合条件' : '道'}
                {query.query ? <span className="text-ink-3">（关键词「{query.query}」）</span> : null}
              </p>

              {hasFilters ? (
                <Link
                  href={clearFiltersHref}
                  className="text-75 text-ink-3 underline underline-offset-2 transition-colors duration-fast hover:text-ink"
                >
                  清空筛选
                </Link>
              ) : null}
            </div>

            {/* ---------- 网格 / 空态 ---------- */}
            {items.length > 0 ? (
              <>
                <div className="mt-5 grid grid-cols-2 gap-5 md:grid-cols-3 lg:grid-cols-4">
                  {items.map((recipe) => (
                    <RecipeCard key={recipe.id} recipe={recipe} />
                  ))}
                </div>

                <div className="mt-7 flex flex-col items-center gap-2">
                  {hasMore ? (
                    <Button asChild variant="outline" size="md">
                      <Link href={href({ page: (query.screens ?? 1) + 1 })}>
                        <Plus aria-hidden className="h-4 w-4" strokeWidth={2} />
                        继续看后面的
                        <span className="tabular-nums text-ink-3">
                          还有 {formatCount(total - items.length)} 道
                        </span>
                      </Link>
                    </Button>
                  ) : (
                    <p className="text-75 tabular-nums text-ink-3">
                      已显示全部 {formatCount(total)} 道
                    </p>
                  )}

                  {hasMore ? (
                    <p className="text-75 tabular-nums text-ink-3">
                      已显示 {formatCount(items.length)} / {formatCount(total)} 道
                    </p>
                  ) : null}
                </div>
              </>
            ) : (
              /* ---------- 空态 ---------- */
              <div className="mt-6">
                <EmptyState
                  icon={<ChefHat className="h-7 w-7" strokeWidth={1.5} />}
                  title={query.query ? `没有找到「${query.query}」` : '没有符合条件的菜谱'}
                  description={
                    hasFilters
                      ? '换个关键词、或者清掉其中一个筛选再看看。九个维度是一次「与」，选得越多越窄。'
                      : '书稿还没有导入。导入后这一页会按卷、页排成一册索引。'
                  }
                  actionLabel={hasFilters ? '清空筛选' : '从网页导入'}
                  actionHref={hasFilters ? clearFiltersHref : '/recipes/import/url'}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}