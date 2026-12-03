/**
 * 手环页（`/band`）—— 薄壳：查库 → 交给共享视图。
 *
 * ## 为什么这一页现在要取服务端数据
 *
 * 旧版这一页**一行服务端数据都不取**：心率走 SSE + `/api/health/live`，
 * 今日数据由 `BandTodayCard` 自己打 `/api/health/today`。结果是同一页有
 * 两套数据通路、两套口径，最终出现了「主卡说还没连上手环、下面却显示 913 步」
 * 这种自相矛盾的界面。
 *
 * 现在改成：**服务端一次查全 → 传给共享视图**。手机端
 * （`apps/android-app/src/pages/band.tsx`）打 `/api/mobile/band-view`
 * 拿到同一份 `BandViewData`，渲染同一个 `<BandPageView />`。
 * 两端布局和数字口径因此不可能漂移。
 *
 * `dynamic = 'force-dynamic'`：手环数据每分钟都在变，静态化没有意义。
 */

import { BandPageView } from '@/features/band/band-page-view';
import { loadBandView } from '@/features/band/band-view-data';

export const dynamic = 'force-dynamic';

export default async function BandPage() {
  const data = await loadBandView();
  return <BandPageView data={data} />;
}
