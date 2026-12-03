/**
 * 「一键测试」编排层（React-free、可注入依赖、可单测）。
 *
 * `/band` 页最上方那张卡点一下，把两条本来就存在、但用户很难自己按顺序操作完的链路
 * 串成一条流水线：
 *
 * ```
 * 环境检查 → 心率广播（relay）→ 私有协议扫描/连接/认证 → 今日数据 → 历史同步
 *          → 自动生成并复制诊断包（A=手机中继 / B=私有协议）→ 清理链路
 * ```
 *
 * 设计边界（task-10）：
 * 1. **不重写协议/BLE**：这里只调 `phone-relay.ts` 与 `xiaomi-protocol/*` 的既有导出；
 * 2. **不 import React**；状态用与 `phone-relay.ts` 同构的最小 subscribe/notify；
 * 3. **默认依赖动态 import**：真实模块只在真正开跑且没注入 fake 时才加载，
 *    所以 `node --test` import 本文件不会碰到 Capacitor 插件；
 * 4. **永不 reject**：任何失败都落到快照的 `error`/`log`/步骤状态里，
 *    UI 只按快照渲染，不需要处理未捕获异常；
 * 5. 结束时**尽力**把链路还回去（断开私有会话、停 relay 上报/断开），
 *    因为小米运动健康在后台时链路是稀缺资源。
 *
 * 真机未知点（第一次跑的时候要盯）：
 * - 心率广播与私有协议**共用同一条 BLE 链路**，必须先把 relay 断开私有协议才连得上；
 * - 私有协议认证超时最常见的根因是「小米运动健康还在后台」，报告里会带强制停止提示；
 * - 历史数据结束标记仍是静默超时（channel 5 未验证），报告里带 capture.jsonl 供离线分析。
 */
import type { RelayState, ScannedDevice } from './phone-relay.ts';
import type { XiaomiScannedDevice, XiaomiSnapshot } from './xiaomi-protocol/index.ts';
// server-base 是零依赖纯函数模块（不碰 Capacitor），静态 import 不会破坏 node --test 的可加载性
import { apiUrl, getServerBase, hasServer } from './server-base.ts';

/* ------------------------------------------------------------------ */
/* 对外类型（protocol-ui 按这些字段实现，名字别改）                      */
/* ------------------------------------------------------------------ */

export type OneClickMode = 'all' | 'hr' | 'private';

export type OneClickStepId =
  | 'env'
  | 'hr'
  | 'privateScan'
  | 'privateConnect'
  | 'auth'
  | 'basic'
  | 'history'
  | 'report';

export type OneClickStepStatus = 'pending' | 'running' | 'ok' | 'fail' | 'skip';

export interface OneClickStep {
  id: OneClickStepId;
  label: string;
  status: OneClickStepStatus;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
}

/** 报告保存到手机的结果；桌面浏览器/非原生平台为 null（不报错） */
export interface OneClickSaveResult {
  ok: boolean;
  /** 成功时的相对路径（`<dir>/<filename>`） */
  path?: string;
  /** 本次使用的保存目录（相对手机存储） */
  dir?: string;
  /** 失败时的人话原因（权限问题会带"所有文件访问权限"指引）；绝不含 authkey */
  error?: string;
}

export interface OneClickReport {
  text: string;
  copied: boolean;
  method: 'clipboard' | 'execCommand' | 'none';
  error?: string;
  /** 自动保存到手机的结果；桌面浏览器/未在 App 内为 null；App 内失败也给对象（ok:false + 人话 error） */
  saved: OneClickSaveResult | null;
  /** 本次使用的保存目录（相对手机存储），默认 '酒店/测试数据' */
  saveDir: string;
}

export interface OneClickSnapshot {
  running: boolean;
  mode: OneClickMode;
  currentStep: OneClickStepId | null;
  steps: OneClickStep[];
  /** 结构化日志文本（最新在后，UI 可 reverse） */
  log: string[];
  /** 结束时自动生成（并尝试复制）；早退/中止前没生成成功时为 null */
  report: OneClickReport | null;
  summary: { ok: number; fail: number; skip: number } | null;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
  /** 当前生效的保存目录（相对手机存储）；UI 可直接展示「将保存到 手机存储/<saveDir>/」 */
  saveDir: string;
}

/* ------------------------------------------------------------------ */
/* 步骤/模式/超时常量                                                   */
/* ------------------------------------------------------------------ */

export const ONE_CLICK_STEP_ORDER: OneClickStepId[] = [
  'env',
  'hr',
  'privateScan',
  'privateConnect',
  'auth',
  'basic',
  'history',
  'report',
];

export const ONE_CLICK_STEP_LABELS: Record<OneClickStepId, string> = {
  env: '环境检查',
  hr: '心率广播',
  privateScan: '扫描手环',
  privateConnect: '连接手环',
  auth: '认证三步',
  basic: '今日数据',
  history: '历史同步',
  report: '生成报告',
};

export const ONE_CLICK_MODE_LABELS: Record<OneClickMode, string> = {
  all: '全测',
  hr: '仅心率广播',
  private: '仅私有协议',
};

/** 各阶段超时（ms）。总 worst case ≈ 15 + 10 + 12 + 15 + 20 + 10 + 120 ≈ 200s */
export const ONE_CLICK_TIMEOUTS = {
  /** 心率广播扫描找设备 */
  hrScanMs: 15_000,
  /** 连接后等订阅到 0x2A37 */
  hrNotifyMs: 10_000,
  /** 订阅后等第一帧心率 */
  hrFirstHrMs: 12_000,
  /** 私有协议扫描找手环 */
  privateScanMs: 15_000,
  /** 连接 + 认证三步到 ready */
  privateReadyMs: 20_000,
  /** ready 后等基础数据 */
  basicMs: 10_000,
  /** 历史同步整体上限（多条文件 + 静默收尾） */
  historyMs: 120_000,
} as const;

/** 轮询间隔（ms） */
export const ONE_CLICK_POLL_MS = 250;

/** 没有 authkey 时的统一提示（env fail + 私有步骤 skip 都用它） */
export const AUTHKEY_HINT =
  '先在下方「小米私有协议」卡填一次 authkey，再回来一键测试';

/** 报告自动保存到手机的默认目录（相对 ExternalStorage = /storage/emulated/0） */
export const ONE_CLICK_SAVE_DIR_DEFAULT = '酒店/测试数据';

/** 保存目录的本机偏好 key（空/非法值回落默认） */
export const ONE_CLICK_SAVE_DIR_STORE_KEY = 'ash.band.oneclick.saveDir';

/** 权限失败时的可执行指引（OriginOS 的菜单名不同，一并写出来） */
export const SAVE_PERMISSION_HINT =
  '需要在系统设置给本应用「所有文件访问权限」：设置→应用→运动健康→权限→所有文件访问权限→允许' +
  '（OriginOS 里可能叫『所有文件访问』），授权后点「保存到手机」重试';

/** 私有协议连接超时的统一提示（会话自身的错误里也有同款提示） */
const PRIVATE_TIMEOUT_HINT =
  '先在 手机设置→应用→小米运动健康→强制停止（它会在后台占用/抢连手环）；' +
  '若手环屏幕显示二维码/「正在配对」，说明它处于未绑定状态，先在小米运动健康里重新绑定' +
  '（绑定后 authkey 会变，要重新取一次）再测；确认手环亮屏在身边，再试';

const NAME_HINT_RE = /mi|xiaomi|band|redmi|miband|smart.?band/i;

/**
 * 一键测试**固定目标**手环（本机联调：小米手环 11 / M2616B1 / fe95）。
 *
 * 为什么用固定目标而不是"自动挑最近的一台"：2026-10-17 深夜那轮真机报告里，一键测试在
 * 没记住设备时按 RSSI 挑了最近的一台，而同一环境里有两只小米手环（11 与 7），结果整轮
 * 测试跑在了**另一只**上、报告却写着"认证失败"，白烧一轮。
 *
 * 所以这里**仍然只认这一台**（绝不为了"扫到什么就连什么"而改连别的设备），但"怎么认"改成了
 * 三层，因为 2026-10-18 真机实测发现手环 11 有两个会变的标识：
 *
 * 1. **MAC 别名表**（`ONE_CLICK_TARGET_DEVICE_IDS`）：
 *    - `74:FB:17:98:EA:42` —— 手环「关于」页里的**身份地址**，解绑/未绑定态广播的就是它；
 *    - `DF:DB:36:46:16:0E` —— 早先记录的**随机静态地址**（首字节最高两位 = `11`），
 *      手环重启/解绑/重绑后会重新生成，**只能当线索**。
 * 2. **名字模式**（`ONE_CLICK_TARGET_NAME_RE` = `/band\s*11/i`）：名字（`Xiaomi Smart Band 11 EA42`，
 *    后缀来自身份地址末两字节）比 MAC 稳定得多；精确名仍然优先。
 * 3. 命中**恰好一台**才用；命中多台时**不猜**，把候选列出来让人点选。
 *
 * 扫描本身不跳过：真机上"只凭记住的 MAC 直连"出现过 35s Connection timeout，先扫再连每次都连得上。
 *
 * 换手环/换环境就改这几行；把 `OneClickXiaomiDeps.targetDeviceId` 传 null 即回退到
 * "上次记住的设备 / 扫到的候选"的旧行为。
 */
export const ONE_CLICK_TARGET_DEVICE_ID = '74:FB:17:98:EA:42';

/** 同一只手环的所有地址别名：身份地址在前，历史随机静态地址在后（后者会变，仅作线索） */
export const ONE_CLICK_TARGET_DEVICE_IDS: readonly string[] = [
  '74:FB:17:98:EA:42',
  'DF:DB:36:46:16:0E',
];

export const ONE_CLICK_TARGET_DEVICE_NAME = 'Xiaomi Smart Band 11 EA42';

/** 名字模式兜底：名字后缀/型号可能变（`Band 11`、`Band 11 Ceramic`…），只认型号段 */
export const ONE_CLICK_TARGET_NAME_RE = /band\s*11/i;

