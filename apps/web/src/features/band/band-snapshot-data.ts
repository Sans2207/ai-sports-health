/**
 * 手环快照的**纯函数部分**（本文件不得加 `'use client'`）。
 *
 * ## 为什么必须拆
 *
 * 第一版把 `bandSnapshot()` 和 `useBandLive()` 写在同一个 `'use client'` 文件里，
 * 于是服务端组件只能调 hook 不能调纯函数 —— 服务端调用 `bandSnapshot()` 会抛：
 *
 *     Attempted to call bandSnapshot() from the server but bandSnapshot is on the client.
 *
 * 这和 2026-11-03 修掉的 `sportIcon()` 是**同一个坑**（见 `features/workouts/sport-icon.ts`
 * 的文件头）。教训一旦写成规则就要一次说清：
 *
 *   > **服务端也要用的纯函数，不许和 `'use client'` 组件住在同一个文件里。**
 *
 * 所以这里只放纯数据整理；`useBandLive()` 那个 hook 在 `band-snapshot.ts`。
 */

import { LIVE_SOURCE_LABELS } from '@/lib/band/live-source';

export interface BandLiveState {
  /** 当前心率；没有则 null */
  hr: number | null;
  /** 是不是真的在推送（决定圆点闪不闪、标签写"实时"还是"最近"） */
  live: boolean;
  /** "刚刚" / "3 分钟前" */
  syncedLabel: string;
  /** 来源中文名（设备桥 / 手机中继），没有样本时为 null */
  sourceLabel: string | null;
  /** 样本已过期（旧值必须能被看出来是旧的） */
  stale: boolean;
  /** 今日步数（手环/手机中继入库，没有则 null） */
  steps: number | null;
  /** 今日运动分钟 */
  exerciseMin: number | null;
  /** 今日静息心率 */
  restingHr: number | null;
  /** 昨夜睡眠（分钟） */
  sleepMinutes: number | null;
  /** 手环电量（0–100）；它不是采样数据，只有最近一次连接的读数 */
  battery: number | null;
  /**
   * 这个心率**是手环/手机中继给的**（而不是退回日汇总的静息心率）。
   *
   * 为什么要单独一个字段：`hr` 在没连过手环时会退到静息心率，
   * 那是"一个人今天的基础心率"，不是"设备刚报的数"。两者都显示成
   * 「手环 · 最近」会让用户以为手环在同步 —— 而实际上他根本没连上手环。
   */
  fromDevice: boolean;
}

export interface BandLiveInput {
  /** 服务端 SSR 的最近心率（`getLatestBandHeartRate()`） */
  latestHr: { hr: number; ts: string; source: string; deviceId: string } | null;
  /** 服务端 SSR 的今日步数（`getLiveMoveToday()`） */
  liveMove: { steps: number | null; exerciseMin: number | null } | null;
  /** 今日静息心率 / 睡眠 / 电量（`getBandToday()`，来自 `daily_summary` + 最新样本） */
  today?: { restingHr: number | null; sleepMinutes: number | null; battery: number | null } | null;
}

/** "多久以前"的中文说法（与 `lib/band/live-source.ts` 的 `ageLabel` 口径一致） */
export function relativeSyncLabel(ageMs: number): string {
  if (!Number.isFinite(ageMs)) return '昨天之前';
  const minutes = Math.max(0, Math.round(ageMs / 60_000));
  if (minutes >= 24 * 60) return '昨天之前';
  if (minutes < 1) return '刚刚同步';
  if (minutes < 60) return `${minutes} 分钟前`;
  return `${Math.round(minutes / 60)} 小时前`;
}

/** 陈旧阈值：5 分钟没有新样本就标陈旧（与 `live-source.ts` 的默认值一致） */
export const STALE_AFTER_MS = 5 * 60_000;

/**
 * 把服务端的三份原始数据合成界面要的一份快照。
 *
 * 这是纯函数，**服务端首帧直接用它**；客户端再由 `useBandLive()` 叠加
 * SSE / 轮询两层实时数据。首帧的 `live` 恒为 `false`，
 * 所以服务端渲染与客户端首次渲染完全一致，不产生 hydration 差异。
 */
export function bandSnapshot({ latestHr, liveMove, today }: BandLiveInput): BandLiveState {
  const steps = liveMove?.steps ?? null;
  const exerciseMin = liveMove?.exerciseMin ?? null;
  const restingHr = today?.restingHr ?? null;
  const sleepMinutes = today?.sleepMinutes ?? null;
  const battery = today?.battery ?? null;

  if (!latestHr) {
    return {
      hr: restingHr,
      live: false,
      syncedLabel: restingHr != null ? '静息心率' : '未连接',
      sourceLabel: null,
      stale: false,
      steps,
      exerciseMin,
      restingHr,
      sleepMinutes,
      battery,
      /* 没有设备样本 → 这个值是静息心率兜底，不能标成"手环给的" */
      fromDevice: false,
    };
  }

  const ts = Date.parse(latestHr.ts);
  const ageMs = Number.isFinite(ts) ? Date.now() - ts : Number.POSITIVE_INFINITY;

  return {
    hr: latestHr.hr,
    /* SSR 首帧一律"非实时"：真实时判定要等客户端 SSE 连上 */
    live: false,
    syncedLabel: relativeSyncLabel(ageMs),
    sourceLabel:
      latestHr.source === 'phone_relay'
        ? LIVE_SOURCE_LABELS.phone_relay
        : LIVE_SOURCE_LABELS.band_live,
    stale: ageMs > STALE_AFTER_MS,
    steps,
    exerciseMin,
    restingHr,
    sleepMinutes,
    battery,
    fromDevice: true,
  };
}
