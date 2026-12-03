/**
 * 手机中继（方案 ②a）：手环的标准 BLE 心率服务 → 手机 → POST /api/health/stream
 *
 * ```
 * 小米手环11「心率广播」(0x180D / 0x2A37, notify)
 *     → @capacitor-community/bluetooth-le（只在 Capacitor 原生壳里有实现）
 *     → 本模块：解码 → 5 秒节流 → 环形缓冲(200) → 批量 POST(source='phone_relay')
 *     → apps/web 的 /api/health/stream → health_sample
 * ```
 *
 * ## 为什么放在 apps/web 而不是 apps/mobile
 * 壳用 `server.url` 直接加载跑在 PC 上的 Next 应用（见 docs/设备桥-手机中继方案.md §3），
 * 这段 JS 是**在 WebView 里执行的 web 代码**，Capacitor 的原生桥由壳注入，
 * 所以依赖与代码都得跟着 web 走；`@capacitor-community/bluetooth-le` 的**原生侧**
 * 则由 apps/mobile 的 `cap sync` 注册（两边都要有这个包，一边给类型/JS，一边给 Kotlin）。
 *
 * ## 三条硬规矩（都是被文档点名的）
 * 1. **桌面浏览器不假装能用**：能力探测必须是 `Capacitor.isNativePlatform()` 且插件真在，
 *    否则显式回「不可用（需在 App 内）」，让界面显示一个看得见的状态，绝不静默 no-op。
 * 2. **5 秒节流**：`health_sample` 的唯一键是 (user_id, device_id, metric, ts)，
 *    节流既是样本口径也是去重前提；一次 POST 上限 1000 条。
 * 3. **`source` 只能是 `phone_relay`**，不冒充设备桥的 `band_live`（数据来源要分得清）。
 *
 * `x-bridge-token` 不在源码里：它由用户在界面填一次，存进 `ash.band.relay` 本机偏好
 * （见 connection.ts），日志与错误信息里一律不带它。
 *
 * 界面那份「连接日志」只活到刷新；能被他从手机上带下来的证据在 `relay-diagnostics.ts`
 * （localStorage 镜像 + 导出时的上下文快照 + 复制兜底），那边同样只带 `tokenPresent` 一个布尔。
 * 下面这些 `log(..., stage, extra)` 的 stage/extra 只为诊断包服务，界面渲染的文本一字未改。
 *
 * 失败策略对齐 services/device-bridge/src/ingest.ts：整批重试一次，再失败就丢这批并累计
 * 丢弃数（实时心率的价值随时间衰减，积压无意义），丢弃数必须在界面上看得见。
 *
 * 这个文件**不依赖 React**：状态用一个最小的 subscribe/notify，UI 侧自己接
 * （与 lib/logic/store.ts 的约定同构，只是那份会 import react，这里要留给非 UI 代码也能用）。
 */

import {
  loadRelayPrefs,
  RELAY_DEVICE_ID_DEFAULT,
  RELAY_PREFS_DEFAULT,
  saveRelayPrefs,
  type RelayPrefs,
} from './connection';
import {
  HR_MEASUREMENT_UUID,
  HR_SERVICE_UUID,
  parseHeartRateMeasurement,
  type HeartRateMeasurement,
} from './hr-measurement';
import { relayDiagnostics, type DiagLevel } from './relay-diagnostics';
import { apiUrl, hasServer } from './server-base';

/* 协议常量与解码器在 hr-measurement.ts（纯逻辑、可被 node --test 直接跑）；
   这里原样转出去，让 UI 只认一个入口。 */
export { HR_MEASUREMENT_UUID, HR_SERVICE_UUID, parseHeartRateMeasurement };
export type { HeartRateMeasurement };

/* ------------------------------------------------------------------ */
/* 采样与上报口径                                                      */
/* ------------------------------------------------------------------ */

/** 采样口径：最多 5 秒一条（方案 §4 M1） */
export const SAMPLE_INTERVAL_MS = 5_000;
/** 环形缓冲上限：超了丢最旧的 */
export const BUFFER_MAX = 200;
/** 单次 POST 的样本上限（路由 schema 是 1..1000，这里留一半余量给同一批里的其他指标） */
export const BATCH_MAX = 500;
/** 缓冲区攒到这个条数就提前 flush，不必等定时 */
const FLUSH_TRIGGER = 60;
/** 定时 flush 间隔（桥那边是 20 秒，这里同量级） */
const FLUSH_INTERVAL_MS = 15_000;
/** 扫描窗口：12 秒足够覆盖手环 1~2 次广播周期 */
/** 扫描窗口（2026-10-19 从 12s 提到 20s：手环 11 广告包稀疏，12 秒常错过） */
const SCAN_WINDOW_MS = 20_000;
/** 日志上限 */
const LOG_MAX = 200;

