'use client';

/**
 * 手环页的**共享视图**：桌面端与手机端渲染同一个组件。
 *
 * ## 为什么是一个组件而不是两套界面
 *
 * 项目原有的做法是「桌面页 + 手机页各写一份」，结果是两端会慢慢漂移
 * （颜色、文案、甚至数字口径）。这里反过来：布局只写一次，
 * 两端各自负责**拿数据**（服务端直查 / `/api/mobile/band-view`），
 * 拿到相同的 `BandViewData` 后渲染同一个组件。
 *
 * ## 这一页的设计约束（与运动模块其他页不同）
 *
 * · **不用 `.wk-card`**：整页是一块连续面，只用细线分区。这是它和
 *   「概览」「记录」在视觉上区分开的手法，也是用户明确要求的「大改」。
 * · **两个主数字**：步数与热量并排且同字号，其余数字全部退到第二三层级。
 * · **热量必须标"估算"**：手环直连不推送 calories（实测只推
 *   sleep_stage / heart_rate / steps / battery / stress / spo2），
 *   `daily_summary` 的 calories_burned 也全为 NULL。它是算出来的，不是读出来的。
 *   算法用你自己的资料（性别/年龄/身高/体重/体脂）出 BMR，
 *   再用当天步数出活动系数（`lib/metabolism` 的口径），
 *   而不是"步数 × 固定公里数"那种一把尺子量所有人。
 * · **睡眠画结构图**：横轴时间、纵轴阶段。只有总时长而没有分段时
 *   **不画图**（`sleep.isFlat`），并在原位用一行文字说明——宁可少画，不可画假的。
 *
 * ## 自动同步
 *
 * 「打开 App 自动同步一次 + 之后每小时」由 `useBandAutoSync` 负责。
 * 真正的调度器是 `lib/band/auto-sync.ts`（已有实现：串行化 / 失败退避 /
 * 页面隐藏暂停），这里只负责把它和一个开关接起来。
 */

import * as React from 'react';
import { ChevronDown, RefreshCw, Watch } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Button } from '@ash/ui';

import {
  DEFAULT_AUTHKEY,
  DEFAULT_BAND_MAC,
  DEFAULT_BRIDGE_TOKEN,
  cachedServerBase,
  detectServerBase,
} from '@/lib/band/band-defaults';
import { bandStore } from '@/lib/band/store';
import { loadBandConfig } from '@/lib/band/connection';
import { createCapacitorTransport } from '@/lib/band/band-transport-capacitor';
import { syncBandDirect } from '@/lib/band/band-direct';
import { AutoSyncScheduler, browserVisibility } from '@/lib/band/auto-sync';
import {
  longDuration,
  shortDuration,
  sleepVerdict,
  smoothSegments,
  type SleepStructure,
} from './band-derive';
import type { BandViewData } from './band-view-data';

/* ------------------------------------------------------------------ */
/* 同步参数：全部内置，不需要用户填任何东西                              */
/* ------------------------------------------------------------------ */

/** 设备桥 token 的 localStorage key（与 `band-direct-card.tsx` 同一个值） */
const BRIDGE_TOKEN_KEY = 'ash.band.direct.token';

