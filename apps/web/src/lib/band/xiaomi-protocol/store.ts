/**
 * 小米私有协议（手机 App 直连）的 store：极简 subscribe/notify，**不 import React**。
 *
 * 与 `phone-relay.ts` 同一套约定：状态用最小订阅（UI 用 useSyncExternalStore 接），
 * 日志只活到刷新，能从手机带走的证据在 `diagnostics.ts`（localStorage 镜像 +
 * 导出时的上下文快照 + 复制兜底）。
 *
 * 硬规矩：
 * 1. **桌面浏览器不假装能用**：`probeCapability()` 不可用时把「需在 App 内」写进
 *    `capabilityReason`，连接动作直接拒绝并给可读原因，绝不静默 no-op。
 * 2. **authkey 只在本机**：快照里只有 `prefs.authKeySet` 布尔 + 设备字段，
 *    **不含 authkey 明文**；日志/诊断包里同样只有布尔。
 * 3. 协议流程全在 `session.ts`（与 device-bridge 语义对齐）；store 只做编排与状态。
 */
import { XIAOMI_SCAN_WINDOW_MS, probeBleCapability, scanBands, stopBandScan } from './ble-scan.ts';
import { xiaomiDiagnostics, type XiaomiDiagCopyResult } from './diagnostics.ts';
import {
  loadXiaomiPrefs,
  saveXiaomiPrefs,
  summarizeXiaomiPrefs,
  type XiaomiPrefs,
  type XiaomiPrefsSummary,
} from './prefs.ts';
import { XiaomiBindingSession } from './binding.ts';
import { BINDING_DEFAULTS, createDefaultUserId, deriveAppDeviceId, type BindingStep } from '@ash/band-protocol';
import { XiaomiPhoneSession } from './session.ts';
import {
  createCapacitorBleTransport,
  type CapacitorBleTransport,
  type XiaomiGattDumpService,
} from './transport.ts';
import { XIAOMI_SYNC_IDLE } from './types.ts';
import type {
  XiaomiAuthStep,
  XiaomiBasicSnapshot,
  XiaomiCapability,
  XiaomiGattSnapshot,
  XiaomiLogLevel,
  XiaomiScannedDevice,
  XiaomiSessionEvent,
  XiaomiSessionState,
  XiaomiSyncState,
} from './types.ts';

/** 界面日志上限 */
const LOG_MAX = 200;

/**
 * 界面状态 = 会话状态 + `error`：
 * 会话本身与 device-bridge 一致（`SessionState` 只有 idle/connecting/authenticating/
 * ready/closed），store 在连接/认证失败时把界面状态落成 `error`，让 UI 能区分
 * "主动断开"和"连失败了"。
 */
export type XiaomiUiState = XiaomiSessionState | 'error';

/** 取证帧统计（界面显示 tx/rx；详细 ch1/ch5 在诊断包里也有一份） */
export interface XiaomiCaptureFrameCounts {
  tx: number;
  rx: number;
  ch1: number;
  ch5: number;
  /** 当前池内可导出帧数（上限 400） */
  size: number;
}

/** store 快照（UI 只认这个形状；改字段要同步通知 protocol-ui） */
export interface XiaomiSnapshot {
  capability: XiaomiCapability;
  /** 不可用/需要注意的原因（可直接展示）；null = 没问题 */
  capabilityReason: string | null;
  probing: boolean;
  scanning: boolean;
  /** 最近一次扫描结果（按 RSSI 降序） */
  devices: XiaomiScannedDevice[];
  /** 当前/上次连接的设备（保留 name/rssi 供顶部显示；断开后不清空） */
  device: XiaomiScannedDevice | null;
  /** 本次连接实际选中的 GATT；未连接/挑选失败为 null */
  gatt: XiaomiGattSnapshot | null;
  state: XiaomiUiState;
  /** 认证进度 0..3（3=ready；认证失败时停在失败的那一步） */
  authStep: XiaomiAuthStep;
  lastHr: number | null;
  lastHrAt: number | null;
  lastBasic: XiaomiBasicSnapshot | null;
  /** 今天可同步的 fitness id 数值列表 */
  todayIds: number[];
  sync: XiaomiSyncState;
  /** 取证帧统计（认证三步全过后才开始计数） */
  captureFrames: XiaomiCaptureFrameCounts;
  log: string[];
  error: string | null;
  /** 本机偏好摘要（**不含 authkey 明文**；界面只用 authKeySet 显示「已保存」） */
  prefs: XiaomiPrefsSummary;
  /** authkey 填没填（等价 prefs.authKeySet，方便 UI 直接读） */
  authKeySet: boolean;
  /**
   * 本地绑定进度（0=未开始 … 5=完成）。
   * 与 authStep 是两件事：authStep 是"用已有 authkey 认证"的进度，
   * bindStep 是"还没有 authkey、正在现场协商"的进度。
   */
  bindStep: BindingStep;
  /** 绑定当前步骤的人话说明（进度条下方展示） */
  bindDetail: string | null;
}