/** 入库来源：新值，不与设备桥的 band_live 混用 */
export const RELAY_SOURCE = 'phone_relay';
const STREAM_PATH = '/api/health/stream';
const LIVE_PATH = '/api/health/live';

export type Capability = 'unknown' | 'available' | 'unavailable';

/** 扫描到的设备（这一份列表同时是"手环有没有在广播心率"的探针读数） */
export interface ScannedDevice {
  deviceId: string;
  name: string | null;
  rssi: number | null;
  /** 广播里带的服务 UUID；含 HR_SERVICE_UUID 才说明它确实在广播心率 */
  uuids: string[];
}

export interface RelaySample {
  metric: 'heart_rate';
  value: number;
  ts: number;
}

export interface RelayState {
  capability: Capability;
  /** 不可用的原因（可直接展示的那句人话） */
  capabilityReason: string | null;
  probing: boolean;
  scanning: boolean;
  /** 已连接（并订阅到 0x2A37）的设备 */
  deviceId: string | null;
  deviceLabel: string | null;
  notifying: boolean;
  /** 上报开关 */
  reporting: boolean;
  devices: ScannedDevice[];
  lastHr: number | null;
  lastHrAt: number | null;
  buffered: number;
  sentTotal: number;
  droppedTotal: number;
  flushCount: number;
  lastFlushAt: number | null;
  lastFlushError: string | null;
  /** 「最近入库」：由 /api/health/live 轮询回填，证明手机的数据真进了库 */
  ingestedAt: number | null;
  ingestedHr: number | null;
  ingestedCountLastHour: number | null;
  ingestedError: string | null;
  prefs: RelayPrefs;
  log: string[];
}

const INITIAL: RelayState = {
  capability: 'unknown',
  capabilityReason: null,
  probing: false,
  scanning: false,
  deviceId: null,
  deviceLabel: null,
  notifying: false,
  reporting: false,
  devices: [],
  lastHr: null,
  lastHrAt: null,
  buffered: 0,
  sentTotal: 0,
  droppedTotal: 0,
  flushCount: 0,
  lastFlushAt: null,
  lastFlushError: null,
  ingestedAt: null,
  ingestedHr: null,
  ingestedCountLastHour: null,
  ingestedError: null,
  // 偏好**不在模块初始化时读 localStorage**：那是服务端/客户端首帧不一致的坑
  // （与 features/band/* 里 `loadBandConfig()` 放 useEffect 的约定同一套），挂载后由 loadRelayPrefsIntoStore() 灌进来
  prefs: { ...RELAY_PREFS_DEFAULT },
  log: [],
};

/* ------------------------------------------------------------------ */
/* 最小 store（无 React）                                              */
/* ------------------------------------------------------------------ */

let state: RelayState = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<RelayState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export const relayStore = {
  get: (): RelayState => state,
  subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
  },
};

function log(line: string, stage = 'relay', extra?: Record<string, unknown>, level: DiagLevel = 'info'): void {
  // 日志会被渲染到界面上：任何带令牌的路径都不许往这里塞原文
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const next = [...state.log, `[${stamp}] ${line}`];
  if (next.length > LOG_MAX) next.splice(0, next.length - LOG_MAX);
  set({ log: next });
  // 界面上那份只活到刷新；诊断的环形缓冲 + localStorage 镜像才是能从手机上带走的证据
  // （extra 同样受"不许带令牌"这条约束，它是纯文本，脱敏由 relay-diagnostics 兜底）
  relayDiagnostics[level](stage, line, extra);
}

/* ------------------------------------------------------------------ */
/* BLE 插件装载（只在原生壳里动态导入，桌面浏览器连字节都不下载）        */
/* ------------------------------------------------------------------ */

type BleModule = typeof import('@capacitor-community/bluetooth-le');
type CapacitorModule = typeof import('@capacitor/core');

let bleCache: Promise<BleModule | null> | null = null;
let coreCache: Promise<CapacitorModule | null> | null = null;

function loadCapacitorCore(): Promise<CapacitorModule | null> {
  coreCache ??= import('@capacitor/core').catch(() => null);
  return coreCache;
}

function loadBle(): Promise<BleModule | null> {
  bleCache ??= import('@capacitor-community/bluetooth-le').catch(() => null);
  return bleCache;
}