/** MAC 归一化（大小写、冒号、连字符全吃掉）后比较 */
function sameMac(a: string, b: string): boolean {
  return a.replace(/[^0-9a-f]/gi, '').toLowerCase() === b.replace(/[^0-9a-f]/gi, '').toLowerCase();
}

/**
 * 名字归一化（去首尾空白、多空格压成一个、转小写）后比较。
 *
 * 为什么要按名字兜底：手环 11/7 用的都是**随机静态地址**（首字节最高两位 = `11`），
 * 这种地址在**手环重启 / 恢复出厂 / 重新绑定**后会被重新生成——MAC 是会变的，
 * 名字（`Xiaomi Smart Band 11 EA42`，后缀来自身份地址末两字节）不会。
 */
function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined): string => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(a).length > 0 && norm(a) === norm(b);
}

/** 这台设备的地址是否命中目标手环（`targetId` + 全部历史别名） */
export function isOneClickTargetMac(deviceId: string, targetId?: string | null): boolean {
  if (!deviceId) return false;
  if (targetId && sameMac(deviceId, targetId)) return true;
  return ONE_CLICK_TARGET_DEVICE_IDS.some((id) => sameMac(deviceId, id));
}

/** 这台设备的名字是否像目标手环（精确名优先，其次型号模式） */
export function isOneClickTargetName(name: string | null | undefined): boolean {
  const normalized = (name ?? '').trim();
  if (!normalized) return false;
  if (sameName(normalized, ONE_CLICK_TARGET_DEVICE_NAME)) return true;
  return ONE_CLICK_TARGET_NAME_RE.test(normalized);
}

/** 把扫描结果压成一行候选清单（失败 detail 里用：让人一眼看出"扫到了什么、缺的是什么"） */
function describeScannedDevices(devices: Array<{ name: string | null; deviceId: string; rssi?: number | null }>): string {
  if (devices.length === 0) return '（一台都没扫到）';
  return devices
    .slice(0, 8)
    .map((d) => `${d.name ?? '（无名）'} · ${d.deviceId}${d.rssi == null ? '' : ` ${d.rssi}dBm`}`)
    .join('；') + (devices.length > 8 ? `；…还有 ${devices.length - 8} 台` : '');
}

const HR_NAME_RE = /mi|band|xiaomi|redmi/i;

const CIRCLED = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧'];

const LOG_MAX = 200;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/* ------------------------------------------------------------------ */
/* 依赖注入（默认实现全部动态 import，测试直接换掉）                      */
/* ------------------------------------------------------------------ */

/** 心率广播侧最小快照（`relayStore.get()` 是它的超集） */
export interface OneClickRelaySnapshot {
  capability: RelayState['capability'];
  capabilityReason: string | null;
  scanning: boolean;
  devices: ScannedDevice[];
  deviceId: string | null;
  notifying: boolean;
  lastHr: number | null;
}

/** 私有协议侧最小快照（`xiaomiStore.get()` 是它的超集） */
export interface OneClickXiaomiSnapshot {
  capability: XiaomiSnapshot['capability'];
  capabilityReason: string | null;
  scanning: boolean;
  devices: XiaomiScannedDevice[];
  device: XiaomiScannedDevice | null;
  state: XiaomiSnapshot['state'];
  authStep: XiaomiSnapshot['authStep'];
  lastHr: number | null;
  lastBasic: { steps: number; calories: number; heartRate?: number | undefined } | null;
  sync: {
    running: boolean;
    results: Array<{ ok: boolean; id: number; error: string | null }>;
    error: string | null;
  };
  prefs: { authKeySet: boolean; deviceId?: string | undefined; deviceName?: string | undefined };
  error: string | null;
  gatt: { family: string } | null;
}

export interface OneClickLiveResult {
  /** `/api/health/live` 是否 2xx（证明手机→PC 通） */
  ok: boolean;
  /** 服务端最新心率（没有数据时 null；不算失败） */
  hr: number | null;
  detail?: string | undefined;
}

export interface OneClickCopyResult {
  copied: boolean;
  method: 'clipboard' | 'execCommand' | 'none';
  error?: string | undefined;
}

export interface OneClickEnvInfo {
  platform: 'capacitor' | 'browser' | 'unknown';
  ua: string;
  href: string;
}

/**
 * 「数据服务器」适配器（方案 B 的离线降级用）。
 *
 * - `hasServer()`：用户是否配置了数据服务器基址（server-base）；
 * - `base()`：基址原文（只用于报告里"已配置 <base>"，不含 authkey）；
 * - `isLocalShell()`：是否本地打包壳（没有同源 `/api`）。
 *   没有配置服务器 **且** 是本地壳 → 离线模式：env 跳过服务器探测、不判 fail。
 *   网页端（同源 Next、有 /api）`hasServer()===false` 但 `isLocalShell()===false`，照旧用相对路径。
 */
export interface OneClickServerDeps {
  hasServer(): boolean;
  base(): string;
  isLocalShell(): boolean;
}

/** 当前是不是本地打包壳（Capacitor 的 https://localhost / capacitor://） */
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

/** 心率广播侧适配器（默认实现动态 import `./phone-relay.ts`） */
export interface OneClickRelayDeps {
  probeCapability(): Promise<string>;
  loadPrefsIntoStore(): unknown;
  startScan(): Promise<void>;
  stopScan(reason?: string): Promise<void>;
  connectDevice(device: ScannedDevice): Promise<void>;
  disconnectDevice(): Promise<void>;
  startReporting(): Promise<void>;
  stopReporting(): Promise<void>;
  getState(): OneClickRelaySnapshot;
  hrServiceUuid: string;
  /** 生成「诊断包 A」（relayDiagnostics.buildBundle） */
  buildDiagnostics(): { text: string };
}

/** 私有协议侧适配器（默认实现动态 import `./xiaomi-protocol/index.ts`） */
export interface OneClickXiaomiDeps {
  probeCapability(): Promise<string>;
  loadPrefsIntoStore(): unknown;
  startScan(): Promise<void>;
  stopScan(): Promise<void>;
  connectDevice(device: XiaomiScannedDevice): Promise<void>;
  disconnect(): Promise<void>;
  requestToday(): Promise<void>;
  syncHistory(): Promise<void>;
  savePrefs(patch: { deviceId?: string; deviceName?: string }): unknown;
  getState(): OneClickXiaomiSnapshot;
  /** 生成「诊断包 B」（xiaomiDiagnostics.buildBundle，只生成不复制） */
  buildDiagnostics(): { text: string };
  /** 读本机 authkey：**只用于把报告里的明文洗掉**，不写进任何地方 */
  readAuthKey(): string | null;
  /**
   * 当前/最近一次连接的 GATT 摘要（失败时也必须有内容）。
   * 默认实现读 xiaomiDiagnostics 的 gattPick/gatt；测试可注入。
   */
  gattSummary?(): string | null;
  /**
   * 一键测试固定目标手环的 MAC（先扫描再按 MAC 精确匹配）。
   * 默认实现给 `ONE_CLICK_TARGET_DEVICE_ID`；传 null/undefined = 回退到
   * "上次记住的设备 / 扫到的候选"（旧行为）。
   */
  targetDeviceId?: string | null;
}

export interface OneClickDeps {
  relay: OneClickRelayDeps;
  xiaomi: OneClickXiaomiDeps;
  /** 数据服务器状态（离线降级用；测试注入 fake） */
  server: OneClickServerDeps;
  fetchLive: () => Promise<OneClickLiveResult>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  copyText: (text: string) => Promise<OneClickCopyResult>;
  env: () => OneClickEnvInfo;
  /**
   * 把报告文本保存到手机公共目录。
   * 非原生平台返回 null（不报错）；原生失败返回 `{ok:false, dir, error}`（人话，含权限指引）。
   * 默认实现动态 import `@capacitor/filesystem` / `@capacitor/core`，测试注入 fake。
   */
  saveReport: (text: string, dir: string) => Promise<OneClickSaveResult | null>;
}

/** 注入覆盖：relay/xiaomi 两组要整组给（测试这样做）；其余可单换 */
export interface OneClickDepsOverrides {
  relay?: OneClickRelayDeps;
  xiaomi?: OneClickXiaomiDeps;
  server?: OneClickServerDeps;
  fetchLive?: OneClickDeps['fetchLive'];
  now?: OneClickDeps['now'];
  sleep?: OneClickDeps['sleep'];
  copyText?: OneClickDeps['copyText'];
  env?: OneClickDeps['env'];
  saveReport?: OneClickDeps['saveReport'];
}

/* ------------------------------------------------------------------ */
/* 最小 store（无 React，与 phone-relay.ts 同构）                        */
/* ------------------------------------------------------------------ */

function initialSteps(): OneClickStep[] {
  return ONE_CLICK_STEP_ORDER.map((id) => ({
    id,
    label: ONE_CLICK_STEP_LABELS[id],
    status: 'pending' as OneClickStepStatus,
  }));
}

function initialSnapshot(): OneClickSnapshot {
  return {
    running: false,
    mode: 'all',
    currentStep: null,
    steps: initialSteps(),
    log: [],
    report: null,
    summary: null,
    error: null,
    startedAt: null,
    endedAt: null,
    // 默认值写常量、不在模块初始化时读 localStorage（服务端/客户端首帧不一致的坑）；
    // 真正开跑 / 设置目录 / 保存时会同步成当前生效值
    saveDir: ONE_CLICK_SAVE_DIR_DEFAULT,
  };
}

let snapshot: OneClickSnapshot = initialSnapshot();
const listeners = new Set<() => void>();