/** 覆盖口：用户手动改过的值优先，否则用内置默认值 */
function readOverride(key: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const v = localStorage.getItem(key);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 解析一次同步需要的全部参数。
 *
 * ## 没有任何必填项
 *
 * 用户明确说过：「我这个项目目前就只连接我这个小米手环 7，不会连接别的设备。
 * 都给我直接弄好，我点一下就直接同步信息」。所以：
 *
 *  | 参数 | 来源 |
 *  | --- | --- |
 *  | 手环 MAC | `DEFAULT_BAND_MAC`（内置 `EE:F7:4B:77:F2:93`，真机验证可用） |
 *  | authKey | `DEFAULT_AUTHKEY`（内置） |
 *  | 入库令牌 | `DEFAULT_BRIDGE_TOKEN`（内置） |
 *  | 服务端地址 | `detectServerBase()` 自动探测（adb reverse / 局域网并发探） |
 *
 * 前两项偶尔会被 `localStorage` 覆盖（用户在手环卡片里手填过就以他填的为准）。
 * 只有**探测不到服务端**才是真失败 —— 那是"电脑端服务没起来"，
 * 不是"你没填对"。
 */
async function resolveSyncParams(): Promise<{
  mac: string;
  authKey: string;
  bridgeToken: string;
  serverBaseUrl: string;
}> {
  let base = cachedServerBase();
  if (!base) base = await detectServerBase();
  if (!base) {
    throw new Error('连不上电脑端的服务，检查数据线是否插着（adb reverse 需要 USB）');
  }

  const cfg = loadBandConfig();

  return {
    mac: readOverride('ash.band.direct.mac') ?? cfg?.address ?? DEFAULT_BAND_MAC,
    authKey: readOverride('ash.band.direct.authkey') ?? cfg?.authKey ?? DEFAULT_AUTHKEY,
    bridgeToken: readOverride(BRIDGE_TOKEN_KEY) ?? DEFAULT_BRIDGE_TOKEN,
    serverBaseUrl: base,
  };
}

/* ------------------------------------------------------------------ */
/* 自动同步：打开 App 一次 + 每小时                                     */
/* ------------------------------------------------------------------ */

/** 自动同步偏好（localStorage 持久化，默认开启） */
const AUTOSYNC_KEY = 'ash.band.autosync';

function readAutoSyncPref(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const raw = localStorage.getItem(AUTOSYNC_KEY);
    /* 默认开启：用户没设置过时，"每次打开都自动同步"是期望行为 */
    return raw == null ? true : raw === '1';
  } catch {
    return true;
  }
}

function writeAutoSyncPref(on: boolean): void {
  try {
    localStorage.setItem(AUTOSYNC_KEY, on ? '1' : '0');
  } catch {
    /* 隐私模式下 localStorage 可能抛错，静默忽略 —— 偏好存不下不该阻断同步 */
  }
}

/**
 * 跑一次同步。**自动同步与「一键同步」共用这一条路径。**
 *
 * ## 走的是 `xiaomi-protocol` 会话层，不是裸 `band-direct`
 *
 * 项目里有两套手环通信实现：
 *
 *  · `lib/band/xiaomi-protocol/` —— **完整的会话层**：扫描 / 按身份地址直连 /
 *    认证三步 / 今日摘要 / 历史记录逐条拉取 / 诊断包。真机验证过，界面
 *    （`xiaomi-protocol-card`）用的就是它。
 *  · `lib/band/band-direct.ts` —— 早期直接写私有协议的版本。
 *
 * 2026-11-04 真机实测：`band-direct` 走 `EE:F7:4B:77:F2:93`（手环 7 的
 * **随机静态地址**，首字节最高两位是 `11`，重启/重绑就会变）去认证，
 * 手环回 `认证失败，状态 0x2`。而会话层要的是**身份地址**
 * `74:FB:17:98:EA:42`（手环「设置 → 关于 → 蓝牙地址」里那个，不随重绑改变）。
 *
 * 已绑定的手环不广播，按地址直连是唯一能连上的方式 —— 所以地址必须用身份地址。
 *
 * ## 参数全部内置
 *
 * 用户要求「都给我直接弄好，我点一下就直接同步」。所以这里没有任何必填项：
 * 地址、authKey 都来自 `band-defaults.ts` / 会话层的偏好存储。
 *
 * ## 失败一律降级成一句人话
 *
 * 会话层用 store 表达状态（`state` / `error`），不抛异常。所以这里要
 * 主动读状态、把 `error` 转成异常抛给调用方，否则界面会一直显示"同步中"。
 */
