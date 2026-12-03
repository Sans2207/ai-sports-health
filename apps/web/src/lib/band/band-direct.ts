/**
 * 手环 7 直连同步 —— 手环 → 手机 App → 你自己的服务端
 *
 * ```
 * 小米手环 7（BLE，FEE0 私有服务）
 *   → @capacitor-community/bluetooth-le（Capacitor 原生壳）
 *   → huami-sync（认证 + 抓取，两条通道各走各的）
 *   → huami-convert（原始样本 → health_sample 形状）
 *   → POST /api/health/stream（source='band_direct'）
 *   → health_sample
 * ```
 *
 * ## ⚠ 两条通道必须分清（2026-10-21 真机坐实）
 * ```
 * 认证：写 00000016 / 读 00000017，chunked 2021 帧，端点 0x0082，**明文帧**
 * 抓取：写 00000004 / 读 00000004+00000005，**明文裸包，无封装**
 * ```
 * 早期版本以为两者都走 `00000009` 裸包，真机上完全跑不通
 * （`00000009` 在手环 7 上根本不存在）。
 *
 * ## 和「导出导入」那条路的关系
 * `sync-band.ps1`（Gadgetbridge 导出 → adb pull → 导入）是**离线兜底**，
 * 适合电脑在旁边、或要补齐很久以前的历史时用。
 * 本文件是**直连主线**：手机自己连手环、自己上传，不需要 Gadgetbridge、不需要电脑。
 *
 * 两条路写同一个 `health_sample` 表、同一套解码规则（`huami-convert.ts` 与
 * `packages/db/.../huami-adapters.ts` 的判定逻辑必须一致），所以可以混用。
 *
 * ## 前置（用户必须自己做一次）
 * 1. **停掉小米运动健康**：它和本 App 抢手环链路（单链路约束）
 * 2. **断开 Gadgetbridge**：同理，同一时刻只能一个宿主连手环
 * 3. 填对 authkey（16 字节，从小米运动健康日志里取）
 *
 * ## 为什么必须在 App 内跑
 * Web Bluetooth 对 128 位私有 UUID 的支持极不稳定，且要求用户手势触发；
 * Capacitor 的原生 BLE 插件没有这些限制。所以本模块只在
 * `Capacitor.isNativePlatform()` 为真时可用，桌面浏览器明确报"不可用"而不是静默失败。
 */

import {
  authHandleConfirm,
  authHandlePubKey,
  authStart,
  HUAMI_UUID,
  type AuthState,
} from '@ash/band-protocol/huami-auth';
import {
  ActivityDataAccumulator,
  ACTIVITY_UUID,
  buildAckCommand,
  buildFetchDataCommand,
  buildStartDateCommand,
  expandSamplesWithTime,
  parseActivitySamples,
  parseFetchDataResponse,
  parseStartDateResponse,
} from '@ash/band-protocol/huami-activity';
import { ChunkedDecoder, buildChunkedAck } from '@ash/band-protocol/huami-chunked';
import { convertSamples, type BandHealthSample } from '@ash/band-protocol/huami-convert';
import {
  buildTypedStartCommand,
  FETCH_TYPE,
  parseSpo2Data,
  parseStressData,
} from '@ash/band-protocol/huami-spo2-stress';
import {
  buildBatteryRequest,
  buildRealtimeHrCommand,
  buildRealtimeStepsCommand,
  buildStepsQueryCommand,
  encodeEndpointFrames,
  // HR_CMD 之前漏导入，导致 385 行 `HR_CMD.REALTIME_ACK` 编译不过
  HR_CMD,
  HR_REALTIME_MODE,
  parseBatteryPayload,
  parseRealtimeHeartRate,
  parseStepsPayload,
  ZEPP_OS_ENDPOINT,
  type BatteryInfo,
} from '@ash/band-protocol/huami-zeppos-services';

/* ------------------------------------------------------------------ */
/* 常量与类型                                                          */
/* ------------------------------------------------------------------ */

/** 直连来源标识（与 gb_huami / mifitness / phone_relay 区分开） */
export const BAND_DIRECT_SOURCE = 'band_direct';

/**
 * 直连设备 ID：`band7-` + 规范化的 MAC。
 *
 * 规范化规则：去掉所有非十六进制字符，再按 2 位一组用 `-` 连接。
 * 这样 `AA:BB:CC:DD:EE:FF` 与 `aabbccddeeff` 都得到 `band7-aa-bb-cc-dd-ee-ff`，
 * 且与 Gadgetbridge 导入用的 `ee-f7-4b-77-f2-93`（无前缀）不会撞车。
 */
export function directDeviceId(mac: string): string {
  const hex = mac.toLowerCase().replace(/[^0-9a-f]/g, '');
  const pairs = hex.match(/.{1,2}/g) ?? [];
  return `band7-${pairs.join('-')}`;
}

export type SyncPhase =
  | 'idle'
  | 'scanning'
  | 'connecting'
  | 'authenticating'
  | 'fetching'
  | 'uploading'
  | 'done'
  | 'failed';

export interface SyncProgress {
  phase: SyncPhase;
  /** 人类可读的一行说明 */
  message: string;
  /** 已收到的样本数 */
  samplesSoFar?: number;
  /** 期望的字节数（知道总量后才有） */
  expectedBytes?: number;
  /** 抓取进度 0..1 */
  progress?: number;
  /** 失败原因 */
  error?: string;
}

export type ProgressFn = (p: SyncProgress) => void;

/**
 * 传输层抽象：把 Capacitor BLE 依赖隔离在这里，便于单测用假实现。
 *
 * 只暴露「写一个特征」和「订阅通知」，因为协议层只需要这两件事。
 * 分片（按 MTU）由实现方负责。
 */
export interface BandTransport {
  /** 扫描并连接手环，返回设备 id 与 MAC */
  connect(
    onNotify: (uuid: string, data: Uint8Array) => void,
  ): Promise<{ deviceId: string; mac: string; mtu?: number }>;
  /** 写特征值 */
  write(uuid: string, data: Uint8Array): Promise<void>;
  /** 订阅通知 */
  subscribe(uuid: string, onNotify: (data: Uint8Array) => void): Promise<void>;
  /**
   * 订阅实时心率（标准 GATT `180d`/`2a37`）。
   *
   * 可选：不是所有实现都支持（测试里的假实现通常不需要）。
   * 返回值是**退订函数** —— 实时心率是"采一段就停"的场景。
   *
   * 和上面的 `subscribe(uuid, ...)` 不是替代关系：
   *   - `subscribe` 走 FEE0 私有服务的活动数据通道
   *   - 本方法走标准心率服务，**不需要认证**
   */
  subscribeHeartRate?(onNotify: (value: DataView) => void): Promise<() => void>;
  disconnect(): Promise<void>;
}

export interface SyncOptions {
  /** 16 字节 authkey 或 32 位十六进制字符串 */
  authKey: string | Uint8Array;
  /** 从何时开始抓；默认 24 小时前 */
  since?: Date;
  /** 单次最多抓多久（防止一次拉太多）；默认 7 天 */
  maxLookbackDays?: number;
  /**
   * 血氧/压力这类**稀疏指标**的抓取窗口（天）；默认同 `maxLookbackDays`。
   *
   * 它们不像活动数据那样每分钟一条，24 小时窗口经常一条都碰不到。
   * 但也不能无限放宽 —— 真机实测 100 天会被手环直接拒绝（状态 0x05）。
   */
  sparseLookbackDays?: number;
  /** 上传：服务端 base url，如 https://my.example 或 http://192.168.0.5:3100 */
  serverBaseUrl: string;
  /** 上传令牌（= 服务端 BRIDGE_INGEST_TOKEN） */
  bridgeToken: string;
  /**
   * 除了活动数据，还要抓哪些类型。
   *
   * 血氧/压力和活动数据走**同一条明文通道**（写 `00000004`、收 `00000005`），
   * 只是起始日期请求里的类型字节不同，所以不需要第二条连接、也不需要再认证一次。
   *
   * 默认 `['spo2', 'stress']` —— 一次同步就把三类数据都拉全。
   * 传 `[]` 只抓活动数据（老行为，省时间）。
   */
  extraTypes?: Array<'spo2' | 'stress'>;
  /**
   * 是否顺便读一次电量（端点 `0x0029`）。默认 true。
   *
   * 电池是标准 GATT `180f/2a19` 也能读的，但那个特征在手环 7 上
   * 只在连接初期有值、之后不刷新；走 ZeppOS 端点拿到的更准。
   */
  readBattery?: boolean;
  /**
   * 采集多久的实时步数/心率（毫秒），默认 0 = 不采集。
   *
   * 传 > 0 会：开启实时步数推送 + 开启实时心率 → 等这么久 → 关闭。
   * 这段时间里手环会主动推数据，能拿到秒级的当前步数。
   *
   * ⚠ 期间必须每 1 秒发一次心率 `CONTINUE`，否则手环几秒后就停推。
   */
  realtimeWindowMs?: number;
  onProgress?: ProgressFn;
}