function set(patch: Partial<OneClickSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

export const oneClickStore = {
  get: (): OneClickSnapshot => snapshot,
  subscribe(onChange: () => void): () => void {
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  },
};

/** 是否有一次测试正在跑（防重入）。 */
let running = false;
/** 中止请求标记：每次 run 开始时清零，等待循环在每个轮询点检查它。 */
let aborted = false;

function pushLog(line: string, level: 'info' | 'warn' | 'error' = 'info'): void {
  const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const prefix = level === 'info' ? '' : level === 'warn' ? '⚠ ' : '✘ ';
  const next = [...snapshot.log, `[${stamp}] ${prefix}${line}`];
  if (next.length > LOG_MAX) next.splice(0, next.length - LOG_MAX);
  set({ log: next });
}

/* ------------------------------------------------------------------ */
/* 默认依赖（动态 import，node --test 不注入也不会加载 Capacitor）        */
/* ------------------------------------------------------------------ */

async function createDefaultRelayDeps(): Promise<OneClickRelayDeps> {
  const relay = await import('./phone-relay.ts');
  const diagnostics = await import('./relay-diagnostics.ts');
  return {
    probeCapability: () => relay.probeRelayCapability(),
    loadPrefsIntoStore: () => relay.loadRelayPrefsIntoStore(),
    startScan: () => relay.startRelayScan(),
    stopScan: (reason) => relay.stopRelayScan(reason),
    connectDevice: (device) => relay.connectRelayDevice(device),
    disconnectDevice: () => relay.disconnectRelayDevice(),
    startReporting: () => relay.startRelayReporting(),
    stopReporting: () => relay.stopRelayReporting(),
    getState: () => relay.relayStore.get(),
    hrServiceUuid: relay.HR_SERVICE_UUID,
    buildDiagnostics: () => diagnostics.relayDiagnostics.buildBundle(),
  };
}

async function createDefaultXiaomiDeps(): Promise<OneClickXiaomiDeps> {
  const xiaomi = await import('./xiaomi-protocol/index.ts');
  return {
    probeCapability: () => xiaomi.probeCapability(),
    loadPrefsIntoStore: () => xiaomi.loadPrefsIntoStore(),
    startScan: () => xiaomi.startScan(),
    stopScan: () => xiaomi.stopScan(),
    connectDevice: (device) => xiaomi.connectDevice(device),
    disconnect: () => xiaomi.disconnect(),
    requestToday: () => xiaomi.requestToday(),
    syncHistory: () => xiaomi.syncHistory(),
    savePrefs: (patch) => xiaomi.savePrefs(patch),
    getState: () => xiaomi.xiaomiStore.get(),
    buildDiagnostics: () => xiaomi.xiaomiDiagnostics.buildBundle(),
    readAuthKey: () => xiaomi.loadXiaomiPrefs().authKey ?? null,
    targetDeviceId: ONE_CLICK_TARGET_DEVICE_ID,
    gattSummary: () => {
      // 真机教训：连接/认证失败后 diagnostic context 里仍要能看到这次选了哪个家族/特征
      try {
        const diagnostics = xiaomi.xiaomiDiagnostics.getContext();
        const pick = diagnostics.gattPick;
        if (pick) {
          return `${pick.family} 家族 service=${pick.service} write=${pick.write} notify=${pick.notify}`;
        }
        const dump = diagnostics.gatt;
        if (dump && dump.length > 0) return `未选中特征（已采集 ${dump.length} 个服务）`;
        return null;
      } catch {
        return null;
      }
    },
  };
}

/** `/api/health/live?metric=heart_rate`：2xx 即"手机→PC 通"，解析出 hr 仅作回显确认 */
async function defaultFetchLive(): Promise<OneClickLiveResult> {
  if (typeof fetch !== 'function') return { ok: false, hr: null, detail: '当前环境没有 fetch' };
  try {
    // 有数据服务器基址 → 绝对地址；网页端 → 同源相对路径（行为不变）
    const url = apiUrl('/api/health/live?metric=heart_rate');
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return { ok: false, hr: null, detail: `HTTP ${res.status}` };
    const body = (await res.json().catch(() => null)) as { data?: { hr?: unknown } } | null;
    const hr = body?.data?.hr;
    return { ok: true, hr: typeof hr === 'number' ? hr : null };
  } catch (err) {
    return { ok: false, hr: null, detail: messageOf(err) };
  }
}

/** 默认平台探测：Capacitor 壳里为 capacitor，其余（含 SSR）为 browser；拿不到 UA/页面写「未采集」 */
async function defaultEnv(): Promise<OneClickEnvInfo> {
  let platform: OneClickEnvInfo['platform'] = 'browser';
  try {
    const core = await import('@capacitor/core');
    platform = core.Capacitor.isNativePlatform() ? 'capacitor' : 'browser';
  } catch {
    platform = 'browser';
  }
  const g = globalThis as {
    navigator?: { userAgent?: string };
    location?: { href?: string };
  };
  return {
    platform,
    ua: g.navigator?.userAgent ?? '（未采集）',
    href: g.location?.href ?? '（未采集）',
  };
}

/**
 * 默认 env 取值函数：平台/UA/页面在开跑时探测一次后固定。
 * 真机报告出现过 `平台：browser / UA：未采集`（误用了同步占位实现），
 * 这里必须走 `Capacitor.isNativePlatform()` + `navigator.userAgent`。
 */
async function createDefaultEnvFn(): Promise<() => OneClickEnvInfo> {
  const info = await defaultEnv();
  return () => ({ ...info });
}

/**
 * 三级复制兜底（与 relay-diagnostics 的 copyBundle 同一套思路，但这里复制的是
 * 已经组装好的报告文本）：clipboard → execCommand + textarea → 返回原文不抛。
 */
async function defaultCopyText(text: string): Promise<OneClickCopyResult> {
  const nav = (globalThis as { navigator?: { clipboard?: { writeText(v: string): Promise<void> } } }).navigator;
  const secure = (globalThis as { isSecureContext?: boolean }).isSecureContext;
  try {
    if (typeof nav?.clipboard?.writeText === 'function' && secure !== false) {
      await nav.clipboard.writeText(text);
      return { copied: true, method: 'clipboard' };
    }
  } catch (err) {
    /* 落到 execCommand 那一档 */
    void err;
  }

  const doc = (globalThis as { document?: Document }).document;
  try {
    if (typeof doc?.createElement === 'function' && typeof doc.body?.appendChild === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '0';
      ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.focus();
      ta.setSelectionRange(0, text.length);
      const ok = typeof doc.execCommand === 'function' && doc.execCommand('copy') === true;
      ta.remove();
      if (ok) return { copied: true, method: 'execCommand' };
    }
  } catch {
    /* 交给调用方把原文铺进 textarea */
  }

  return {
    copied: false,
    method: 'none',
    error:
      '剪贴板不可用（常见于 http://局域网IP 这类非安全上下文）：请长按报告文本框全选复制',
  };
}

/* ------------------------------------------------------------------ */
/* 保存到手机（Capacitor Filesystem）                                    */
/* ------------------------------------------------------------------ */

interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** 取全局 localStorage；SSR/Node/被禁用时返回 null（走 globalThis 是为了测试能桩它） */
function storage(): WebStorageLike | null {
  const candidate = (globalThis as { localStorage?: unknown }).localStorage as WebStorageLike | undefined;
  if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
    return null;
  }
  return candidate;
}

/** 归一化保存目录：去首尾/重复斜杠、丢弃 '.' 与 '..' 段、限长；空则默认 */
function normalizeSaveDir(input: unknown): string {
  if (typeof input !== 'string') return ONE_CLICK_SAVE_DIR_DEFAULT;
  const segments = input
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
  const dir = segments.join('/').slice(0, 120);
  return dir.length > 0 ? dir : ONE_CLICK_SAVE_DIR_DEFAULT;
}

/** 读本机保存目录（localStorage `ash.band.oneclick.saveDir`；空/非法/读失败 → 默认） */
export function getOneClickSaveDir(): string {
  const store = storage();
  if (!store) return ONE_CLICK_SAVE_DIR_DEFAULT;
  try {
    return normalizeSaveDir(store.getItem(ONE_CLICK_SAVE_DIR_STORE_KEY));
  } catch {
    return ONE_CLICK_SAVE_DIR_DEFAULT;
  }
}

/**
 * 设置保存目录并持久化（返回生效值）。
 * 归一化：`/酒店/测试数据/` → `酒店/测试数据`；`../evil` → `evil`；空 → 默认。
 */