const NO_FRAMES: XiaomiCaptureFrameCounts = { tx: 0, rx: 0, ch1: 0, ch5: 0, size: 0 };

const INITIAL: XiaomiSnapshot = {
  capability: 'unknown',
  capabilityReason: null,
  probing: false,
  scanning: false,
  devices: [],
  device: null,
  gatt: null,
  state: 'idle',
  authStep: 0,
  lastHr: null,
  lastHrAt: null,
  lastBasic: null,
  todayIds: [],
  sync: { ...XIAOMI_SYNC_IDLE },
  captureFrames: { ...NO_FRAMES },
  log: [],
  error: null,
  // 偏好**不在模块初始化时读 localStorage**（服务端/客户端首帧不一致的坑）；
  // 挂载后 probeCapability() 会读一次，连接/保存时也会重新读
  prefs: { authKeySet: false },
  authKeySet: false,
  bindStep: 0,
  bindDetail: null,
};

/* ------------------------------------------------------------------ */
/* 最小 store（无 React）                                              */
/* ------------------------------------------------------------------ */

let state: XiaomiSnapshot = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<XiaomiSnapshot>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const xiaomiStore = {
  get: (): XiaomiSnapshot => state,
  subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  },
};

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function log(line: string, stage = 'xiaomi', extra?: Record<string, unknown>, level: XiaomiLogLevel = 'info'): void {
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const next = [...state.log, `[${stamp}] ${line}`];
  if (next.length > LOG_MAX) next.splice(0, next.length - LOG_MAX);
  set({ log: next });
  // authkey 永不出现在这里：调用方只带 authKeySet 这类布尔/设备字段
  xiaomiDiagnostics[level](stage, line, extra);
}

/** 把本机偏好读进 store（只放摘要：authKeySet + deviceId/deviceName，不含 authkey 明文） */
function refreshPrefs(): XiaomiPrefsSummary {
  const summary = summarizeXiaomiPrefs();
  set({ prefs: summary, authKeySet: summary.authKeySet });
  return summary;
}

/* ------------------------------------------------------------------ */
/* 当前会话（模块级单例；动作都通过它）                                  */
/* ------------------------------------------------------------------ */

let activeSession: XiaomiPhoneSession | null = null;
/** 正在进行的本地绑定会话（同一时刻只允许一个） */
let bindingSession: XiaomiBindingSession | null = null;
let activeTransport: CapacitorBleTransport | null = null;

/**
 * 最近一次连接的 GATT 现场缓存（真机 2026-10-17 报告的关键教训）：
 * 连接/认证失败后 `activeTransport` 会被清空、`disconnect()` 也会跑，
 * 但诊断包仍必须能回答"这次到底选了哪个家族/特征、写失败在哪一帧"。
 * 因此 dump / pick 在连接阶段就缓存下来，不随会话清理而丢。
 */
let lastGattDump: XiaomiGattDumpService[] | null = null;
let lastGattPick: XiaomiGattSnapshot | null = null;
/**
 * 缓存对应的 deviceId。只允许**同一只手环的重连**复用缓存：换设备才清，
 * 避免把两只手环的现场混在一起。
 *
 * 真机教训（2026-10-17 报告）：一次"仅私有协议"测试里第 1 次连接拿到了 GATT 并发了
 * `L1StartReq`，第 2 次重连在 `BleClient.connect` 就超时（还没到 getServices）。
 * 旧代码在每次连接开头无条件 `lastGattDump = null` + `setContext({gatt:null})`，
 * 于是第 2 次的空值把第 1 次的现场整个抹掉，报告里只剩「未采集」——正好丢掉了
 * 唯一能定位问题的证据。空值不能覆盖已有现场。
 */
let lastGattDeviceId: string | null = null;

function readCaptureFrames(): XiaomiCaptureFrameCounts {
  const session = activeSession;
  if (!session) return { ...NO_FRAMES };
  const stats = session.captureStats();
  return { tx: stats.tx, rx: stats.rx, ch1: stats.ch1, ch5: stats.ch5, size: stats.size };
}

