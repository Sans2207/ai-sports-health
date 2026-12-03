/**
 * `/recipes` —— 菜谱库（本地 App）—— **v2 版面**
 *
 * 产品页 `apps/web/src/app/(app)/recipes/page.tsx` 的 JSX **逐行照抄**，只换数据来源。
 *
 * ## 与产品页的差异（必须只有这三类，配方 §1）
 *
 * 1. **数据来源**：产品是服务端组件里的
 *    `await getRecipeLibrary(readRecipeLibraryQuery(search))`；
 *    本地是 `useApi(() => apiGet('/api/mobile/recipes-view?…'))` + `useSearchParams()`
 *    （本地 hash 路由 `#/recipes?q=…`）。
 *    **查询串原样透传**：九个筛选维度 + 搜索 + 排序 + 分页
 *    （`q / form / cuisine / time / kcal / flavor / technique / dietary / equipment /
 *    portion / sort / page`）一个不改。
 *    那个接口内部也是 `getRecipeLibrary(readRecipeLibraryQuery(url.searchParams))`，
 *    与网页**同一个解析函数**，所以 `?page=` 的"展开到第几屏"语义、clamp 边界（12 屏）
 *    两边自动一致 —— 本地**不要**自己再造一套换算，否则「网页 120 条、手机 60 条」
 *    这种分叉一定会出现。
 *    也**不要**从 `@/lib/data/recipes` import：那是服务端数据层（`import('@ash/db')`），
 *    一 import，tsc 会把 prisma 的类型顺着爬进本 App 的类型检查程序，冒出与 App
 *    无关的报错。这里只拷用得上的字段（见下面「接口契约」）。
 * 2. **加载 / 错误态**：产品由 Next 的流式渲染承担，本地必须自己给。
 *    骨架按 v2 报头的形状摆（eyebrow → 标题+大数字 → 三格统计 → 来源行 → 工具条 → 网格）。
 * 3. **两处导航改写**（其余 DOM/类名/像素与产品完全一致）：
 *    · 搜索表单：产品是 `<form action="/recipes" method="get">` 的真 GET 提交；
 *      本地照做会把 WebView 导航到 `https://localhost/recipes`（白屏）。
 *      所以保留原 JSX 只加 `onSubmit` 拦下，改成 hash 导航。DOM 与类名不变。
 *    · 根 div 上挂 `onClickCapture={handleHashAnchorClick}`：`EmptyState` 的 action 是
 *      原生 `<a href="/recipes…">`（`packages/ui/src/feedback.tsx`），不拦会白屏。
 *      挂在产品页本来就有的根 div 上，不新增节点。
 *
 * ## 筛选抽屉为什么在 SPA 里也必须走 URL（而不是本地 state）
 *
 * `RecipeFilterRail` / `RecipeFilterSheet` 是**直接复用的同一份 web 源码**
 * （`@/features/recipes/recipe-filters`）。它们勾选时只做一件事：
 * `router.replace()` 一条新 URL。本地 `next/navigation` 垫片把 `replace` 翻成
 * `navigate(href, { replace: true })` → 改 hash（不整页跳转、不白屏）。
 * 于是同一条链路自动成立：
 *
 *   URL 变 → 本页 `useSearchParams()` 变 → `queryString` 变 → `useApi` 重拉
 *          → total / facets / items 一起更新 → 计数与列表跟着变。
 *
 * 三个必须守住的前提（缺一个就会出现"点了没反应"或死循环）：
 *   · 抽屉内部**自持**选中态（乐观值），不要在这里再传一份 state 下去；
 *   · 本页渲染不能因为查询串变化而**重挂载**（否则每次勾选抽屉都会关掉）；
 *   · 分页参数 `page` 由抽屉清掉（换筛选还停在第 5 屏会看到一屏零散结果）。
 *
 * ## 卡片为什么从 web 侧 import
 *
 * `@/features/recipes/recipe-card` 是纯展示件（不碰数据层），本地通过 vite 的 `@/`
 * 别名复用同一份源码 —— 620 张卡片的 DOM 只存在一份，改一处两端同时生效。
 * 类型色契约（`.r2-t-*`）同理来自 `@/features/recipes/recipe-visual`。
 */