export function setOneClickSaveDir(dir: string): string {
  const normalized = normalizeSaveDir(dir);
  const store = storage();
  if (store) {
    try {
      store.setItem(ONE_CLICK_SAVE_DIR_STORE_KEY, normalized);
    } catch {
      /* 隐私模式/配额满：记不住不影响本次保存 */
    }
  }
  // 让订阅 oneClickStore 的 UI 立刻看到「将保存到 手机存储/<saveDir>/」的变化
  set({ saveDir: normalized });
  return normalized;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 文件名：`一键测试报告-YYYYMMDD-HHmmss.txt`（本地时间，补零） */
export function buildOneClickReportFilename(at: number): string {
  const d = new Date(at);
  return (
    `一键测试报告-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}.txt`
  );
}

/**
 * Capacitor Filesystem 的最小结构（测试可注入 fake，不必加载真实插件）。
 *
 * `mkdir` 是可选的：真实插件命名空间里**没有**顶层 mkdir/writeFile（它们在
 * `Filesystem` 代理上），旧版插件/裁剪版本也可能没有 mkdir。缺 mkdir 时
 * 直接 writeFile（原生实现带 `recursive` 会自己建父目录），不能因此整条保存失败
 * ——真机踩过 `i.mkdir is not a function`（2026-10-17 用户截图）。
 */
export interface OneClickFilesystemLike {
  Directory: { ExternalStorage: string; Documents: string };
  Encoding: { UTF8: string };
  mkdir?(options: { path: string; directory: string; recursive: boolean }): Promise<void>;
  writeFile(options: {
    path: string;
    data: string;
    directory: string;
    encoding: string;
    recursive: boolean;
  }): Promise<void>;
}

/** `@capacitor/filesystem` 里本模块真正用到的那一小块（结构类型，便于单测桩） */
export interface CapacitorFilesystemModuleLike {
  Filesystem: {
    mkdir?: (options: { path: string; directory: string; recursive?: boolean }) => Promise<unknown>;
    writeFile?: (options: {
      path: string;
      data: string;
      directory: string;
      encoding?: string;
      recursive?: boolean;
    }) => Promise<unknown>;
  };
  Directory: { ExternalStorage: string; Documents: string };
  Encoding: { UTF8: string };
}

/**
 * 把 `@capacitor/filesystem` 的**模块命名空间**适配成 `OneClickFilesystemLike`。
 *
 * 真实模块导出的是 `{ Filesystem, Directory, Encoding }`，`mkdir/writeFile` 是
 * `Filesystem` 代理上的方法；直接把命名空间当 filesystem 传就会得到
 * `i.mkdir is not a function`。这个适配单独抽出来是为了能用假模块单测。
 */
export function filesystemLikeFromModule(mod: CapacitorFilesystemModuleLike): OneClickFilesystemLike {
  const proxy = mod.Filesystem;
  const like: OneClickFilesystemLike = {
    Directory: mod.Directory,
    Encoding: mod.Encoding,
    writeFile: (options) => {
      if (typeof proxy.writeFile !== 'function') {
        throw new Error('Filesystem 插件没有 writeFile（插件原生实现没装载，重新 cap sync + 出包）');
      }
      return proxy.writeFile(options).then(() => undefined);
    },
  };
  if (typeof proxy.mkdir === 'function') {
    const mkdir = proxy.mkdir.bind(proxy);
    like.mkdir = (options) => mkdir(options).then(() => undefined);
  }
  return like;
}

const SAVE_PERMISSION_RE = /permission|denied|eperm|eacces|not\s+authorized|forbidden|权限/i;
/** 父目录/路径类错误（真机 `Parent folder doesn't exist.` 就是这一类） */
const SAVE_PATH_RE = /parent folder|enoent|no such file|not\s+exist|不存在/i;

function permissionSaveError(raw: string): string {
  return `保存到手机失败（权限不足）：${raw}。${SAVE_PERMISSION_HINT}`;
}

function pathSaveError(raw: string): string {
  return (
    `保存到手机失败（建目录/父目录不存在）：${raw}。建目录失败：请确认已给本应用「所有文件访问权限」；` +
    '若已授权仍失败，把 saved.path 和错误原文发回（已自动尝试退回 Documents 目录保存）'
  );
}

function genericSaveError(raw: string): string {
  return (
    `保存到手机失败：${raw}。请确认已给本应用「所有文件访问权限」（OriginOS 也可能叫「所有文件访问」）后重试，` +
    '或把 saved.path 和错误原文发回'
  );
}

/** 把插件/系统异常翻译成人话（权限/路径分别给可执行指引；不含报告正文，因此不会带 authkey） */
function describeSaveError(err: unknown): string {
  const message = messageOf(err);
  if (SAVE_PERMISSION_RE.test(message)) return permissionSaveError(message);
  if (SAVE_PATH_RE.test(message)) return pathSaveError(message);
  return genericSaveError(message);
}

/** ExternalStorage + Documents 两处都失败后，按错误类别给人话 */
function describeSaveFailure(attempts: Array<{ directory: string; error: string }>): string {
  const joined = attempts.map((attempt) => `${attempt.directory}：${attempt.error}`).join('；');
  const all = attempts.map((attempt) => attempt.error).join('；');
  if (SAVE_PERMISSION_RE.test(all)) return permissionSaveError(joined);
  if (SAVE_PATH_RE.test(all)) return pathSaveError(joined);
  return genericSaveError(joined);
}

const isAlreadyExistsError = (err: unknown): boolean => /exist/i.test(messageOf(err));

/**
 * 保存报告到手机（可注入 fake filesystem，单测直接跑）：
 *
 * 1. `ExternalStorage`：**先 mkdir（已存在忽略）再 writeFile**——真机上
 *    `writeFile({recursive:true})` 在 ExternalStorage 的多级中文目录上会抛
 *    `Parent folder doesn't exist.`（用户 2026-10-17 截图）；
 * 2. 失败自动回退 `Directory.Documents` 下同路径，成功时 path 标 `Documents/<dir>/<filename>`；
 * 3. 两处都失败才报错，并按 权限 / 路径父目录 / 其他 三类给人话。
 */
export async function saveReportWithFilesystem(
  filesystem: OneClickFilesystemLike,
  text: string,
  dir: string,
  filename: string,
): Promise<OneClickSaveResult> {
  const targetPath = `${dir}/${filename}`;
  const attempts = [
    { directory: filesystem.Directory.ExternalStorage, label: 'ExternalStorage', pathPrefix: '' },
    { directory: filesystem.Directory.Documents, label: 'Documents', pathPrefix: 'Documents/' },
  ];
  const failures: Array<{ directory: string; error: string }> = [];

  for (const attempt of attempts) {
    try {
      if (typeof filesystem.mkdir === 'function') {
        try {
          await filesystem.mkdir({ path: dir, directory: attempt.directory, recursive: true });
        } catch (err) {
          // 目录已存在是正常路径（不同 ROM/插件版本抛法不同：Directory exists / already exists）
          if (!isAlreadyExistsError(err)) throw err;
        }
      }
      await filesystem.writeFile({
        path: targetPath,
        data: text,
        directory: attempt.directory,
        encoding: filesystem.Encoding.UTF8,
        recursive: true,
      });
      return { ok: true, path: `${attempt.pathPrefix}${targetPath}`, dir };
    } catch (err) {
      failures.push({ directory: attempt.label, error: messageOf(err) });
    }
  }

  return { ok: false, dir, error: describeSaveFailure(failures) };
}

/**
 * 默认保存实现：**动态 import** Capacitor 插件（桌面浏览器一行都不加载）。
 * 非原生平台返回 null（不报错、不弹窗）；原生走 `saveReportWithFilesystem`。
 */
async function defaultSaveReport(text: string, dir: string): Promise<OneClickSaveResult | null> {
  let native = false;
  try {
    const core = await import('@capacitor/core');
    native = core.Capacitor.isNativePlatform() === true;
  } catch {
    native = false;
  }
  if (!native) return null;

  let mod: CapacitorFilesystemModuleLike;
  try {
    mod = (await import('@capacitor/filesystem')) as unknown as CapacitorFilesystemModuleLike;
  } catch (err) {
    return {
      ok: false,
      dir,
      error: `文件系统插件不可用（需在 App 内；重新 npx cap sync android 再出包）：${messageOf(err)}`,
    };
  }

  // 注意：传的是 Filesystem 代理适配后的对象，不是模块命名空间（命名空间上没有 mkdir/writeFile）
  return saveReportWithFilesystem(
    filesystemLikeFromModule(mod),
    text,
    dir,
    buildOneClickReportFilename(Date.now()),
  );
}

/** 默认「数据服务器」状态：读 server-base（localStorage）；本地壳判定在本地做 */
function defaultServerDeps(): OneClickServerDeps {
  return {
    hasServer: () => hasServer(),
    base: () => getServerBase(),
    isLocalShell: () => isLocalShellOrigin(),
  };
}

/** 只在缺哪组时才动态 import 哪组：测试注入 fake 时一行真实模块都不会加载 */
async function resolveDeps(overrides: OneClickDepsOverrides): Promise<OneClickDeps> {
  const relay = overrides.relay ?? (await createDefaultRelayDeps());
  const xiaomi = overrides.xiaomi ?? (await createDefaultXiaomiDeps());
  return {
    relay,
    xiaomi,
    server: overrides.server ?? defaultServerDeps(),
    fetchLive: overrides.fetchLive ?? defaultFetchLive,
    now: overrides.now ?? (() => Date.now()),
    sleep:
      overrides.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        })),
    copyText: overrides.copyText ?? defaultCopyText,
    env: overrides.env ?? (await createDefaultEnvFn()),
    saveReport: overrides.saveReport ?? defaultSaveReport,
  };
}

/* ------------------------------------------------------------------ */
/* 运行时上下文与步骤工具                                               */
/* ------------------------------------------------------------------ */

interface ServerFacts {
  /** 用户配置了数据服务器基址 */
  configured: boolean;
  /** 基址原文（只进报告"已配置 <base>"，不含 authkey） */
  base: string;
  /** 离线模式：本地打包壳 + 没配置服务器（env 不探测、不判 fail） */
  offline: boolean;
  /** 网页同源（没 base 但有 /api）：照旧用相对路径探测 */
  sameOrigin: boolean;
}

interface RunFacts {
  relayAvailable: boolean;
  relayCapabilityReason: string | null;
  xiaomiAvailable: boolean;
  xiaomiCapabilityReason: string | null;
  authKeySet: boolean;
  live: OneClickLiveResult | null;
  server: ServerFacts;
  selectedDevice: XiaomiScannedDevice | null;
}

interface RunContext {
  mode: OneClickMode;
  deps: OneClickDeps;
  startedAt: number;
  env: OneClickEnvInfo;
  facts: RunFacts;
  log: typeof pushLog;
  aborted: () => boolean;
}

type StepOutcome = { status: 'ok' | 'fail' | 'skip'; detail?: string };

function patchStep(id: OneClickStepId, patch: Partial<OneClickStep>): void {
  set({
    steps: snapshot.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)),
  });
}

function stepOf(id: OneClickStepId): OneClickStep | undefined {
  return snapshot.steps.find((step) => step.id === id);
}

function beginStep(ctx: RunContext, id: OneClickStepId): void {
  const label = ONE_CLICK_STEP_LABELS[id];
  patchStep(id, { status: 'running', startedAt: ctx.deps.now(), detail: undefined });
  set({ currentStep: id });
  ctx.log(`→ ${label}`);
}

function endStep(ctx: RunContext, id: OneClickStepId, outcome: StepOutcome): void {
  const label = ONE_CLICK_STEP_LABELS[id];
  patchStep(id, { status: outcome.status, endedAt: ctx.deps.now(), detail: outcome.detail });
  const mark = outcome.status === 'ok' ? '✔' : outcome.status === 'skip' ? '⏭' : '✘';
  const suffix = outcome.detail ? `：${outcome.detail}` : '';
  ctx.log(`${mark} ${label}${suffix}`, outcome.status === 'fail' ? 'error' : outcome.status === 'skip' ? 'warn' : 'info');
}

