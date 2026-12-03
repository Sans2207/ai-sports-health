'use client';

/**
 * 首页手环卡的「心率」半边。三档降级，越靠前越"活"：
 *
 * ⚠️ **先读这段再看下面**（2026-10-30 核实）：
 * 下面描述的三档 UI 属于本文件导出的 `<LiveHeartRate>`，而它**目前没有任何渲染点**。
 * 真正在跑的是本文件的 `useServerHeartRate()` hook —— `/`（`app/(app)/page.tsx` 第 32、79 行）
 * 与 `/band` 都用这个 hook 取数，然后**在页面里自己画**心率那一块。
 * 所以：改取数口径要改 hook（两页共用）；改外观要改页面里那段 JSX，不是改 `<LiveHeartRate>`。
 * 组件保留是因为「三档降级」的完整态仍是这段逻辑的参考实现，视觉升级时可直接复活。
 *
 * 以下为 `<LiveHeartRate>` 的设计说明：
 *
 *  1. `bandStore` SSE 推送中（state === 'ready'）→ **实时心率**：心跳点 + 大数字 + 迷你趋势线；
 *  2. 没连 SSE，但库里最近入库过（`health_sample` 的 band_live / phone_relay 流，来源可能是
 *     设备桥也可能是手机中继）→ **最近心率**（心脏图标 + `· 设备桥` / `· 手机中继` + 时效标注）；
 *  3. 都没有 → 回退到日汇总的**静息心率**（`restingHr`）。
 *
 * 为什么要有第 2 档：SSE 只有用户在 `/band` 点过连接才开；没开时首页不该是一片空白，
 * 而又不能拿日汇总（可能滞后好几天）冒充实时。服务端兜底限定在 24 小时窗口内，
 * 且带 `ageLabel`（"2 小时前"）——旧值一眼能看出是旧的。
 *
 * 为什么挂载后要轮询：`latest` 是服务端 props，只在页面加载那一刻准；手机中继（source=phone_relay）
 * 是**不经过浏览器**直接入库的，页面不轮询就永远看不到它（交接 §7.1 的核心诉求）。
 * 所以挂载后每 60 秒拉一次 `GET /api/health/live`，用同一套 `pickLiveHeartRate` 规则把
 * "SSE vs 服务端最新一条"收敛成一个数字；轮询失败静默降级，继续显示上一轮/props 的值。
 *
 * 首帧确定性：轮询结果初始为 null、SSE 首帧 lastHr 必为 null（页面订阅时才连 EventSource），
 * 所以首帧一定走 `latest` props，与 SSR 输出逐字相同，不会 hydration mismatch。
 */
import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { bandStore } from '@/lib/band/store';
import { liveSourceLabel, pickLiveHeartRate } from '@/lib/band/live-source';
import { HrSparkline } from './hr-sparkline';

/** 60 秒一轮：够准，又不会把用户自己的 dev server / 数据库打满 */
const POLL_LIVE_MS = 60_000;
const LIVE_PATH = '/api/health/live';
/**
 * 首页兜底值的时间窗口：与服务端 `getLatestBandHeartRate`（默认 24 小时）同一口径。
 * 轮询到的样本超过这个年龄就当"没有"，继续回退静息心率——否则 SSR 按 24 小时
 * 判"没有"、轮询回来又把前天的心率显示成「最近心率」，同一张卡自相矛盾。
 */
const SERVER_WINDOW_MS = 24 * 60 * 60_000;

/**
 * `GET /api/health/live` 返回的最新一条（字段为 null 表示"库里没有"或"演示模式"）。
 * 与 `lib/band/phone-relay.ts` 里的同名接口保持同一口径，但这里独立取数：
 * 首页/手环页的心率卡不应该依赖"手机中继卡片是否挂载"。
 */
export interface ServerHeartRateSample {
  hr: number | null;
  ts: number | null;
  /** band_live | phone_relay | 其它历史导入源 */
  source: string | null;
  deviceId: string | null;
}

/** 拉一次服务端最新心率；任何失败都返回 null（调用方静默降级，不弹错） */
export async function fetchServerHeartRateSample(): Promise<ServerHeartRateSample | null> {
  if (typeof window === 'undefined') return null;
  try {
    const res = await fetch(`${LIVE_PATH}?metric=heart_rate`, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: Partial<ServerHeartRateSample> | null };
    if (!body.data) return null;
    const data = body.data;
    return {
      hr: typeof data.hr === 'number' ? data.hr : null,
      ts: typeof data.ts === 'number' ? data.ts : null,
      source: typeof data.source === 'string' ? data.source : null,
      deviceId: typeof data.deviceId === 'string' ? data.deviceId : null,
    };
  } catch {
    // 网络断/超时/JSON 坏：都是"这一轮没拿到"，不是"界面要报错"
    return null;
  }
}

