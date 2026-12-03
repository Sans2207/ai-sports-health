'use client';

/**
 * 手环数据 → 运动模块各处的「实时快照」客户端 hook。
 *
 * ## 用户的要求（2026-11-03 原话）
 *
 * 「手环模块一个放到运动模块里面，从手环里获取的信息要实时更新到需要这些信息的地方」
 *
 * 这个 hook 是"信息往哪儿流"的唯一实现点：概览的心率条、记录详情的心率区间、
 * 记录运动的心率字段、手环页本身 —— **全部**从这里拿值。
 * 各页各自调一次接口，就会出现"概览说 72、手环页说 68"这种自相矛盾。
 *
 * ## 三层优先级（与 `/` 首页手环卡、`/band` 完全一致）
 *
 *  ① **SSE 实时帧**（`bandStore.lastHr`，用户在 `/band` 连过才开）；
 *  ② **服务端轮询**（`useServerHeartRate()`，60 秒一次，覆盖手机中继）；
 *  ③ **SSR props 兜底**（页面加载那一刻的值 + 今日步数）。
 *
 * 判定本身不在这里写 —— 复用 `lib/band/live-source.ts` 的 `pickLiveHeartRate()`，
 * 那是三处界面的共同真源。纯数据整理在 `band-snapshot-data.ts`（无 `'use client'`），
 * 因为服务端首帧要用同一个函数。
 */

import * as React from 'react';
import { pickLiveHeartRate, type LiveHeartRatePick } from '@/lib/band/live-source';
import { bandStore } from '@/lib/band/store';
import { useServerHeartRate } from './live-heart-rate';
import { bandSnapshot, type BandLiveInput, type BandLiveState } from './band-snapshot-data';

/** 与服务端 `getLatestBandHeartRate()` 的窗口口径对齐（24 小时） */
const SERVER_WINDOW_MS = 24 * 60 * 60 * 1000;

export type { BandLiveInput, BandLiveState };

/**
 * 在 SSR 快照上叠加实时/轮询两层。
 *
 * 返回值的形状与 `bandSnapshot()` 完全一致，所以调用方不需要区分
 * "这是首帧还是实时" —— 只要渲染它。
 */
export function useBandLive(input: BandLiveInput): BandLiveState {
  const base = React.useMemo(
    () => bandSnapshot(input),
    // 三个输入分别列出来：调用方每次渲染都会新建一个 input 对象字面量，
    // 依赖整个对象会让 useMemo 永远失效（每帧重算）。
    [input.latestHr, input.liveMove, input.today],
  );

  const state = bandStore.useSelect((s) => s.state);
  const lastHr = bandStore.useSelect((s) => s.lastHr);
  const history = bandStore.useSelect((s) => s.hrHistory);
  const polled = useServerHeartRate();

  return React.useMemo(() => {
    const now = Date.now();
    const lastSseTs = history.length > 0 ? history[history.length - 1]?.ts : undefined;

    const pick: LiveHeartRatePick | null = pickLiveHeartRate(
      {
        sse: state === 'ready' && lastHr != null ? { hr: lastHr, ts: lastSseTs ?? now } : null,
        server: polled
          ? {
              hr: polled.sample.hr,
              ts: polled.sample.ts,
              source: polled.sample.source,
              deviceId: polled.sample.deviceId,
            }
          : null,
      },
      { now, maxAgeMs: SERVER_WINDOW_MS },
    );

    /* 没有任何活数据 → 沿用 SSR 快照（首帧即此分支，与 props 逐字相同） */
    if (!pick) return base;

    return {
      ...base,
      hr: pick.hr,
      live: pick.origin === 'live',
      syncedLabel: pick.origin === 'live' ? '正在推送' : `${pick.ageLabel}同步`,
      sourceLabel: pick.label,
      stale: pick.stale,
      /* 走到这里说明拿到的是设备/中继的活样本，可以标"手环给的" */
      fromDevice: true,
    };
  }, [base, state, lastHr, history, polled]);
}