/** 服务端渲染 / 桌面浏览器都拿不到原生平台，这里统一返回 false */
async function isNativeShell(): Promise<boolean> {
  const core = await loadCapacitorCore();
  if (!core) return false;
  try {
    return core.Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * 能力探测：`isNativePlatform()` 且 BLE 插件真能取到实现，才算可用。
 * 不可用时必须给出一句能显示的 reason（规矩 1：不许静默 no-op）。
 */
export async function probeRelayCapability(): Promise<Capability> {
  set({ probing: true });
  try {
    if (typeof window === 'undefined') {
      relayDiagnostics.warn('probe', '没有 window（服务端渲染），能力探测无从谈起');
      set({ capability: 'unavailable', capabilityReason: '不可用（需在 App 内）：当前不在浏览器/壳的运行环境里' });
      return 'unavailable';
    }
    const native = await isNativeShell();
    // 诊断包里的「平台」：Capacitor 壳和桌面浏览器的失败完全是两种病，先分诊
    relayDiagnostics.setContext({ platform: native ? 'capacitor' : 'browser' });
    if (!native) {
      relayDiagnostics.warn('probe', 'isNativePlatform() 为否：桌面浏览器没有 BLE，这条链路注定跑不通');
      set({ capability: 'unavailable', capabilityReason: '不可用（需在 App 内）：桌面浏览器没有 BLE，请用出包后的 Android 壳打开' });
      return 'unavailable';
    }
    const ble = await loadBle();
    relayDiagnostics.setContext({ blePluginLoaded: ble != null });
    if (!ble) {
      relayDiagnostics.error('probe', '原生壳在，但 @capacitor-community/bluetooth-le 的 JS/原生实现取不到');
      set({ capability: 'unavailable', capabilityReason: '不可用：壳里没有 @capacitor-community/bluetooth-le 的原生实现（重跑 npx cap sync android 再出包）' });
      return 'unavailable';
    }
    await ble.BleClient.initialize({ androidNeverForLocation: true });
    const enabled = await ble.BleClient.isEnabled().catch(() => false);
    relayDiagnostics.setContext({ bleEnabled: enabled === true });
    if (!enabled) {
      // 现有链路只调 isEnabled()，没调 checkPermissions()：权限这一栏在包里就是"未采集"
      relayDiagnostics.warn('probe', 'initialize() 过了但 isEnabled() 为否：蓝牙没打开');
      set({ capability: 'available', capabilityReason: '蓝牙没打开：系统设置里开一下蓝牙再扫' });
      return 'available';
    }
    relayDiagnostics.info('probe', '能力探测通过：原生壳 + 插件在 + initialize 成功 + 蓝牙已打开', {
      androidNeverForLocation: true,
    });
    set({ capability: 'available', capabilityReason: null });
    return 'available';
  } catch (err) {
    // 权限被拒 / 适配器不可用都走这里：把原因显示出来，不要只留个"未开始"
    relayDiagnostics.captureError('probe', err);
    set({ capability: 'unavailable', capabilityReason: `不可用：${messageOf(err)}` });
    return 'unavailable';
  } finally {
    set({ probing: false });
  }
}

/* ------------------------------------------------------------------ */
/* 扫描 / 连接 / 订阅                                                   */
/* ------------------------------------------------------------------ */

let scanTimer: ReturnType<typeof setTimeout> | null = null;

export function updateRelayPrefs(patch: Partial<RelayPrefs>): void {
  set({ prefs: saveRelayPrefs(patch) });
}

/** 扫一次：结果按 deviceId 去重、按信号强度排序；到 SCAN_WINDOW_MS 自动停 */
export async function startRelayScan(): Promise<void> {
  const ble = await loadBle();
  if (!ble || (await probeRelayCapability()) !== 'available') {
    log('扫描没启动：' + (state.capabilityReason ?? 'BLE 不可用'), 'scan', undefined, 'warn');
    return;
  }
  set({ scanning: true, devices: [] });
  const { namePrefix, onlyHeartRateService } = state.prefs;
  log(`开始扫描${onlyHeartRateService ? '（只看了广播 0x180D 的）' : '（不过滤服务，用来验证手环到底有没有在广播心率）'}`, 'scan', {
    onlyHeartRateService,
    namePrefix: namePrefix || null,
    windowMs: SCAN_WINDOW_MS,
  });
  // 过滤器这一栏是解读"扫到 0 台"的第一线索：开着 180D 过滤扫不到，和没广播扫不到是两回事
  relayDiagnostics.setContext({
    scanFilter: `services=${onlyHeartRateService ? '0x180D' : '不设'} namePrefix=${namePrefix || '不设'} 窗口=${SCAN_WINDOW_MS / 1000}s`,
  });

  const seen = new Map<string, ScannedDevice>();
  const onResult = (result: import('@capacitor-community/bluetooth-le').ScanResult) => {
    const deviceId = result.device?.deviceId;
    if (!deviceId) return;
    const prev = seen.get(deviceId);
    const entry: ScannedDevice = {
      deviceId,
      name: result.localName ?? result.device.name ?? prev?.name ?? null,
      rssi: typeof result.rssi === 'number' ? result.rssi : (prev?.rssi ?? null),
      uuids: result.uuids ?? prev?.uuids ?? [],
    };
    seen.set(deviceId, entry);
    const devices = [...seen.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
    set({ devices });
  };

  try {
    await ble.BleClient.requestLEScan(
      {
        // 过滤器只影响"扫到谁"：关掉 onlyHeartRateService 时不设 services，
        // 这样没广播 180D 的手环也会现身（但连上后订阅会明确失败），探针才有说服力。
        ...(onlyHeartRateService ? { services: [HR_SERVICE_UUID] } : {}),
        ...(namePrefix ? { namePrefix } : {}),
        // 同 ble-scan.ts：手环 11 的广播又短又少，必须收全量 + 最高占空比（2026-10-19）
        allowDuplicates: true,
        scanMode: 2, // SCAN_MODE_LOW_LATENCY
      },
      onResult,
    );
  } catch (err) {
    relayDiagnostics.captureError('scan', err);
    set({ scanning: false });
    log(`扫描失败：${messageOf(err)}`, 'scan', undefined, 'error');
    return;
  }

  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    void stopRelayScan('扫描窗口结束');
    const devices = state.devices;
    const withHr = devices.filter((d) => d.uuids.includes(HR_SERVICE_UUID)).length;
    log(
      `扫到 ${devices.length} 台设备；带 0x180D 的 ${withHr} 台`,
      'scan',
      { devices: devices.length, withHeartRateService: withHr },
      withHr === 0 ? 'warn' : 'info',
    );
  }, SCAN_WINDOW_MS);
}

export async function stopRelayScan(reason = '手动停止扫描'): Promise<void> {
  if (scanTimer) {
    clearTimeout(scanTimer);
    scanTimer = null;
  }
  if (!state.scanning) return;
  set({ scanning: false });
  const ble = await loadBle();
  await ble?.BleClient.stopLEScan().catch(() => undefined);
  // 扫描结果必须在这里落一次（2026-10-18 真机报告教训：一键测试走的是"扫到就停"，
  // 原来只有 12 秒窗口到点那条路径才写 lastScanCounts，于是报告里永远显示「未采集」）。
  recordScanCounts();
  log(reason, 'scan');
}

/** 把本轮扫描结果写进诊断上下文（两条停止路径共用，绝不重复写两份口径） */
function recordScanCounts(): void {
  const devices = state.devices;
  const withHr = devices.filter((d) => d.uuids.includes(HR_SERVICE_UUID)).length;
  relayDiagnostics.setContext({
    lastScanCounts: { devices: devices.length, withHeartRateService: withHr },
    lastScanDevices: devices
      .slice(0, 8)
      .map((d) => `${d.name ?? '（无名）'} · ${d.deviceId} · ${d.rssi ?? '—'}dBm`),
  });
}

/** 点设备名连接；成功后自动订阅 0x2A37（不做 requestMtu，心率帧就 2~19 字节，用不着） */
export async function connectRelayDevice(device: ScannedDevice): Promise<void> {
  const ble = await loadBle();
  if (!ble) {
    relayDiagnostics.setContext({ blePluginLoaded: false });
    log('连接失败：BLE 插件不可用', 'connect', undefined, 'error');
    return;
  }
  await stopRelayScan('连接前先停扫');
  set({ deviceId: device.deviceId, deviceLabel: device.name ? `${device.name} · ${device.deviceId}` : device.deviceId });
  relayDiagnostics.setContext({
    connectedDevice: { deviceId: device.deviceId, label: device.name ?? null },
    subscribed: false,
  });

  log(`步骤 1/2：连接 ${device.deviceId}`, 'connect', { rssi: device.rssi, uuids: device.uuids.length });
  try {
    await ble.BleClient.connect(device.deviceId, (gone) => {
      if (state.deviceId !== gone) return;
      log('链路断了（手环休眠/被 Mi Fitness 抢回去/走远了），已停止上报', 'connect', { deviceId: gone }, 'warn');
      // 同样保留 connectedDevice / gattServices / framesReceived 作为"这一轮真连上过"的证据
      relayDiagnostics.setContext({ disconnected: true, lastDisconnectAt: Date.now() });
      set({ notifying: false, reporting: false });
    });
  } catch (err) {
    relayDiagnostics.captureError('connect', err, { deviceId: device.deviceId });
    log(`步骤 1/2 连接失败：${messageOf(err)}`, 'connect', undefined, 'error');
    set({ deviceId: null, deviceLabel: null });
    relayDiagnostics.setContext({ connectedDevice: null, connectFailed: true });
    return;
  }

  // 服务发现结果只用来把"没广播 180D"这类问题定位到具体一步
  const services = await ble.BleClient.getServices(device.deviceId).catch(() => []);
  const hasHrs = services.some((s) => String(s.uuid).toLowerCase() === HR_SERVICE_UUID);
  relayDiagnostics.setContext({ gattServices: services.map((s) => String(s.uuid)) });
  // 0x180D 是手环的常驻服务（真机 dump：未绑定态也在），所以这里只能说"服务找到了"，
  // 不能说"心率广播开着"——那要看后面有没有 0x2A37 通知帧。
  log(
    hasHrs ? '已确认服务 0x180D（是否真在广播心率要看有没有心率帧）' : '警告：连上了但没发现 0x180D',
    'connect',
    { discovered: services.length, hasHeartRateService: hasHrs },
    hasHrs ? 'info' : 'warn',
  );

  log('步骤 2/2：订阅 0x2A37 通知', 'subscribe');
  firstFrameLogged = false; // 每条链路各自记一次"第一帧"
  try {
    await ble.BleClient.startNotifications(device.deviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID, onHeartRate);
    set({ notifying: true });
    relayDiagnostics.setContext({ subscribed: true });
    log('已订阅，等第一帧心率', 'subscribe');
    // 2026-10-18 真机：订阅后一直"等第一帧"却不报错，用户根本不知道要手环开「Share HR」。
    // 180D 服务是手环 GATT 的**常驻服务**（真机 dump 确认未绑定时也在），所以
    // "已确认服务 0x180D" 只能证明服务存在，**不能证明手环在做心率广播**。
    // 12 秒收不到帧就给一条可执行的提示（只提示一次，收到帧就取消）。
    scheduleNoFrameHint(device.deviceId);
  } catch (err) {
    relayDiagnostics.captureError('subscribe', err, { deviceId: device.deviceId });
    set({ notifying: false });
    relayDiagnostics.setContext({ subscribed: false });
    log(`步骤 2/2 订阅失败：${messageOf(err)}`, 'subscribe', undefined, 'error');
  }
}

/** 订阅后 12 秒还收不到心率帧时的定时器（收到帧/断开就取消） */
let noFrameHintTimer: ReturnType<typeof setTimeout> | null = null;

function cancelNoFrameHint(): void {
  if (noFrameHintTimer) {
    clearTimeout(noFrameHintTimer);
    noFrameHintTimer = null;
  }
}

function scheduleNoFrameHint(deviceId: string): void {
  cancelNoFrameHint();
  noFrameHintTimer = setTimeout(() => {
    noFrameHintTimer = null;
    if (state.deviceId !== deviceId) return;
    if (framesReceived > 0) return;
    log(
      '12 秒内没收到任何心率帧：0x180D 是手环的常驻服务，能看到它不代表手环在「广播心率」。' +
        '请在手环 设置 → Share HR / 心率共享 → 开启（开关打开后手环屏幕会提示正在共享），' +
        '再回这里断开重连一次；也不用在手机系统蓝牙里配对。',
      'subscribe',
      { deviceId, framesReceived, waitedMs: 12_000 },
      'warn',
    );
  }, 12_000);
}

export async function disconnectRelayDevice(): Promise<void> {
  const ble = await loadBle();
  const deviceId = state.deviceId;
  cancelNoFrameHint();
  stopFlushTimer();
  if (deviceId && ble) {
    await ble.BleClient.stopNotifications(deviceId, HR_SERVICE_UUID, HR_MEASUREMENT_UUID).catch(() => undefined);
    await ble.BleClient.disconnect(deviceId).catch(() => undefined);
  }
  buffer.length = 0;
  set({ deviceId: null, deviceLabel: null, notifying: false, reporting: false, buffered: 0 });
  // ⚠️ 不在这里把 connectedDevice/subscribed 清空：一键测试是「连上→取数→断开→再生成报告」，
  // 清掉就等于把"刚才到底连了谁、订阅成功没有"这些唯一证据删掉（2026-10-18 真机报告里
  // 整段显示「未采集」，正是这个原因）。只记录"结束时已断开"这一事实。
  relayDiagnostics.setContext({ lastDisconnectAt: Date.now(), disconnected: true });
  log('已断开', 'connect');
}

/* ------------------------------------------------------------------ */
/* 节流：5 秒最多一条（同时是入库去重的前提）                             */
/* ------------------------------------------------------------------ */

const buffer: RelaySample[] = [];
let lastEmitAt = 0;
/** 订阅回调真收到过几帧（解出心率才算）：这是"链路通了没"的第一手证据 */
let framesReceived = 0;
let firstFrameLogged = false;

function onHeartRate(value: DataView): void {
  const parsed = parseHeartRateMeasurement(value);
  if (!parsed) return;
  framesReceived += 1;
  cancelNoFrameHint();
  if (!firstFrameLogged) {
    firstFrameLogged = true;
    // 只记第一帧：每帧都记会把 400 条环形缓冲在几分钟内冲满，把有用行挤掉
    relayDiagnostics.info(
      'subscribe',
      `第一帧 0x2A37 解出来了：${parsed.heartRate} 次/分（${value.byteLength} 字节，RR ${parsed.rrIntervalCount} 个）`,
    );
  }
  const now = Date.now();
  set({ lastHr: parsed.heartRate, lastHrAt: now });
  if (!state.reporting) return;
  if (now - lastEmitAt < SAMPLE_INTERVAL_MS) return;
  lastEmitAt = now;
  pushSample({ metric: 'heart_rate', value: parsed.heartRate, ts: now });
}

/** 环形缓冲：满了丢最旧的，并把丢弃数计进去（界面上看得见） */
function pushSample(sample: RelaySample): void {
  buffer.push(sample);
  if (buffer.length > BUFFER_MAX) {
    const overflow = buffer.length - BUFFER_MAX;
    buffer.splice(0, overflow);
    set({ droppedTotal: state.droppedTotal + overflow });
    log(`缓冲满了 ${BUFFER_MAX} 条，丢掉最旧的 ${overflow} 条`, 'buffer', { dropped: overflow }, 'warn');
  }
  set({ buffered: buffer.length });
  if (buffer.length >= FLUSH_TRIGGER) void flushRelayBuffer();
}

/* ------------------------------------------------------------------ */
/* 上报：批量 POST，整批重试一次，再失败就丢并计数                        */
/* ------------------------------------------------------------------ */

let flushTimer: ReturnType<typeof setInterval> | null = null;
let flushing: Promise<void> | null = null;
/** 发出去但失败的 HTTP 尝试次数（含重试那一次）：和"丢弃条数"分开看才知道是网络还是配额 */
let httpFailures = 0;

function startFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => void flushRelayBuffer(), FLUSH_INTERVAL_MS);
}
function stopFlushTimer(): void {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
}