import Link from 'next/link';
import { ChefHat, Plus, Search } from 'lucide-react';
import { Button, EmptyState, cn } from '@ash/ui';
import { RecipeCard } from '@/features/recipes/recipe-card';
import { RecipeFilterRail, RecipeFilterSheet } from '@/features/recipes/recipe-filters';
import { RECIPE_FILTER_DEFS } from '@/lib/recipes/filter-defs';
import { SERIF } from '@/features/recipes/recipe-visual';
import { buildQuery, formatCount } from '@/lib/utils';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { useSearchParams } from '../../lib/next-navigation';
import { navigate } from '../../lib/router';
import { handleHashAnchorClick } from './shared';

/* ------------------------------------------------------------------ */
/* 接口契约（对应 apps/web/src/app/api/mobile/recipes-view）              */
/*                                                                     */
/* ⚠️ 本地自己写一遍，不从 web 侧 import type（配方 §2.3）。只拷用得上的字段。 */
/* ------------------------------------------------------------------ */

type RecipeSort = 'book' | 'kcal' | 'name';

/** 九个筛选维度的键名（与 `lib/recipes/filter-defs.ts` 的 `RecipeFilterKey` 同序） */
type FacetKey =
  | 'dishForm'
  | 'cuisine'
  | 'time'
  | 'kcal'
  | 'flavor'
  | 'technique'
  | 'dietary'
  | 'equipment'
  | 'portion';

interface FacetCount {
  name: string;
  count: number;
}

interface RecipeCardData {
  id: number;
  slug: string;
  name: string;
  dishForm: string | null;
  cuisine: string | null;
  volume: number | null;
  page: number | null;
  portions: number;
  yieldWeightG: number | null;
  minutes: number | null;
  /** v2 卡片 meta 行的第三段「N 步」 */
  steps: number;
  kcal: number | null;
  chips: string[];
}

interface Payload {
  items: RecipeCardData[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  facets: Record<FacetKey, FacetCount[]>;
  stats: {
    recipes: number;
    volumes: number;
    volumeMin: number | null;
    volumeMax: number | null;
    blocks: number;
    ingredients: number;
    steps: number;
  };
  dataSource: 'demo' | 'database';
}

/* ── 以下到页面组件之前，与产品 page.tsx 逐字一致 ─────────────────────── */

/** 排序选项（书序是默认：这一册书的天然目录就是卷 → 页） */
const SORT_OPTIONS: ReadonlyArray<{ value: RecipeSort; label: string }> = [
  { value: 'book', label: '按书序' },
  { value: 'kcal', label: '按热量' },
  { value: 'name', label: '按名称' },
];

/** 服务端 clamp 的上限（`MAX_SCREENS = 12`），解析口径与 `readRecipeLibraryQuery` 一致 */
const MAX_SCREENS = 12;

/** 骨架占位用固定 key（不用 `[...Array(n)]`，那是每次渲染都新建的数组） */
const SKELETON_KEYS = [0, 1, 2, 3, 4, 5];

/**
 * 归一化「已展开到第几屏」。
 *
 * 必须与 `lib/data/recipes.ts` 的 `readRecipeLibraryQuery` 一模一样：
 * `Math.min(Math.max(parseInt(page) || 1, 1), 12)`。两边只差一个数字，
 * 「加载更多」的下一页就会错位（点一次多两批或干脆不动）。
 */
function readScreens(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? '1', 10);
  const value = Number.isFinite(parsed) ? parsed : 1;
  return Math.min(Math.max(value, 1), MAX_SCREENS);
}

