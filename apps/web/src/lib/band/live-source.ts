/**
 * 「当前心率到底显示谁」——SSE 实时帧 vs 服务端 `health_sample` 最新一条的取舍逻辑。
 *
 * 为什么要把这件事抽成纯函数：同一个问题在**首页手环卡**与 `/band` 的「当前心率」卡上
 * 各出现一次，而两条通路的优先级、来源标签、陈旧判定必须完全一致，否则会出现
 * "首页说是手机中继、手环页说是设备桥"这种自相矛盾的界面。这里只做数据判定，
 * 不碰 DOM / localStorage / fetch，所以 `node --test` 能直接跑（见 `__tests__/live-source.test.ts`）。
 *
 * 三档数据源（越靠前越"活"）：
 *  1. `origin: 'live'`        设备桥 SSE 推送中（`bandStore` 的 `lastHr`）——真·实时；
 *  2. `origin: 'band_live'`   服务端 `health_sample` 里 source=band_live 的最新一条（设备桥入库）；
 *  3. `origin: 'band_direct'` 服务端 source=band_direct（App 内手环直连入库，当前唯一活跃采集端）；
 *  4. `origin: 'phone_relay'` 服务端 source=phone_relay（手机中继入库）。
 *
 * ⚠️ 只认上面两个 source，**不是**所有 heart_rate 样本都能当"实时流"：
 * `health_sample` 里还有历史导入的 source=mifitness（221 万行那批）之类的数据，
 * 它们是"过去某天的心率"，拿来填「当前心率」就是把旧数据伪装成实时的。
 * 所以 `normalizeLiveSource` 遇到不认识的 source 一律返回 null，由调用方回退到下一档。
 *
 * 陈旧判定：默认 5 分钟。页面每 60 秒轮询一次，连着丢 5 次才标 "陈旧"，
 * 既不会被一次网络抖动误报，也不会把半小时前的值说成"刚刚"。
 */

/**
 * 会被合并成"同一个人的当前心率"的入库来源。
 *
 * 三者都是**当前心率**，只是采集端不同：
 *  · `band_live`   设备桥推送；
 *  · `phone_relay` 手机壳收 0x180D 后转发入库；
 *  · `band_direct` App 内手环直连直接写库（当前唯一活跃的采集端）。
 */
export type LiveSource = 'band_live' | 'phone_relay' | 'band_direct';

/** 展示档位：live = SSE 实时帧，其余是服务端入库来源 */
export type LiveOrigin = 'live' | LiveSource;

/** 来源中文名（界面标签，不出现英文 source 原文） */
export const LIVE_SOURCE_LABELS: Record<LiveOrigin, string> = {
  live: '设备桥',
  band_live: '设备桥',
  phone_relay: '手机中继',
  band_direct: '手环直连',
};

/** 心率合理区间（次/分）：越界值视为脏数据，不当作"一个人的心率" */
export const HEART_RATE_MIN = 20;
export const HEART_RATE_MAX = 260;

/** 默认陈旧阈值：5 分钟没有新样本就标陈旧 */
export const DEFAULT_STALE_AFTER_MS = 5 * 60_000;

export interface LiveHeartRateInput {
  /** 设备桥 SSE 的实时值（`bandStore.lastHr` + 最近一个采样点时间戳） */
  sse?: { hr?: unknown; ts?: unknown; deviceId?: unknown } | null;
  /** 服务端最新一条（GET /api/health/live 的 data，或首页 props 兜底） */
  server?: { hr?: unknown; ts?: unknown; source?: unknown; deviceId?: unknown } | null;
}

export interface PickLiveHeartRateOptions {
  /** 判定相对时间/陈旧用的"现在"（测试注入用；缺省 Date.now()） */
  now?: number | string | Date;
  /** 陈旧阈值（毫秒），缺省 {@link DEFAULT_STALE_AFTER_MS} */
  staleAfterMs?: number;
  /**
   * 样本有效窗口（毫秒）：超过这个年龄的样本视为"没有"，去落下一档。
   * 缺省不限制（`/band` 想看见"昨天入库"这种旧值）；首页传 24 小时，与服务端
   * `getPrismaLatestHeartRate` 的窗口口径对齐——否则页面加载时按 24 小时判"没有"、
   * 轮询回来又把 29 小时前的值显示成「最近心率」，两边自相矛盾。
   */
  maxAgeMs?: number;
}