/** 跑一个步骤：异常一律吞成 fail（编排层永不 reject），并保证 running 状态被收尾 */
async function guarded(ctx: RunContext, id: OneClickStepId, fn: () => Promise<StepOutcome>): Promise<void> {
  beginStep(ctx, id);
  if (ctx.aborted()) {
    endStep(ctx, id, { status: 'skip', detail: '已中止（用户点击停止）' });
    return;
  }
  let outcome: StepOutcome;
  try {
    outcome = await fn();
  } catch (err) {
    outcome = { status: 'fail', detail: messageOf(err) };
  }
  if (ctx.aborted() && outcome.status === 'ok') {
    // 数据已经拿到了就别报错，但标注一下中止期间收的尾
    outcome = { status: 'ok', detail: `${outcome.detail ?? ''}（中止后续收尾）`.trim() };
  }
  endStep(ctx, id, outcome);
}

/** 轮询等一个条件：超时返回 timeout，中止优先（每个轮询点都看） */
type WaitResult<T> = { ok: true; value: T } | { ok: false; reason: 'timeout' | 'aborted' };

async function waitFor<T>(ctx: RunContext, check: () => T | null, timeoutMs: number): Promise<WaitResult<T>> {
  const deadline = ctx.deps.now() + timeoutMs;
  for (;;) {
    if (ctx.aborted()) return { ok: false, reason: 'aborted' };
    let value: T | null = null;
    try {
      value = check();
    } catch {
      value = null;
    }
    if (value != null) return { ok: true, value };
    if (ctx.deps.now() >= deadline) return { ok: false, reason: 'timeout' };
    try {
      await ctx.deps.sleep(ONE_CLICK_POLL_MS);
    } catch {
      /* sleep 失败不能卡死流程 */
    }
  }
}

function waitFailureOutcome(ctx: RunContext, timeoutDetail: string): StepOutcome {
  return ctx.aborted() ? { status: 'skip', detail: '已中止（用户点击停止）' } : { status: 'fail', detail: timeoutDetail };
}

/** 尽力而为的清理调用：异常只记日志，绝不打断收尾 */
async function bestEffort(ctx: RunContext, label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    ctx.log(`清理 ${label} 失败（忽略）：${messageOf(err)}`, 'warn');
  }
}

/* ------------------------------------------------------------------ */
/* 各步骤实现                                                          */
/* ------------------------------------------------------------------ */

async function runEnvStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'env', async () => {
    const { deps, mode } = ctx;
    const reasons: string[] = [];
    const bits: string[] = [];

    // 1) 能力探测（relay 一次；私有协议模式再探一次 xiaomi）
    try {
      await deps.relay.probeCapability();
      deps.relay.loadPrefsIntoStore();
    } catch (err) {
      ctx.log(`心率广播能力探测异常：${messageOf(err)}`, 'warn');
    }
    if (mode !== 'hr') {
      try {
        await deps.xiaomi.probeCapability();
        deps.xiaomi.loadPrefsIntoStore();
      } catch (err) {
        ctx.log(`私有协议能力探测异常：${messageOf(err)}`, 'warn');
      }
    }

    // 2) 数据服务器状态：配置了基址 → 探测；本地壳 + 未配置 → 离线（跳过，不判 fail）；
    //    网页同源（没基址但有 /api）→ 照旧用相对路径探测
    const server: ServerFacts = deps.server.hasServer()
      ? { configured: true, base: deps.server.base(), offline: false, sameOrigin: false }
      : deps.server.isLocalShell()
        ? { configured: false, base: '', offline: true, sameOrigin: false }
        : { configured: false, base: '', offline: false, sameOrigin: true };
    ctx.facts.server = server;

    let live: OneClickLiveResult | null = null;
    if (!server.offline) {
      try {
        live = await deps.fetchLive();
      } catch (err) {
        live = { ok: false, hr: null, detail: messageOf(err) };
      }
    }
    ctx.facts.live = live;

    // 3) 从 store 读能力与 authkey（能力探测动作会把本机偏好灌进去）
    const relayState = deps.relay.getState();
    ctx.facts.relayAvailable = relayState.capability === 'available';
    ctx.facts.relayCapabilityReason = relayState.capabilityReason;
    bits.push(
      ctx.facts.relayAvailable ? '心率广播能力可用' : `心率广播不可用：${relayState.capabilityReason ?? '需在 App 内'}`,
    );

    if (mode !== 'hr') {
      const xiaomiState = deps.xiaomi.getState();
      ctx.facts.xiaomiAvailable = xiaomiState.capability === 'available';
      ctx.facts.xiaomiCapabilityReason = xiaomiState.capabilityReason;
      ctx.facts.authKeySet = xiaomiState.prefs.authKeySet === true;
      bits.push(
        ctx.facts.xiaomiAvailable ? '私有协议能力可用' : `私有协议不可用：${xiaomiState.capabilityReason ?? '需在 App 内'}`,
      );
      bits.push(ctx.facts.authKeySet ? 'authkey 已保存' : 'authkey 未保存');
    }

    // 数据服务器：离线模式下只记一句提示，不算失败（本地 App 没配后端是合法状态）
    if (server.offline) {
      bits.push('离线模式：未配置数据服务器（只做本机测试）');
    } else if (live) {
      bits.push(live.ok ? '数据服务器可达' : `数据服务器不可达：${live.detail ?? '未知原因'}`);
    }

    if (!ctx.facts.relayAvailable) {
      reasons.push(`心率广播不可用：${ctx.facts.relayCapabilityReason ?? '需在 App 内（桌面浏览器没有 BLE）'}`);
    }
    if (mode !== 'hr' && !ctx.facts.xiaomiAvailable) {
      reasons.push(`私有协议不可用：${ctx.facts.xiaomiCapabilityReason ?? '需在 App 内（桌面浏览器没有 BLE）'}`);
    }
    if (!server.offline && (!live || !live.ok)) {
      reasons.push(`数据服务器不可达：${live?.detail ?? 'fetch 失败'}`);
    }
    if (mode !== 'hr' && !ctx.facts.authKeySet) reasons.push(AUTHKEY_HINT);

    if (reasons.length > 0) return { status: 'fail', detail: reasons.join('；') };
    return { status: 'ok', detail: bits.join('；') };
  });
}

/** 从扫描结果里挑一台"像手环"的设备（心率广播用） */
function pickHrDevice(devices: ScannedDevice[], hrServiceUuid: string): ScannedDevice | null {
  const want = hrServiceUuid.toLowerCase().replace(/-/g, '');
  const byUuid = devices.find((device) =>
    device.uuids.some((uuid) => uuid.toLowerCase().replace(/-/g, '') === want),
  );
  if (byUuid) return byUuid;
  // 放宽：名字像手环的（手环经常不广播 180D，或广播包没带 UUID）
  return devices.find((device) => HR_NAME_RE.test(device.name ?? '')) ?? null;
}

async function runHrStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'hr', async () => {
    const { deps, mode } = ctx;
    if (mode === 'private') return { status: 'skip', detail: '仅私有协议模式：跳过心率广播' };
    if (!ctx.facts.relayAvailable) {
      return {
        status: 'skip',
        detail: `心率广播能力不可用：${ctx.facts.relayCapabilityReason ?? '需在 App 内（桌面浏览器没有 BLE）'}`,
      };
    }

    try {
      await deps.relay.startScan();
    } catch (err) {
      return { status: 'fail', detail: `心率广播扫描启动失败：${messageOf(err)}` };
    }

    const found = await waitFor(
      ctx,
      () => pickHrDevice(deps.relay.getState().devices, deps.relay.hrServiceUuid),
      ONE_CLICK_TIMEOUTS.hrScanMs,
    );
    await bestEffort(ctx, '心率广播扫描', () => deps.relay.stopScan('一键测试：扫描结束'));

    if (!found.ok) {
      return waitFailureOutcome(
        ctx,
        '15 秒内没扫到带心率广播的手环：确认手环已打开「心率广播」开关并亮屏、手机蓝牙和权限正常；' +
          '旁边的小米运动健康会抢连，建议先强制停止它再试',
      );
    }

    const device = found.value;
    ctx.log(`找到心率广播设备：${device.name ?? '（无名）'} · ${device.deviceId}`);
    // 扫描到即停，但上面已停过一次（幂等）；这里不重复

    try {
      await deps.relay.connectDevice(device);
    } catch (err) {
      return { status: 'fail', detail: `连接心率广播设备失败：${messageOf(err)}` };
    }

    const notifying = await waitFor(ctx, () => (deps.relay.getState().notifying ? true : null), ONE_CLICK_TIMEOUTS.hrNotifyMs);
    if (!notifying.ok) {
      return waitFailureOutcome(
        ctx,
        '连接后 10 秒内没订阅到心率服务（0x2A37）：确认手环已打开「心率广播」；' +
          '若小米运动健康在后台占着链路，先强制停止它再试',
      );
    }

    try {
      await deps.relay.startReporting();
    } catch (err) {
      return { status: 'fail', detail: `启动心率上报失败：${messageOf(err)}` };
    }

    const firstHr = await waitFor(ctx, () => deps.relay.getState().lastHr, ONE_CLICK_TIMEOUTS.hrFirstHrMs);
    if (!firstHr.ok) {
      return waitFailureOutcome(
        ctx,
        '已连接但 12 秒内没收到心率帧：确认手环佩戴贴合、正在测心率；' +
          '也可能是小米运动健康把链路的通知抢走了',
      );
    }

    // 服务端回显：有值更好，没值只记 warn（入库可能有延迟，不算失败）；离线模式不探测
    let echoText: string;
    if (ctx.facts.server.offline) {
      echoText = '离线模式：未验证服务端回显（只做本机测试）';
    } else {
      echoText = '服务端可达但还没有心率数据（不算失败）';
      try {
        const echo = await deps.fetchLive();
        if (echo.ok && echo.hr != null) echoText = `服务端回显 ${echo.hr} 次/分`;
        else if (!echo.ok) echoText = `服务端回显确认失败（${echo.detail ?? '接口不可达'}，不算失败）`;
      } catch (err) {
        echoText = `服务端回显确认异常（${messageOf(err)}，不算失败）`;
      }
    }

    return {
      status: 'ok',
      detail: `${device.name ?? device.deviceId} · 收到 ${firstHr.value} 次/分 · ${echoText}`,
    };
  });

  // relay 用完立刻还链路：私有协议下一步就要抢这条 BLE 链路（失败也尽力清理）
  await bestEffort(ctx, '心率上报', () => ctx.deps.relay.stopReporting());
  await bestEffort(ctx, '心率广播连接', () => ctx.deps.relay.disconnectDevice());
}