export function RecipesPage() {
  const search = useSearchParams();

  /*
    查询串原样带给服务端（见文件头第 1 类差异）。
    `toString()` 保留全部参数，包括本页不认识的（未来加维度时这里零改动）。
  */
  const queryString = search.toString();

  const { data, loading, error, reload } = useApi<Payload>(
    () => apiGet<Payload>(`/api/mobile/recipes-view${queryString ? `?${queryString}` : ''}`),
    [queryString],
  );

  /* ---------- 差异 2：加载 / 错误态（产品由 Next 流式渲染承担） ---------- */

  if (loading && !data) {
    return (
      <div className="r2 -mx-4 min-h-[70dvh] px-4" aria-busy>
        <div className="r2-grain">
          {/* 报头骨架：eyebrow / 标题 + 大数字 / 三格统计 / 来源行 */}
          <header className="border-b border-line pb-5 pt-1">
            <div className="h-2.5 w-24 animate-pulse rounded-sm bg-card-2" />
            <div className="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <div className="h-9 w-32 animate-pulse rounded-sm bg-card-2" />
              <div className="h-6 w-28 animate-pulse rounded-sm bg-card-2" />
            </div>
            <div className="mt-5 grid grid-cols-3 gap-4 border-t border-line pt-4">
              {SKELETON_KEYS.slice(0, 3).map((key) => (
                <div key={key} className="space-y-1.5">
                  <div className="h-2.5 w-8 animate-pulse rounded-sm bg-card-2" />
                  <div className="h-5 w-14 animate-pulse rounded-sm bg-card-2" />
                </div>
              ))}
            </div>
            <div className="mt-3 h-2.5 w-56 animate-pulse rounded-sm bg-card-2" />
          </header>

          <div className="pt-5">
            {/* 工具条骨架：搜索一整行 + 「筛选 / 排序」一行（与真版同断点） */}
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
              <div className="h-tap animate-pulse rounded-md bg-card-2 lg:flex-1" />
              <div className="flex items-center justify-between gap-2">
                <div className="h-tap w-24 animate-pulse rounded-md bg-card-2 lg:hidden" />
                <div className="h-8 w-40 animate-pulse rounded-md bg-card-2" />
              </div>
            </div>

            {/* 结果计数行骨架 */}
            <div className="mt-4 border-b border-line pb-3">
              <div className="h-4 w-28 animate-pulse rounded-sm bg-card-2" />
            </div>

            {/* 卡片骨架：与真实网格同列数、同封面比例 */}
            <div className="mt-5 grid grid-cols-2 gap-5 md:grid-cols-3 lg:grid-cols-4">
              {SKELETON_KEYS.map((key) => (
                <div key={key} className="aspect-[5/4] animate-pulse rounded-lg bg-card-2" />
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="r2 -mx-4 min-h-[70dvh] px-4">
        <div className="r2-grain">
          <div className="mt-6 rounded-lg border border-line bg-card p-6 text-center">
            <p className="text-200 font-medium text-ink">菜谱没能加载</p>
            <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
            <div className="mt-4">
              <Button variant="outline" size="sm" onClick={reload}>
                重试
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const payload = data as Payload;
  const { items, total, facets, stats, hasMore } = payload;

  /* ── 以下与产品 page.tsx 同名变量逐行一致（只有数据来源不同） ────────── */

  /* 当前生效的筛选（URL 参数名 → 值），原样交给面板做"已选项 / 选中态" */
  const selected = Object.fromEntries(
    RECIPE_FILTER_DEFS.flatMap((def) => {
      const value = search.get(def.param);
      return value ? [[def.param, value]] : [];
    }),
  ) as Record<string, string>;

  const sort: RecipeSort =
    search.get('sort') === 'kcal' || search.get('sort') === 'name'
      ? (search.get('sort') as RecipeSort)
      : 'book';

  const query = {
    query: search.get('q')?.trim() ?? '',
    sort,
    screens: readScreens(search.get('page')),
  };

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
    <div className="r2 -mx-4 min-h-[70dvh] px-4" onClickCapture={handleHashAnchorClick}>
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
              屏幕阅读器的标题大纲会读成两级页面标题。

              改用 `<h2>` 后大纲变成  h1「菜谱」→ h2「菜谱库」，
              语义正确，`text-num` 的视觉尺寸一点都不变。
              ⚠️ 与产品侧 `app/(app)/recipes/page.tsx` 保持逐字一致。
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
                onSubmit={(event) => {
                  /* 产品是真 GET 提交；本地拦下改成 hash 导航（见文件头第 3 类差异） */
                  event.preventDefault();
                  const value = String(new FormData(event.currentTarget).get('q') ?? '').trim();
                  navigate(href({ q: value, page: undefined }));
                }}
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

                {/* 排序：保持为链接（换 URL 取数，不引入客户端状态） */}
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