export interface LiveHeartRatePick {
  /** 心率值（次/分，已通过合理性校验） */
  hr: number;
  /** 样本时间（epoch 毫秒） */
  ts: number;
  /** 这一档来自哪里 */
  origin: LiveOrigin;
  /** 来源中文名，见 {@link LIVE_SOURCE_LABELS} */
  label: string;
  /** 相对时间："刚刚" / "3 分钟前" / "2 小时前" / "昨天" / "10月9日" */
  ageLabel: string;
  /** 距 now 超过 staleAfterMs（旧值必须能被看出来是旧的） */
  stale: boolean;
  /** 入库设备 ID（SSE 帧不带则 null），用来分辨"同一个人哪个设备" */
  deviceId: string | null;
}

/**
 * 时间统一转 epoch 毫秒。
 *
 * 为什么要吃得下 string/Date：服务端 props 给的是 ISO 字符串，轮询接口给的是
 * `Date.getTime()` 数字，SSE 帧给的是数字——三处口径不同，在这里收敛一次。
 * 非法/缺失一律返回 null（宁可少显示一档，也不拿 `NaN` 去算"几分钟前"）。
 */
function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** 是不是一个"人的心率"：有限数字且落在 {@link HEART_RATE_MIN}–{@link HEART_RATE_MAX} */
export function isValidHeartRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= HEART_RATE_MIN &&
    value <= HEART_RATE_MAX
  );
}

/**
 * 把入库 source 收敛成已知来源；不认识的（mifitness 历史导入、manual 等）返回 null。
 * 大小写/空白做兼容，但**不做前缀猜测**——猜错就是把假实时推给用户。
 *
 * ## 2026-11-04 修：`band_direct` 之前是漏的
 *
 * 原白名单只有 `band_live` / `phone_relay`。但 App 内「手环直连」写入的 source
 * 是 **`band_direct`** —— 于是用户当天用手环直连同步了心率，所有调这个函数的地方
 * 全部拿到 null，界面写「还没连上手环」，可库里刚有一分钟前的样本。
 *
 * 实测（2026-11-04）`health_sample` 里 heart_rate 各 source 的样本数与最新时间：
 *   mifitness 352607 (09-28) / **band_direct 632 (今天)** /
 *   gb_huami 571 (10-21) / band_live 374 (10-16)
 * 也就是说"当前能读到的最新心率"完全来自 `band_direct`，它却被白名单挡掉了。
 *
 * 服务端 `getPrismaLatestHeartRate`（prisma.ts）是同一问题的另一份实现，
 * 已同步补上；两处必须一致，否则会出现"首页有值、手环页没有"。
 */
export function normalizeLiveSource(source: unknown): LiveSource | null {
  if (typeof source !== 'string') return null;
  const s = source.trim().toLowerCase();
  if (s === 'band_live' || s === 'phone_relay' || s === 'band_direct') return s;
  return null;
}

/**
 * 入库来源的中文名（**不参与"是否实时"判断**）。
 *
 * 为什么单独一张表：gb_sqlite / mifitness 是**离线导入**的来源，不能当实时源
 * （否则界面会显示"实时心率"却是三天前的数）。但它们仍需要有正确的名字显示。
 */
export const INGEST_SOURCE_LABELS: Record<string, string> = {
  mifitness: '小米运动健康（导入）',
  gb_sqlite: 'Gadgetbridge（导入）',
  band_live: '设备桥（实时）',
  phone_relay: '手机中继（实时）',
  manual: '手动录入',
};

/** 任意入库来源的中文名；未知来源返回 null（界面据此不显示"来源"）。 */
export function ingestSourceLabel(source: unknown): string | null {
  if (typeof source !== 'string') return null;
  const s = source.trim().toLowerCase();
  return INGEST_SOURCE_LABELS[s] ?? null;
}