/**
 * 当前是不是「本地打包壳」（界面打包进 APK，没有同源 `/api`）。
 *
 * Capacitor 本地壳默认 `https://localhost`（androidScheme 的 https）或 `capacitor://localhost`；
 * 网页端即使在本机开发也是 `http://localhost:3000`，不能被误判成离线。
 */
function isLocalShellOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const { protocol, hostname } = window.location;
    if (protocol === 'capacitor:' || protocol === 'ionic:') return true;
    return protocol === 'https:' && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/**
 * 离线模式：没填「数据服务器地址」，而且当前是本地打包壳（没有同源 /api）。
 *
 * 网页端（同源 Next、有 /api）**不算离线**：那里没有 base 也能用相对路径照旧上报。
 * 本地壳里没配后端时，心率只在本机显示、不尝试上传——否则每次 flush 都会报"上传失败"，
 * 把"没配置"包装成"坏了"。
 */
export function isRelayOffline(prefs: RelayPrefs = state.prefs): boolean {
  if (prefs.ingestBase.trim()) return false;
  if (hasServer()) return false;
  return isLocalShellOrigin();
}

/**
 * 上报的落点。
 *
 * 优先级：本机中继偏好里的 `ingestBase`（历史逃生口）> 数据服务器基址（server-base）
 * > 网页同源相对路径 > 本地壳离线（null，不上报）。
 */
