/**
 * /api/mobile/recipes-view —— 菜谱库列表页的整页数据（手机 App 用）
 *
 * ## 为什么现在返回的不再是"原样 30 条 recipes"
 *
 * 旧实现是 `getDashboardData()` → `{ recipes, dataSource }`，因为那一版页面只是把
 * 12 条种子菜谱在前端过滤一遍。书稿导入后菜谱变成了 620 道，做的第一件事就是
 * 「搜索 / facet 计数 / 排序 / 分页」—— 这些必须由数据库算，否则手机上要拖 620 条
 * 全量 JSON 下来再自己筛，滚动与搜索都会卡。
 *
 * ## 为什么这个接口与网页页**同一个数字**（契约 §6 的硬验收）
 *
 * 网页页（服务端组件）和这里都只做一件事：
 *
 *   getRecipeLibrary(readRecipeLibraryQuery(new URLSearchParams(...)))
 *
 * 两行代码、一个函数、一份解析（`page` 的换算也在那个解析函数里）。所以
 * `?q=鸡` 在网页上显示「已筛选 37 道」时，这个接口返回的 `total` 也是 37 ——
 * 不是"碰巧对上"，是物理上只有一套口径。
 *
 * ## 形状
 *
 * `{ data: { items, total, page, pageSize, hasMore, facets, stats, dataSource } }`
 *
 * ## 九个筛选维度（2026-11-03 扩维）
 *
 * 本路由**不逐个读参数**，而是把整个 `searchParams` 交给 `readRecipeLibraryQuery`：
 * 那个函数是九个维度的唯一解析入口，网页页用的是同一份。所以新增维度
 * （`kcal / flavor / technique / dietary / equipment / portion`）在这里零改动自动生效 ——
 * 加参数却忘在这里透传，就会出现"网页能筛、App 筛不动"的分叉，而分叉最难查。
 * 参数名与数据来源见 `lib/recipes/filter-defs.ts`。
 *
 * · `page/pageSize` 是"窗口"参数；URL 上的 `?page=N` 在解析阶段被换算成
 *   「前 N×60 条」，所以这里返回的 `page` 通常是 1、`pageSize` 是 60 的倍数
 *   （详见 `lib/data/recipes.ts` 的 `readRecipeLibraryQuery` 注释）。
 * · `dataSource` 保留自旧接口（演示模式角标语义），值恒为 `'demo' | 'database'`。
 */

import { guarded, ok } from '@/lib/api';
import { currentDataSource } from '@/lib/data';
import { getRecipeLibrary, readRecipeLibraryQuery } from '@/lib/data/recipes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const payload = await getRecipeLibrary(readRecipeLibraryQuery(url.searchParams));

    return ok({ ...payload, dataSource: currentDataSource() });
  });
}