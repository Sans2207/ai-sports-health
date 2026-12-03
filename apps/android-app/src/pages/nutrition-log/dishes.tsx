/**
 * 点菜（`/dishes`）—— 本地 App 版
 *
 * ## 搬法
 *
 *   产品页：`apps/web/src/app/(app)/dishes/page.tsx`（78 行，服务端组件）
 *     取「家庭组内的点菜请求（含 `nextStatuses` 动作表）」+「当前用户」，
 *     交给客户端组件 `@/features/dishes/dish-board`（`DishBoard`）。
 *   本页：这两样改由 `GET /api/mobile/nutrition-log/dishes` 提供
 *     （那个路由**转发**到既有的 `GET /api/dish-requests` —— 同一份查询、同一套字段映射，
 *      没有第二份实现；详见路由文件头），本地只渲染同一个 `DishBoard`。
 *
 * ## 交互全部在产品组件里（本页不写业务）
 *
 * 下单 / 状态机流转 / 评价 / 分段切换 / 完成庆祝动效，都是 `DishBoard` 自己的事：
 * 它内部 `fetch('/api/dish-requests')`（相对路径）由 App 级补丁 `lib/install-fetch-base.ts` 翻译到数据服务器。
 * 也就是说 App 与网页**打的是同一个接口**，状态机校验（`DISH_REQUEST_TRANSITIONS`）
 * 依然只在服务端做一次。
 *
 * ⚠️ 演示模式（`DATA_SOURCE != database`）下 `GET /api/dish-requests` 只回
 * `{ items: [], stats }`，**没有 `me`**，所以这里对 `me` 做了兜底；
 * 演示模式下的写操作本来就会被服务端以 409 拒绝（点菜板会显示那条提示），与网页一致。
 */

import { DishBoard, type DishRequestView } from '@/features/dishes/dish-board';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { apiGet } from '../../lib/api';
import { PageError, PageLoading, RefreshBanner } from './page-states';

/* ------------------------------------------------------------------ */
/* 接口契约（转发自 GET /api/dish-requests，见 mobile/nutrition-log/dishes/route.ts） */
/* ------------------------------------------------------------------ */

interface DishesPayload {
  items: DishRequestView[];
  /** 演示模式下没有这个字段 */
  me?: { id: number; name: string };
  stats?: { pendingCount: number; doneThisMonth: number; total: number };
}

const ENDPOINT = '/api/mobile/nutrition-log/dishes';

async function loadDishes(): Promise<DishesPayload> {
  const payload = await apiGet<DishesPayload>(ENDPOINT);
  /* 形状不对就当失败：宁可显示"重试"，也不要让点菜板渲染成一片空白还装作正常 */
  if (!payload || !Array.isArray(payload.items)) {
    throw new Error('服务端返回的数据不完整（缺 items）');
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

export function DishesPage() {
  const refresh = useRefreshSignal();
  const { data, loading, error, reload } = useApi<DishesPayload>(loadDishes, [refresh]);

  if (loading && !data) return <PageLoading label="正在加载点菜" rows={3} />;
  if (!data) return <PageError what="点菜没能加载" detail={error} onRetry={reload} />;

  return (
    /* 包裹层与产品 page.tsx 逐字一致（`lg:space-y-4` 在手机宽度上不生效，但不能漏） */
    <div className="space-y-3 lg:space-y-4">
      <RefreshBanner error={error} onRetry={reload} />

      {/*
       * key={refresh}：页面级 refresh 信号（产品组件里任何一次 router.refresh()）到来时
       * 重新挂载看板，让它的 initialItems 换成本次拉到的最新列表 ——
       * 与网页"服务端组件重跑 → 新 props → 重新渲染"等价。
       * 组件自己改状态后也会内部 `refresh()` 拉一次，不需要这层插手。
       */}
      <DishBoard key={refresh} initialItems={data.items} me={data.me ?? { id: 0, name: '我' }} />
    </div>
  );
}