/** 私有协议步骤的统一闸门：模式不符/能力不可用/没 authkey/已中止 → skip 原因 */
function privateGate(ctx: RunContext): string | null {
  if (ctx.mode === 'hr') return '仅心率广播模式：跳过私有协议';
  if (ctx.aborted()) return '已中止（用户点击停止）';
  if (!ctx.facts.xiaomiAvailable) {
    return `私有协议能力不可用：${ctx.facts.xiaomiCapabilityReason ?? '需在 App 内（桌面浏览器没有 BLE）'}`;
  }
  if (!ctx.facts.authKeySet) return AUTHKEY_HINT;
  return null;
}

/** 上一步没 ok 时，后续步骤 skip 并说明被哪一步挡住 */
function blockedByPrevious(ctx: RunContext, previous: OneClickStepId): string | null {
  const step = stepOf(previous);
  if (!step || step.status === 'ok') return null;
  return `上一步「${ONE_CLICK_STEP_LABELS[previous]}」未通过${step.detail ? `：${step.detail}` : ''}`;
}

/**
 * 起一次私有协议扫描并等结果。
 * 返回设备列表，或一段"为什么扫不到"的可执行原因（调用方负责包成 fail）。
 */
async function scanXiaomiForBands(
  ctx: RunContext,
): Promise<{ devices: XiaomiScannedDevice[] } | { error: string }> {
  const { deps } = ctx;
  try {
    await deps.xiaomi.startScan();
  } catch (err) {
    return { error: `私有协议扫描启动失败：${messageOf(err)}` };
  }

  // 等到"扫描结束且有结果"（扫完再挑候选，避免拿到半截列表）
  const found = await waitFor(
    ctx,
    () => {
      const state = deps.xiaomi.getState();
      if (state.scanning) return null;
      return state.devices.length > 0 ? state.devices : null;
    },
    ONE_CLICK_TIMEOUTS.privateScanMs,
  );
  await bestEffort(ctx, '私有协议扫描', () => deps.xiaomi.stopScan());

  const devices = found.ok ? found.value : deps.xiaomi.getState().devices;
  if (devices.length === 0) {
    return {
      error:
        '15 秒内没扫到手环：确认手环在附近且亮屏、系统蓝牙已开、App 有"附近的设备"权限；' +
        '小米运动健康在后台时会抢连，先强制停止它再试。也可以先在下方私有协议卡手动连一次，之后一键会记住设备',
    };
  }
  return { devices };
}

async function runPrivateScanStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'privateScan', async () => {
    const { deps } = ctx;
    const gate = privateGate(ctx);
    if (gate) return { status: 'skip', detail: gate };

    // ① 一键测试固定目标（本机联调：手环 11）——**先扫描，再认目标**。
    //    不跳过扫描：真机上"只凭记住的 MAC 直连"出现过 35s Connection timeout
    //    （2026-10-17 23:20 报告的第 2 次连接），而"先扫再连"每次都连得上；
    //    扫描顺带也是"目标手环到底在不在广播"的探针。
    //
    //    2026-10-18 真机实测后改的三层认法（详见 ONE_CLICK_TARGET_DEVICE_IDS 注释）：
    //    MAC 别名表（身份地址 + 历史随机地址）→ 名字/型号模式；**只认同款手环**，
    //    绝不因为"只扫到别的手环"就改连隔壁那台（2026-10-17 白烧一轮的教训）。
    const targetId = deps.xiaomi.targetDeviceId;
    if (targetId) {
      const result = await scanXiaomiForBands(ctx);
      if ('error' in result) return waitFailureOutcome(ctx, result.error);
      const devices = result.devices;

      // MAC 别名优先；认不出再按名字/型号（地址会重新生成，名字和型号不会）
      const byMac = devices.filter((device) => isOneClickTargetMac(device.deviceId, targetId));
      const byName = devices.filter((device) => isOneClickTargetName(device.name));
      const candidates = byMac.length > 0 ? byMac : byName;

      if (candidates.length === 0) {
        return waitFailureOutcome(
          ctx,
          `没扫到一键测试的目标手环（${ONE_CLICK_TARGET_DEVICE_NAME} · 地址 ${ONE_CLICK_TARGET_DEVICE_IDS.join(' / ')}）：` +
            '① 手环**已绑定**小米运动健康时不会对外广播，先在手环「设置 → Share HR / 心率共享」打开，' +
            '或在小米运动健康里解绑（解绑后屏幕显示二维码、地址变成身份地址）；' +
            '② 手环要亮屏、在身边；③ 小米运动健康在后台会抢连，先强制停止它。' +
            `本次共扫到 ${devices.length} 台设备：${describeScannedDevices(devices)}`,
        );
      }

      // 同款手环多于一台时不猜（可能是别人的手环/旁边还有一只手环 11）：列出来让人点选
      if (candidates.length > 1) {
        return waitFailureOutcome(
          ctx,
          `扫到 ${candidates.length} 台"像手环 11"的设备，无法确定要测哪台：` +
            `${describeScannedDevices(candidates)}。` +
            '请在下方「小米私有协议」卡里点选你要的那台连一次（之后一键会记住它），' +
            '或在「设备 ID」输入框里直接填手环的地址再重跑',
        );
      }

      const hit = candidates[0]!;
      ctx.facts.selectedDevice = hit;
      try {
        await deps.xiaomi.savePrefs({
          deviceId: hit.deviceId,
          ...(hit.name ? { deviceName: hit.name } : {}),
        });
      } catch (err) {
        ctx.log(`记住设备失败（不影响本次测试）：${messageOf(err)}`, 'warn');
      }
      const hitRssi = hit.rssi == null ? '' : `（RSSI ${hit.rssi}）`;
      const how = byMac.length > 0 ? '' : '（按名字认到：地址已重新生成）';
      ctx.log(`目标手环：${hit.name ?? '（无名）'} · ${hit.deviceId}${how || '（MAC 命中）'}`);
      return { status: 'ok', detail: `目标手环 ${hit.name ?? '（无名）'} · ${hit.deviceId}${hitRssi}${how}` };
    }

    // ② 上次记住的设备：不再扫（省 12 秒，也避开"扫不到但连得上"的情况）
    const xiaomiState = deps.xiaomi.getState();
    const savedId = xiaomiState.prefs.deviceId;
    if (savedId) {
      const device: XiaomiScannedDevice = {
        deviceId: savedId,
        name: xiaomiState.prefs.deviceName ?? null,
        rssi: null,
        uuids: [],
        xiaomiHint: true,
      };
      ctx.facts.selectedDevice = device;
      return { status: 'ok', detail: `用已记住的设备：${device.name ?? device.deviceId}（跳过扫描）` };
    }

    // ③ 没固定目标、也没记住设备：扫描 + 从候选里挑
    const result = await scanXiaomiForBands(ctx);
    if ('error' in result) return waitFailureOutcome(ctx, result.error);
    const devices = result.devices;

    // 候选排序：名字像手环 / 广播里带小米私有服务的优先，再按 RSSI 降序
    const named = devices.filter((device) => NAME_HINT_RE.test(device.name ?? '') || device.xiaomiHint);
    if (named.length === 0) {
      return {
        status: 'fail',
        detail: `扫到 ${devices.length} 台无法确定哪台是手环：请在下方私有协议卡手动点选一次，之后一键会记住`,
      };
    }
    named.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));

    // 多台候选时**不猜**：真机教训（2026-10-17 深夜）——同一环境里有两台"像手环"的设备
    // （手环 11 与手环 7），旧逻辑按 RSSI 取了最近的那台，整轮测试跑在**另一台**手环上，
    // 报告却写着"认证失败"，白烧一轮。宁可让用户点一次，也不给可信度为零的结果。
    if (named.length > 1) {
      const list = named
        .slice(0, 6)
        .map((d) => `${d.name ?? '（无名）'} · ${d.deviceId}`)
        .join('；');
      return {
        status: 'fail',
        detail:
          `扫到 ${named.length} 台像手环的设备，无法确定要测哪台：${list}。` +
          '请在下方「小米私有协议」卡里点选你要的那台连一次（之后一键会记住它），' +
          '或在「设备 ID」输入框里直接填手环的 MAC 再重跑',
      };
    }

    const selected = named[0]!;
    ctx.facts.selectedDevice = selected;

    try {
      await deps.xiaomi.savePrefs({
        deviceId: selected.deviceId,
        ...(selected.name ? { deviceName: selected.name } : {}),
      });
    } catch (err) {
      ctx.log(`记住设备失败（不影响本次测试）：${messageOf(err)}`, 'warn');
    }

    const rssi = selected.rssi == null ? '' : `（RSSI ${selected.rssi}）`;
    return { status: 'ok', detail: `${selected.name ?? '（无名）'} · ${selected.deviceId}${rssi}` };
  });
}