function syncCaptureFrames(): void {
  const next = readCaptureFrames();
  const prev = state.captureFrames;
  if (
    next.tx !== prev.tx ||
    next.rx !== prev.rx ||
    next.ch1 !== prev.ch1 ||
    next.ch5 !== prev.ch5 ||
    next.size !== prev.size
  ) {
    set({ captureFrames: next });
  }
}

function handleSessionEvent(event: XiaomiSessionEvent): void {
  switch (event.type) {
    case 'status':
      set({ state: event.state });
      if (event.state === 'closed' || event.state === 'idle') syncCaptureFrames();
      break;
    case 'auth-step':
      set({ authStep: event.step });
      log(`认证 ${event.step}/3：${event.detail}`, 'auth');
      break;
    case 'basic-data': {
      const heartRate = event.data.heartRate ?? null;
      set({
        lastBasic: { ...event.data, ts: event.ts },
        ...(heartRate != null ? { lastHr: heartRate, lastHrAt: event.ts } : {}),
      });
      syncCaptureFrames();
      break;
    }
    case 'sport-status':
      // 运动状态目前不进快照（界面不需要）；留给诊断包/日志排错
      xiaomiDiagnostics.info('sport', `运动状态：已进行 ${event.durationSec}s${event.paused ? '（暂停）' : ''}`);
      syncCaptureFrames();
      break;
    case 'log':
      log(event.message, 'session', undefined, event.level);
      break;
    case 'auth-failed':
      // session 已经把原因以 log(error) 发过一次；这里只落到界面唯一的错误出口
      set({ error: event.reason });
      break;
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* 动作：能力探测                                                      */
/* ------------------------------------------------------------------ */

/**
 * BLE 能力探测：桌面浏览器必须得到「需在 App 内」，不允许假装可用。
 * 顺带把本机偏好读进 store（UI 挂载时就会调它；模块初始化时读 localStorage 会首帧不一致）。
 */
export async function probeCapability(): Promise<XiaomiCapability> {
  if (state.probing) return state.capability;
  refreshPrefs();
  set({ probing: true });
  try {
    const result = await probeBleCapability();
    xiaomiDiagnostics.setContext({
      platform: result.nativePlatform ? 'capacitor' : 'browser',
      nativePlatform: result.nativePlatform,
      pluginLoaded: result.pluginLoaded,
      bleEnabled: result.bleEnabled,
    });
    set({ capability: result.capability, capabilityReason: result.reason });
    if (result.capability === 'unavailable') {
      log(result.reason ?? 'BLE 不可用（需在 App 内）', 'probe', undefined, 'warn');
    } else if (result.reason) {
      log(result.reason, 'probe', undefined, 'warn');
    } else {
      log('BLE 能力探测通过：原生壳 + 插件都在 + 蓝牙已打开', 'probe', {
        androidNeverForLocation: true,
      });
    }
    return result.capability;
  } catch (err) {
    xiaomiDiagnostics.captureError('probe', err);
    const reason = `不可用：${messageOf(err)}`;
    set({ capability: 'unavailable', capabilityReason: reason });
    log(reason, 'probe', undefined, 'error');
    return 'unavailable';
  } finally {
    set({ probing: false });
  }
}

/* ------------------------------------------------------------------ */
/* 动作：扫描                                                          */
/* ------------------------------------------------------------------ */

export async function startScan(): Promise<void> {
  if (state.scanning) {
    log('已经在扫描了', 'scan', undefined, 'warn');
    return;
  }
  set({ scanning: true, devices: [] });
  log(`开始扫描手环（${Math.round(XIAOMI_SCAN_WINDOW_MS / 1000)} 秒；手环要亮屏、在附近、没被小米运动健康占着）`, 'scan', {
    windowMs: XIAOMI_SCAN_WINDOW_MS,
  });
  try {
    await scanBands({
      onUpdate: (devices) => {
        set({ devices });
        xiaomiDiagnostics.setContext({ scan: { filter: null, count: devices.length, devices } });
      },
      onDone: (devices) => {
        set({ scanning: false });
        const hinted = devices.filter((device) => device.xiaomiHint).length;
        log(
          devices.length === 0
            ? '扫描结束：一台设备都没扫到。手环私有服务不广播是正常的，但连广播都收不到时要确认：手环在附近且亮屏、系统蓝牙已开、没被小米运动健康连着'
            : `扫描结束：${devices.length} 台设备${hinted > 0 ? `（${hinted} 台广播里有小米私有服务）` : ''}`,
          'scan',
          { devices: devices.length, xiaomiHint: hinted },
          devices.length === 0 ? 'warn' : 'info',
        );
        xiaomiDiagnostics.setContext({ scan: { filter: null, count: devices.length, devices } });
      },
    });
  } catch (err) {
    const reason = messageOf(err);
    set({ scanning: false, error: reason });
    log(reason, 'scan', undefined, 'error');
    xiaomiDiagnostics.captureError('scan', err);
  }
}

export async function stopScan(): Promise<void> {
  if (!state.scanning) return;
  await stopBandScan();
  set({ scanning: false });
  log('已停止扫描', 'scan');
}

/* ------------------------------------------------------------------ */
/* 动作：连接 / 认证                                                   */
/* ------------------------------------------------------------------ */

/**
 * 按**地址直连**手环（不扫描）。
 *
 * ## 为什么需要这条独立入口（2026-10-18 真机结论）
 * 手环被小米运动健康绑定时**不对外广播**，扫描永远扫不到它；但 Android 的
 * `BluetoothAdapter.getRemoteDevice(MAC)` **不需要先扫描就能发起连接**——
 * 小米运动健康自己也是这么连的（它记得设备地址）。
 *
 * 所以「已绑定态 + 用身份地址直连」是绕开"必须广播"的唯一可行路线，
 * 而扫描列表里点设备那条路在已绑定态**根本走不到**。
 *
 * 身份地址是固定的（手环「关于」页里那个，如 `74:FB:17:98:EA:42`），不随重绑改变；
 * 随机静态地址（首字节最高两位 = 11）才会在重启/重绑后变，所以这里要求用身份地址。
 *
 * @param deviceId 形如 `74:FB:17:98:EA:42`；也接受不带冒号的形式
 * @param label 仅用于界面显示的名字（不知道就传 null）
 */
export async function connectByAddress(deviceId: string, label: string | null = null): Promise<void> {
  const normalized = deviceId.trim();
  if (normalized.length === 0) {
    const reason = '设备地址是空的：在「设备 ID」里填手环的身份地址（手环 设置 → 关于 → 蓝牙地址）';
    set({ error: reason });
    log(reason, 'connect', undefined, 'warn');
    return;
  }
  // 断字校验：既接受 AA:BB:CC:DD:EE:FF 也接受 AABBCCDDEEFF
  const compact = normalized.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (compact.length !== 12) {
    const reason = `设备地址格式不对（${normalized}）：应为 12 位十六进制，如 74:FB:17:98:EA:42`;
    set({ error: reason });
    log(reason, 'connect', undefined, 'warn');
    return;
  }

  const device: XiaomiScannedDevice = {
    deviceId: normalized,
    name: label,
    rssi: null,
    uuids: [],
    // 没有广播包可看，但"用户明确指定了地址"本身就是最强提示
    xiaomiHint: true,
  };
  log(`按地址直连（不扫描）：${normalized}。已绑定态手环不广播，这是唯一能连上的方式`, 'connect', {
    deviceId: normalized,
    byAddress: true,
  });
  await connectDevice(device);
}

/**
 * 连接一台设备并走完认证三步。
 *
 * 失败一律落到 `state='error'` + `error` + 日志 + 诊断包（含 GATT dump）：
 * 真机问题是"连不上"还是"authkey 不对"还是"没选到 fee0/fe95 服务"，
 * 界面上必须能分开看。
 */
export async function connectDevice(device: XiaomiScannedDevice): Promise<void> {
  if (state.state === 'connecting' || state.state === 'authenticating' || state.state === 'ready') {
    log('已有连接在进行：先点「断开」再连新设备', 'connect', undefined, 'warn');
    return;
  }
  await stopScan();

  // 每次连接都重新读本机偏好：authkey 可能是上一次填的、UI 草稿还没触发保存
  const loaded = loadXiaomiPrefs();
  const authKey = loaded.authKey?.trim() ?? '';
  set({ prefs: summarizeXiaomiPrefs(loaded), authKeySet: authKey.length > 0 });
  // ⚠️ 没 authkey **不能**直接 return（2026-10-19 修）。
  // 原来的写法是"没 key 就不连"，导致用户点连接后什么都没发生、日志只有一句
  // "还没填 authkey"，连 BLE 都没试过 —— 而在排错阶段，"能不能连上"和"能不能认证"
  // 必须分开验证。现在：**照常连接、照常做 L1 握手 + GATT dump**，
  // 到认证那一步才因为没有 key 而失败（并且给出取 key 的指引）。
  // 这样即使没有 authkey，也能先确认链路是否通。
  if (!authKey) {
    log(
      '没有 authkey：仍然先尝试连接（验证链路是否通）；认证那一步会失败，届时按提示去取 key',
      'connect',
      undefined,
      'warn',
    );
  }

  if (state.capability !== 'available') {
    const capability = await probeCapability();
    if (capability !== 'available') {
      const reason = state.capabilityReason ?? 'BLE 不可用（需在 App 内：桌面浏览器没有蓝牙）';
      set({ error: reason });
      log(`连接没开始：${reason}`, 'connect', undefined, 'warn');
      return;
    }
  }

  const saved = saveXiaomiPrefs({
    deviceId: device.deviceId,
    ...(device.name ? { deviceName: device.name } : {}),
  });
  set({
    device,
    prefs: summarizeXiaomiPrefs(saved),
    gatt: null,
    authStep: 0,
    error: null,
    captureFrames: { ...NO_FRAMES },
  });
  xiaomiDiagnostics.setContext({
    deviceId: device.deviceId,
    deviceName: device.name,
    state: 'connecting',
    authStep: 0,
    lastError: null,
  });
  log(`步骤 1/4：连接 ${device.name ?? device.deviceId}`, 'connect', {
    deviceId: device.deviceId,
    rssi: device.rssi,
    uuids: device.uuids.length,
  });

  const transport = createCapacitorBleTransport({ deviceId: device.deviceId });
  // 换设备才清上一次的 GATT 缓存；同一只手环重连时必须保留，否则一次失败的
  // 重连（还没到 getServices）会把上一次的现场抹成「未采集」
  if (lastGattDeviceId !== device.deviceId) {
    lastGattDump = null;
    lastGattPick = null;
    lastGattDeviceId = device.deviceId;
  }
  // linkSettleMs=300：真机上首帧（L1StartReq）紧跟 CCCD 写之后，Android GATT 栈常还忙，
  // 会直接报「Writing characteristic failed.」——静默 300ms 再发，规避"写太早"。
  const session = new XiaomiPhoneSession(transport, authKey, {
    deviceName: 'Ash-Health-Phone',
    linkSettleMs: 300,
  });
  activeSession = session;
  activeTransport = transport;
  session.on(handleSessionEvent);
  set({ state: 'connecting' });

  try {
    await session.start();
  } catch (err) {
    const reason = messageOf(err);
    // 挑选 GATT 失败时 gatt 为 null，但 gattDump 通常有（排错关键）；
    // 缓存下来：之后 disconnect() 清掉 activeTransport 也不会丢这次现场。
    // ⚠️ 只有本次真的拿到了 dump/pick 才更新缓存：重连在 getServices 之前就失败时
    // （transport.gattDump 为 null）**不能**用空值覆盖上一次的现场，否则报告里只剩「未采集」。
    if (transport.gattDump) lastGattDump = transport.gattDump;
    if (transport.gatt) lastGattPick = transport.gatt;
    xiaomiDiagnostics.setContext({
      ...(lastGattDump ? { gatt: lastGattDump } : {}),
      ...(lastGattPick ? { gattPick: lastGattPick } : {}),
      state: 'error',
    });
    xiaomiDiagnostics.captureError('connect', err, {
      deviceId: device.deviceId,
      stage: state.authStep >= 1 ? 'auth' : 'link',
    });
    syncCaptureFrames();
    set({ state: 'error', gatt: transport.gatt, error: reason });
    log(`连接/认证失败：${reason}`, 'connect', undefined, 'error');
    await session.stop().catch(() => undefined);
    activeSession = null;
    activeTransport = null;
    return;
  }

  set({ state: 'ready', gatt: transport.gatt, authStep: 3, error: null });
  if (transport.gattDump) lastGattDump = transport.gattDump;
  if (transport.gatt) lastGattPick = transport.gatt;
  xiaomiDiagnostics.setContext({
    ...(lastGattDump ? { gatt: lastGattDump } : {}),
    ...(lastGattPick ? { gattPick: lastGattPick } : {}),
    state: 'ready',
    authStep: 3,
  });
  log(
    `步骤 4/4：认证通过，已进入 ready（${transport.gatt?.family ?? '未知'} 家族；MTU=${transport.mtu ?? '未采集'}，分片 ${transport.chunkSize}B）`,
    'connect',
    { mtu: transport.mtu, chunkSize: transport.chunkSize, family: transport.gatt?.family ?? null },
  );
  syncCaptureFrames();
}

export async function disconnect(): Promise<void> {
  const session = activeSession;
  activeSession = null;
  activeTransport = null;
  if (session) {
    try {
      await session.stop();
    } catch {
      /* 断链时忽略 */
    }
  }
  set({ state: 'closed', gatt: null, authStep: 0 });
  syncCaptureFrames();
  // 刻意**不清** gatt/gattPick：诊断包要保留"这次连接到底选了什么"，
  // 否则认证失败后再走 cleanup 的 disconnect()，报告又变回「未采集」（真机教训）。
  xiaomiDiagnostics.setContext({ state: 'closed' });
  log('已断开手环连接', 'connect');
}

/* ------------------------------------------------------------------ */
/* 动作：基础数据 / 历史同步                                            */
/* ------------------------------------------------------------------ */

/**
 * 手动请求一次今日基础数据（步数/热量/心率快照）。
 *
 * 认证通过时 session 已经自动请求过一次；这是给界面「请求今日数据」按钮的
 * "再打一次"入口。未 ready 时只记一条 warn，不抛未捕获异常。
 */
export async function requestToday(): Promise<void> {
  const session = activeSession;
  if (!session || !session.isReady()) {
    log('还没就绪：先连接并等认证通过（状态 ready）再请求今日数据', 'basic', undefined, 'warn');
    return;
  }
  try {
    await session.requestBasicOnce();
    log('已请求今日基础数据（步数/热量/心率），等手环上报', 'basic');
  } catch (err) {
    const reason = messageOf(err);
    set({ error: reason });
    log(`请求今日数据失败：${reason}`, 'basic', undefined, 'error');
    xiaomiDiagnostics.captureError('basic', err);
  }
}

/** 历史数据同步：问今天有哪些 id → 逐条 fetch→confirm；单条失败不中断 */
export async function syncHistory(): Promise<void> {
  const session = activeSession;
  if (!session || !session.isReady()) {
    const reason = '还没就绪：先连接并等认证通过（状态 ready）再同步历史数据';
    set({ error: reason });
    log(reason, 'sync', undefined, 'warn');
    return;
  }
  if (state.sync.running) {
    log('历史同步正在进行中，等这一轮结束再点', 'sync', undefined, 'warn');
    return;
  }

  set({
    sync: { running: true, index: 0, total: 0, currentId: null, results: [], error: null },
    error: null,
  });
  log('步骤 1/3：问手环今天有哪些历史数据', 'sync');

  try {
    const ids = await session.getTodayFitnessIds();
    set({ todayIds: ids });
    if (ids.length === 0) {
      set({ sync: { ...state.sync, running: false, currentId: null, results: [], error: null } });
      log('手环说今天没有可同步的历史数据', 'sync');
      return;
    }
    set({ sync: { ...state.sync, total: ids.length } });
    log(`步骤 2/3：今天有 ${ids.length} 条历史数据（id：${ids.join(', ')}），开始逐条拉取`, 'sync', { ids });

    const results = await session.syncFitness(ids, (progress) => {
      set({
        sync: {
          running: true,
          index: progress.index,
          total: progress.total,
          currentId: progress.result ? null : progress.currentId,
          results: progress.result ? [...state.sync.results, progress.result] : state.sync.results,
          error: null,
        },
      });
      if (progress.result) {
        if (progress.result.ok) {
          log(
            `历史数据 ${progress.result.id} 收妥（${progress.result.bytes} 字节 / ${progress.result.chunks} 片）`,
            'sync',
          );
        } else {
          log(`历史数据 ${progress.result.id} 失败：${progress.result.error}（继续下一条）`, 'sync', undefined, 'warn');
        }
      }
      syncCaptureFrames();
    });

    const okCount = results.filter((result) => result.ok).length;
    const failed = results.length - okCount;
    set({
      sync: {
        running: false,
        index: results.length,
        total: results.length,
        currentId: null,
        results,
        error: failed > 0 ? `${failed} 条失败（其余已收到并确认）` : null,
      },
    });
    syncCaptureFrames();
    log(
      `步骤 3/3：同步结束，${okCount}/${results.length} 条成功`,
      'sync',
      { ok: okCount, failed },
      failed > 0 ? 'warn' : 'info',
    );
  } catch (err) {
    const reason = messageOf(err);
    set({ sync: { ...state.sync, running: false, currentId: null, error: reason }, error: reason });
    log(`历史同步失败：${reason}`, 'sync', undefined, 'error');
    xiaomiDiagnostics.captureError('sync', err);
  }
}

  /* ------------------------------------------------------------------ */
  /* 动作：本地绑定（自己拿 authkey，不依赖小米运动健康导出）             */
  /* ------------------------------------------------------------------ */

  /**
   * 对手环发起**本地绑定**（BindLocal v2）：跑完五步后把 authkey 存进本机偏好。
   *
   * 为什么需要它：手环「已绑定态」不广播、「未绑定态」没有有效 authkey，是个死结。
   * 小米运动健康之所以"扫个码就行"，就是因为它自己发起绑定、现场协商密钥。
   * 这里做同一件事，绑定完就能用正常认证流程读数据。
   *
   * ⚠️ 前提（代码解决不了的）：
   *  - 手环必须处于**可绑定状态**（没被别的 App 绑着）。已被小米运动健康绑过的话，
   *    要先在小米运动健康里**解绑**（只强制停止不够：绑定关系还在设备侧）；
   *  - 小米运动健康要**强制停止**（它会抢链路）；
   *  - 设备可能弹出确认框，需要用户在表盘上点确认（所以超时给到 30 秒）。
   *
   * 成功后会**自动保存 authkey**（只写本机 localStorage），并返回摘要。
   */
  export async function bindDevice(device: XiaomiScannedDevice): Promise<XiaomiPrefsSummary> {
    if (bindingSession) {
      throw new Error('已有绑定在进行：等它跑完或先点停止');
    }
    await stopScan();

    // 绑定用的 userId 必须是**稳定的**（设备侧用它识别"同一个账号"）：
    // 没有就生成一次并存下来，下次复用，否则每次绑定都会被当成新账号。
    const prefs = loadXiaomiPrefs();
    const userId = prefs.bindUserId ?? createDefaultUserId();
    if (!prefs.bindUserId) saveXiaomiPrefs({ bindUserId: userId });

    set({ error: null });
    log(`开始本地绑定：${device.name ?? device.deviceId}（手环若弹确认框请点确认）`, 'bind', {
      deviceId: device.deviceId,
      userIdSet: true,
    });

    // app_device_id 不能随便填：必须是 MD5(phoneId + MAC大写 + userId)，
    // 与小米运动健康 LocalBindTool 同一套算法（真机逆向确认）。
    // phoneId 用本机持久化的随机串（等价米动里的手机标识，不同手机不重复即可）。
    const phoneId = prefs.bindPhoneId ?? `ash-phone-${createDefaultUserId().slice(4)}`;
    if (!prefs.bindPhoneId) saveXiaomiPrefs({ bindPhoneId: phoneId });
    const appDeviceId = deriveAppDeviceId(phoneId, device.deviceId, userId);

    const transport = createCapacitorBleTransport({ deviceId: device.deviceId });
    const session = new XiaomiBindingSession(transport, {
      userId,
      appDeviceId,
      deviceName: BINDING_DEFAULTS.deviceName,
      // 与认证链路一致：CCCD 写刚结束时 GATT 栈常常还忙，先静默一会儿再发首帧
      linkSettleMs: 300,
    });
    bindingSession = session;

    const unsubscribe = session.on((event) => {
      switch (event.type) {
        case 'step':
          set({ bindStep: event.step, bindDetail: event.detail });
          log(event.detail, 'bind');
          break;
        case 'device-info':
          log(`手环信息：${event.info.model} · ${event.info.mac} · SN ${event.info.serialNumber}`, 'bind', {
            model: event.info.model,
            mac: event.info.mac,
          });
          break;
        case 'log':
          log(event.message, 'bind', undefined, event.level);
          break;
        case 'failed':
          set({ error: event.reason });
          break;
        default:
          break;
      }
    });

    try {
      const result = await session.run();
      // 绑定成功后：存 authkey + 设备信息（设备名/型号进偏好，方便界面显示）
      const summary = savePrefs({
        authKey: result.authKey,
        deviceId: device.deviceId,
        ...(device.name ? { deviceName: device.name } : {}),
      });
      log('绑定完成：已拿到 authkey 并存入本机（可点「扫描手环 → 连接」走认证）', 'bind');
      return summary;
    } catch (err) {
      const reason = messageOf(err);
      set({ error: reason });
      log(`绑定失败：${reason}`, 'bind', undefined, 'error');
      xiaomiDiagnostics.captureError('bind', err, { deviceId: device.deviceId });
      throw err instanceof Error ? err : new Error(reason);
    } finally {
      unsubscribe();
      bindingSession = null;
      await session.stop().catch(() => undefined);
    }
  }

  /** 取消正在进行的绑定（用户点"停止"时用） */
  export async function abortBinding(): Promise<void> {
    const session = bindingSession;
    bindingSession = null;
    if (!session) return;
    await session.stop().catch(() => undefined);
    log('已取消绑定', 'bind', undefined, 'warn');
  }

/* ------------------------------------------------------------------ */
/* 动作：本机偏好 / 诊断包                                              */
/* ------------------------------------------------------------------ */

/**
 * 保存本机偏好（authkey 只写 localStorage；日志里只有 authKeySet 布尔）。
 * 返回给界面的只有摘要（不含 authkey 明文）。
 */
export function savePrefs(patch: Partial<XiaomiPrefs>): XiaomiPrefsSummary {
  const saved = saveXiaomiPrefs(patch);
  const summary = summarizeXiaomiPrefs(saved);
  set({ prefs: summary, authKeySet: summary.authKeySet });
  const changed = Object.keys(patch).filter((key) => key !== 'authKey');
  log(`本机偏好已保存（${changed.length > 0 ? changed.join(' / ') : 'authkey'}）`, 'prefs', {
    authKeySet: summary.authKeySet,
    deviceId: summary.deviceId ?? null,
    deviceName: summary.deviceName ?? null,
  });
  return summary;
}

/**
 * 挂载后把本机偏好读进 store（卡片 mount 时调一次；`probeCapability()` 也会顺带读）。
 * 刻意不放在模块初始化：服务端/客户端首帧会不一致。
 */
export function loadPrefsIntoStore(): XiaomiPrefsSummary {
  const summary = refreshPrefs();
  log('本机偏好读回来了', 'prefs', {
    authKeySet: summary.authKeySet,
    deviceId: summary.deviceId ?? null,
    deviceName: summary.deviceName ?? null,
  });
  return summary;
}

/** 导出诊断包：成功走剪贴板；失败也把原文带回（UI 铺 textarea 让用户长按全选） */
export async function exportDiagnostics(): Promise<XiaomiDiagCopyResult> {
  // 导出前刷一次帧统计，保证界面计数与包内一致（GATT/时间线/取证走 liveProvider）
  syncCaptureFrames();
  const result = await xiaomiDiagnostics.copyBundle();
  if (result.copied) {
    log(`诊断包已复制（${result.text.length} 字，方式 ${result.method}）`, 'diagnostics');
  } else {
    log(
      `诊断包复制没成功（${result.error ?? '原因未知'}）：把界面上的文本框内容长按全选复制走`,
      'diagnostics',
      undefined,
      'warn',
    );
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* 接线：把"此刻的真实状态"接给诊断包                                     */
/* ------------------------------------------------------------------ */

/**
 * 与 phone-relay 同一手法：只注册闭包，**不在模块初始化时读 localStorage**。
 * 活值（GATT/帧统计/认证时间线/取证）在**导出那一刻**才求值。
 */
xiaomiDiagnostics.setLiveContext(() => {
  const session = activeSession;
  const transport = activeTransport;
  const frames = readCaptureFrames();
  return {
    state: state.state,
    authStep: state.authStep,
    authTimeline: session?.getAuthTimeline() ?? null,
    deviceId: state.device?.deviceId ?? state.prefs.deviceId ?? null,
    deviceName: state.device?.name ?? state.prefs.deviceName ?? null,
    authKeySet: state.authKeySet,
    scan:
      state.devices.length > 0
        ? { filter: null, count: state.devices.length, devices: state.devices }
        : null,
    // 先看当前传输；没有（失败后已清理）就用"最后一次连接"的缓存，
    // 保证诊断包 B 的 GATT 段永远有内容（真机失败现场的唯一证据）。
    gatt: transport?.gattDump ?? lastGattDump,
    gattPick: transport?.gatt ?? lastGattPick ?? state.gatt,
    frames: session
      ? { ...session.captureStats() }
      : { frames: 0, size: 0, capacity: 400, tx: 0, rx: 0, ch1: 0, ch5: 0 },
    captureJsonl: session?.exportCaptureJsonl() ?? null,
    lastHr: state.lastHr,
    lastBasic: state.lastBasic ? { ...state.lastBasic } : null,
    todayIds: state.todayIds,
    sync: {
      running: state.sync.running,
      index: state.sync.index,
      total: state.sync.total,
      error: state.sync.error,
      results: state.sync.results,
    },
  };
});

/**
 * authkey 在哪：只给诊断模块做脱敏 + 算 authKeySet。
 * 导出是用户显式动作，这里读 localStorage 是安全的；快照里永远没有明文。
 */
xiaomiDiagnostics.setSecretProvider(() => {
  return loadXiaomiPrefs().authKey ?? null;
});