export function resolveStreamUrl(prefs: RelayPrefs = state.prefs): string | null {
  if (typeof window === 'undefined') return null;
  const ingestBase = prefs.ingestBase.trim().replace(/\/+$/, '');
  if (ingestBase) return `${ingestBase}${STREAM_PATH}`;
  if (isRelayOffline(prefs)) return null;
  return apiUrl(STREAM_PATH);
}

/** 查「最近入库」的落点；离线模式返回 null，调用方直接跳过请求 */
function resolveLiveUrl(prefs: RelayPrefs = state.prefs): string | null {
  if (typeof window === 'undefined') return null;
  if (isRelayOffline(prefs)) return null;
  return apiUrl(`${LIVE_PATH}?metric=heart_rate`);
}

export async function startRelayReporting(): Promise<void> {
  if (!state.notifying) {
    log('还不能上报：先扫到设备并连上（没订阅到 0x2A37 就没有心率）', 'report', undefined, 'warn');
    return;
  }
  if (isRelayOffline()) {
    // 离线不是故障：只在本机显示，不启动 flush 定时器、不发任何 POST
    set({ reporting: false, lastFlushError: null, ingestedError: null });
    log('离线模式：未配置数据服务器，心率只在本机显示，不上传', 'report');
    return;
  }
  if (!state.prefs.bridgeToken) {
    log('还不能上报：没填 x-bridge-token（界面里填一次，只存本机）', 'report', undefined, 'warn');
    set({ lastFlushError: '缺少 x-bridge-token' });
    return;
  }
  if (!resolveStreamUrl()) {
    log('还不能上报：壳当前加载的是本地兜底页，请填写上报地址（http://<局域网 IP>:<端口>）', 'report', undefined, 'warn');
    set({ lastFlushError: '上报地址不可用' });
    return;
  }
  lastEmitAt = 0;
  set({ reporting: true, lastFlushError: null });
  startFlushTimer();
  log(
    `开始上报：deviceId=${state.prefs.deviceId || RELAY_DEVICE_ID_DEFAULT} source=${RELAY_SOURCE} 每 ${SAMPLE_INTERVAL_MS / 1000} 秒一条`,
    'report',
    // 这里刻意只放 deviceId/落点，不放任何请求头：令牌不进日志这条规矩对诊断包同样成立
    { deviceId: state.prefs.deviceId || RELAY_DEVICE_ID_DEFAULT, source: RELAY_SOURCE, url: resolveStreamUrl() },
  );
}