/** 来源的中文名；未知来源返回 null（界面据此不显示"来源"） */
export function liveSourceLabel(source: unknown): string | null {
  const normalized = normalizeLiveSource(source);
  return normalized ? LIVE_SOURCE_LABELS[normalized] : null;
}

/**
 * 相对时间文案（分钟级）。不依赖 DOM/Intl，测试可注入 now。
 *
 * 与 `@ash/core` 的 `relativeTimeLabel` 口径一致（刚刚 / N 分钟前 / N 小时前 / 昨天 / 日期），
 * 但这里不 import 它：本模块要被 `node --test` 直跑，保持零依赖更稳（两边算法已对齐）。
 */
export function formatRelativeTime(ts: unknown, now: unknown = Date.now()): string {
  const t = toEpochMs(ts);
  const n = toEpochMs(now);
  if (t == null || n == null) return '';

  const minutes = Math.floor((n - t) / 60_000);
  if (minutes < 1) return '刚刚'; // 含时钟轻微漂移导致的"未来"值
  if (minutes < 60) return `${minutes} 分钟前`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;

  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;

  const d = new Date(t);
  const sameYear = d.getFullYear() === new Date(n).getFullYear();
  return sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 在"SSE 实时帧"与"服务端最新一条"之间做取舍，产出界面要的单一心率。
 *
 * 规则（按优先级）：
 *  1. SSE 帧有效（心率合理 + 时间戳可解析）→ 用它，`origin: 'live'`；
 *  2. 否则服务端样本有效**且** source ∈ {band_live, phone_relay} → 用它；
 *  3. 都不行 → null（调用方回退到日汇总静息心率或"还没有数据"）。
 *
 * 脏值逐级忽略而不是整体失败：SSE 给了一个 `NaN`/`0`/`999` 时，
 * 应该退到服务端最新值，而不是把整张卡打成"--"。
 */
export function pickLiveHeartRate(
  input: LiveHeartRateInput | null | undefined,
  options: PickLiveHeartRateOptions = {},
): LiveHeartRatePick | null {
  const nowValue = toEpochMs(options.now) ?? Date.now();
  const staleAfterMs =
    typeof options.staleAfterMs === 'number' &&
    Number.isFinite(options.staleAfterMs) &&
    options.staleAfterMs >= 0
      ? options.staleAfterMs
      : DEFAULT_STALE_AFTER_MS;
  // 有效窗口：缺省不限制；非法值（NaN/负数）按不限制处理，避免误把一切样本都丢掉
  const maxAgeMs =
    typeof options.maxAgeMs === 'number' && Number.isFinite(options.maxAgeMs) && options.maxAgeMs >= 0
      ? options.maxAgeMs
      : Number.POSITIVE_INFINITY;
  const isFreshEnough = (ts: number): boolean => nowValue - ts <= maxAgeMs;

  const sse = input?.sse;
  const sseHr = sse?.hr;
  const sseTs = toEpochMs(sse?.ts);
  if (isValidHeartRate(sseHr) && sseTs != null && isFreshEnough(sseTs)) {
    return buildPick(
      sseHr,
      sseTs,
      'live',
      typeof sse?.deviceId === 'string' && sse.deviceId.trim() ? sse.deviceId.trim() : null,
      nowValue,
      staleAfterMs,
    );
  }

  const server = input?.server;
  const origin = normalizeLiveSource(server?.source);
  const serverHr = server?.hr;
  const serverTs = toEpochMs(server?.ts);
  if (origin != null && isValidHeartRate(serverHr) && serverTs != null && isFreshEnough(serverTs)) {
    return buildPick(
      serverHr,
      serverTs,
      origin,
      typeof server?.deviceId === 'string' && server.deviceId.trim() ? server.deviceId.trim() : null,
      nowValue,
      staleAfterMs,
    );
  }

  return null;
}

function buildPick(
  hr: number,
  ts: number,
  origin: LiveOrigin,
  deviceId: string | null,
  now: number,
  staleAfterMs: number,
): LiveHeartRatePick {
  return {
    hr,
    ts,
    origin,
    label: LIVE_SOURCE_LABELS[origin],
    ageLabel: formatRelativeTime(ts, now),
    stale: now - ts > staleAfterMs,
    deviceId,
  };
}