/**
 * 跑一次同步。**自动同步与「一键同步」共用这一条路径。**
 *
 * ## 为什么是 `band-direct`，不是 `xiaomi-protocol`
 *
 * 我一度把这里换成 `xiaomi-protocol`，理由是"它看起来更完整"。那是错的 ——
 * 真机证据说话：2026-11-04 凌晨 03:00–03:42，手环成功推入了
 * steps 161 条 / heart_rate 332 条 / battery 2 条 / sleep_stage 821 条，
 * 全部是 `source=band_direct` + `device_id=band7-ee-f7-4b-77-f2-93`。
 *
 * 也就是说：**`band-direct` + `EE:F7:4B:77:F2:93` 这条路是真机验证过能用的。**
 * 换掉它反而连不上（`xiaomi-protocol` 那边反复 `Connection timeout`）。
 *
 * ## 参数全部内置
 *
 * 用户要求「都给我直接弄好，我点一下就直接同步」，所以没有任何必填项：
 * MAC / authKey / 入库令牌 都来自 `band-defaults.ts`（内置常量），
 * 服务端地址自动探测。`localStorage` 只在用户手动改过时才覆盖默认值。
 */
async function runBandSync(): Promise<Awaited<ReturnType<typeof syncBandDirect>>> {
  const p = await resolveSyncParams();

  const transport = await createCapacitorTransport({
    mac: p.mac,
    requestHigherMtu: true,
  });

  return syncBandDirect(transport, {
    authKey: p.authKey,
    serverBaseUrl: p.serverBaseUrl,
    bridgeToken: p.bridgeToken,
    /*
     * 抓取窗口：**往前 3 天**，不是默认的 24 小时。
     *
     * 为什么必须放宽：
     *  · 睡眠数据的时间戳是「昨天夜里」。用户早上同步时，昨晚 23:00 的数据
     *    正好落在 24 小时窗口边缘；晚上同步时它就已经**掉出窗口**了 ——
     *    表现就是"只拿到步数，睡眠没有了"（2026-11-04 真机实测踩到）。
     *  · 周末没开 App 的话，48 小时前的数据也一起丢了。
     *
     * 3 天足够覆盖"隔一天再同步"，又不会让手环一次吐太多（实测 7 天内都还行，
     * 100 天会被拒 0x05）。
     */
    since: new Date(Date.now() - 3 * 24 * 3600 * 1000),
    maxLookbackDays: 7,
    /*
     * 血氧/压力是**稀疏指标**：不像活动数据那样每分钟一条，
     * 24 小时窗口经常一条都碰不到。给 7 天。
     */
    sparseLookbackDays: 7,
    extraTypes: ['spo2', 'stress'],
    readBattery: true,
    /*
     * 不传 realtime*：只拉已有记录。
     * 实时采集要常连蓝牙，会与"每小时一次"互相抢链路。
     */
  });
}

/**
 * 把调度器挂到组件生命周期上。
 *
 * 关键点：**`AutoSyncScheduler.start()` 会立即跑第一轮**，
 * 正好对应「打开 App 时同步一次」；之后按 `intervalMs` 循环。
 * 传 1 小时就是「之后每小时一次」。
 *
 * 页面隐藏时暂停（`pauseWhenHidden`），避免手机后台空转耗电 ——
 * 这也是 `auto-sync.ts` 里已经写好的行为，不在这里重复实现。
 *
 * ⚠️ 自动同步**不采集实时步数/心率**：那两项靠手环主动推送、需要常连，
 * 会一直占着蓝牙，反而让每一轮同步更难抢到链路（见 band-direct-card 的同款注释）。
 * 自动同步只走"拉取已有记录"这条路。
 */
function useBandAutoSync(enabled: boolean, onStateChange?: (s: string) => void): void {
  const schedRef = React.useRef<AutoSyncScheduler | null>(null);

  React.useEffect(() => {
    if (!enabled) return;

    const sched = new AutoSyncScheduler(
      {
        runOnce: async () => {
          /* 全部参数内置/自动探测，这里没有"缺配置"的分支 */
          await runBandSync();
        },
        onStateChange: (st) => {
          if (st.lastOk === true) onStateChange?.('ok');
          else if (st.lastOk === false) onStateChange?.(st.lastError ?? 'fail');
        },
        ...browserVisibility(),
      },
      {
        /* 1 小时。用户明确要求"打开 App 时 + 每小时" */
        intervalMs: 60 * 60_000,
        maxBackoffMs: 30 * 60_000,
        pauseWhenHidden: true,
      },
    );

    schedRef.current = sched;
    sched.start();

    return () => {
      sched.stop();
      schedRef.current = null;
    };
  }, [enabled, onStateChange]);
}

