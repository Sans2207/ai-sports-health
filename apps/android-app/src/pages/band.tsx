/**
 * 手环页（本地 App · `/band` · 2026-11 改版 v4）
 *
 * ## 只做两件事
 *
 *  1. 打 `/api/mobile/band-view` 拿 `BandViewData`；
 *  2. 把它交给**与产品页完全相同**的 `<BandPageView />`。
 *
 * ## 改版前这里是什么样（留档，避免回退）
 *
 * 旧版 `pages/band.tsx` 只有一行 `<BandView />`，而 `BandView` 自己
 * 打 `/api/health/today` + 订阅 SSE，界面里还带着「手机中继」「设备桥」
 * 「小米协议」三张调试性质的卡片。结果是：
 *
 *  · 手机上满屏都是调试信息，正常用户看不懂；
 *  · 主卡判"连接"看 BLE 链路，而数据是几分钟前入库的，于是出现
 *    「还没连上手环」和「913 步 / 52 次分」同屏矛盾的画面；
 *  · 桌面与手机各有各的数据通路，数字对不上。
 *
 * 现在两端共用一个视图 + 一份服务端组装结果，这三类问题从结构上消失。
 *
 * ## 加载态
 *
 * 产品页是服务端组件，数据没到时 Next 的流式渲染顶着，所以它没有加载态。
 * 本地必须自己给：**骨架高度与真实内容对齐**（双主数字 + 三格 + 睡眠 + 体征），
 * 否则数据到达时整页会跳一下。
 */

import { BandPageView } from '@/features/band/band-page-view';
import type { BandViewData } from '@/features/band/band-view-data';
import { OfflineNotice } from '../components/offline-notice';
import { useRefreshSignal } from '../lib/next-navigation';
import { useApi } from '../lib/use-api';

type Payload = { ok: boolean; data: BandViewData };

/**
 * 这一轮数据是不是缓存回放的（断网）。
 *
 * 手环页比其它页多知道一件事：它的 fetcher 手里有 `Response`，
 * 能直接读 `x-ash-offline` 头 —— 那是 fetch 补丁回放缓存时加的。
 * 比在页面里猜"有没有连上"准确得多。
 *
 * 模块级变量是**故意**的：`useApi` 每次重拉都会重新调 fetcher，
 * 而 fetcher 的返回值类型保持不变（不破坏现有调用）。
 * 只在渲染时读一次，不会跨请求串味。
 */
let lastWasOffline: number | null = null;

export function BandPage() {
  /*
   * 同步成功后要重新拉数据，否则页面还显示上一次的数字。
   *
   * `BandPageView` 里点「一键同步」会调 `router.refresh()`，在 App 里
   * 那个 `router` 是 `lib/next-navigation` 的 shim，`refresh()` 会扇出
   * 给所有 `useRefreshSignal()` 订阅者（每次自增 1）。
   *
   * 所以这里必须把它的值放进 `useApi` 的 deps —— 写死 `[]` 的话，
   * 计数涨了也没人监听，页面就一直是"点完同步但数字不变"
   * （2026-11 实测踩到）。
   */
  const refreshSignal = useRefreshSignal();
  const { data, loading, error, cachedAt } = useApi<Payload>(() => fetchBandView(), [refreshSignal]);

  if (loading && !data) {
    return (
      <div className="wkb" aria-busy>
        {/* 骨架：结构与真实内容一致，避免数据到达时跳动 */}
        <div className="space-y-3">
          <div className="wkb-skel h-3 w-28" />
          <div className="mt-5 grid grid-cols-2 gap-4">
            <div className="wkb-skel h-12 w-32" />
            <div className="wkb-skel h-12 w-28" />
          </div>
          <div className="wkb-skel mt-8 h-16 w-full" />
          <div className="wkb-skel mt-6 h-24 w-full" />
          <div className="wkb-skel mt-6 h-14 w-full" />
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="wkb">
        <div className="wkb-empty">
          <p className="t">手环数据没取到</p>
          <p className="d">{error}</p>
        </div>
      </div>
    );
  }

  const view = (data as Payload).data;

  /*
   * 数据是缓存回放的（断网）→ 顶部标一条「离线 · 数据停在 X 前」。
   * 不标出来的话，用户会把三天前的 1,846 步当成今天的。
   * 两个来源取其一：fetcher 读到的响应头最准（`lastWasOffline`），
   * 其次用 hook 给的兜底值（`cachedAt`）。
   */
  const offlineAt = lastWasOffline ?? cachedAt;

  return (
    <>
      {offlineAt != null ? <OfflineNotice cachedAt={offlineAt} /> : null}
      <BandPageView data={view} compact />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 数据获取                                                            */
/* ------------------------------------------------------------------ */

/**
 * 打 `/api/mobile/band-view`。
 *
 * 用手写 fetch 而不是 `lib/api.ts` 的 `apiGet`：后者把 4xx/5xx 变成异常，
 * 而这里希望失败也能被上层降级。路径是相对的 —— App 有全局 fetch 补丁
 * （`lib/install-fetch-base.ts`）会把它改写到数据服务器。
 *
 * 顺便把「这份是不是缓存」记到 `lastWasOffline`：补丁层回放缓存时
 * 会带 `x-ash-offline: 1`，这是唯一能准确判断"本轮断网"的信号。
 */
async function fetchBandView(): Promise<Payload> {
  const res = await fetch('/api/mobile/band-view', {
    headers: { accept: 'application/json' },
  });

  lastWasOffline = res.headers.get('x-ash-offline') === '1' ? Number(res.headers.get('x-ash-cached-at')) || 0 : null;

  if (!res.ok) {
    throw new Error(`band-view ${res.status}`);
  }

  const json = (await res.json()) as Payload;
  if (!json?.ok || !json.data) {
    throw new Error('band-view 返回空');
  }
  return json;
}