export interface SyncResult {
  deviceId: string;
  mac: string;
  /** 解出并通过过滤的样本 */
  samples: BandHealthSample[];
  /** 原始样本数（未过滤） */
  rawCount: number;
  /** 过滤统计 */
  dropped: ReturnType<typeof convertSamples>['dropped'];
  /** 电量（读到了才有） */
  battery?: { level: number; charging: boolean };
  /** 实时步数（当前累计，采集到才有） */
  realtimeSteps?: number;
  /** 实时心率样本（采集窗口内的） */
  realtimeHeartRate?: Array<{ ts: Date; bpm: number }>;
  /** 上传结果 */
  uploaded: number;
  /** 抓取起始时间（手环实际有数据的起点） */
  startTime?: Date;
  /** 是否已发 ACK（= 手环已删本地数据） */
  acked: boolean;
  /**
   * 诊断：电量应答的**原始字节**（前 6 字节）与解析结果。
   *
   * 为什么带回给调用方而不是只打日志：真机 WebView 的 console 在
   * 手机上根本看不到，A……诊断必须能被界面显示出来才有用。
   * 实测电量长期恒为 15%，要靠这份字节确定手环 7 的 `0x0029` 真实形状。
   */
  batteryRaw?: string;
  /**
   * 诊断：睡眠样本的原始分期字段（`kind:deep/rem`），最多 10 条。
   *
   * 同样是为了取证：深睡占比长期 40~50%，要确认是固件口径问题
   * 还是 `decodeSleepStage` 阈值问题，必须先看到真实字段值。
   */
  sleepRawPreview?: string;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

/**
 * 跑一次完整的直连同步。
 *
 * 流程严格按真机验证过的协议顺序：
 * ```
 * connect → subscribe ×3
 *   → 认证（chunked 00000016/17，明文帧）
 *   → 请求抓取（00000004，明文裸包）
 *   → 收数据（00000005，明文裸包，剥包序号）
 *   → convert → upload
 *   → **上传成功后**才 ACK（否则手环不会删数据，可重试）
 * ```
 */
export async function syncBandDirect(
  transport: BandTransport,
  opts: SyncOptions,
): Promise<SyncResult> {
  const progress = opts.onProgress ?? (() => {});

  const lookbackDays = opts.maxLookbackDays ?? 7;
  const since = opts.since ?? new Date(Date.now() - 24 * 3600 * 1000);
  const earliest = new Date(Date.now() - lookbackDays * 24 * 3600 * 1000);
  const effectiveSince = since < earliest ? earliest : since;

  /**
   * 血氧/压力的抓取起点 —— **比活动数据更宽**。
   *
   * ## 为什么不能用同一个 `since`
   *
   * 活动数据是**每分钟一条**的连续采样，24 小时窗口永远有 ~1440 条。
   * 血氧和压力是**稀疏事件**（只有开了全天监测或手动测过才有记录），
   * 用 24 小时窗口经常一条都碰不到 → 表现为"抓取成功但 0 条"。
   *
   * 真机诊断扫描印证了这个不对称：
   * ```
   *   0x01 / 1天   → 成功 1441 条
   *   0x25 / 1天   → 成功但 0 条      ← 类型没问题，是窗口太窄
   *   0x25 / 100天 → 被拒（0x5）      ← 但也不能无限放宽
   * ```
   *
   * 所以取中间值：默认 7 天（= `maxLookbackDays` 的默认值）。
   * 100 天会超出固件的保留范围而被拒绝，24 小时又太窄。
   *
   * 代价很小：血氧 65 字节/条、压力 1 字节/条，就算 7 天全满也就几十 KB；
   * 而且入库是 upsert，重复抓不会产生重复行。
   */
  const sparseLookbackDays = opts.sparseLookbackDays ?? lookbackDays;
  const sparseEarliest = new Date(Date.now() - sparseLookbackDays * 24 * 3600 * 1000);
  /**
   * 两个起点取**更早**的那个（窗口更宽）。
   * 调用方若显式给了更早的 `since`，就尊重它。
   */
  const sparseSince =
    since < sparseEarliest ? since : sparseEarliest;

  const authKey = toAuthKeyBytes(opts.authKey);

  /* ---- 1. 连接 ---- */
  progress({ phase: 'connecting', message: '正在连接手环…' });

  let conn: { deviceId: string; mac: string; mtu?: number };
  try {
    conn = await transport.connect(() => {});
  } catch (e) {
    throw new Error(`连接手环失败：${msgOf(e)}`);
  }

  const mtu = conn.mtu ?? 23;
  const deviceId = directDeviceId(conn.mac);

  /** chunked 解码器（认证响应用） */
  const decoder = new ChunkedDecoder(true);
  let authState: AuthState | undefined;
  const acc = new ActivityDataAccumulator();

  let expectedBytes = 0;
  let startTime: Date | null = null;
  /** 最后一个活动数据包到达的时刻（静默结束判定的依据） */
  let lastPacketAt = 0;
  /** 静默巡检定时器 */
  let quietTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * 最后一次起始响应的**原始字节**（诊断用）。
   *
   * `parseStartDateResponse` 抛错时 UI 之前会笼统显示"没有数据"，
   * 把"手环拒绝抓取（状态码 ≠ 0x01）"这种真实故障藏掉了。
   * 留一份原始字节，出错时能直接看出手环回的是 `10 01 05`（拒绝）
   * 还是 `10 01 01 00 00 00 00`（确实没有）。
   */
  let lastStartResponse: Uint8Array | null = null;

  /* ---- 各阶段的等待信号 ---- */
  let resolveAuth: ((ok: boolean) => void) | undefined;
  let resolveMeta: ((r: ReturnType<typeof parseStartDateResponse>) => void) | undefined;
  /** 起始响应解析失败时的错误回调（区别于"没有数据"） */
  let onMetaError: ((msg: string) => void) | undefined;
  let resolveData: (() => void) | undefined;
  /** 收到 `10 03`（ACK 回执）时触发 —— 表示一次抓取会话真正结束 */
  let resolveAckDone: (() => void) | undefined;

  /**
   * 当前正在抓的类型（多类型循环时用）。
   *
   * 数据包解析、进度文案都要知道"这是血氧还是活动"，
   * 所以用一个可变变量贯穿整个抓取周期。
   */
  let currentKind: 'activity' | 'spo2' | 'stress' = 'activity';

  /** 结束数据收集（幂等 + 清掉巡检定时器） */
  const finishData = () => {
    if (quietTimer !== null) {
      clearInterval(quietTimer);
      quietTimer = null;
    }
    const done = resolveData;
    resolveData = undefined;
    done?.();
  };

  /**
   * 重置抓取状态 —— 每次切换抓取类型都要调。
   *
   * 不重置会踩两个坑：
   *  1. 累加器的包计数器停在上一个类型的末尾，新类型的首包必然"序号断了"
   *  2. 上一类型残留的字节会被混进新类型的数据里，解出垃圾样本
   */
  const resetFetchState = (kind: 'activity' | 'spo2' | 'stress') => {
    acc.reset();
    currentKind = kind;
    expectedBytes = 0;
    lastPacketAt = 0;
    lastStartResponse = null;
    resolveMeta = undefined;
    onMetaError = undefined;
    resolveData = undefined;
  };

  /**
   * 收尾一次抓取会话（**这是多类型串行抓取的关键**）。
   *
   * ## 为什么必须每类都收尾
   *
   * 手环一次只允许一个抓取会话。会话靠 ACK（`03 xx`）关闭，手环回 `10 03` 确认。
   * 如果抓完一个类型不 ACK 就发下一个类型的起始请求，手环会认为会话还没结束，
   * 一律回 **`10 01 05`（状态 0x05）**。
   *
   * 真机证据（诊断扫描，同一认证会话内）：
   * ```
   *   0x01 / 1天   → 成功，1441 条
   *   0x25 / 1天   → 成功但 0 条      ← 会话还干净时，血氧类型是认的
   *   （此后未收尾）→ 后面所有类型一律 0x05
   * ```
   * 也就是说：**血氧/压力从来没被拒绝过，是我们把会话搞坏了。**
   *
   * ## 为什么用 keep=true（`03 09`）而不是 `03 01`
   *
   * `03 01` 会让手环**删掉**该类型数据。但此时我们还没上传成功
   * （上传在所有类型抓完之后统一做）。用 `03 09`（保留）既能正常关闭会话，
   * 又不会在"拿到数据但上传失败"时把数据弄丢。
   * 真正的删除留到全部上传成功之后再做（见函数末尾的 `buildAckCommand(false)`）。
   *
   * @param keepData true = 保留手环上的数据（`03 09`）
   */
  const closeFetchSession = async (keepData = true) => {
    try {
      const ackDone = new Promise<void>((res) => {
        resolveAckDone = res;
      });
      await transport.write(ACTIVITY_UUID.control, buildAckCommand(keepData));
      /*
       * 等 `10 03` 回执。不等也能工作（手环收到 ACK 就会关会话），
       * 但等一下能确保下一个类型的起始请求不会撞上"会话还在关"的窗口。
       * 3 秒拿不到就继续 —— 收尾失败不应该让整个同步失败。
       */
      await withTimeout(ackDone, 3_000);
    } catch {
      // 收尾失败不致命：下一类型若被拒，会在日志里显示状态 0x05
    } finally {
      resolveAckDone = undefined;
    }
  };

  /* ---- 端点响应收集（实时步数 / 心率 / 电量）---- */

  /*
   * 用对象持有器而不是裸变量。
   *
   * 这些值在 `onEndpointMessage` 闭包里赋值、在函数末尾读取。
   * TS 不做跨闭包的类型窄化 —— 用裸 `let battery: BatteryInfo | null = null`
   * 时，末尾那段会被推成 `never`（`battery` 恒为 null），
   * 只能靠 `as` 硬转，可读性差且容易掩盖真问题。
   * 用对象属性就没有窄化问题。
   */
  const realtime = {
    /** 手环推来的最新累计步数 */
    steps: null as number | null,
    /** 实时心率样本（采集窗口内的全部） */
    hr: [] as Array<{ ts: Date; bpm: number }>,
    /** 电量 */
    battery: null as BatteryInfo | null,
    /**
     * 诊断：电量应答原始字节。
     *
     * 手机上 WebView 的 console 看不到，所以诊断值必须通过**返回值**
     * 带回给界面才能取证。详见 `SyncResult.batteryRaw` 的说明。
     */
    batteryRaw: null as string | null,
    /** 诊断：睡眠样本原始分期字段（最多 10 条） */
    sleepRawPreview: null as string | null,
  };

  /** 等待电量响应的回调 */
  let resolveBattery: ((b: BatteryInfo | null) => void) | undefined;
  /** 等待首个实时步数的回调 */
  let resolveFirstSteps: ((n: number | null) => void) | undefined;

  /**
   * 处理端点消息。
   *
   * 返回值语义：`true` = 已消费（不要继续当成认证消息处理）。
   *
   * 端点响应走的是 chunked 通道（`00000017`），和认证消息共用一条链路，
   * 靠 `m.type`（端点号）区分。
   */
  const onEndpointMessage = (type: number, payload: Uint8Array): boolean => {
    if (payload.length === 0) return false;

    if (type === ZEPP_OS_ENDPOINT.STEPS) {
      const steps = parseStepsPayload(payload);
      if (steps !== null) {
        realtime.steps = steps;
        resolveFirstSteps?.(steps);
        resolveFirstSteps = undefined;
        progress({ phase: 'fetching', message: `实时步数：${steps}` });
      }
      return true;
    }

    if (type === ZEPP_OS_ENDPOINT.HEART_RATE) {
      /*
       * 🔴 端点 0x001d **不推心率数值**，只回命令确认和睡眠事件。
       *
       * 心率值走标准 GATT `180d/2a37`（见下面实时采集段落里的长注释）。
       * 第一版在这里 parseRealtimeHeartRate(payload)，结果永远解不出东西 ——
       * 因为 `[0x05, status]` 的 status 常见是 0x00，
       * 会被误当成 "flags=0x05 不合法" 或干脆长度不符而丢弃。
       *
       * 现在只做识别和日志，不产生样本。
       */
      const b = payload[0];
      if (b === HR_CMD.REALTIME_ACK) {
        // status：GB 注释说"Seems to be 0 on success"
        progress({
          phase: 'fetching',
          message: `手环确认实时心率命令（状态 0x${(payload[1] ?? 0).toString(16)}）`,
        });
      }
      // 0x06 = SLEEP 事件（入睡/醒来），与本功能无关，忽略即可
      return true;
    }

    if (type === ZEPP_OS_ENDPOINT.BATTERY) {
      /*
       * 【电量诊断】真机上电量长期恒为 15%（6 条记录全是 `{v:15}`，
       * 2026-10-29 ~ 11-05）。手环 7 不可能在 15% 撑一周，所以
       * `parseBatteryPayload` 读的位置很可能不是真正的电量字节。
       *
       * 把**原始 payload 字节**连同解析结果一起存进 `realtime`，
       * 由 `SyncResult.batteryRaw` 带回界面 —— 手机上看不到 console，
       * 只能这样取证。拿到真实形状后才能确定性地改解析。
       */
      realtime.batteryRaw = `${Array.from(payload).slice(0, 8).join(',')} → ${
        parseBatteryPayload(payload)?.level ?? 'null'
      }`;
      const info = parseBatteryPayload(payload);
      if (info) {
        realtime.battery = info;
        resolveBattery?.(info);
        resolveBattery = undefined;
      }
      return true;
    }

    return false;
  };

  /* ---- 2. 通知分发 ---- */
  const onChunked = (data: Uint8Array) => {
    if (data[0] === 0x04) return; // chunk ack，不是 chunked 帧
    if (!authState) return;

    let m: ReturnType<ChunkedDecoder['decode']> = null;
    try {
      m = decoder.decode(data, authState.sessionKey);
    } catch {
      return;
    }
    if (!m) return;

    // 需要 ack 就回写（写回读特征，与 GB 一致）
    if (m.ack) {
      void transport.write(HUAMI_UUID.chunkedRead, buildChunkedAck(m.ack.handle, m.ack.count));
    }

    /* ---- 端点响应分发（实时步数 / 心率 / 电量）---- */
    if (onEndpointMessage) {
      if (onEndpointMessage(m.type, m.payload)) return;
    }

    if (m.type !== 0x0082) return;
    const p = m.payload;
    if (p[0] !== 0x10) return;

    if (p[1] === 0x04) {
      // 设备回公钥 → 算会话密钥 → 回双重加密随机数（明文帧）
      try {
        const { frames } = authHandlePubKey(authState, p, authKey, mtu);
        for (const f of frames) void transport.write(HUAMI_UUID.chunkedWrite, f);
      } catch (e) {
        authState.phase = 'failed';
        authState.error = msgOf(e);
        resolveAuth?.(false);
      }
    } else if (p[1] === 0x05) {
      const ok = authHandleConfirm(authState, p);
      resolveAuth?.(ok);
    }
  };

  const onControl = (data: Uint8Array) => {
    if (data.length < 3 || data[0] !== 0x10) return;

    /*
     * 控制通道上的三种响应（对照 GB `AbstractFetchOperation`）：
     *
     *   10 01 <status> <len:4> <startTime:8>   起始响应（宣告条数）
     *   10 02 ...                              数据传完（3 或 7 字节；7 字节带校验和）
     *   10 03 ...                              ACK 的回执 → 操作真正结束
     *
     * 🔴 之前只处理 `10 01`，把 `10 02`/`10 03` 全丢了。
     *
     * 后果非常严重而且极难定位：手环认为上一次抓取会话**还没结束**，
     * 于是对下一个抓取类型一律回 `10 01 05`（状态 0x05 = 会话冲突/拒绝）。
     * 表现就是「活动每次都成功，血氧/压力每次都被告知"拒绝"」。
     *
     * 真机扫描实验坐实了这一点：单独发 `0x25` 能回「成功但 0 条」，
     * 但只要之前有一个会话没 ACK 收尾，它和后面所有类型就一律 0x05。
     */
    if (data[1] === 0x01) {
      lastStartResponse = data.slice(0, 20);
      try {
        resolveMeta?.(parseStartDateResponse(data));
      } catch (e) {
        /*
         * 🔴 解析失败 ≠ 没有数据。
         *
         * 之前的写法把两者都归成 `null`，结果是：
         *  - 手环回了「拒绝抓取」（状态码不是 0x01）→ UI 显示"手环上没有 X 数据"
         *  - 用户看到"没有数据"就不会去查，真故障被完美掩盖
         *
         * 现在把真错误抛出去，让上层显示具体原因。
         */
        const hex = [...data].map((b) => b.toString(16).padStart(2, '0')).join(' ');
        const reason = e instanceof Error ? e.message : String(e);
        // 交给上层按"错误"处理，而不是当成"没有数据"
        onMetaError?.(`${reason}（原始字节：${hex}）`);
      }
      return;
    }

    if (data[1] === 0x02) {
      // 数据传完：这是**比"静默"更可靠的结束信号**（GB 就用它）
      const r = parseFetchDataResponse(data);
      if (!r.ok) {
        progress({ phase: 'fetching', message: '数据传完响应状态非成功（按结束处理）' });
      }
      // 7 字节变体带校验和；手环 7 上 GB 的 validChecksum 恒真，这里只记录不判定
      finishData();
      return;
    }

    if (data[1] === 0x03) {
      // ACK 回执：会话结束
      const done = resolveAckDone;
      resolveAckDone = undefined;
      done?.();
      return;
    }
  };

  const onActivityData = (data: Uint8Array) => {
    const ok = acc.push(data);
    if (!ok) {
      finishData();
      return;
    }
    lastPacketAt = Date.now();

    /*
     * 进度显示：只报真实收到的「字节 + 条数」，不用宣告值当分母。
     *
     * 每种类型的「一条」大小完全不同：
     *   活动 8 字节 / 血氧 65 字节 / 压力 1 字节
     * 所以不能用固定的 /8，必须按当前类型算，否则血氧会显示成 8 倍条数。
     */
    if (expectedBytes > 0) {
      const payloadBytes = acc.receivedBytes;
      const per = currentKind === 'spo2' ? 65 : currentKind === 'stress' ? 1 : 8;
      const samplesSoFar = Math.floor(payloadBytes / per);
      progress({
        phase: 'fetching',
        message: `已收 ${samplesSoFar} 条（${payloadBytes} 字节）`,
        progress: Math.min(1, samplesSoFar / Math.max(1, expectedBytes)),
      });
    }

    /*
     * 🔴 结束判定**绝不能**用「收够宣告值」。
     *
     * Gadgetbridge 的 AbstractFetchOperation 从不拿 expectedDataLength 判结束
     * （只判 `== 0` 表示无数据），结束完全靠 `10 02` 元数据响应后发 ACK。
     *
     * 我们自己实现时没有那层 ACK 驱动的收尾，所以用「静默」等价替代：
     * 手环连续一段时间不再推数据 = 它发完了。见下面的 quietTimer。
     *
     * 教训：这个字段的含义（字节数 vs 样本数）在 GB 注释与手环 7 实际行为之间
     * 是不一致的，任何以它为判据的推断都会翻车。
     */
  };

  /* ---- 3. 订阅（必须先订阅再写，否则第一个响应会丢） ---- */
  try {
    await transport.subscribe(HUAMI_UUID.chunkedRead, onChunked);
    await transport.subscribe(ACTIVITY_UUID.control, onControl);
    await transport.subscribe(ACTIVITY_UUID.data, onActivityData);
  } catch (e) {
    await safeDisconnect(transport);
    throw new Error(`订阅手环通知失败：${msgOf(e)}`);
  }

  /* ---- 4. 认证 ---- */
  progress({ phase: 'authenticating', message: '正在认证（算密钥，约 1 秒）…' });

  const authPromise = new Promise<boolean>((res) => {
    resolveAuth = res;
  });

  const { state, frames } = authStart(mtu);
  authState = state;
  for (const f of frames) await transport.write(HUAMI_UUID.chunkedWrite, f);

  const authOk = await withTimeout(authPromise, 20_000);
  if (authOk !== true) {
    await safeDisconnect(transport);
    throw new Error(
      authState.error ??
        (authOk === null ? '认证超时：手环没有响应（检查是否被小米运动健康/Gadgetbridge 占用）' : '认证失败'),
    );
  }

  progress({ phase: 'authenticating', message: '认证成功' });

  /* ---- 4.5 端点命令（电量 / 实时步数 / 实时心率）---- */

  /**
   * 向 ZeppOS 端点发一条命令。
   *
   * 端点命令必须走 chunked 帧（写 `00000016`），而活动数据走 `00000004` 明文裸包
   * —— 两条通道不同，别混。
   *
   * 写句柄（writeHandle）与认证期共用同一个计数器：手环按它去重/排序，
   * 重复或乱序会被丢。
   */
  let endpointSeq = authState.writeHandle;
  const sendEndpoint = async (endpoint: number, payload: Uint8Array) => {
    endpointSeq = (endpointSeq + 1) & 0xff;
    if (endpointSeq === 0) endpointSeq = 1;
    const frames = encodeEndpointFrames(endpoint, endpointSeq, payload, { mtu });
    for (const f of frames) {
      await transport.write(HUAMI_UUID.chunkedWrite, f);
    }
  };

  /*
   * ---- 4.4 诊断扫描（只在 localStorage 打开时跑）----
   *
   * 目的：一次性回答「血氧/压力为什么抓不到」。
   *
   * 真机现象：四个候选类型码（0x25/0x26/0x13/0x12）全部回 `10 01 05`，
   * 而活动 0x01 正常。`05` 到底是「不支持该类型」「时间范围非法」
   * 还是别的语义，只看单个组合分不清。
   *
   * 所以这里做二维扫描：**类型码 × 时间窗**，每个组合都打原始响应。
   * 判据：
   *   - 若 `0x7f`（故意乱填）也回 05 → 05 = 「不认识的类型」
   *   - 若只有血氧/压力回 05 而 0x01 成功 → 这两类被固件禁了
   *   - 若窗口放到 100 天后变成「成功但 0 条」→ 根因是窗口太窄
   *
   * 成功时用 `ack(keep=true)` 中止，避免删掉手环上的数据。
   * 开关：localStorage['ash.band.diag.sweep'] === '1'
   */
  const sweepEnabled =
    typeof localStorage !== 'undefined' && localStorage.getItem('ash.band.diag.sweep') === '1';

  if (sweepEnabled) {
    const codes: Array<{ code: number; name: string }> = [
      { code: 0x01, name: '活动(基线)' },
      { code: 0x25, name: '血氧常规' },
      { code: 0x26, name: '血氧睡眠' },
      { code: 0x13, name: '压力自动' },
      { code: 0x12, name: '压力手动' },
      { code: 0x7f, name: '乱填(对照)' },
    ];
    const windows: Array<{ days: number; name: string }> = [
      { days: 1, name: '1天' },
      { days: 100, name: '100天' },
    ];

    progress({ phase: 'fetching', message: '🔬 开始诊断扫描（类型码 × 时间窗）…' });

    for (const c of codes) {
      for (const w of windows) {
        resetFetchState('activity');
        const since = new Date(Date.now() - w.days * 24 * 3600 * 1000);

        const p = new Promise<
          { kind: 'ok'; bytes: number } | { kind: 'empty' } | { kind: 'error'; message: string }
        >((res) => {
          resolveMeta = (r) =>
            res(r === null ? { kind: 'empty' } : { kind: 'ok', bytes: r.expectedBytes });
          onMetaError = (message) => res({ kind: 'error', message });
        });

        await transport.write(
          ACTIVITY_UUID.control,
          buildTypedStartCommand(since, c.code as 0x01, true),
        );

        const out = await withTimeout(p, 6_000);
        if (out === null) {
          progress({
            phase: 'fetching',
            message: `🔬 ${c.name} 0x${c.code.toString(16)} / ${w.name} → 无响应（6s 超时）`,
          });
          continue;
        }

        if (out.kind === 'ok') {
          progress({
            phase: 'fetching',
            message: `🔬 ${c.name} 0x${c.code.toString(16)} / ${w.name} → ✅ 成功，${out.bytes} 条`,
          });
          try {
            await transport.write(ACTIVITY_UUID.control, buildAckCommand(true));
          } catch {
            /* 忽略 */
          }
        } else if (out.kind === 'empty') {
          progress({
            phase: 'fetching',
            message: `🔬 ${c.name} 0x${c.code.toString(16)} / ${w.name} → 成功但 0 条`,
          });
        } else {
          progress({
            phase: 'fetching',
            message: `🔬 ${c.name} 0x${c.code.toString(16)} / ${w.name} → ${out.message}`,
          });
        }

        // 停一下，让手环的响应通道排空
        await new Promise((r) => setTimeout(r, 120));
      }
    }

    progress({ phase: 'fetching', message: '🔬 诊断扫描结束（结果见上面各行）' });
  }

  // 电量（顺手读一次，成本极低）
  if (opts.readBattery !== false) {
    try {
      const batteryPromise = new Promise<BatteryInfo | null>((res) => {
        resolveBattery = res;
      });
      await sendEndpoint(ZEPP_OS_ENDPOINT.BATTERY, buildBatteryRequest());
      const info = await withTimeout(batteryPromise, 5_000);
      if (info) {
        progress({
          phase: 'fetching',
          message: `电量 ${info.level}%${info.charging ? '（充电中）' : ''}`,
        });
      }
    } catch {
      // 电量拿不到不算失败，继续主流程
    }
  }

  /*
   * 实时步数 / 心率采集。
   *
   * ## 为什么用「时间窗」而不是常开
   *
   * 两者都靠手环**主动推送**，需要保持连接不断。常开会让蓝牙一直忙、
   * 明显耗电，也会让分钟级自动同步更难抢到链路。
   * 所以做成"采一段时间就关"，由调用方决定窗口多长。
   */
  const realtimeWindowMs = opts.realtimeWindowMs ?? 0;
  if (realtimeWindowMs > 0) {
    progress({ phase: 'fetching', message: '开启实时步数…' });

    // 1) 实时步数：写 [0x05, 0x01] 开启
    try {
      const firstSteps = new Promise<number | null>((res) => {
        resolveFirstSteps = res;
      });
      await sendEndpoint(ZEPP_OS_ENDPOINT.STEPS, buildRealtimeStepsCommand(true));
      // 主动查一次，不必等推送（推送间隔不确定）
      await sendEndpoint(ZEPP_OS_ENDPOINT.STEPS, buildStepsQueryCommand());
      const n = await withTimeout(firstSteps, 3_000);
      if (n !== null) progress({ phase: 'fetching', message: `当前步数 ${n}` });
    } catch {
      progress({ phase: 'fetching', message: '实时步数开启失败（继续其它采集）' });
    }

    /*
     * 2) 实时心率
     *
     * ## 🔴 数据源不是端点 0x001d，而是标准 GATT `180d/2a37`
     *
     * 这是本项目踩过的一个大坑。端点和标准服务**分工不同**：
     *
     * ```
     *   端点 0x001d（chunked，写 00000016）   只收命令确认和睡眠事件
     *     ← [0x05, status]  REALTIME_ACK
     *     ← [0x06, event]   SLEEP（入睡/醒来）
     *     ← 其它字节        手环直接 warn "Unexpected heart rate byte"
     *
     *   标准 GATT 180d/2a37（notify）        真正的 bpm 数值从这里出来
     *     ← [0x00, bpm]     2 字节，首字节必须是 0
     * ```
     *
     * GB 的 `ZeppOsHeartRateService` 里 `handlePayload` 只处理 ACK/SLEEP，
     * 而 `handleHeartRate(byte[])` 是从 `CHARACTERISTIC_HEART_RATE_MEASUREMENT`
     * 的通知里调的（见 `onHeartRateTest` 里的 `builder.notify(...)`）。
     *
     * 第一版实现在端点载荷上解析 bpm，结果 12 秒 0 个样本 ——
     * 因为端点压根不推心率值。真机日志印证：
     *   `实时采集完成：心率 0 个样本，步数 860`
     * 而步数（同批端点）是通的，说明端点和认证都没问题，纯粹是数据源搞错。
     *
     * ## 完整流程（与 GB `onEnableRealtimeHeartRateMeasurement(true)` 等价）
     *   ① 订阅 2a37 通知
     *   ② 端点写 [0x04, 0x01] START
     *   ③ 每 1 秒端点写 [0x04, 0x02] CONTINUE（手环会自己超时停推）
     *   ④ 采窗口时长
     *   ⑤ 端点写 [0x04, 0x00] STOP + 退订 2a37
     */
    progress({
      phase: 'fetching',
      message: `开启实时心率（采集 ${Math.round(realtimeWindowMs / 1000)} 秒）…`,
    });

    let hrContinueTimer: ReturnType<typeof setInterval> | null = null;
    let unsubscribeHr: (() => void) | null = null;
    try {
      // ① 先订阅标准心率特征（顺序很重要：先订阅再 START，否则会漏掉头部样本）
      if (transport.subscribeHeartRate) {
        try {
          unsubscribeHr = await transport.subscribeHeartRate((value: DataView) => {
            /*
             * 诊断：把每一帧原始字节都打出来。
             *
             * 真机上「订阅成功但一帧没来」和「来了但被判无效」是完全不同的问题，
             * 之前没有这行日志时两者都只表现为"心率 0 个样本"，无法区分。
             */
            const raw = Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join(' ');

            // 标准 BLE 心率测量：flags 字节为 0 表示 uint8 格式，bpm 在第 2 字节
            if (value.byteLength < 2) {
              progress({
                phase: 'fetching',
                message: `心率帧过短（${value.byteLength} 字节：${raw}）`,
              });
              return;
            }
            const flags = value.getUint8(0);
            const bpm = value.getUint8(1);

            const parsed = parseRealtimeHeartRate(new Uint8Array([flags, bpm]));
            if (parsed !== null) {
              realtime.hr.push({ ts: new Date(), bpm: parsed });
              progress({ phase: 'fetching', message: `实时心率：${parsed} bpm` });
            } else {
              progress({
                phase: 'fetching',
                message: `心率帧被过滤（${raw} → flags=0x${flags.toString(16)} bpm=${bpm}）`,
              });
            }
          });
          progress({ phase: 'fetching', message: '已订阅标准心率特征 2a37' });
        } catch (e) {
          progress({
            phase: 'fetching',
            message: `订阅心率特征失败：${e instanceof Error ? e.message : String(e)}`,
          });
        }
      } else {
        progress({
          phase: 'fetching',
          message: '当前传输层不支持订阅标准心率特征，实时心率跳过',
        });
      }

      // ② 开启实时心率
      await sendEndpoint(ZEPP_OS_ENDPOINT.HEART_RATE, buildRealtimeHrCommand(HR_REALTIME_MODE.START));

      /*
       * ③ 手环会自己超时停推，必须周期性发 CONTINUE。
       * GB 里是 1000ms（`ZeppOsHeartRateService.scheduleContinue`）。
       * 不发的话表现为"心率只闪一下就没了"，且不报任何错。
       */
      hrContinueTimer = setInterval(() => {
        void sendEndpoint(
          ZEPP_OS_ENDPOINT.HEART_RATE,
          buildRealtimeHrCommand(HR_REALTIME_MODE.CONTINUE),
        ).catch(() => {});
      }, 1_000);

      // ④ 采集窗口
      await new Promise((r) => setTimeout(r, realtimeWindowMs));
    } finally {
      if (hrContinueTimer !== null) {
        clearInterval(hrContinueTimer);
        hrContinueTimer = null;
      }
      // ⑤ 关闭（手环的开关会跨连接保持，必须显式关；2a37 也要退订）
      try {
        await sendEndpoint(
          ZEPP_OS_ENDPOINT.HEART_RATE,
          buildRealtimeHrCommand(HR_REALTIME_MODE.STOP),
        );
      } catch {
        // 忽略
      }
      try {
        unsubscribeHr?.();
      } catch {
        // 忽略
      }
      try {
        await sendEndpoint(ZEPP_OS_ENDPOINT.STEPS, buildRealtimeStepsCommand(false));
      } catch {
        // 忽略
      }
    }

    progress({
      phase: 'fetching',
      message: `实时采集完成：心率 ${realtime.hr.length} 个样本，步数 ${realtime.steps ?? '—'}`,
    });
  }

  /*
   * ---- 5~9. 按类型逐个抓取 ----
   *
   * 活动、血氧、压力走**同一条明文通道**，只是起始请求里的类型字节不同：
   *   活动 0x01 / 血氧 0x25 / 压力 0x13
   * 所以认证一次，串行抓完三类即可，不用重连、不用二次认证。
   *
   * 每类单独一个完整周期（请求 → 收数据 → 解析 → ACK），
   * 因为手环的包计数器是**每批从 0 重新开始**的，混在一起会"序号断了"。
   */
  interface TypePlan {
    /**
     * 候选类型字节，按顺序尝试。
     *
     * 血氧和压力在 GB 的 `HuamiFetchDataType` 里各有两个变体：
     *   血氧：0x25 常规 / 0x26 睡眠
     *   压力：0x13 自动 / 0x12 手动
     * 真机上 `0x25` 被手环以状态 0x05 拒绝过，但没理由假定两个都不行 ——
     * 主类型被拒就自动试备用类型，这是零成本的重试（不需要重连、不需要重新认证）。
     */
    codes: number[];
    kind: 'activity' | 'spo2' | 'stress';
    label: string;
  }

  const plans: TypePlan[] = [
    { codes: [FETCH_TYPE.ACTIVITY], kind: 'activity', label: '活动' },
  ];
  for (const t of opts.extraTypes ?? ['spo2', 'stress']) {
    if (t === 'spo2') {
      plans.push({
        codes: [FETCH_TYPE.SPO2_NORMAL, FETCH_TYPE.SPO2_SLEEP],
        kind: 'spo2',
        label: '血氧',
      });
    } else if (t === 'stress') {
      plans.push({
        codes: [FETCH_TYPE.STRESS_AUTOMATIC, FETCH_TYPE.STRESS_MANUAL],
        kind: 'stress',
        label: '压力',
      });
    }
  }

  /** 汇总所有类型解出的样本 */
  const allSamples: BandHealthSample[] = [];
  const totalDropped = {
    notWorn: 0,
    heartRateUnmeasured: 0,
    stepsZero: 0,
    notSleeping: 0,
  };
  let totalRawCount = 0;
  let firstStartTime: Date | undefined;

  for (const plan of plans) {
    /*
     * 用三态结果区分「没数据」和「出错了」：
     *   { kind: 'ok', meta }        —— 手环说有多少条
     *   { kind: 'empty' }           —— 手环明确回长度 0（真的没有）
     *   { kind: 'error', message }  —— 解析失败/被拒绝（必须让用户看见）
     *
     * 之前两者都当 null，导致「手环拒绝抓取」被显示成「没有数据」，
     * 真故障被完美掩盖 —— 这个坑花了很久才挖出来。
     */
    type MetaOutcome =
      | { kind: 'ok'; meta: NonNullable<ReturnType<typeof parseStartDateResponse>> }
      | { kind: 'empty' }
      | { kind: 'error'; message: string };

    /*
     * 逐个候选类型字节尝试，直到有一个被接受（或全部被拒）。
     *
     * 为什么值得试多个：手环对不认识的抓取类型直接回状态 0x05 拒绝。
     * 而同一个功能常有多个类型码（血氧常规 0x25 / 睡眠 0x26，
     * 压力自动 0x13 / 手动 0x12）。重试成本极低 ——
     * 同一个认证会话里多写一个 10 字节的起始请求而已，
     * 却可能把「完全拿不到」变成「能拿到」。
     */
    let accepted: Extract<MetaOutcome, { kind: 'ok' }> | null = null;
    let sawEmpty = false;
    const refusals: string[] = [];

    for (const code of plan.codes) {
      resetFetchState(plan.kind);
      progress({
        phase: 'fetching',
        message: `请求${plan.label}数据…（类型 0x${code.toString(16).padStart(2, '0')}）`,
      });

      const metaPromise = new Promise<MetaOutcome>((res) => {
        resolveMeta = (r) => res(r === null ? { kind: 'empty' } : { kind: 'ok', meta: r! });
        onMetaError = (message) => res({ kind: 'error', message });
      });

      /*
       * 起点按指标类型分开：
       *   活动  → effectiveSince（连续采样，24 小时足够）
       *   血氧/压力 → sparseSince（稀疏事件，需要更宽的窗口才碰得到）
       */
      const planSince = plan.kind === 'activity' ? effectiveSince : sparseSince;

      await transport.write(
        ACTIVITY_UUID.control,
        buildTypedStartCommand(planSince, code as 0x01, true),
      );

      const outcome = await withTimeout(metaPromise, 15_000);
      if (outcome === null) {
        await safeDisconnect(transport);
        throw new Error(
          `等${plan.label}起始响应超时（手环没回数据范围，可能被其它 App 抢占了链路）`,
        );
      }

      if (outcome.kind === 'ok') {
        accepted = outcome;
        break;
      }
      if (outcome.kind === 'empty') {
        sawEmpty = true;
        break;
      }
      // 被拒绝 → 记下来，试下一个候选类型
      refusals.push(`0x${code.toString(16).padStart(2, '0')} → ${outcome.message}`);
    }

    if (!accepted) {
      if (sawEmpty) {
        // 手环明确回了「长度 0」：这类确实没有数据（例如没测过血氧）
        progress({ phase: 'fetching', message: `手环上没有${plan.label}数据，跳过` });
      } else {
        progress({
          phase: 'fetching',
          message: `${plan.label}：手环拒绝了全部抓取类型（${refusals.join('；')}），跳过`,
        });
      }
      /*
       * 即使没抓到，也要收尾一次。
       *
       * GB 在「起始响应不成功」时直接 onOperationFinished()（不发 ACK），
       * 我们多发一个 `03 09` 是**防御性**的：万一手环处于"上个会话没关干净"
       * 的状态，这一下正好把它清掉，让下一个类型能正常请求。
       * 对没有会话的情况，手环会忽略这条 ACK，无副作用。
       */
      await closeFetchSession(true);
      continue;
    }

    const meta = accepted.meta;
    expectedBytes = meta.expectedBytes;
    startTime = meta.startTime;
    if (!firstStartTime) firstStartTime = meta.startTime;

    /*
     * 🔴 起始响应里的第 4-7 字节，**含义按类型不同**。
     *
     * 真机实测（2026-10-29）：
     * ```
     *   活动  宣告 1441   → 实收 11528 字节 = 1441 × 8   ⇒ 宣告的是「条数」
     *   血氧  宣告   66   → 实收    66 字节             ⇒ 宣告的是「字节数」
     *   压力  宣告 7761   → 实收  7761 字节             ⇒ 字节数（= 分钟数）
     * ```
     *
     * 活动之所以特殊，是因为它一条样本固定 8 字节，固件把"条数"填在这里；
     * 血氧/压力则填字节数。GB 的注释写的是 "number of bytes/packets"，
     * 这个 "/" 就藏了两种口径。
     *
     * 所以**不要**用同一个换算套所有类型 —— 之前按 8 字节/条去折算活动以外的
     * 类型，会在日志里打出「血氧：6684 字节 ≈ 102 条」这种根本不存在的数字，
     * 排障时会被彻底带偏。
     */
    let announced: string;
    if (plan.kind === 'activity') {
      announced = `${expectedBytes} 条（约 ${Math.floor(expectedBytes / 60)} 小时）`;
    } else if (plan.kind === 'stress') {
      // 压力一条 1 字节（每分钟一格），所以字节数就等于分钟数
      announced = `${expectedBytes} 字节（≈ ${expectedBytes} 分钟）`;
    } else {
      // 血氧一条 65 字节，但宣告值本身就是字节数，不再折算成条数
      announced = `${expectedBytes} 字节`;
    }

    progress({ phase: 'fetching', message: `${plan.label}：手环宣告 ${announced}` });

    // 开始推送
    const dataPromise = new Promise<void>((res) => {
      resolveData = res;
    });
    await transport.write(ACTIVITY_UUID.control, buildFetchDataCommand());

    // 静默巡检（见 onActivityData 上的说明：不能靠字节数判结束）
    const QUIET_MS = 1500;
    lastPacketAt = Date.now();
    quietTimer = setInterval(() => {
      if (acc.receivedBytes === 0) return;
      const idle = Date.now() - lastPacketAt;
      if (idle >= QUIET_MS) {
        progress({
          phase: 'fetching',
          message: `${plan.label}：手环已停止推送（静默 ${idle}ms，共 ${acc.receivedBytes} 字节）`,
        });
        finishData();
      }
    }, 250);

    let dataDone: boolean | null = null;
    try {
      dataDone = await withTimeout(dataPromise.then(() => true), 60_000);
    } finally {
      if (quietTimer !== null) {
        clearInterval(quietTimer);
        quietTimer = null;
      }
    }

    /*
     * 🔴 无论成功/超时/失败，都必须收尾这一次抓取会话。
     *
     * 这是多类型串行抓取能跑通的前提：不收尾 → 下一个类型必被拒 0x05。
     * 数据已经躺在 `acc` 里了，ACK 只影响手环侧的会话状态，不影响我们解析。
     *
     * 用 keep=true（`03 09`）保留手环数据 —— 上传还没做，不能提前删。
     */
    await closeFetchSession(true);

    if (dataDone !== true) {
      // 单个类型超时不拖垮整批：记日志后继续下一类
      progress({
        phase: 'fetching',
        message: `${plan.label}：收数据超时（已收 ${acc.receivedBytes} 字节），跳过`,
      });
      continue;
    }
    if (!acc.isValid) {
      progress({
        phase: 'fetching',
        message: `${plan.label}：${acc.error ?? '数据接收失败'}，跳过`,
      });
      continue;
    }

    // 按类型解析
    const bytes = acc.bytes;
    if (plan.kind === 'activity') {
      const rawSamples = parseActivitySamples(bytes);
      const timed = expandSamplesWithTime(rawSamples, meta.startTime);
      /*
       * 【睡眠分期诊断】把睡眠样本的原始 `deepSleep` / `remSleep` 打出来。
       *
       * ## 为什么需要它
       *
       * 真机实测深睡占比长期 40~50%（医学正常 15~25%），高峰夜甚至 55 分钟
       * 连判深睡。已确认这**不是**我们的判定逻辑错：
       *
       *  · `decodeSleepStage` 的阈值（`rem > 55` → rem，`deep > 42` → deep、
       *    `& 127` 剥高位）逐行对应 Gadgetbridge 的 Huami 实现
       *    （131/134-139 行），不是自己编的；
       *  · 换取数窗口、换平滑门槛、换取最近一次会话，都改不动这个占比
       *    （实测在 43%~58% 之间摆动），说明源头在**手环上报的字段本身**。
       *
       * 小米手环 7 的固件把"偏深的浅睡"也计入了 `deepSleep` 高位，
       * 比其它 Huami 设备宽松。要校准只能按本机实测做，而校准需要
       * **真实字节样本** —— 这就是这条日志存在的理由。
       *
       * 排查/换固件前先看它。用 `progress` 输出（手机上能在同步日志里看到），
       * 只在睡眠样本确实存在时打一次。
       */
      const sleepRaw = timed
        .filter((t) => t.sample.rawKind >= 120 && t.sample.rawKind <= 123)
        .map((t) => `${t.sample.rawKind}:${t.sample.deepSleep & 127}/${t.sample.remSleep & 127}`);
      if (sleepRaw.length > 0 && realtime.sleepRawPreview == null) {
        /*
         * 只存一次（第一批 activity 批次），够取证据又不占内存。
         * 通过 `SyncResult.sleepRawPreview` 带回界面 —— 手机上 console 看不到。
         */
        realtime.sleepRawPreview = `${sleepRaw.length} 条 | ${sleepRaw.slice(0, 10).join(' ')}`;
      }
      const { samples, dropped } = convertSamples(timed);
      totalRawCount += rawSamples.length;
      totalDropped.notWorn += dropped.notWorn;
      totalDropped.heartRateUnmeasured += dropped.heartRateUnmeasured;
      totalDropped.stepsZero += dropped.stepsZero;
      totalDropped.notSleeping += dropped.notSleeping;
      allSamples.push(...samples);
      progress({
        phase: 'fetching',
        message: `${plan.label}：解出 ${rawSamples.length} 条原始样本，有效 ${samples.length} 条`,
      });
    } else if (plan.kind === 'spo2') {
      const spo2s = parseSpo2Data(bytes);
      for (const s of spo2s) {
        allSamples.push({ metric: 'spo2', ts: s.ts, value: { spo2: s.spo2 } });
      }
      totalRawCount += spo2s.length;
      progress({
        phase: 'fetching',
        message: `${plan.label}：解出 ${spo2s.length} 条（${bytes.length} 字节）`,
      });
    } else {
      const stresses = parseStressData(bytes, meta.startTime);
      for (const s of stresses) {
        allSamples.push({ metric: 'stress', ts: s.ts, value: { stress: s.stress } });
      }
      totalRawCount += stresses.length;
      progress({
        phase: 'fetching',
        message: `${plan.label}：解出 ${stresses.length} 条（${bytes.length} 字节）`,
      });
    }

    /*
     * ACK 必须在**这一类上传成功后**才发（手环收到 03 01 会删掉该类型数据）。
     *
     * 这里刻意不按类型 ACK：手环的 ACK 命令不区分类型，一次 03 01 会清空
     * 整个活动数据缓冲。所以统一放到最后、且只有全部上传成功才发。
     */
  }

  /* ---- 10. 上传 ---- */

  /*
   * 电量顺手入库。
   *
   * ## 为什么只在"本轮确实抓到了数据"时才带上去
   *
   * 电量不是采样数据，一次连接只有一个当前值。如果无脑每轮都推一条，
   * 分钟级自动同步会变成"每分钟给库里写一行电量"，而电量本身几小时才变一次
   * —— 这是纯噪音，还会让"手环没有新数据"的快速同步变成一次无意义的上传。
   *
   * 所以：本轮有真实样本 → 顺带把电量也记一笔（零额外成本）；
   * 本轮什么都没有 → 不上传，保持"空同步不打服务器"。
   *
   * ## 为什么时间戳要截断到「整点」
   *
   * 真机实证：开启分钟级自动同步后，电量 10 分钟涨了 **6 行**
   * （每次同步都是新的 `new Date()`，upsert 键永不命中）——
   * 照这样跑是 1440 行/天的纯垃圾数据。
   *
   * 把 ts 对齐到整点后，同一小时内不管同步多少次都会命中同一个
   * `(user, metric, ts)` 键，最终收敛到 **24 行/天**，而且语义更合理：
   * 反映的是"这个小时的电量"。分钟级电量分辨率没有任何价值。
   */
  if (realtime.battery && allSamples.length > 0) {
    const batteryTs = new Date();
    batteryTs.setMinutes(0, 0, 0);
    allSamples.push({
      metric: 'battery',
      ts: batteryTs,
      value: { v: realtime.battery.level },
    });
  }

  progress({ phase: 'uploading', message: `上传 ${allSamples.length} 条…` });

  let uploaded = 0;
  if (allSamples.length > 0) {
    try {
      uploaded = await uploadSamples(allSamples, {
        serverBaseUrl: opts.serverBaseUrl,
        bridgeToken: opts.bridgeToken,
        deviceId,
      });
    } catch (e) {
      /*
       * 上传失败也必须断开连接。
       *
       * 之前的写法让异常直接往外冒，`disconnect()` 被跳过 —— 结果是
       * 蓝牙链路一直挂着，用户在系统蓝牙里看到"已连接"，下次点同步却连不上
       * （单链路约束下这非常难排查）。用 finally 保证一定释放。
       */
      await safeDisconnect(transport);
      throw e;
    }
  }

  /* ---- 11. 上传成功后才 ACK（手环收到 03 01 会删除本地数据） ---- */
  let acked = false;
  if (allSamples.length > 0) {
    try {
      await transport.write(ACTIVITY_UUID.control, buildAckCommand(false));
      acked = true;
    } catch {
      // ACK 失败不影响已上传的数据：手环只是保留这批数据，下次会重复拉取，
      // 而入库是 upsert（(user, device, metric, ts) 唯一），不会重复计数。
      acked = false;
    }
  }

  await safeDisconnect(transport);

  // 各指标条数摘要，让用户一眼看出哪类有数据
  const byMetric = new Map<string, number>();
  for (const s of allSamples) byMetric.set(s.metric, (byMetric.get(s.metric) ?? 0) + 1);
  const summary =
    byMetric.size > 0
      ? [...byMetric.entries()].map(([k, v]) => `${k} ${v}`).join(' · ')
      : '无';

  progress({
    phase: 'done',
    message:
      `完成：上传 ${uploaded} 条（${summary}）` +
      `${acked ? '，手环数据已清理' : '（手环数据保留，下次会重拉）'}`,
  });

  return {
    deviceId,
    mac: conn.mac,
    samples: allSamples,
    rawCount: totalRawCount,
    dropped: totalDropped,
    uploaded,
    startTime: firstStartTime,
    acked,
    /*
     * 这三个值在 `onEndpointMessage` 闭包里写入，统一放在 `realtime` 持有器上
     * （见上方 `const realtime = { steps, hr, battery }` 的说明：
     *  用对象属性绕开 TS 的跨闭包窄化问题，不需要任何 `as` 硬转）。
     * 直接读属性即可，属性类型就是声明的联合类型。
     */
    battery: realtime.battery
      ? { level: realtime.battery.level, charging: realtime.battery.charging }
      : undefined,
    realtimeSteps: realtime.steps ?? undefined,
    /*
     * 开了实时窗口就返回数组（哪怕是空数组）——
     * 空数组表示"采集了但没拿到"，`undefined` 表示"根本没采集"。
     * UI 靠这个区分「没开这个功能」和「开了但手环没给数据」，
     * 否则用户点了实时采集却只看到步数，会以为心率功能是坏的。
     */
    realtimeHeartRate: realtimeWindowMs > 0 ? realtime.hr : undefined,
    /*
     * 诊断字段：原样带回，供界面「高级」里显示。
     * 取值时机见 `onEndpointMessage` 的电量分支与 activity 分支。
     */
    batteryRaw: realtime.batteryRaw ?? undefined,
    sleepRawPreview: realtime.sleepRawPreview ?? undefined,
  };
}

/* ------------------------------------------------------------------ */
/* 上传                                                                */
/* ------------------------------------------------------------------ */

/** 单批最多 800 条（服务端上限 1000，留余量） */
const UPLOAD_CHUNK = 800;

/**
 * 把样本分批 POST 到 `/api/health/stream`。
 *
 * @returns 服务端实际写入的条数
 */
export async function uploadSamples(
  samples: BandHealthSample[],
  opts: { serverBaseUrl: string; bridgeToken: string; deviceId: string },
): Promise<number> {
  if (samples.length === 0) return 0;

  const base = opts.serverBaseUrl.trim().replace(/\/+$/, '');
  const url = `${base}/api/health/stream`;

  let written = 0;

  for (let i = 0; i < samples.length; i += UPLOAD_CHUNK) {
    const batch = samples.slice(i, i + UPLOAD_CHUNK);

    const body = {
      deviceId: opts.deviceId,
      source: BAND_DIRECT_SOURCE,
      /*
       * 注意 value 的形状：`convertSamples` 已经产出 `{ bpm }` / `{ count }` / `{ stage }`，
       * 与服务端的键名约定一致（heart_rate→bpm、steps→count、sleep_stage→stage）。
       * 不要在这里再拆成 value/valueText —— 那会和服务端 sampleSchema 对不上。
       */
      samples: batch.map((s) => ({
        metric: s.metric,
        ts: s.ts.toISOString(),
        value: s.value,
      })),
    };

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-bridge-token': opts.bridgeToken,
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`上传失败：连不上服务端（${url}）\n  ${msgOf(e)}`);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`上传失败 HTTP ${res.status}：${text.slice(0, 300)}\n  端点：${url}`);
    }

    const json = (await res.json().catch(() => ({}))) as { written?: number };
    written += typeof json.written === 'number' ? json.written : batch.length;
  }

  return written;
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/** 把 authkey 规范成 16 字节 */
function toAuthKeyBytes(k: string | Uint8Array): Uint8Array {
  if (k instanceof Uint8Array) {
    if (k.length !== 16) throw new Error(`authkey 必须是 16 字节，得到 ${k.length}`);
    return k;
  }
  const s = k.trim().replace(/^0x/i, '');
  if (s.length !== 32) {
    throw new Error(`authkey 必须是 32 位十六进制字符，得到 ${s.length} 位`);
  }
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    const b = parseInt(s.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(b)) throw new Error(`authkey 含非法字符`);
    out[i] = b;
  }
  return out;
}

function msgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 给 Promise 加超时；超时返回 null */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
    );
  });
}

/** 断开连接，但不让断连异常盖掉真正的错误 */
async function safeDisconnect(t: BandTransport): Promise<void> {
  try {
    await t.disconnect();
  } catch {
    /* 忽略：断连失败不影响结果 */
  }
}