/* ------------------------------------------------------------------ */
/* 小工具                                                             */
/* ------------------------------------------------------------------ */

/** 「8 分钟前」/「刚刚」/「2 小时前」 */
function agoLabel(minutes: number | null): string | null {
  if (minutes == null || !Number.isFinite(minutes)) return null;
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  return `${d} 天前`;
}

/** 千分位：913 → 913，2054 → 2,054 */
function thousands(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/* ------------------------------------------------------------------ */
/* 睡眠结构图                                                          */
/* ------------------------------------------------------------------ */

/**
 * 睡眠结构图（hypnogram）。
 *
 * 用**纯内联 SVG** 而不是图表库：
 *  · 这只是一条折线 + 一条渐变填充，引一个库是负担；
 *  · 库的默认样式会带一堆可覆盖的类名，反而更难贴合这套令牌。
 *
 * 坐标全部由 `segments` 的累计分钟数算出，不硬编码像素。
 * 阶段 0..3 映射到 4 条水平泳道（醒在最上、深睡在最下），
 * 这与 Sleep as Android / Apple Health 的通行画法一致。
 */
function SleepChart({
  segments,
  startLabel,
  endLabel,
  stages,
}: {
  segments: SleepStructure['segments'];
  startLabel: string | null;
  endLabel: string | null;
  /** 设备实际上报过的阶段。只画这些，否则会出现永远空着的泳道 */
  stages: ReadonlyArray<0 | 1 | 2 | 3>;
}): React.ReactElement {
  const W = 320;
  const H = 96;

  /*
   * 泳道数量随设备上报的阶段数变化，而不是写死 4 条。
   *
   * 手环直连实测只报 deep / light —— 写死 4 条会让「醒」「REM」两条
   * 永远空着，看起来像数据丢了；更糟的是会把 deep 画在中间某条，
   * 让"深睡"的位置与标签对不上。这里让泳道与标签一一对应。
   */
  const LANES = Math.max(2, stages.length);
  const laneOf = (code: 0 | 1 | 2 | 3) => Math.max(0, stages.indexOf(code));
  const laneY = (i: number) => (H / LANES) * i + H / LANES / 2;

  const total = segments.reduce((sum, s) => sum + s.minutes, 0) || 1;

  const pts: Array<[number, number]> = [];
  let acc = 0;
  for (const seg of segments) {
    const x0 = (acc / total) * W;
    acc += seg.minutes;
    const x1 = (acc / total) * W;
    const y = laneY(laneOf(seg.stage));
    pts.push([x0, y], [x1, y]);
  }

  const line = pts
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
  const area = `${line} L${W} ${H} L0 ${H} Z`;

  /* 标签自上而下：阶段码小的（醒）在上 */
  const LABELS: Record<0 | 1 | 2 | 3, string> = { 0: '醒', 1: 'REM', 2: '浅', 3: '深' };

  return (
    <>
      <div className="wkb-hypno">
        <div className="wkb-ylab" aria-hidden>
          {stages.map((code) => (
            <span key={code}>{LABELS[code]}</span>
          ))}
        </div>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label="夜间睡眠阶段结构图"
        >
          <defs>
            <linearGradient id="wkb-sleep-g" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--c-key)" />
              <stop offset="100%" stopColor="var(--c-burn)" stopOpacity="0.85" />
            </linearGradient>
            <linearGradient id="wkb-sleep-a" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--c-key)" stopOpacity="0.16" />
              <stop offset="100%" stopColor="var(--c-key)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* 泳道参考线：仅在 2 条以上时画，单条会看不清纵深 */}
          {Array.from({ length: LANES }, (_, i) => (
            <line
              key={i}
              x1={0}
              y1={laneY(i)}
              x2={W}
              y2={laneY(i)}
              stroke="currentColor"
              strokeOpacity={0.07}
              strokeWidth={1}
            />
          ))}
          <path d={area} fill="url(#wkb-sleep-a)" />
          <path
            d={line}
            fill="none"
            stroke="url(#wkb-sleep-g)"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      </div>
      {startLabel && endLabel ? (
        <div className="wkb-timeaxis" aria-hidden>
          <span>{startLabel}</span>
          <span>{endLabel}</span>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 主组件                                                             */
/* ------------------------------------------------------------------ */

export interface BandPageViewProps {
  data: BandViewData;
  /** 手机端专属：页头不用管（App 有原生标题栏），传 false 时省掉日期条的额外留白 */
  compact?: boolean;
}

export function BandPageView({ data, compact = false }: BandPageViewProps): React.ReactElement {
  const router = useRouter();

  /* ── 实时连接状态：客户端 store 覆盖服务端的 connected=false ── */
  const store = bandStore.use();
  const connected = store.state === 'ready';

  /* ── 自动同步开关 ── */
  const [autoSync, setAutoSync] = React.useState(true);
  const [syncNote, setSyncNote] = React.useState<string | null>(null);

  /* 首帧之后再读 localStorage：SSR 时没有它，直接读会导致 hydration 不一致 */
  React.useEffect(() => {
    setAutoSync(readAutoSyncPref());
  }, []);

  const handleSyncState = React.useCallback((s: string) => {
    setSyncNote(s === 'ok' ? '刚刚同步' : null);
  }, []);

  useBandAutoSync(autoSync, handleSyncState);

  const toggleAutoSync = React.useCallback(() => {
    setAutoSync((prev) => {
      const next = !prev;
      writeAutoSyncPref(next);
      return next;
    });
  }, []);

  /* ════════ 一键同步 ════════
   *
   * 与「自动同步」共用同一条同步路径（`runBandSync`），区别只在于
   * 一个由用户点、一个由定时器触发。**不能各写一套** —— 两套的实现细节
   * （要不要读实时心率、抓几天、抓不抓血氧）迟早会分叉。
   *
   * 状态机三态：idle → syncing → idle，失败时不弹窗，只在同步行改文案。
   * 手环同步失败的常见原因（没配对、被小米运动健康抢占、蓝牙关）
   * 都不是用户看完弹窗就能立刻解决的，弹窗只会打断他。
   */
  const [syncing, setSyncing] = React.useState(false);
  const [syncError, setSyncError] = React.useState<string | null>(null);
  /*
   * 上次同步的诊断数据（电量原始字节 / 睡眠原始分期）。
   *
   * 为什么要留在 state 里而不是只在同步时用一下就丢：手机上的
   * WebView console 看不到，用户要能自己在「高级」里看到这串诊断，
   * 才能把它报回来定案 —— 电量恒 15%、深睡占比 50% 这两件事
   * 都缺真实字节样本。
   */
  const [diag, setDiag] = React.useState<
    { batteryRaw?: string; sleepRawPreview?: string } | null
  >(null);

  const handleSyncNow = React.useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncError(null);

    try {
      const result = await runBandSync();
      setDiag({ batteryRaw: result.batteryRaw, sleepRawPreview: result.sleepRawPreview });

      /*
       * 同步成功后刷新：
       *  · 产品端 `router.refresh()` 重跑服务端组件（真的重新查库）；
       *  · 本地 App 同名的 `router.refresh()` 会走 `subscribeRefresh`。
       * 两端行为一致，所以这里不用判断平台。
       */
      setSyncNote('刚刚同步');
      router.refresh();
    } catch (err) {
      /* 失败只改一行文案，不弹窗打断 */
      setSyncError(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncing(false);
    }
  }, [syncing, router]);

  /* ── 空态判定：一个数字都没有才算"没有数据" ── */
  const hasAnyData =
    data.steps != null ||
    data.heartRate != null ||
    data.sleepMinutes != null ||
    data.battery != null;

  const sleepShort = shortDuration(data.sleepMinutes);
  const sleepLong = longDuration(data.sleepMinutes);
  const verdict = sleepVerdict(data.sleepMinutes);
  const ingestAgo = agoLabel(data.lastIngestAgeMin);
  const hrAgo = agoLabel(data.heartRateAgeMin);

  const stepsPct =
    data.steps != null && data.stepsGoal > 0
      ? Math.min(100, Math.round((data.steps / data.stepsGoal) * 100))
      : 0;

  /*
   * 热量进度：目标口径取「活动热量目标」。
   * 这里不编一个假的卡路里目标 —— 用步数进度同一个百分比，
   * 因为两者都由步数推算，口径一致才不会自相矛盾。
   */
  const kcalPct = stepsPct;

  return (
    <div className={compact ? 'wkb' : 'wkb'}>
      {/* ════════ 日期 + 连接状态 ════════ */}
      <div className="wkb-datebar">
        <span className="wkb-date">{data.todayLabel}</span>
        <span className="wkb-link" data-on={connected ? 'true' : 'false'}>
          <i aria-hidden />
          {connected ? '已连接' : '未连接'}
        </span>
      </div>

      {hasAnyData ? (
        <>
          {/* ════════ 双主数字：步数 + 热量 ════════ */}
          <section className="wkb-hero" aria-label="今日活动">
            <div className="wkb-duo">
              <div className="wkb-dq">
                <p className="wkb-huge">
                  {thousands(data.steps)}
                  <em>步</em>
                </p>
                <div
                  className="wkb-track"
                  role="progressbar"
                  aria-valuenow={stepsPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`今日步数完成 ${stepsPct}%`}
                >
                  <span style={{ width: `${stepsPct}%` }} />
                </div>
                <p className="wkb-sub">
                  目标 <b>{thousands(data.stepsGoal)}</b> · 完成 <b>{stepsPct}%</b>
                </p>
              </div>

              <div className="wkb-dq">
                <p className="wkb-huge" data-k="kcal">
                  {thousands(data.activeKcal)}
                  <em>千卡</em>
                </p>
                <div
                  className="wkb-track"
                  data-k="kcal"
                  role="progressbar"
                  aria-valuenow={kcalPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`活动热量约完成 ${kcalPct}%`}
                >
                  <span style={{ width: `${kcalPct}%` }} />
                </div>
                {/* 热量是估算的：手环不推送 calories，这里必须如实标注 */}
                <p className="wkb-sub">
                  {data.kcalWeightFallback ? '估算 · 未设体重' : '活动消耗 · 估算'}
                </p>
              </div>
            </div>

            {/*
              同步行：左边一行状态文字，右边「一键同步」按钮。
              按钮常驻而不是只在空态出现 —— 用户任何时候想拉一次数据
              都应该找得到入口，而不是必须先等到"没数据"。
            */}
            <div className="wkb-syncbar">
              <p className="wkb-sync">
                <RefreshCw
                  className={syncing ? 'h-2.5 w-2.5 wkb-spin' : 'h-2.5 w-2.5'}
                  strokeWidth={2.2}
                  aria-hidden
                />
                {syncError
                  ? syncError
                  : syncing
                    ? '正在同步…'
                    : (syncNote ?? (ingestAgo ? `${ingestAgo}同步` : '还没有同步记录'))}
                {!syncError && !syncing && data.deviceName ? ' · 手环' : ''}
              </p>
              <button
                type="button"
                className="wkb-syncbtn"
                onClick={() => void handleSyncNow()}
                disabled={syncing}
                aria-busy={syncing}
              >
                <RefreshCw
                  className={syncing ? 'h-3 w-3 wkb-spin' : 'h-3 w-3'}
                  strokeWidth={2.6}
                  aria-hidden
                />
                {syncing ? '同步中' : '一键同步'}
              </button>
            </div>
          </section>

          {/* ════════ 三格：心率 / 睡眠 / 电量 ════════ */}
          <div className="wkb-trio">
            <div data-k="hr">
              <span className="k">心率</span>
              <span className="v">
                {data.heartRate ?? '—'}
                {data.heartRate != null ? <em>次/分</em> : null}
              </span>
            </div>
            <div>
              <span className="k">睡眠</span>
              {/*
               * `shortDuration()` 已含单位（「7h20」/「46m」），
               * 这里**不能再补一个 h** —— 上一版写成 `{sleepShort}<em>h</em>`，
               * 渲染出来是「7h20 h」。
               */}
              <span className="v">{sleepShort ?? '—'}</span>
            </div>
            <div data-k="bat" data-low={data.battery != null && data.battery <= 20 ? 'true' : 'false'}>
              <span className="k">电量</span>
              <span className="v">
                {data.battery ?? '—'}
                {data.battery != null ? <em>%</em> : null}
              </span>
            </div>
          </div>

          {/* ════════ 睡眠结构 ════════ */}
          {sleepLong ? (
            <section className="wkb-sleep" aria-labelledby="wkb-sleep-h">
              <div className="wkb-sechead">
                <h2 id="wkb-sleep-h">昨夜睡眠</h2>
                <span className="r">
                  {sleepLong}
                  {verdict === 'low' ? ' · 偏低' : verdict === 'high' ? ' · 偏长' : ''}
                </span>
              </div>

              {/*
               * 只有攒出足够分段才画图。数据不够时如实说一句，
               * 而不是画一条假的平滑曲线 —— 那比不画更糟。
               */}
              {!data.sleep.isFlat && data.sleep.segments.length > 0 ? (
                <>
                  <SleepChart
                    /* 合并 <3 分钟的碎段：否则一夜 47 段会画成一条锯齿噪声 */
                    segments={smoothSegments(data.sleep.segments)}
                    startLabel={data.sleep.startLabel}
                    endLabel={data.sleep.endLabel}
                    /* 只画设备真的上报过的阶段，避免空泳道 */
                    stages={
                      data.sleepStagesReported.length > 0
                        ? ([...data.sleepStagesReported].sort((a, b) => a - b) as Array<
                            0 | 1 | 2 | 3
                          >)
                        : ([2, 3] as const)
                    }
                  />
                  <div className="wkb-stages">
                    {/*
                     * 只渲染**设备真的上报过**的阶段。
                     *
                     * 实测手环直连只有 deep / light（没有 rem / awake），
                     * 若写死四格，REM 与清醒会永远显示 0 —— 用户会误以为
                     * "我一分钟 REM 都没睡"，而事实是"这台设备不报 REM"。
                     * 这两种含义在医学上是两回事，不能混为一谈。
                     */}
                    {(
                      [
                        { code: 3 as const, label: '深睡', color: 'var(--c-key)' },
                        {
                          code: 2 as const,
                          label: '浅睡',
                          color: 'color-mix(in srgb, var(--c-key) 58%, transparent)',
                        },
                        {
                          code: 1 as const,
                          label: 'REM',
                          color: 'color-mix(in srgb, var(--c-key) 32%, transparent)',
                        },
                        {
                          code: 0 as const,
                          label: '清醒',
                          color: 'color-mix(in srgb, var(--c-ink) 16%, transparent)',
                        },
                      ] as const
                    )
                      .filter((s) => data.sleepStagesReported.includes(s.code))
                      .map((s) => (
                        <div key={s.code}>
                          <span className="sk">
                            <i style={{ background: s.color }} aria-hidden />
                            {s.label}
                          </span>
                          <span className="sv">{shortDuration(data.sleep.byStage[s.code]) ?? '—'}</span>
                        </div>
                      ))}
                  </div>
                </>
              ) : (
                <p className="wkb-sleepflat">
                  这一夜只有总时长，没有阶段明细，所以不画结构图。
                </p>
              )}
            </section>
          ) : null}

          {/* ════════ 其他体征 ════════ */}
          <div className="wkb-vitals">
            <div>
              <div className="k">静息心率</div>
              <div className="v">
                {data.restingHr ?? '—'}
                {data.restingHr != null ? <em>次/分</em> : null}
              </div>
            </div>
            <div>
              <div className="k">血氧</div>
              <div className="v">
                {data.spo2 ?? '—'}
                {data.spo2 != null ? <em>%</em> : null}
              </div>
            </div>
            <div>
              <div className="k">压力</div>
              <div className="v">
                {data.stress ?? '—'}
                {data.stress != null ? <em>分</em> : null}
              </div>
            </div>
            <div>
              <div className="k">昨日</div>
              <div className="v">
                {thousands(data.yesterdaySteps)}
                {data.yesterdaySteps != null ? <em>步</em> : null}
              </div>
            </div>
          </div>
        </>
      ) : (
        /* ════════ 空态：只给事实 + 一个动作，不解释 ════════ */
        <section className="wkb-empty">
          <p className="t">
            今天还没有
            <br />
            手环数据
          </p>
          <p className="d">
            {ingestAgo ? `上次同步 ${ingestAgo}` : '还没有同步过'}
          </p>
          <Button
            variant="primary"
            size="md"
            className="mt-4"
            onClick={() => void handleSyncNow()}
            disabled={syncing}
          >
            <RefreshCw
              className={syncing ? 'h-3.5 w-3.5 wkb-spin' : 'h-3.5 w-3.5'}
              strokeWidth={2.4}
              aria-hidden
            />
            {syncing ? '同步中…' : '立即同步'}
          </Button>
        </section>
      )}

      {/* ════════ 设备 ════════ */}
      <section className="wkb-dev" aria-label="设备">
        {/*
          只有「自动同步」一个开关。
          没有"连接"按钮 —— 一键同步会自己建连，不需要用户先连再同步：
          对一台固定的手环来说，"先连接"这一步没有任何决策价值。
        */}
        <div className="wkb-drow">
          <span className="wkb-dicon" data-tone="ok" aria-hidden>
            <RefreshCw className="h-4 w-4" strokeWidth={1.9} />
          </span>
          <div className="wkb-dinfo">
            <b>自动同步</b>
            <span>打开 App 时一次，之后每小时</span>
          </div>
          <button
            type="button"
            className="wkb-switch"
            role="switch"
            aria-checked={autoSync}
            aria-label="自动同步"
            onClick={toggleAutoSync}
          />
        </div>

        <details className="wkb-adv">
          <summary>
            <Watch className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden />
            高级
            <ChevronDown className="h-3 w-3" strokeWidth={2.2} aria-hidden />
          </summary>
          <div className="wkb-advbody">
            <div className="wkb-advrow">
              上次同步 <span className="v">{ingestAgo ?? '—'}</span>
            </div>
            <div className="wkb-advrow">
              心率来源 <span className="v">{data.heartRateSource ?? '—'}</span>
            </div>
            <div className="wkb-advrow">
              心率更新 <span className="v">{hrAgo ?? '—'}</span>
            </div>
            <div className="wkb-advrow">
              设备 <span className="v">{data.deviceName ?? '—'}</span>
            </div>
            {/*
              诊断：电量应答的原始字节。

              只在本次同步真的读到了才显示。用途是确定手环 7 的 0x0029
              真实应答形状 —— 界面上电量长期恒为 15%，而手环不可能在 15%
              撑一周，说明解析读错了位置。拿到这串字节才能定案。
            */}
            {diag?.batteryRaw ? (
              <div className="wkb-advrow" data-diag>
                电量应答 <span className="v">{diag.batteryRaw}</span>
              </div>
            ) : null}
            {/*
              诊断：睡眠原始分期字段（kind:deep/rem）。
              深睡占比长期 40~50%（医学正常 15~25%），要靠这串值判断
              是固件口径问题还是判定阈值问题。
            */}
            {diag?.sleepRawPreview ? (
              <div className="wkb-advrow" data-diag>
                睡眠样本 <span className="v">{diag.sleepRawPreview}</span>
              </div>
            ) : null}
          </div>
        </details>
      </section>
    </div>
  );
}
