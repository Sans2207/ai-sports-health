/**
 * `/foods` —— 食材库（本地 App）
 *
 * **产品 `apps/web/src/app/(app)/foods/page.tsx` 的 JSX 逐行照抄**：
 * 产品页 `return` 的只有一个 `<FoodLibrary … />`（没有根 div），本页也一样。
 *
 * ## 与产品页的差异（只有配方允许的三类）
 *
 * 1. `await searchParams` / `currentDataSource()` / `fromDemo()`
 *    → `useApi('/api/mobile/foods-view')` + `useSearchParams()`
 *    （服务端那段映射逐字搬进了接口，见 `api/mobile/foods-view/route.ts` 文件头）。
 * 2. 加载/错误态（产品由 Next 的 Suspense 承担）。
 * 3. 注释。
 *
 * ## 为什么首屏 props 非给不可
 *
 * `<FoodLibrary>` 在 `dataSource === 'demo'` 时**不会**自己发请求 —— 它认为
 * `initialFoods` 已经是全部数据；数据库模式下没有这份数据会先闪一帧空态。
 * 真实检索仍由组件打 `/api/foods` 完成（相对路径由全局补丁改写，见
 * `src/lib/install-fetch-base.ts`）。
 *
 * ## `?q=` / `?category=`
 *
 * 产品从 `searchParams` 读；本地从 hash 查询串读（`#/foods?q=鸡蛋`）。
 * 组件内部还会用 `history.replaceState` 把检索条件写回地址栏 —— 那一步算出来的 url
 * **不带 hash**，照做会把 `#/foods` 抹掉，所以本页装了 `history-bridge.ts` 的防护
 * （只补 hash、不改 query 语义）。
 */

import type { ComponentProps } from 'react';
import { FoodLibrary } from '@/features/foods/food-library';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { useSearchParams } from '../../lib/next-navigation';
import { installHistoryHashGuard } from './history-bridge';

/*
 * 模块加载时装一次（幂等）。
 * `<FoodLibrary>` 会用 `history.pushState/replaceState` 把检索条件写进地址栏，
 * 而它算出来的 url 不含 hash —— 不装这道防护，用户一打字就会把 `#/foods` 抹掉。
 * 详见 `history-bridge.ts` 文件头。
 */
installHistoryHashGuard();

/* ------------------------------------------------------------------ */
/* 接口契约（对应 apps/web/src/app/api/mobile/foods-view）                */
/*                                                                     */
/* ⚠️ 本地自己写一遍，不从 web 侧 import type（配方 §2.3）：               */
/*    payload 里放 `unknown[]`，取用完再保证给 `<FoodLibrary>` 的 prop     */
/*    类型（类型从已经 import 的组件本身推导，不额外引入 web 的类型文件）。 */
/* ------------------------------------------------------------------ */

interface Payload {
  foods: unknown[];
  dataSource: ComponentProps<typeof FoodLibrary>['dataSource'];
}

export function FoodsPage() {
  const search = useSearchParams();
  const { data, error } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/foods-view'),
    [],
  );

  /* 一次都没拿到过 → 错误态（不是空白，也不是无限转圈） */
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">食材库没能打开</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const payload = data as Payload | undefined;

  /* ── 以下与产品 foods/page.tsx L61-72 的取数/派生部分一一对应 ───────── */
  const q = search.get('q');
  const category = search.get('category');
  const dataSource = payload?.dataSource ?? 'database';
  const initialFoods = (payload?.foods ?? []) as ComponentProps<typeof FoodLibrary>['initialFoods'];

  /*
   * 首帧**不渲染自己的骨架**，直接渲染 `<FoodLibrary>` —— 这是关键的一处取舍：
   *
   * 产品页是服务端组件，首帧就是 `<FoodLibrary initialFoods={demo?…:[]} dataSource=…>`；
   * 数据库模式（生产配置）下 `initialFoods` 恰好是 `[]`，所以「还不知道 dataSource 时
   * 先按 `'database'` + `[]` 渲染」= 与产品首帧**逐字相同**，连首屏骨架都交给组件自己
   * （它内部有 loading 骨架）。这样两边的加载时序一致，不会出现"App 先骨架、再空白一帧、
   * 再骨架"的中间态（那会让像素对照台抓到错误的一帧）。
   *
   * 演示模式必须换一套首屏 props（`initialFoods` 是数据本身，且组件不会再发请求），
   * 所以用 `key={dataSource}` 让它在 payload 到达后**重建一次**：
   *   · 数据库模式：`key` 前后都是 `'database'`，不重建、不重复请求；
   *   · 演示模式：`'database' → 'demo'`，重建并拿到完整演示数据。
   */
  return (
    <FoodLibrary
      key={dataSource}
      initialFoods={initialFoods}
      dataSource={dataSource}
      initialQuery={typeof q === 'string' ? q : ''}
      initialCategory={typeof category === 'string' ? category : ''}
    />
  );
}