export async function stopRelayReporting(): Promise<void> {
  set({ reporting: false });
  stopFlushTimer();
  await flushRelayBuffer();
  log(`已停止上报（缓冲里剩余 ${buffer.length} 条已尽力送出）`, 'report');
}

/** 幂等：同一批在途时不重复发 */
export function flushRelayBuffer(): Promise<void> {
  flushing ??= doFlush().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function doFlush(): Promise<void> {
  if (buffer.length === 0) return;
  if (isRelayOffline()) {
    // 离线模式不该走到这里（不会起定时器），防御性兜底：清掉"上传失败"这类吓人的错误
    set({ ingestedError: null });
    return;
  }
  const url = resolveStreamUrl();
  const token = state.prefs.bridgeToken;
  if (!url || !token) {
    // 这批留在缓冲没发出去：界面已有 lastFlushError，诊断包要的是"哪一路缺了"
    relayDiagnostics.warn('report', `整批没发出：${url ? '缺 x-bridge-token' : '缺可用的上报地址'}`, {
      buffered: buffer.length,
      url: url ?? null,
    });
    set({ lastFlushError: url ? '缺少 x-bridge-token' : '缺少可用的上报地址' });
    return;
  }
  const batch = buffer.splice(0, BATCH_MAX);
  set({ buffered: buffer.length });

  const body = JSON.stringify({
    deviceId: state.prefs.deviceId.trim() || RELAY_DEVICE_ID_DEFAULT,
    source: RELAY_SOURCE,
    samples: batch,
  });

  const send = async (): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bridge-token': token },
      body,
      signal: AbortSignal.timeout(15_000),
    });

  try {
    const res = await send();
    if (!res.ok) throw new Error(`HTTP ${res.status}：${(await res.text()).slice(0, 160)}`);
    recordSent(batch.length);
  } catch (err) {
    // 只重试整批一次（与桥的 Ingester 同一策略），再失败就丢
    httpFailures += 1;
    relayDiagnostics.captureError('report', err, { attempt: 'first', count: batch.length, url });
    log(`上报失败，重试整批 ${batch.length} 条：${messageOf(err)}`, 'report', { count: batch.length, url }, 'warn');
    try {
      const retry = await send();
      if (!retry.ok) throw new Error(`HTTP ${retry.status}：${(await retry.text()).slice(0, 160)}`);
      recordSent(batch.length);
    } catch (err2) {
      httpFailures += 1;
      relayDiagnostics.captureError('report', err2, { attempt: 'retry', count: batch.length, url });
      set({
        droppedTotal: state.droppedTotal + batch.length,
        lastFlushError: messageOf(err2),
        lastFlushAt: Date.now(),
      });
      log(`重试仍失败，丢弃 ${batch.length} 条：${messageOf(err2)}`, 'report', { count: batch.length, url }, 'error');
    }
  }
}

