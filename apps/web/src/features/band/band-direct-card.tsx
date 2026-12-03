'use client';

/**
 * 「手环直连」卡 —— 手环 → 手机 App → 你自己的服务端，中间不要电脑
 *
 * 链路在 `lib/band/band-direct.ts`：
 * ```
 *   手环 7（BLE FEE0）
 *     → band-transport-capacitor（原生 BLE）
 *     → huami-auth      认证：写 00000016 / 读 00000017，chunked 帧，端点 0x0082
 *     → huami-activity  抓取：写 00000004 / 读 00000004+00000005，**明文裸包**
 *     → huami-convert   原始样本 → health_sample 形状
 *     → POST /api/health/stream（source='band_direct'）
 * ```
 *
 * ⚠ 认证和抓取走**两条不同的通道**（2026-10-21 真机坐实）。
 * 早期版本把两者都当 chunked、认证特征写成 `00000009`，真机上完全跑不通 ——
 * 手环 7 根本没有 `00000009` 这个特征。
 *
 * ## 和「手机中继」卡的区别（两条链路不能混）
 * | | 手机中继 | 本卡（直连） |
 * |---|---|---|
 * | 数据源 | 手环的标准心率广播 0x180D | 手环的私有活动数据 FEE0 |
 * | 频率 | 5 秒一次实时心率 | 手环缓存的**每分钟**活动/心率/睡眠 |
 * | 前提 | 手环要开「心率广播」 | 要有 authkey，且小米运动健康必须退出 |
 *
 * 直连能拿到**历史**（睡眠、步数、过去的心率），中继只能拿到"当下"。
 *
 * ## 「不可用」是一等状态
 * 桌面浏览器没有原生 BLE 桥，必须显示「需在 App 内」而不是一个按了没反应的按钮。
 * 同理，authkey 没填时按钮禁用并说明原因。
 *
 * ## 耗时预期
 * 认证要算两次 ECDH B-163（163 位标量乘），在手机上约 1~2 秒。
 * 这个阶段必须给「正在算密钥…」的文案，否则用户会以为卡死了。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input, NumberStat } from '@ash/ui';

import { AutoSyncScheduler, browserVisibility, type AutoSyncState } from '@/lib/band/auto-sync';
import { syncBandDirect, type SyncProgress, type SyncResult } from '@/lib/band/band-direct';
import {
  collectLiveHeartRate,
  type LiveHrResult,
} from '@/lib/band/live-heart-rate';
import {
  createCapacitorTransport,
  isDirectBandAvailable,
} from '@/lib/band/band-transport-capacitor';
import {
  DEFAULT_AUTHKEY,
  DEFAULT_BAND_MAC,
  DEFAULT_BRIDGE_TOKEN,
  cachedServerBase,
  detectServerBase,
} from '@/lib/band/band-defaults';
import {
  markDirectFailed,
  markDirectOk,
  markDirectRunning,
  lastSynced,
} from '@/lib/band/direct-status';

/* ---------- 本机偏好（与 phone-relay 的做法一致：只存本机，不上服务端） ---------- */

const AUTHKEY_STORAGE = 'ash.band.direct.authkey';
const MAC_STORAGE = 'ash.band.direct.mac';
const SERVER_STORAGE = 'ash.band.direct.server';
const TOKEN_STORAGE = 'ash.band.direct.token';

/**
 * 推断「服务端地址」的初值。
 *
 * ## 为什么需要这个函数（真机才暴露的坑）
 * 原来是直接 `window.location.origin`。在浏览器里那是对的（同源），
 * 但在 **Capacitor 本地打包的 APK 里，origin 恒为 `https://localhost`** ——
 * 那是 WebView 加载本地资源用的内部地址，**永远访问不到电脑上的服务**。
 *
 * 后果比"留空"更糟：输入框被预填了一个看起来像地址的值，
 * 用户以为已经填好，点同步后只看到一条含糊的失败日志。
 *
 * 所以：只有真正的 http(s) 同源才拿来预填；Capacitor 内部地址返回空，
 * 让用户明确看到"这里需要自己填"。
 */
function inferServerBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  const origin = window.location.origin;

  // Capacitor 的内部 scheme：androidScheme 默认 https，主机名固定 localhost
  if (/^https?:\/\/localhost(:\d+)?$/i.test(origin)) return '';
  // file:// 这类也没有服务端语义
  if (!/^https?:\/\//i.test(origin)) return '';

  return origin;
}

interface LogLine {
  at: number;
  phase: string;
  msg: string;
  level: 'info' | 'warn' | 'error';
}

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 状态圆点（与页面上其他卡一致：颜色表达状态，不用文字） */
function Dot({ tone, pulse = false }: { tone: 'idle' | 'ok' | 'active' | 'warn'; pulse?: boolean }) {
  const cls =
    tone === 'ok'
      ? 'bg-intake'
      : tone === 'active'
        ? 'bg-danger'
        : tone === 'warn'
          ? 'bg-kcal'
          : 'bg-line';
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-pill ${cls} ${pulse ? 'hr-beat' : ''}`}
    />
  );
}

export function BandDirectCard() {
  const [available, setAvailable] = useState<{ ok: boolean; reason?: string }>({
    ok: false,
    reason: '检测中…',
  });
  const [authKey, setAuthKey] = useState('');
  const [mac, setMac] = useState('');
  const [serverBaseUrl, setServerBaseUrl] = useState('');
  const [bridgeToken, setBridgeToken] = useState('');

  const [running, setRunning] = useState(false);
  const [measuringHr, setMeasuringHr] = useState(false);
  const [hrResult, setHrResult] = useState<LiveHrResult | null>(null);
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [result, setResult] = useState<SyncResult | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [showKey, setShowKey] = useState(false);

  /* ---- 简化界面用的开关与状态 ---- */

  /** 「高级设置」折叠（authkey / MAC / 服务端 / 令牌 都在里面） */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** 「调试」折叠（测心率 / 实时采集 / 日志） */
  const [debugOpen, setDebugOpen] = useState(false);
  /** 是否正在自动探测服务端 */
  const [detecting, setDetecting] = useState(false);
  /** 探测到的服务端地址（null = 没探测到，界面提示需要手填） */
  const [detectResult, setDetectResult] = useState<string | null>(null);
  /** 最近一次成功同步的时刻（用于"上次同步：16:28"） */
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);

  /** 分钟级自动同步状态 */
  const [autoState, setAutoState] = useState<AutoSyncState | null>(null);
  /** 调度器实例（ref 保存，不参与渲染） */
  const schedulerRef = useRef<AutoSyncScheduler | null>(null);

  /** 自动同步是否已开启（以调度器状态为准） */
  const autoOn = autoState?.running ?? false;

  // 卸载时务必停掉调度器，否则定时器会在后台一直跑
  useEffect(() => {
    return () => {
      schedulerRef.current?.stop();
      schedulerRef.current = null;
    };
  }, []);

  // 能力探测与偏好读取都依赖 window，放 effect 里避免首帧不一致
  useEffect(() => {
    setAvailable(isDirectBandAvailable());
    /* 重启 App 后按钮不该还写「一键同步手环」——先把上次成功的时间取回来 */
    setLastSuccessAt(lastSynced().at);
    /*
     * 先读本机保存的偏好；**没存过就用内置默认值**。
     *
     * 这是"点一下就能用"的前提：以前这四项都留空，按钮常灰，
     * 用户得先去别处抄 authkey / MAC / 服务端地址 / 令牌。
     * 现在开箱即用，想改再去「高级设置」里改（那里写的会覆盖默认值）。
     */
    try {
      setAuthKey(localStorage.getItem(AUTHKEY_STORAGE) || DEFAULT_AUTHKEY);
      setMac(localStorage.getItem(MAC_STORAGE) || DEFAULT_BAND_MAC);
      setBridgeToken(localStorage.getItem(TOKEN_STORAGE) || DEFAULT_BRIDGE_TOKEN);

      /*
       * 服务端地址分三步定：
       *  1. 用户明确存过 → 尊重它（他可能就是要在别的机器上跑）
       *  2. 上次自动探测成功过 → 先用缓存值填上，首屏就有值
       *  3. 都没有 → 留空，等下面的自动探测填
       * 浏览器里同源的情况由 `inferServerBaseUrl()` 兜底。
       */
      const saved =
        localStorage.getItem(SERVER_STORAGE) || cachedServerBase() || inferServerBaseUrl();
      setServerBaseUrl(saved);
    } catch {
      // localStorage 不可用（隐私模式）时也要能用：直接用默认值
      setAuthKey(DEFAULT_AUTHKEY);
      setMac(DEFAULT_BAND_MAC);
      setBridgeToken(DEFAULT_BRIDGE_TOKEN);
    }

    /*
     * 自动探测服务端（并发打候选地址，谁先回用谁）。
     *
     * 为什么要探测：APK 里 `location.origin` 恒为 `https://localhost`，
     * 推断不出电脑地址；让用户手填 IP 是最大的使用门槛。
     *
     * 用 `cancelled` 标记防止组件卸载后 setState（React 会警告）。
     */
    let cancelled = false;
    void (async () => {
      setDetecting(true);
      const found = await detectServerBase(cachedServerBase());
      if (cancelled) return;
      setDetecting(false);
      if (found) {
        setServerBaseUrl((prev) => {
          /* 用户已经填了（含刚 localStorage 读到的）就不覆盖 */
          if (prev.trim() !== '') return prev;
          try {
            localStorage.setItem(SERVER_STORAGE, found);
          } catch {
            /* 存不了不影响本次 */
          }
          return found;
        });
        setDetectResult(found);
      } else {
        setDetectResult(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * 写一行日志。
   *
   * ## 为什么要合并「已收 N 条」这类高频进度
   *
   * 抓活动数据时每 30 条就报一次进度，一次同步几十行 —— 而日志区只留最近
   * 60 条，结果**把真正有用的诊断行（心率帧、血氧响应、错误）全挤掉了**。
   *
   * 现在：如果新行和最后一行属于同一种"计数器型"进度，就地替换而不是追加。
   * 这样进度条还在动，但不占空间。日志上限也从 60 提到 400。
   */
  const pushLog = useCallback((phase: string, msg: string, level: LogLine['level'] = 'info') => {
    setLog((prev) => {
      /** 计数器型进度：只保留最后一条最新值 */
      const isCounter = (s: string) => /^已收 \d+ 条/.test(s) || /^实时心率：\d+ bpm$/.test(s);

      if (isCounter(msg) && prev.length > 0) {
        const last = prev[prev.length - 1]!;
        if (isCounter(last.msg)) {
          return [...prev.slice(0, -1), { at: Date.now(), phase, msg, level }];
        }
      }
      return [...prev.slice(-399), { at: Date.now(), phase, msg, level }];
    });
  }, []);

  /** authkey 合法性：32 位十六进制（可带 0x 前缀） */
  const keyLooksValid = useMemo(() => /^(0x)?[0-9a-fA-F]{32}$/.test(authKey.trim()), [authKey]);

  const canRun = available.ok && keyLooksValid && serverBaseUrl.trim() !== '' && !running;

  /**
   * 执行一次完整同步（手动/自动共用）。
   *
   * 抽出来的原因：分钟级自动同步要复用**完全一样的**流程，
   * 不能两处各写一遍 —— 否则手动能用、自动就爆（或反之）。
   *
   * @param opts.silent 自动同步时传 true：不刷"开始直连同步"这类噪音日志
   * @throws 同步失败时抛出，调用方决定是弹错误还是进退避
   */
  const runSync = useCallback(
    async (opts: { silent?: boolean; realtime?: boolean } = {}) => {
      const key = authKey.trim();
      const base = serverBaseUrl.trim();

      if (!available.ok || !/^(0x)?[0-9a-fA-F]{32}$/.test(key) || base === '') {
        throw new Error('配置不完整（缺 authkey 或服务端地址）');
      }

      setRunning(true);
      markDirectRunning();
      setResult(null);
      setProgress({ phase: 'connecting', message: opts.silent ? '自动同步…' : '开始…' });
      if (!opts.silent) pushLog('start', '开始直连同步');

      try {
        localStorage.setItem(AUTHKEY_STORAGE, key);
        localStorage.setItem(MAC_STORAGE, mac.trim());
        localStorage.setItem(SERVER_STORAGE, base);
        localStorage.setItem(TOKEN_STORAGE, bridgeToken.trim());
      } catch {
        // 存不了不影响本次运行
      }

      try {
        const transport = await createCapacitorTransport({
          /*
           * 优先用 MAC 直连。
           *
           * 手环 7 的**广播名是空的**（实测），按名字扫会扫不到设备 ——
           * 表现为"点了同步，扫描窗口过去什么都没发生"。
           * MAC 从系统蓝牙设置或 `adb shell dumpsys bluetooth_manager` 里取。
           *
           * 留 `namePrefix` 作为回退：iOS 没有 MAC 概念，只能靠扫描。
           */
          mac: mac.trim() || undefined,
          namePrefix: mac.trim() ? undefined : 'Xiaomi Smart Band 7',
          requestHigherMtu: true,
        });

        const r = await syncBandDirect(transport, {
          authKey: key,
          serverBaseUrl: base,
          bridgeToken: bridgeToken.trim(),
          /*
           * 一次把三类都拉全：活动（心率/步数/睡眠）+ 血氧 + 压力。
           *
           * 它们走同一条明文通道，只是起始请求里的类型字节不同
           * （0x01 / 0x25 / 0x13），所以多抓两类只多几秒，
           * 不需要重连、不需要二次认证。
           */
          extraTypes: ['spo2', 'stress'],
          // 顺手读电量（端点 0x0029，成本极低）
          readBattery: true,
          /*
           * 实时步数 / 心率采集窗口。
           *
           * 这两项靠手环**主动推送**，需要保持连接。常开会一直占着蓝牙、
           * 明显耗电，也会让分钟级自动同步更难抢到链路 —— 所以只在
           * 用户手动点同步时开一段，自动同步不采集。
           *
           * 🔴 为什么是 25 秒而不是 12 秒（2026-10-29 真机实测）：
           *
           * 手环的光学心率传感器**要热身**。实测时间线：
           * ```
           *   +0s   订阅 2a37、发 START
           *   +11s  收到第一个心率值（72 bpm）
           *   +12s  窗口结束  ← 12 秒窗口只剩 1 秒余量，经常一个值都拿不到
           * ```
           * 12 秒窗口的表现是"有时 1 个样本、有时 0 个样本"，看起来像功能坏了。
           * 拉到 25 秒后能稳定拿到十来个样本，均值才有意义。
           *
           * 这也是 Gadgetbridge 那句注释的意思：
           * `supportsManualHeartRateMeasurement` → false，
           * "this is still somewhat broken and sometimes never finishes" ——
           * 不是协议错，是**首值延迟不稳定**。
           */
          realtimeWindowMs: opts.realtime ? 25_000 : 0,
          onProgress: (p) => {
            setProgress(p);
            if (p.phase === 'failed') pushLog('fail', p.error ?? p.message, 'error');
            else if (p.phase === 'done') pushLog('done', p.message, 'info');
            else pushLog(p.phase, p.message, 'info');
          },
        });

        setResult(r);
        /* 只有真正跑完（含上传）才记"上次成功"，失败不算 */
        setLastSuccessAt(Date.now());
        markDirectOk(r.uploaded);
        return r;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setProgress({ phase: 'failed', message: '同步失败', error: msg });
        pushLog('fail', msg, 'error');
        markDirectFailed(msg);
        throw err;
      } finally {
        setRunning(false);
      }
    },
    [available.ok, authKey, mac, serverBaseUrl, bridgeToken, pushLog],
  );

  const onSync = useCallback(async () => {
    try {
      await runSync();
    } catch {
      // runSync 内部已经更新了 UI 状态，这里吞掉避免未处理拒绝
    }
  }, [runSync]);

  /**
   * 「实时采集」—— 手动同步 + 12 秒实时步数/心率窗口。
   *
   * 与「立即同步」的区别只是多传 `realtime: true`，
   * 流程完全复用（不另写一套，否则两处行为迟早不一致）。
   */
  const onSyncRealtime = useCallback(async () => {
    try {
      await runSync({ realtime: true });
    } catch {
      // 同上
    }
  }, [runSync]);

  /* ---- 分钟级自动同步 ---- */

  /**
   * 开启/关闭自动同步。
   *
   * 开启后**立刻跑一次**（用户不该等一分钟才看到第一个结果），
   * 之后每 60 秒一次。失败不会停掉循环，而是按指数退避
   * （详见 `auto-sync.ts` 里的注释）。
   */
  const onToggleAuto = useCallback(() => {
    if (schedulerRef.current) {
      schedulerRef.current.stop();
      schedulerRef.current = null;
      setAutoState(null);
      pushLog('auto', '已关闭分钟级自动同步', 'info');
      return;
    }

    const vis = browserVisibility();
    const scheduler = new AutoSyncScheduler(
      {
        runOnce: async () => {
          // 失败会抛出去，由调度器记录并退避 —— 不再这里吞掉
          await runSync({ silent: true });
        },
        onStateChange: setAutoState,
        ...vis,
      },
      { intervalMs: 60_000, maxBackoffMs: 30 * 60_000, pauseWhenHidden: true },
    );

    schedulerRef.current = scheduler;
    scheduler.start();
    pushLog('auto', '已开启自动同步', 'info');
  }, [runSync, pushLog]);

  /**
   * 「测一下心率」—— 读 15 秒实时心率（标准 GATT `180d`/`2a37`）。
   *
   * 与「立即同步」是**两条独立路径**：
   *   - 同步：FEE0 私有服务，要 authkey，拉历史每分钟数据
   *   - 测心率：标准心率服务，不要 authkey，只读当下
   * 所以本函数**不检查 authkey**，只要求能连上手环。
   */
  const onMeasureHr = useCallback(async () => {
    if (measuringHr) return;
    setMeasuringHr(true);
    setHrResult(null);
    pushLog('hr', '开始测心率（15 秒）…');

    let transport: Awaited<ReturnType<typeof createCapacitorTransport>> | undefined;
    try {
      transport = await createCapacitorTransport({
        mac: mac.trim() || undefined,
        namePrefix: mac.trim() ? undefined : 'Xiaomi Smart Band 7',
        requestHigherMtu: false, // 心率帧很短，不需要协商 MTU
      });

      await transport.connect(() => {});

      if (!transport.subscribeHeartRate) {
        throw new Error('当前传输层不支持实时心率');
      }

      const ble = {
        startNotifications: (
          _deviceId: string,
          _service: string,
          _char: string,
          cb: (v: DataView) => void,
        ) => transport!.subscribeHeartRate!(cb),
      };

      const r = await collectLiveHeartRate(ble, 'connected', {
        durationMs: 15_000,
        minSamples: 5,
        onProgress: (n) => pushLog('hr', `已收到 ${n} 个样本`),
      });

      setHrResult(r);
      pushLog(
        'hr',
        `平均 ${r.averageBpm} bpm（${r.minBpm}~${r.maxBpm}，${r.valid.length} 个有效样本）`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      pushLog('hr', msg, 'error');
    } finally {
      try {
        await transport?.disconnect();
      } catch {
        /* 断开失败不影响结果 */
      }
      setMeasuringHr(false);
    }
  }, [measuringHr, mac, pushLog]);

  const dotTone: 'idle' | 'ok' | 'active' | 'warn' =
    progress?.phase === 'done'
      ? 'ok'
      : progress?.phase === 'failed'
        ? 'warn'
        : running
          ? 'active'
          : 'idle';

  const disabledReason = !available.ok
    ? '这个功能要在手机 App 里用（浏览器没有蓝牙权限）'
    : !keyLooksValid
      ? 'authkey 格式不对：需要 32 位十六进制，可在「高级设置」里改'
      : serverBaseUrl.trim() === ''
        ? detecting
          ? '正在自动查找服务端…'
          : '没找到服务端：请确认电脑上的服务在跑，然后用 USB 连上手机执行 adb reverse tcp:3500 tcp:3500'
        : '';

  return (
    <Card className="p-4">
      <CardHeader
        title="手环直连"
        leading={<Dot tone={dotTone} pulse={running} />}
        badge={
          <Badge tone={available.ok ? 'intake' : 'neutral'}>
            {available.ok ? 'App 内可用' : '需在 App 内'}
          </Badge>
        }
      />

      {!available.ok && (
        <div className="mt-3 rounded-md border border-kcal/40 bg-kcal/10 p-3 text-100">
          <div className="font-medium text-kcal">当前不可用</div>
        </div>
      )}

      {/* ---- 主操作：整张卡唯一需要点的地方 ---- */}
      {/*
        点一下 = 连接手环 → 认证 → 抓取（活动 + 血氧 + 压力）→ 上传入库。

        为什么做成"一个按钮全干完"，而不是「先连接、再同步」两个按钮：
        手环 7 的 BLE 链路不适合长时间挂着 —— 一直连着会明显耗电、
        挡掉「小米运动健康」等其它 App，而且 Android 会杀掉后台 WebView，
        连接反而更容易断。所以每次同步都是"连上—干活—断开"，
        这样既省电又不会留下"看起来连着、其实已经死了"的假状态。

        对用户来说这就是一次点击，比"先点连接、再点同步"少一次操作。
      */}
      <div className="mt-4">
        <Button size="lg" block glow onClick={onSync} disabled={!canRun}>
          {running ? '同步中…' : lastSuccessAt ? '再同步一次' : '一键同步手环'}
        </Button>
        <p className="mt-2 text-center text-75 text-ink-3">
          {running ? progress?.message ?? '正在连接手环…' : '点一下即可：连接 → 认证 → 抓取 → 入库'}
        </p>
      </div>

      {disabledReason && !running ? (
        <p className="mt-2 text-75 text-kcal">{disabledReason}</p>
      ) : null}

      {/* ---- 上次同步结果：一行说清"传了多少、手环清没清" ---- */}
      {lastSuccessAt && result ? (
        <div className="mt-3 rounded-md border border-intake-line bg-intake-soft p-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="text-200 font-semibold text-intake">{result.uploaded}</span>
            <span className="text-75 text-ink-3">条已入库</span>
            <span className="text-75 text-ink-3">
              · {new Date(lastSuccessAt).toLocaleTimeString('zh-CN', { hour12: false })}
            </span>
          </div>
          <p className="mt-1 text-75 text-ink-3">
            原始 {result.rawCount} 条
            {result.battery ? ` · 电量 ${result.battery.level}%` : ''}
            {' · '}
            {result.acked ? '手环数据已清理' : '手环数据保留（可再次同步，不会重复计数）'}
          </p>
        </div>
      ) : null}

      {/* ---- 分钟级自动同步（一个开关，不解释协议细节）---- */}
      <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-line p-3">
        <div className="min-w-0">
          <div className="text-100 font-medium text-ink">每分钟自动同步</div>
          <div className="mt-0.5 text-75 text-ink-3">
            {autoOn
              ? '已开启 · App 切到后台会自动暂停'
              : '开启后每分钟自动抓一次，之后就不用手动点了'}
          </div>
        </div>
        <Button
          variant={autoOn ? 'danger' : 'outline'}
          size="sm"
          onClick={onToggleAuto}
          disabled={!available.ok || (!autoOn && !canRun)}
          className="shrink-0"
        >
          {autoOn ? '停止' : '开启'}
        </Button>
      </div>

      {/* ---- 高级设置：默认收起 ----
          这几项都已有内置默认值，正常使用**一次都不用打开**。
          只有换手环（MAC/authkey 变了）、或服务端换了地址才需要进来改。 */}
      <div className="mt-3 rounded-md border border-line">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="flex w-full items-center justify-between gap-2 px-3 py-3 text-left"
        >
          <span className="text-100 font-medium text-ink">高级设置</span>
          <span className="shrink-0 text-75 text-ink-3">{advancedOpen ? '收起' : '展开'}</span>
        </button>

        {advancedOpen ? (
          <div className="grid gap-3 border-t border-line p-3 sm:grid-cols-2">
            <Field
              label={
                <span className="flex items-center gap-2">
                  <span>authkey</span>
                  {/* 纯文字按钮，视觉高度只有 18px（全站扫描出来的 3 处之一）。
                      `min-h-tap` 把点击区域撑到 44px，`-my-1` 抵消它对行高的影响，
                      所以 label 那一行的**视觉位置不变**。 */}
                  <button
                    type="button"
                    className="-my-1 inline-flex min-h-tap items-center px-1 text-75 underline"
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? '隐藏' : '显示'}
                  </button>
                </span>
              }
              hint={authKey.trim() !== '' && !keyLooksValid ? '需要 32 位十六进制' : undefined}
            >
              <Input
                type={showKey ? 'text' : 'password'}
                value={authKey}
                onChange={(e) => setAuthKey(e.target.value)}
                placeholder="39b714ce837634d1bc7e214c8aa2cbae"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>

            <Field
              label="服务端地址"
              /* 把自动探测的结果如实说出来，省得用户猜"这地址哪来的" */
              hint={
                detecting
                  ? '正在自动查找服务端…'
                  : detectResult
                    ? `已自动找到：${detectResult}`
                    : serverBaseUrl.trim() === ''
                      ? '没找到服务端：请确认电脑在跑，或用 USB 连上后执行 adb reverse tcp:3500 tcp:3500'
                      : undefined
              }
            >
              <Input
                value={serverBaseUrl}
                onChange={(e) => setServerBaseUrl(e.target.value)}
                placeholder="http://localhost:3500"
                spellCheck={false}
              />
            </Field>

            <Field label="手环 MAC">
              <Input
                value={mac}
                onChange={(e) => setMac(e.target.value)}
                placeholder="EE:F7:4B:77:F2:93"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>

            <Field label="入库令牌">
              <Input
                type="password"
                value={bridgeToken}
                onChange={(e) => setBridgeToken(e.target.value)}
                placeholder="BRIDGE_INGEST_TOKEN"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </div>
        ) : null}
      </div>

      {/* ---- 调试：测心率 / 实时采集（平时用不到，收起来）---- */}
      <div className="mt-2 rounded-md border border-line">
        <button
          type="button"
          onClick={() => setDebugOpen((v) => !v)}
          aria-expanded={debugOpen}
          className="flex w-full items-center justify-between gap-2 px-3 py-3 text-left"
        >
          <span className="text-100 font-medium text-ink">调试</span>
          <span className="shrink-0 text-75 text-ink-3">{debugOpen ? '收起' : '展开'}</span>
        </button>

        {debugOpen ? (
          <div className="border-t border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              {/*
                「测一下心率」与「同步」是两条独立路径：
                  同步   → FEE0 私有服务 + authkey，拉历史每分钟数据
                  测心率 → 标准 180d/2a37，不要 authkey，只读当下 15 秒
                所以本按钮的禁用条件只要求"在 App 内"，不看 authkey。
              */}
              <Button
                variant="ghost"
                size="sm"
                onClick={onMeasureHr}
                disabled={!available.ok || measuringHr}
              >
                {measuringHr ? '测心率中…' : '测心率（15 秒）'}
              </Button>

              {/*
                「实时采集」= 一次完整同步 + 25 秒实时步数/心率窗口。
                走 ZeppOS 私有端点（步数 0x0016、心率 0x001d），靠手环主动推送，
                所以只做短窗口 —— 常开会一直占着蓝牙、耗电。
              */}
              <Button variant="ghost" size="sm" onClick={onSyncRealtime} disabled={!canRun}>
                实时采集（同步 + 25 秒）
              </Button>
            </div>
            <p className="mt-2 text-75 text-ink-3">
              实时采集会多花约 25 秒：手环的光学心率要热身，头一个值平均 6~11 秒才出来。
            </p>
          </div>
        ) : null}
      </div>

      {/* ---- 自动同步状态 ---- */}
      {autoOn && autoState ? (
        <div className="mt-2 rounded-md border border-intake-line bg-intake-soft p-2 text-75 text-ink-3">
          <span className="font-medium text-intake">自动同步中</span>
          {autoState.paused ? ' · 已暂停' : ''}
          {autoState.lastRunAt ? (
            <> · 上次 {autoState.lastRunAt.toLocaleTimeString()}</>
          ) : null}
          {autoState.lastOk === false ? (
            <span className="text-danger">
              {' '}
              · 失败 {autoState.consecutiveFailures} 次：{autoState.lastError}
            </span>
          ) : null}
          {autoState.lastOk === true ? (
            <span className="text-intake"> · 成功</span>
          ) : null}
          {autoState.nextRunAt && !autoState.paused ? (
            <> · 下次 {autoState.nextRunAt.toLocaleTimeString()}</>
          ) : null}
        </div>
      ) : null}

      {/* ---- 实时采集结果（步数 / 心率 / 电量）---- */}
      {result &&
      (result.realtimeSteps !== undefined ||
        result.realtimeHeartRate !== undefined ||
        result.battery !== undefined) ? (
        <div className="mt-3 rounded-md border border-intake-line bg-intake-soft p-3">
          <div className="text-75 font-medium text-intake">实时采集结果</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-4">
            {result.realtimeSteps !== undefined ? (
              <div>
                <span className="text-200 font-semibold text-intake">
                  {result.realtimeSteps.toLocaleString()}
                </span>
                <span className="text-75 text-ink-3"> 步</span>
              </div>
            ) : null}
            {result.realtimeHeartRate && result.realtimeHeartRate.length > 0 ? (
              <div>
                <span className="text-200 font-semibold text-intake">
                  {Math.round(
                    result.realtimeHeartRate.reduce((a, b) => a + b.bpm, 0) /
                      result.realtimeHeartRate.length,
                  )}
                </span>
                <span className="text-75 text-ink-3">
                  {' '}
                  bpm · {result.realtimeHeartRate.length} 样本
                </span>
              </div>
            ) : null}
            {result.battery ? (
              <div>
                <span className="text-200 font-semibold text-intake">{result.battery.level}%</span>
                <span className="text-75 text-ink-3">
                  {' '}
                  电量{result.battery.charging ? '（充电中）' : ''}
                </span>
              </div>
            ) : null}
          </div>
          {result.realtimeHeartRate && result.realtimeHeartRate.length === 0 ? (
            <p className="mt-1 text-75 text-ink-3">没收到心率样本</p>
          ) : null}
        </div>
      ) : null}

      {/* ---- 实时心率结果 ---- */}
      {hrResult && (
        <div className="mt-3 rounded-md border border-intake-line bg-intake-soft p-3">
          <div className="flex items-baseline gap-2">
            <span className="text-200 font-semibold text-intake">{hrResult.averageBpm}</span>
            <span className="text-75 text-ink-3">bpm · 15 秒</span>
          </div>
          <p className="mt-1 text-75 text-ink-3">
            {hrResult.minBpm}~{hrResult.maxBpm} bpm · {hrResult.valid.length} 个有效样本 ·{' '}
            {(hrResult.elapsedMs / 1000).toFixed(1)} 秒
          </p>
        </div>
      )}

      {/* ---- 进度 ---- */}
      {progress && (
        <div className="mt-3 rounded-md border border-line p-3">
          <div className="flex items-center gap-2 text-100">
            <Dot tone={dotTone} pulse={running} />
            <span>{progress.message}</span>
          </div>

          {/* 抓取进度条：手环数据是分多包推过来的，百分比能说明"还在动" */}
          {typeof progress.progress === 'number' && running && (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-pill bg-line">
              <div
                className="h-full bg-intake transition-all"
                style={{ width: `${Math.round(progress.progress * 100)}%` }}
              />
            </div>
          )}

          {progress.error && (
            <pre className="mt-2 whitespace-pre-wrap text-75 text-kcal">{progress.error}</pre>
          )}
        </div>
      )}

      {/* ---- 结果 ---- */}
      {result && (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <NumberStat label="原始样本" value={String(result.rawCount)} />
            <NumberStat label="入库样本" value={String(result.uploaded)} />
            <NumberStat label="未佩戴" value={String(result.dropped.notWorn)} />
            <NumberStat label="心率未测" value={String(result.dropped.heartRateUnmeasured)} />
          </div>

          {/*
            手环数据是否已清理，是一条需要让用户知道的信息：
            ACK 成功 = 手环删掉了这批数据（不会重复拉）；
            ACK 失败 = 手环保留着，下次会重拉（入库是 upsert，不会重复计数）。
          */}
          <p className="mt-2 text-75 text-ink-3">
            {result.acked ? '✓ 手环数据已清理' : '未确认删除'}
          </p>
        </>
      )}

      {/* ---- 日志 ---- */}
      {log.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-75 text-ink-3">连接日志（{log.length}）</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-75 text-ink-3">
            {log.map((l, i) => (
              <div key={i}>
                [{timeLabel(l.at)}] {l.level === 'info' ? '' : `${l.level.toUpperCase()} `}
                {l.phase} {l.msg}
              </div>
            ))}
          </pre>
        </details>
      )}
    </Card>
  );
}