async function runPrivateConnectStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'privateConnect', async () => {
    const { deps } = ctx;
    const gate = privateGate(ctx);
    if (gate) return { status: 'skip', detail: gate };
    const blocked = blockedByPrevious(ctx, 'privateScan');
    if (blocked) return { status: 'skip', detail: blocked };
    const device = ctx.facts.selectedDevice;
    if (!device) return { status: 'skip', detail: '没有要连接的设备（扫描未产出候选）' };

    try {
      await deps.xiaomi.connectDevice(device);
    } catch (err) {
      // connectDevice 内部已把错误写进 store.error，这里只作为兜底
      return { status: 'fail', detail: messageOf(err) };
    }

    const ready = await waitFor(ctx, () => {
      const state = deps.xiaomi.getState();
      if (state.state === 'error') return { kind: 'error' as const, message: state.error ?? '连接/认证失败' };
      if (state.state === 'ready') return { kind: 'ready' as const };
      return null;
    }, ONE_CLICK_TIMEOUTS.privateReadyMs);

    if (!ready.ok) {
      const storeError = deps.xiaomi.getState().error;
      const gatt = deps.xiaomi.gattSummary?.() ?? '';
      return waitFailureOutcome(
        ctx,
        `20 秒内没有连接/认证完成：${storeError ?? '设备无应答'}。${PRIVATE_TIMEOUT_HINT}` +
          (gatt ? `；GATT：${gatt}` : ''),
      );
    }
    if (ready.value.kind === 'error') {
      const gatt = deps.xiaomi.gattSummary?.() ?? '';
      return {
        status: 'fail',
        detail: `${ready.value.message}${gatt ? `；GATT：${gatt}` : ''}`,
      };
    }

    const gatt = deps.xiaomi.getState().gatt;
    const gattDetail = deps.xiaomi.gattSummary?.() ?? (gatt ? `${gatt.family} 家族` : null);
    return { status: 'ok', detail: `已就绪${gattDetail ? ` · GATT：${gattDetail}` : ''}` };
  });
}

async function runAuthStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'auth', async () => {
    const gate = privateGate(ctx);
    if (gate) return { status: 'skip', detail: gate };
    const blocked = blockedByPrevious(ctx, 'privateConnect');
    if (blocked) return { status: 'skip', detail: blocked };

    const { authStep, error } = ctx.deps.xiaomi.getState();
    if (authStep >= 3) return { status: 'ok', detail: `认证三步完成（${authStep}/3）` };
    return {
      status: 'fail',
      detail: `认证未完成（进度 ${authStep}/3）${error ? `：${error}` : `。${PRIVATE_TIMEOUT_HINT}`}`,
    };
  });
}

async function runBasicStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'basic', async () => {
    const { deps } = ctx;
    const gate = privateGate(ctx);
    if (gate) return { status: 'skip', detail: gate };
    const blocked = blockedByPrevious(ctx, 'auth');
    if (blocked) return { status: 'skip', detail: blocked };

    try {
      await deps.xiaomi.requestToday();
    } catch (err) {
      return { status: 'fail', detail: `请求今日数据失败：${messageOf(err)}` };
    }

    const got = await waitFor(ctx, () => {
      const state = deps.xiaomi.getState();
      if (state.lastBasic != null || state.lastHr != null) return { basic: state.lastBasic, hr: state.lastHr };
      return null;
    }, ONE_CLICK_TIMEOUTS.basicMs);

    if (!got.ok) {
      return waitFailureOutcome(
        ctx,
        '认证已通过但 10 秒内没收到基础数据：手环可能被别的 App 抢走了通知，强制停止小米运动健康后重试',
      );
    }

    const bits: string[] = [];
    if (got.value.basic) {
      bits.push(`步数 ${got.value.basic.steps}`);
      bits.push(`热量 ${got.value.basic.calories} 千卡`);
      if (got.value.basic.heartRate != null) bits.push(`心率 ${got.value.basic.heartRate} 次/分`);
    } else if (got.value.hr != null) {
      bits.push(`心率 ${got.value.hr} 次/分`);
    }
    return { status: 'ok', detail: bits.join(' · ') || '已收到基础数据' };
  });
}

async function runHistoryStep(ctx: RunContext): Promise<void> {
  await guarded(ctx, 'history', async () => {
    const { deps } = ctx;
    const gate = privateGate(ctx);
    if (gate) return { status: 'skip', detail: gate };
    const blocked = blockedByPrevious(ctx, 'basic');
    if (blocked) return { status: 'skip', detail: blocked };

    try {
      await deps.xiaomi.syncHistory();
    } catch (err) {
      return { status: 'fail', detail: `历史同步调用失败：${messageOf(err)}` };
    }

    const finished = await waitFor(
      ctx,
      () => {
        const sync = deps.xiaomi.getState().sync;
        return sync.running ? null : sync;
      },
      ONE_CLICK_TIMEOUTS.historyMs,
    );

    if (!finished.ok) {
      return waitFailureOutcome(
        ctx,
        '历史同步 120 秒内没收尾：链路可能断了；强制停止小米运动健康后重试，' +
          '并把下方诊断包（含 capture.jsonl）发回来',
      );
    }

    const sync = finished.value;
    if (sync.results.length === 0) {
      return {
        status: 'fail',
        detail: sync.error ?? '设备今天没有历史数据（0 条可同步）',
      };
    }
    const okCount = sync.results.filter((result) => result.ok).length;
    const failed = sync.results.length - okCount;
    if (okCount === 0) {
      const firstError = sync.results.find((result) => !result.ok)?.error ?? '原因未知';
      return { status: 'fail', detail: `${sync.results.length} 条全部失败：${firstError}` };
    }
    return {
      status: 'ok',
      detail: `成功 ${okCount} 条 / 失败 ${failed} 条${failed > 0 ? '（失败原因见诊断包与日志）' : ''}`,
    };
  });
}

/* ------------------------------------------------------------------ */
/* 报告                                                                */
/* ------------------------------------------------------------------ */

function formatLocalTime(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 报告里绝不能出现 authkey 明文：最后再洗一遍（诊断包自己也会脱敏，这里兜底） */
function redactAuthKey(text: string, authKey: string | null): string {
  if (!authKey) return text;
  const key = authKey.trim();
  if (key.length < 4) return text;
  return text.replace(new RegExp(escapeRe(key), 'gi'), '[authkey]');
}

function stepDurationSec(step: OneClickStep, now: number): number {
  if (step.startedAt == null) return 0;
  const end = step.endedAt ?? now;
  return Math.max(0, (end - step.startedAt) / 1000);
}

function statusWord(status: OneClickStepStatus): string {
  return status;
}

function diagnosticsSection(title: string, build: () => { text: string }): string {
  try {
    const bundle = build();
    const text = typeof bundle?.text === 'string' ? bundle.text.trim() : '';
    return `---- ${title} ----\n${text.length > 0 ? text : '（未生成，原因：诊断模块返回空文本）'}`;
  } catch (err) {
    return `---- ${title} ----\n（未生成，原因：${messageOf(err)}）`;
  }
}

function buildReportText(ctx: RunContext): string {
  const { deps, mode } = ctx;
  const now = deps.now();
  const elapsed = Math.max(0, (now - ctx.startedAt) / 1000).toFixed(1);
  const steps = snapshot.steps;
  const authKey = (() => {
    try {
      return deps.xiaomi.readAuthKey();
    } catch {
      return null;
    }
  })();
  const authKeySet = ctx.facts.authKeySet || (authKey != null && authKey.trim().length > 0);
  const server = ctx.facts.server;
  const serverLine = server.offline
    ? '数据服务器：未配置（离线模式）'
    : server.configured
      ? `数据服务器：已配置 ${server.base}`
      : '数据服务器：未配置（网页同源 /api）';

  const stepLine = steps
    .map((step, index) => {
      // 报告步骤此刻还在 running：它只要能生成出这段文本，就算成功
      const status = step.id === 'report' ? 'ok' : step.status;
      return `${CIRCLED[index] ?? `(${index + 1})`} ${step.label} ${statusWord(status)}(${stepDurationSec(step, now).toFixed(1)}s)`;
    })
    .join(' ');

  const problemLines = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.status === 'fail' || step.status === 'skip')
    .map(({ step, index }) => {
      const reason = step.detail ? step.detail : step.status === 'skip' ? '本模式不测此项/前置未通过' : '原因未记录';
      return `  - ${CIRCLED[index] ?? `(${index + 1})`} ${step.label} ${step.status}：${reason}`;
    });

  const lines: string[] = [
    '====== 一键测试报告 ======',
    `时间：${formatLocalTime(now)}   模式：${ONE_CLICK_MODE_LABELS[mode]}   总耗时：${elapsed} 秒`,
    `平台：${ctx.env.platform}   UA：${ctx.env.ua}   页面：${ctx.env.href}`,
    `authkey 已保存：${authKeySet ? '是' : '否'}（永不输出明文）`,
    serverLine,
    `步骤：${stepLine}`,
    '失败/跳过原因汇总：',
    ...(problemLines.length > 0 ? problemLines : ['  （无）']),
    diagnosticsSection('诊断包 A：手机中继', () => deps.relay.buildDiagnostics()),
    diagnosticsSection('诊断包 B：私有协议', () => deps.xiaomi.buildDiagnostics()),
  ];

  return redactAuthKey(lines.join('\n'), authKey);
}

async function runReportStep(ctx: RunContext): Promise<void> {
  // 报告步骤**不因中止而跳过**：中止恰恰是最需要把"测到哪一步、为什么停"带回来的场景
  beginStep(ctx, 'report');
  let outcome: StepOutcome;
  try {
    const text = buildReportText(ctx);

    // 1) 复制：clipboard → execCommand → 失败也把原文留在 report.text（UI 铺 textarea）
    let copy: OneClickCopyResult;
    try {
      copy = await ctx.deps.copyText(text);
    } catch (err) {
      copy = { copied: false, method: 'none', error: messageOf(err) };
    }

    // 2) 自动保存到手机公共目录（桌面浏览器 saved=null；保存失败不影响步骤状态）
    const saveDir = getOneClickSaveDir();
    let saved: OneClickSaveResult | null = null;
    try {
      saved = await ctx.deps.saveReport(text, saveDir);
    } catch (err) {
      // fake/真实适配器都可能直接抛：统一翻译成人话（权限类带指引）
      saved = { ok: false, dir: saveDir, error: describeSaveError(err) };
    }
    if (saved == null) {
      ctx.log('当前不在原生 App 内：跳过保存到手机（桌面浏览器没有公共目录）', 'info');
    } else if (saved.ok) {
      ctx.log(`报告已保存到手机：${saved.path ?? `${saveDir}/…`}`, 'info');
    } else {
      ctx.log(`报告保存到手机失败：${saved.error ?? '原因未知'}`, 'warn');
    }

    const report: OneClickReport = {
      text,
      copied: copy.copied === true,
      method: copy.method ?? 'none',
      ...(copy.error ? { error: copy.error } : {}),
      saved,
      saveDir,
    };
    set({ report, saveDir });

    let detail = report.copied
      ? `已复制（${report.method}，${text.length} 字）`
      : `已生成但复制失败（${report.error ?? '原因未知'}），原文已带回可手动复制（${text.length} 字）`;
    if (saved == null) {
      detail += '；非原生平台未保存到手机';
    } else if (saved.ok) {
      detail += `；已保存到手机：${saved.path ?? saved.dir ?? saveDir}`;
    } else {
      detail += `；保存失败：${saved.error ?? '原因未知'}`;
    }
    outcome = { status: 'ok', detail };
  } catch (err) {
    outcome = { status: 'fail', detail: `报告生成失败：${messageOf(err)}` };
  }
  endStep(ctx, 'report', outcome);
}