export interface PolledServerHeartRate {
  sample: ServerHeartRateSample;
  /** 这一轮拉取的时刻（算"几分钟前"用，避免渲染时反复读 Date.now） */
  polledAt: number;
}

/**
 * 每 60 秒轮询服务端最新心率（只在该组件挂载期间轮，卸载即停）。
 *
 * 首帧返回 null = "还没有轮询结果"，让调用方继续用服务端 props；
 * 某轮失败时**保留上一轮结果**（静默降级），不会把已有数字擦掉。
 */
export function useServerHeartRate(): PolledServerHeartRate | null {
  const [polled, setPolled] = useState<PolledServerHeartRate | null>(null);

  useEffect(() => {
    let cancelled = false;

    const tick = async (): Promise<void> => {
      const sample = await fetchServerHeartRateSample();
      if (cancelled || sample == null) return;
      setPolled({ sample, polledAt: Date.now() });
    };

    void tick();
    const timer = setInterval(() => void tick(), POLL_LIVE_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return polled;
}

export function LiveHeartRate({
  restingHr,
  latest,
}: {
  restingHr: number | null;
  /**
   * 服务端 SSR 的兜底值（24 小时内最新一条）。
   * `source`/`deviceId` 可选：首页当前只传 hr/ageLabel，轮询回来后会自动补上来源标签。
   */
  latest?: {
    hr: number;
    ageLabel: string;
    source?: string | null;
    deviceId?: string | null;
  } | null;
}) {
  const state = bandStore.useSelect((s) => s.state);
  const hr = bandStore.useSelect((s) => s.lastHr);
  const history = bandStore.useSelect((s) => s.hrHistory);
  const polled = useServerHeartRate();

  const now = Date.now();
  const lastSseTs = history.length > 0 ? history[history.length - 1]?.ts : undefined;

  const pick = pickLiveHeartRate(
    {
      // SSE 的 lastHr 可能来自 /status 快照（没有独立时间戳）：此时按"就是现在"计，
      // 陈旧与否交给 state === 'ready' 判断——断开后 state 会变，不会继续冒充实时。
      sse: state === 'ready' && hr != null ? { hr, ts: lastSseTs ?? now } : null,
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

  const pushed = pick?.origin === 'live';
  const synced = pick != null && !pushed ? pick : null;
  // 轮询还没回来（或一直失败）时继续用 SSR props —— 首帧即此分支，与 props 逐字相同
  const fallback = pick == null && latest != null ? latest : null;
  const fallbackLabel = fallback ? liveSourceLabel(fallback.source) : null;

  const value = pick?.hr ?? fallback?.hr ?? restingHr;

  return (
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-100 font-medium text-ink-3">
        {pushed ? (
          <span className="hr-beat inline-block h-2 w-2 rounded-pill bg-danger" aria-hidden />
        ) : (
          <Heart className="h-3.5 w-3.5 text-danger" strokeWidth={1.5} aria-hidden />
        )}
        {pushed ? '实时心率' : synced || fallback ? '最近心率' : '静息心率'}
        {pushed ? (
          <span className="text-75">· {pick.label}</span>
        ) : synced ? (
          <span className="text-75">· {synced.label}</span>
        ) : fallbackLabel ? (
          <span className="text-75">· {fallbackLabel}</span>
        ) : null}
      </p>

      <p className="tnum mt-1 flex items-baseline gap-1">
        <span className="text-num font-semibold leading-none tracking-tight text-ink">
          {value ?? '--'}
        </span>
        <span className="text-200 font-medium text-ink-2">次/分</span>
      </p>

      {pushed && history.length >= 2 ? (
        <HrSparkline points={history} className="mt-1.5" width={132} height={30} />
      ) : synced ? (
        <p className={`mt-1.5 text-75 ${synced.stale ? 'text-kcal' : 'text-ink-3'}`}>
          {synced.ageLabel}同步{synced.stale ? ' · 已过期' : ''}
        </p>
      ) : fallback ? (
        <p className="mt-1.5 text-75 text-ink-3">{fallback.ageLabel}同步</p>
      ) : null}
    </div>
  );
}
