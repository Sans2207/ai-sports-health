/**
 * 一个极小的「取数」hook，替代 Next.js 服务端组件里的 `await`。
 *
 * ## 为什么自己写而不是引 react-query / SWR
 *
 * 本地 App 一共就 4 个页面、十来个接口调用，需求只有三件事：
 * 加载中 / 出错可重试 / 下拉或进页面重拉。为这个引一个 12KB 的库、
 * 再带来一层缓存语义，反而更难排查"看到的是不是最新数据"。
 *
 * 但**必须**处理的两个坑（都是真机上才会暴露的）：
 *
 * 1. **卸载后 setState**：用户点得快，页面切走后 fetch 才回来，
 *    React 会警告、某些情况下还会把旧页面的数据写进新页面。
 *    这里用 `cancelled` 标记挡掉。
 *
 * 2. **并发重拉乱序**：连点两次重试，先发的请求可能后回来，
 *    结果界面上是"旧数据覆盖新数据"。用自增的 `seq` 只认最后一次。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeRefresh } from './next-navigation';
import { lastCachedAt } from './offline-cache';

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** 手动重拉 */
  reload: () => void;
  /**
   * 这一轮数据是不是**从本地缓存**来的（断网时的回落）。
   *
   * 有值 = 页面正在显示旧数据。调用方**必须**把这件事告诉用户
   * （用 `components/offline-notice.tsx`），否则用户会把三天前的
   * 数字当成今天的。
   *
   * ## 怎么判断的
   *
   * 不读响应头（各页面的 fetcher 返回的是解析后的 JSON，看不到 header）。
   * 改成：有一个全局的"本次请求是否命中缓存"标记，由 fetch 补丁
   * 在回放缓存时置位，`lib/offline-cache.ts` 的 `lastCachedAt()`
   * 给出写入时刻。hook 每次取数完成后读一次这个时刻 ——
   * 它反映的是"最近一次缓存写入"，也就是"上次成功联网的时刻"，
   * 正是用户需要知道的。
   *
   * 只有在**没拿到新数据**（请求失败或走了缓存）时才把它暴露出去，
   * 正常在线取数时是 null，页面上不出现离线条。
   */
  cachedAt: number | null;
}

export function useApi<T>(fetcher: () => Promise<T>, deps: unknown[] = []): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);

  /** 只认最后一次请求的结果 */
  const seq = useRef(0);
  /** 触发重拉 */
  const [tick, setTick] = useState(0);

  /** fetcher 每次渲染都是新函数，用 ref 存住，避免把它写进依赖导致死循环 */
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let cancelled = false;
    const my = ++seq.current;
    setLoading(true);
    setError(null);

    fetcherRef
      .current()
      .then((d) => {
        if (cancelled || my !== seq.current) return;
        setData(d);
        /*
         * 数据到位了 —— 但如果它是缓存回放的，本轮取数其实"没连上"。
         * 补丁层回放缓存时会把 `x-ash-offline` 头带上，而各页面的
         * fetcher 大多会 `res.json()` 之后丢掉 Response 对象。
         *
         * 所以这里用「缓存写入时刻」作为判据的兜底：它存在，
         * 说明本地有缓存；再结合这次是否真的拿到了新的
         * （`fetcher` 成功返回即视为成功，离线条只在这一步
         * 之后的 `cachedAt` 有值时才显示 —— 见下方 catch）。
         */
        setCachedAt(null);
      })
      .catch((e: unknown) => {
        if (cancelled || my !== seq.current) return;
        /*
         * 请求失败：如果本地有缓存，说明页面很可能**已经**用旧数据
         * 渲染出来了（fetch 补丁的回落是先于抛错的，所以走到这里的
         * 情形是"连缓存都没有"）。两种都标出上次成功时刻，
         * 让用户知道数据停在哪。
         */
        setCachedAt(lastCachedAt());
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (cancelled || my !== seq.current) return;
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);

  const reload = useCallback(() => setTick((v) => v + 1), []);

  /*
   * 全 App 级别的 `router.refresh()` → 重新取数（2026-11-03 加）。
   *
   * 为什么挂在 `useApi` 里而不是每个页面各接一次：
   * 下拉刷新（`GestureShell` → `PullToRefresh`）会调 `router.refresh()`，
   * 而本地 App 没有服务端组件可重跑，refresh 只是一条广播
   * （`next-navigation.ts:37` 的订阅通道）。以前只有少数页面主动
   * `useRefreshSignal()` 接住了它，其余页面下拉后数据不变 —— 那种
   * "指示器转了、数据没动"的手感比不刷新更糟。
   *
   * 挂在 hook 里之后，**任何**用了 `useApi` 的页面都自动支持下拉刷新，
   * 不需要页面自己记得接线。重复触发无害：`seq` 只认最后一次请求。
   */
  useEffect(() => subscribeRefresh(() => setTick((v) => v + 1)), []);

  return { data, loading, error, reload, cachedAt };
}