function recordSent(count: number): void {
  set({
    sentTotal: state.sentTotal + count,
    flushCount: state.flushCount + 1,
    lastFlushAt: Date.now(),
    lastFlushError: null,
  });
  log(`已上报 ${count} 条（累计 ${state.sentTotal}）`, 'report', { count, total: state.sentTotal, flushCount: state.flushCount });
}

/* ------------------------------------------------------------------ */
/* M2：查"手机的数据进库了没"（GET /api/health/live，只在卡片活着时轮）    */
/* ------------------------------------------------------------------ */

export interface LiveHeartRate {
  hr: number | null;
  ts: number | null;
  source: string | null;
  deviceId: string | null;
  countLastHour: number;
  dataSource: 'database' | 'demo';
}

export async function fetchLiveHeartRate(): Promise<LiveHeartRate | null> {
  if (typeof window === 'undefined') return null;
  const url = resolveLiveUrl();
  if (!url) {
    // 离线模式：没有后端就没有"最近入库"这回事，不把它显示成错误
    if (state.ingestedError != null) set({ ingestedError: null });
    return null;
  }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      const message = body?.error?.message ?? `HTTP ${res.status}`;
      // 60 秒一轮的轮询：只在"和上次不一样"时记，否则诊断包会被同一个错误刷满
      if (message !== state.ingestedError) {
        relayDiagnostics.warn('ingest', `查"最近入库"失败：${message}`, { status: res.status });
      }
      set({ ingestedError: message });
      return null;
    }
    const wrapped = (await res.json()) as { data: LiveHeartRate };
    const data = wrapped.data;
    if (data.countLastHour !== state.ingestedCountLastHour || state.ingestedError != null) {
      relayDiagnostics.info('ingest', `库里回话了：hr=${data.hr} 最近 1 小时 ${data.countLastHour} 条`, {
        source: data.source,
        deviceId: data.deviceId,
        dataSource: data.dataSource,
      });
    }
    set({
      ingestedAt: data.ts,
      ingestedHr: data.hr,
      ingestedCountLastHour: data.countLastHour,
      ingestedError: null,
    });
    return data;
  } catch (err) {
    if (messageOf(err) !== state.ingestedError) relayDiagnostics.captureError('ingest', err);
    set({ ingestedError: messageOf(err) });
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * 挂载后把本机偏好读进 store（卡片 mount 时调一次）。
 * 令牌在这里只进内存与界面输入框，不进日志、不进 URL、不进仓库。
 */
export function loadRelayPrefsIntoStore(): RelayPrefs {
  const prefs = loadRelayPrefs();
  set({ prefs });
  relayDiagnostics.info('prefs', '本机偏好读回来了', {
    // 逐字段列出来（都是能安全示人的）；令牌只以"填没填"的形式出现，值交给脱敏兜底
    deviceId: prefs.deviceId,
    namePrefix: prefs.namePrefix || null,
    onlyHeartRateService: prefs.onlyHeartRateService,
    ingestBase: prefs.ingestBase || null,
    bridgeTokenPresent: prefs.bridgeToken.length > 0,
  });
  return prefs;
}

/* ------------------------------------------------------------------ */
/* 接线：把"此刻的真实状态"接给诊断包                                     */
/* ------------------------------------------------------------------ */

/**
 * 注册只往诊断模块塞两个闭包，**不读 localStorage**（模块初始化时读它会首帧不一致），
 * 所以放模块作用域是安全的。
 *
 * - `setLiveContext`：计数、deviceId、订阅状态这类活值在**导出那一刻**才求值，
 *   免得每个 set() 站点都要记得同步一遍（漏一个就是过期数据，比没有更坏）。
 * - `setSecretProvider`：只告诉诊断模块"令牌在哪"，用途是把它从任何文本里洗掉；
 *   诊断包里永远只有 `tokenPresent` 一个布尔，值本身一个字符都不出现。
 */
relayDiagnostics.setLiveContext(() => ({
  deviceId: state.prefs.deviceId.trim() || RELAY_DEVICE_ID_DEFAULT,
  source: RELAY_SOURCE,
  sampleIntervalMs: SAMPLE_INTERVAL_MS,
  ingestUrl: resolveStreamUrl() ?? undefined,
  connectedDevice: state.deviceId ? { deviceId: state.deviceId, label: state.deviceLabel } : null,
  subscribed: state.notifying,
  framesReceived,
  counters: {
    sentTotal: state.sentTotal,
    droppedTotal: state.droppedTotal,
    bufferedNow: state.buffered,
    httpFailures,
  },
}));
relayDiagnostics.setSecretProvider(() => state.prefs.bridgeToken);