/* ------------------------------------------------------------------ */
/* 清理                                                                */
/* ------------------------------------------------------------------ */

async function cleanup(ctx: RunContext): Promise<void> {
  const { deps, mode, log } = ctx;
  // 扫描先停（可能停在中途），再断开链路
  await bestEffort(ctx, '心率广播扫描', () => deps.relay.stopScan('一键测试收尾'));
  if (mode !== 'hr') await bestEffort(ctx, '私有协议扫描', () => deps.xiaomi.stopScan());
  if (mode !== 'private') {
    await bestEffort(ctx, '心率上报', () => deps.relay.stopReporting());
    await bestEffort(ctx, '心率广播连接', () => deps.relay.disconnectDevice());
  }
  if (mode !== 'hr') await bestEffort(ctx, '私有协议会话', () => deps.xiaomi.disconnect());
  log('已尽力清理链路（断开私有会话 / 停心率上报与连接），把链路还给小米运动健康');
}

/* ------------------------------------------------------------------ */
/* 对外动作                                                            */
/* ------------------------------------------------------------------ */

/**
 * 跑一次一键测试。
 *
 * @param mode  'all'（默认）/ 'hr'（只测心率广播）/ 'private'（只测私有协议）
 * @param overrides 测试注入的假依赖；不传则按需动态 import 真实模块
 *
 * **永不 reject**：失败都在快照里（`error` / 各步骤 `status` / `log`）。
 */
export async function runOneClick(mode: OneClickMode = 'all', overrides: OneClickDepsOverrides = {}): Promise<void> {
  if (running) {
    pushLog('已有一次一键测试在进行：等它结束或先点「中止」', 'warn');
    return;
  }
  running = true;
  aborted = false;
  set({
    running: true,
    mode,
    currentStep: null,
    steps: initialSteps(),
    log: [],
    report: null,
    summary: null,
    error: null,
    startedAt: null,
    endedAt: null,
    saveDir: getOneClickSaveDir(),
  });

  let deps: OneClickDeps | null = null;
  try {
    deps = await resolveDeps(overrides);
  } catch (err) {
    const reason = `准备测试依赖失败：${messageOf(err)}`;
    pushLog(reason, 'error');
    set({ running: false, error: reason, endedAt: Date.now() });
    running = false;
    return;
  }

  const env = deps.env();
  const ctx: RunContext = {
    mode,
    deps,
    startedAt: deps.now(),
    env,
    facts: {
      relayAvailable: false,
      relayCapabilityReason: null,
      xiaomiAvailable: false,
      xiaomiCapabilityReason: null,
      authKeySet: false,
      live: null,
      server: { configured: false, base: '', offline: false, sameOrigin: true },
      selectedDevice: null,
    },
    log: pushLog,
    aborted: () => aborted,
  };
  set({ startedAt: ctx.startedAt });
  pushLog(`开始一键测试：${ONE_CLICK_MODE_LABELS[mode]}（退出前不要切走 App，切后台会掉 BLE）`);

  try {
    await runEnvStep(ctx);
    if (mode === 'private') {
      beginStep(ctx, 'hr');
      endStep(ctx, 'hr', { status: 'skip', detail: '仅私有协议模式：跳过心率广播' });
    } else {
      await runHrStep(ctx);
    }
    if (mode === 'hr') {
      for (const id of ['privateScan', 'privateConnect', 'auth', 'basic', 'history'] as OneClickStepId[]) {
        beginStep(ctx, id);
        endStep(ctx, id, { status: 'skip', detail: '仅心率广播模式：跳过私有协议' });
      }
    } else {
      await runPrivateScanStep(ctx);
      await runPrivateConnectStep(ctx);
      await runAuthStep(ctx);
      await runBasicStep(ctx);
      await runHistoryStep(ctx);
    }
    // 报告哪怕前面中止也要生成：它能说明"测到哪一步、为什么停"
    await runReportStep(ctx);
  } catch (err) {
    const reason = `一键测试未预期错误：${messageOf(err)}`;
    ctx.log(reason, 'error');
    set({ error: reason });
  } finally {
    // 兜底：任何还停在 pending/running 的步骤都收成 skip（含中止后的剩余步骤）
    for (const step of snapshot.steps) {
      if (step.status === 'pending' || step.status === 'running') {
        patchStep(step.id, {
          status: 'skip',
          endedAt: ctx.deps.now(),
          detail: aborted ? '已中止，未执行' : '未执行',
        });
      }
    }
    set({ currentStep: null });
    await cleanup(ctx);
    const summary = { ok: 0, fail: 0, skip: 0 };
    for (const step of snapshot.steps) {
      if (step.status === 'ok') summary.ok += 1;
      else if (step.status === 'fail') summary.fail += 1;
      else if (step.status === 'skip') summary.skip += 1;
    }
    set({ running: false, endedAt: ctx.deps.now(), summary });
    pushLog(
      `一键测试结束：成功 ${summary.ok} / 失败 ${summary.fail} / 跳过 ${summary.skip}`,
      summary.fail > 0 ? 'warn' : 'info',
    );
    running = false;
  }
}

/**
 * 中止当前一键测试。
 *
 * 不强行打断正在 await 的底层调用（比如 connectDevice 的认证超时），而是让
 * 所有等待循环在下一个轮询点退出，然后照常走报告与清理（断开链路）。
 */
export function abortOneClick(): void {
  if (!running) {
    pushLog('当前没有正在进行的一键测试', 'warn');
    return;
  }
  if (aborted) return;
  aborted = true;
  pushLog('收到中止请求：当前等待结束后收尾（会断开心率广播与私有协议链路，把链路还给小米运动健康）', 'warn');
}

/**
 * 复制最近一次生成的报告（UI「复制诊断包」按钮）。
 *
 * 会同步更新 `oneClickStore.get().report` 的 copied/method/error，UI 订阅即可看到
 * "已复制 / 被浏览器拦"；同时把结果作为 Promise 返回。
 */
export async function copyOneClickReport(
  overrides: Pick<OneClickDepsOverrides, 'copyText'> = {},
): Promise<OneClickReport> {
  const current = snapshot.report;
  if (!current) {
    return {
      text: '',
      copied: false,
      method: 'none',
      error: '还没有报告：先点「开始一键测试」跑一轮',
      saved: null,
      saveDir: getOneClickSaveDir(),
    };
  }
  const copyText = overrides.copyText ?? defaultCopyText;
  let result: OneClickCopyResult;
  try {
    result = await copyText(current.text);
  } catch (err) {
    result = { copied: false, method: 'none', error: messageOf(err) };
  }
  const report: OneClickReport = {
    text: current.text,
    copied: result.copied === true,
    method: result.method ?? 'none',
    ...(result.error ? { error: result.error } : {}),
    // 重新复制不影响上一次保存的结果
    saved: current.saved,
    saveDir: current.saveDir,
  };
  set({ report });
  pushLog(
    report.copied ? `报告已复制（${report.method}）` : `报告复制失败：${report.error ?? '原因未知'}（原文仍可手动复制）`,
    report.copied ? 'info' : 'warn',
  );
  return report;
}

/**
 * 把报告保存到手机公共目录（UI「保存到手机」按钮 / 报告步骤自动调用）。
 *
 * - 不传 `text` 时用 `oneClickStore.get().report.text`；
 * - 非原生平台返回 `null`（不报错、不弹窗）；
 * - 原生失败返回 `{ok:false, dir, error}`，权限类错误带「所有文件访问权限」指引；
 * - 有当前报告时会同步更新 `snapshot.report.saved` 与 `saveDir`。
 * - 第二参仅测试注入用。
 */
export async function saveOneClickReportToPhone(
  text?: string,
  overrides: Pick<OneClickDepsOverrides, 'saveReport'> = {},
): Promise<OneClickSaveResult | null> {
  const current = snapshot.report;
  const body = text ?? current?.text ?? '';
  const dir = getOneClickSaveDir();
  if (!body) {
    const missing: OneClickSaveResult = {
      ok: false,
      dir,
      error: '还没有报告：先跑一次一键测试（或传入要保存的文本）',
    };
    pushLog(`保存到手机没开始：${missing.error}`, 'warn');
    return missing;
  }

  const saveReport = overrides.saveReport ?? defaultSaveReport;
  let result: OneClickSaveResult | null;
  try {
    result = await saveReport(body, dir);
  } catch (err) {
    result = { ok: false, dir, error: describeSaveError(err) };
  }
  if (current) {
    set({ report: { ...current, saved: result, saveDir: dir }, saveDir: dir });
  } else {
    set({ saveDir: dir });
  }

  if (result == null) {
    pushLog('当前不在原生 App 内：没有保存到手机（桌面浏览器没有公共目录）', 'warn');
  } else if (result.ok) {
    pushLog(`报告已保存到手机：${result.path ?? dir}`, 'info');
  } else {
    pushLog(`报告保存到手机失败：${result.error ?? '原因未知'}`, 'warn');
  }
  return result;
}
