/**
 * `/pantry` —— 冰箱库存（本地 App）
 *
 * **产品 `apps/web/src/app/(app)/pantry/page.tsx` 的 JSX 逐行照抄**：
 * 内容全部由 `<PantryBoard>`（232 行客户端组件）渲染 —— 顶部分段珠、三个数字、
 * 按到期日排序的行、行内入库/出库、「临期可做」，一行手搓的界面都没有。
 *
 * ## 与产品页的差异（只有配方允许的三类）
 *
 * 1. `await getDashboardData()` + `pantry.map(...)`
 *    → `useApi('/api/mobile/pantry-view')`（那段 map 逐字搬进接口）。
 * 2. 加载/错误态。
 * 3. 注释 + 根 div 上的 `onClickCapture`（见下）。
 *
 * `useRefreshSignal` 上一版曾放进 `useApi` 依赖，本轮去掉：`<PantryBoard>` 增减库存后
 * 自己 `setItems` 就地更新那一行，页面再拉一次首屏数据也不会被采纳（props 只作初始
 * state），属于无效请求 —— 少一个偏差。
 *
 * ## 根 div 上的 `onClickCapture`
 *
 * `pantry-board.tsx:156` 的空态是 `<EmptyState actionHref="/foods">`，而 `<EmptyState>`
 * 内部渲染的是**原生 `<a href="/foods">`**。在 APK 里点它会让 WebView 去请求
 * `https://localhost/foods`（本地资产里没有这个路径）→ 白屏。挂在产品页本来就有的
 * 根 div 上，**不新增 DOM 节点**、不影响像素。
 */

import type { ComponentProps } from 'react';
import { PantryBoard } from '@/features/foods/pantry-board';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { handleHashAnchorClick } from './shared';

/* ------------------------------------------------------------------ */
/* 接口契约（对应 apps/web/src/app/api/mobile/pantry-view）               */
/*                                                                     */
/* ⚠️ 本地自己写一遍，不从 web 侧 import type（配方 §2.3）。               */
/* ------------------------------------------------------------------ */

interface Payload {
  items: ComponentProps<typeof PantryBoard>['initialItems'];
  dataSource: ComponentProps<typeof PantryBoard>['dataSource'];
}

export function PantryPage() {
  const { data, loading, error } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/pantry-view'),
    [],
  );

  /* 产品由 Next 的 Suspense 承担首屏等待；本地必须自己给。 */
  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-[44px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[88px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[240px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">冰箱库存没能打开</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const { items: initialItems, dataSource } = data as Payload;

  /* ↓↓↓ 与产品 pantry/page.tsx L24-28 逐字一致 ↓↓↓ */
  return (
    <div className="space-y-3 lg:space-y-4" onClickCapture={handleHashAnchorClick}>
      <PantryBoard initialItems={initialItems} dataSource={dataSource} />
    </div>
  );
}