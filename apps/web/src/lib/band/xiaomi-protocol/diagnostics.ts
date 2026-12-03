/**
 * 小米私有协议（手机直连）的**诊断包** —— 真机联调唯一的证据出口。
 *
 * 与 `relay-diagnostics.ts` 同一套设计原则（那边是手机中继的），差别只在内容：
 * 这里带的是**私有协议专用**的现场 —— GATT 服务/特征全量 dump、认证步骤与耗时、
 * 帧统计（tx/rx、ch1/ch5）、以及 `capture.jsonl` 原文（上限 400 帧）。
 *
 * 为什么每条设计都要有：
 * 1. **持久化**：条目实时镜像到 localStorage；重启/崩溃后上一轮单独读出来存成
 *    `lastRun`——崩溃前最后几行往往就是答案。
 * 2. **上下文在导出那一刻组装**：GATT/帧数/认证进度只有"点复制那一刻"最新值有意义。
 * 3. **authkey 绝不出现在包里**：记录前与序列化前各做一遍脱敏，包里只有
 *    `authKeySet` 一个布尔。这条不变量优先级高于诊断信息本身。
 * 4. **复制必须有兜底**：壳里常见 `http://<局域网 IP>` 非安全上下文，
 *    `navigator.clipboard` 不可用；再不行就把原文交给可长按全选的 textarea
 *    （"按钮按了没反应"是这套东西最不可接受的失败模式）。
 *
 * 分层：**本文件不 import 任何东西**（不碰 `@/` 别名、不碰 Capacitor、不碰 store），
 * 所以 `node --test` 能直接跑；上下文由调用方（store）单向推进来。
 */

/* ------------------------------------------------------------------ */
/* 类型与常量                                                          */
/* ------------------------------------------------------------------ */

export type XiaomiDiagLevel = 'info' | 'warn' | 'error';

/** 一条结构化诊断记录（界面上的「连接日志」是它的文本投影） */
export interface XiaomiDiagEntry {
  at: number;
  level: XiaomiDiagLevel;
  /** 发生在哪一步：probe / scan / connect / auth / capture / sync / diagnostics / … */
  stage: string;
  msg: string;
  /** 已深度脱敏；只作证据，不参与界面渲染 */
  extra?: Record<string, unknown>;
}

/** GATT 特征（属性是布尔对象，原样 dump；排错时 [W]/[N] 标记直接由它来） */
export interface XiaomiDiagGattCharacteristic {
  uuid: string;
  properties: Record<string, boolean>;
}

/** GATT 服务 → 特征全量 dump */
export interface XiaomiDiagGattService {
  uuid: string;
  characteristics: XiaomiDiagGattCharacteristic[];
}

/** 认证时间线的一步（包内会算与前一步的间隔） */
export interface XiaomiDiagAuthStep {
  step: number;
  at: number;
  detail: string;
}

/** 帧统计：tx/rx、通道 1/5 计数 + 取证池 */
export interface XiaomiDiagFrameStats {
  frames: number;
  size: number;
  capacity: number;
  tx: number;
  rx: number;
  ch1: number;
  ch5: number;
}

/** 扫描到的一台设备（诊断包原样保留广播 UUID） */
export interface XiaomiDiagScanDevice {
  deviceId: string;
  name: string | null;
  rssi: number | null;
  uuids: string[];
  xiaomiHint?: boolean;
}

/** 历史同步的概要（results 最多列几条，看日志拿全文） */
export interface XiaomiDiagSyncSummary {
  running: boolean;
  index: number;
  total: number;
  error: string | null;
  results: Array<{ ok: boolean; id: number; bytes: number; chunks: number; error: string | null }>;
}

/** 运行上下文：缺字段显示「未采集」——"没跑过"和"跑过但没问题"是两件事 */
export interface XiaomiDiagContext {
  platform?: 'capacitor' | 'browser' | 'unknown';
  nativePlatform?: boolean | null;
  pageOrigin?: string;
  ua?: string;
  appVersion?: string;
  /** BLE 插件 JS/原生实现是否装载 */
  pluginLoaded?: boolean | null;
  bleEnabled?: boolean | null;
  permissionsNote?: string | null;
  /** 会话状态机当前状态（idle/connecting/authenticating/ready/closed） */
  state?: string | null;
  /** 认证进度 0..3 */
  authStep?: number | null;
  authTimeline?: XiaomiDiagAuthStep[] | null;
  deviceId?: string | null;
  deviceName?: string | null;
  /** 只留"填没填"；authKey 值本身一个字符都不进包 */
  authKeySet?: boolean;
  scan?: {
    filter: string | null;
    count: number;
    devices: XiaomiDiagScanDevice[];
  } | null;
  gatt?: XiaomiDiagGattService[] | null;
  gattPick?: { service: string; write: string; notify: string; family: string } | null;
  frames?: XiaomiDiagFrameStats | null;
  /** 会话的 capture.jsonl 原文（导出时取最新；包内再截断到上限） */
  captureJsonl?: string | null;
  lastHr?: number | null;
  lastBasic?: Record<string, unknown> | null;
  todayIds?: number[] | null;
  sync?: XiaomiDiagSyncSummary | null;
  lastError?: { stage: string; name: string; message: string } | null;
}

export interface XiaomiDiagBundle {
  text: string;
  json: string;
  entries: number;
  lastRunEntries: number;
  /** 实际带进包的帧数（<= XIAOMI_CAPTURE_FRAME_MAX） */
  captureFrames: number;
}

export interface XiaomiDiagCopyResult {
  copied: boolean;
  /** 成没成功都带回原文：UI 靠它在 copied=false 时把 textarea 铺出来 */
  text: string;
  method: 'clipboard' | 'execCommand' | 'none';
  error?: string;
}

/** 条目环形上限（界面 LOG_MAX 的 2 倍：崩溃前那段别被界面滚掉） */
export const XIAOMI_DIAG_ENTRY_MAX = 400;
/** capture.jsonl 帧数上限（task-6 明确要求 400） */
export const XIAOMI_CAPTURE_FRAME_MAX = 400;
/** localStorage key（沿用 `ash.` 前缀约定） */
export const XIAOMI_DIAG_STORE_KEY = 'ash.band.xiaomi.diag';
const PERSIST_DEBOUNCE_MS = 1_000;
const PERSIST_SCHEMA = 1;
/** 包里最多列几条错误/设备（再多也读不动了） */
const BUNDLE_ERROR_MAX = 20;
const BUNDLE_DEVICE_MAX = 40;

interface PersistShape {
  schema: number;
  savedAt: number;
  runId: string;
  entries: XiaomiDiagEntry[];
}

/* ------------------------------------------------------------------ */
/* 内部状态                                                            */
/* ------------------------------------------------------------------ */

let entries: XiaomiDiagEntry[] = [];
let lastRun: XiaomiDiagEntry[] = [];
let lastRunSavedAt: number | null = null;
let context: XiaomiDiagContext = {};
/** 导出那一刻才调，取 store 里的活值 */
let liveProvider: (() => Partial<XiaomiDiagContext> | null) | null = null;
/** authkey 在哪：只读它做脱敏 + 算 authKeySet，值本身不进包 */
let secretProvider: (() => string | null | undefined) | null = null;
const runId = Math.random().toString(36).slice(2, 8);
let booted = false;
let storageError: string | null = null;
let copyError: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/* ------------------------------------------------------------------ */
/* localStorage：每一处都可能抛（隐私模式 / 配额满 / 非浏览器）          */
/* ------------------------------------------------------------------ */

interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** 取全局 localStorage；SSR/Node/被禁用时返回 null。走 globalThis 是为了测试能桩它 */
function store(): Store | null {
  const candidate = (globalThis as { localStorage?: unknown }).localStorage as Store | undefined;
  if (!candidate || typeof candidate.getItem !== 'function' || typeof candidate.setItem !== 'function') {
    return null;
  }
  return candidate;
}

function readStore(): string | null {
  const ls = store();
  if (!ls) return null;
  try {
    return ls.getItem(XIAOMI_DIAG_STORE_KEY);
  } catch (err) {
    storageError ??= `读 localStorage 失败：${messageOf(err)}`;
    return null;
  }
}

function writeStore(payload: PersistShape): void {
  const ls = store();
  if (!ls) {
    storageError ??= '没有 localStorage（非浏览器环境或被禁用），诊断包只有本次运行的内存部分';
    return;
  }
  try {
    ls.setItem(XIAOMI_DIAG_STORE_KEY, JSON.stringify(payload));
    storageError = null;
    return;
  } catch (err) {
    // 最常见是配额满：缩到最近 80 条再试一次，还不行就只记失败原因，绝不向上抛
    storageError ??= `写 localStorage 失败：${messageOf(err)}`;
    try {
      ls.setItem(XIAOMI_DIAG_STORE_KEY, JSON.stringify({ ...payload, entries: payload.entries.slice(-80) }));
      storageError = `${storageError}（已缩到最近 80 条重写）`;
    } catch {
      /* 真写不进去：上一轮的日志这次就没了，包里会写明 */
    }
  }
}

/** 落盘。去抖 1 秒；`force` 给退出钩子和测试用，别让最后一条卡在定时器里 */
function schedulePersist(force = false): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (force) {
    persistNow();
    return;
  }
  persistTimer = setTimeout(persistNow, PERSIST_DEBOUNCE_MS);
  (persistTimer as unknown as { unref?: () => void }).unref?.();
}

function persistNow(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (!booted || entries.length === 0) return;
  writeStore({ schema: PERSIST_SCHEMA, savedAt: Date.now(), runId, entries });
}

/** 崩溃/退到后台前尽力留痕：WebView 走 pagehide，切后台走 visibilitychange */
function attachLifecycleFlush(): void {
  const doc = (globalThis as { document?: Document }).document;
  if (!doc || typeof doc.addEventListener !== 'function') return;
  try {
    doc.addEventListener('pagehide', () => schedulePersist(true), { passive: true });
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.visibilityState === 'hidden') schedulePersist(true);
      },
      { passive: true },
    );
  } catch {
    /* 老 WebView 不认：去抖那 1 秒照样够用 */
  }
}

/**
 * 懒初始化（模块初始化时读 localStorage 会造成服务端/客户端首帧不一致）。
 * 读到的那一份归为**上一轮**，本次从空开始——两段在包里分开列，不混排。
 */
function boot(): void {
  if (booted) return;
  booted = true;
  attachLifecycleFlush();
  const raw = readStore();
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistShape>;
    if (parsed?.schema !== PERSIST_SCHEMA || !Array.isArray(parsed.entries)) return;
    lastRun = parsed.entries.filter(isEntry).map(redactEntry);
    lastRunSavedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : null;
  } catch (err) {
    storageError ??= `解析上一轮日志失败：${messageOf(err)}`;
  }
}

function isEntry(v: unknown): v is XiaomiDiagEntry {
  const e = v as Partial<XiaomiDiagEntry> | null;
  return !!e && typeof e.at === 'number' && typeof e.stage === 'string' && typeof e.msg === 'string';
}

function redactEntry(e: XiaomiDiagEntry): XiaomiDiagEntry {
  const next: XiaomiDiagEntry = { at: e.at, level: e.level ?? 'info', stage: e.stage, msg: redactText(e.msg) };
  if (e.extra) next.extra = redactDeep(e.extra);
  return next;
}

/* ------------------------------------------------------------------ */
/* 脱敏（记录前一遍，序列化前再来一遍）                                    */
/* ------------------------------------------------------------------ */

function secrets(): string[] {
  const out: string[] = [];
  try {
    const s = secretProvider?.();
    // 空串/极短串会把正文整个打成 [authkey]，反而毁掉证据，跳过
    if (typeof s === 'string' && s.trim().length >= 4) out.push(s.trim());
  } catch {
    /* 拿不到就只剩序列化前那一遍兜底 */
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 序列化时整个包要走上千次替换，正则按 authkey 值缓存一份 */
let secretReCache: { secret: string; re: RegExp } | null = null;

function secretRe(secret: string): RegExp {
  if (secretReCache?.secret === secret) return secretReCache.re;
  secretReCache = { secret, re: new RegExp(escapeRe(secret), 'gi') };
  return secretReCache.re;
}

/** 大小写不敏感地把 authkey 原文换成 [authkey] */
function redactText(input: string): string {
  let out = input;
  for (const secret of secrets()) {
    out = out.replace(secretRe(secret), '[authkey]');
  }
  return out;
}

/** extra 里的值可能嵌套对象/数组，逐个走一遍（key 也过，防 "authkey=xxx" 这种拼法） */
function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactText(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[redactText(k)] = redactDeep(v);
    }
    return out as unknown as T;
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* 记录与错误捕获                                                      */
/* ------------------------------------------------------------------ */

function record(level: XiaomiDiagLevel, stage: string, msg: string, extra?: Record<string, unknown>): XiaomiDiagEntry {
  boot();
  const entry: XiaomiDiagEntry = { at: Date.now(), level, stage: stage || 'other', msg: redactText(msg) };
  const clean = extra ? redactDeep(extra) : undefined;
  if (clean && Object.keys(clean).length > 0) entry.extra = clean;
  entries.push(entry);
  if (entries.length > XIAOMI_DIAG_ENTRY_MAX) entries.splice(0, entries.length - XIAOMI_DIAG_ENTRY_MAX);
  schedulePersist();
  return entry;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 从插件/系统的报错文本里把状态码捞出来（Android 常见 `status: 133`、`code 8`） */
export function extractStatusCode(text: string): number | null {
  const named = /(?:status|code|错误码|状态码)\D{0,3}(\d{1,6})/i.exec(text);
  if (named) return Number(named[1]);
  const bare = /^\s*(\d{1,6})\s*$/.exec(text);
  return bare ? Number(bare[1]) : null;
}

/**
 * 状态码解读：**只收录 4 个公认码**，其余明确说"未收录，保留原文"，
 * 原始码与插件原文永远并排输出——判断由人做，不由这张表做。
 */
export function describeStatus(code: number, original?: string): string {
  const notes: Record<number, string> = {
    0: 'GATT_SUCCESS，本次调用本身成功（不代表数据对）',
    5: '鉴权不足（GATT_INSUFFICIENT_AUTHENTICATION / ATT 0x05）：私有协议一般要配对/加密，被拒时先看是否已被系统解绑',
    8: '两种解释都有：鉴权/授权不足（ATT 0x08 官方口径是 Unlikely Error）与连接超时，不猜，看原文',
    133: '通用失败，含义最宽：链路被占用/不可连/超时都归它（Android GATT_ERROR）；小米运动健康在后台时最常见',
  };
  const note = notes[code] ?? '未收录，保留原文';
  const raw = original && original.trim() ? original.trim() : '（插件未给出原文）';
  return `状态码 ${code}（${note}）｜原文：${raw}`;
}

/** 权限/占用这类问题插件是按字符串回的不是按码：只复述措辞 + 可能的解释，不断言 */
function hintFromMessage(text: string): string | null {
  if (/permission|not authorized|denied|权限/i.test(text)) return '按插件原文看像是权限问题（"附近的设备"）';
  if (/not\s+enabled|isEnabled|bluetooth.*(not|off)|蓝牙.*(没|未)/i.test(text)) return '按插件原文看像是蓝牙没打开';
  if (/busy|in use|already connected|connect(ing)? in progress|133/i.test(text)) {
    return '按插件原文看像是链路被占用（小米运动健康后台抢连）';
  }
  if (/not found|no device|unknown device|disconnected/i.test(text)) return '按插件原文看像是设备不在了（走远/被系统断开）';
  return null;
}

/* ------------------------------------------------------------------ */
/* 对外 API                                                           */
/* ------------------------------------------------------------------ */

export const xiaomiDiagnostics = {
  /** 本次运行的 runId：同一台手机多次采集靠它区分 */
  runId,

  info: (stage: string, msg: string, extra?: Record<string, unknown>) => record('info', stage, msg, extra),
  warn: (stage: string, msg: string, extra?: Record<string, unknown>) => record('warn', stage, msg, extra),
  error: (stage: string, msg: string, extra?: Record<string, unknown>) => record('error', stage, msg, extra),

  /** 现有 catch 统一走这里：把 name / 状态码 / 原文一次捞全，顺手记进 lastError */
  captureError(stage: string, err: unknown, extra?: Record<string, unknown>): XiaomiDiagEntry {
    const message = redactText(messageOf(err));
    const name = err instanceof Error ? err.name : typeof err;
    const code = extractStatusCode(message);
    const parts = [`${name}: ${message}`];
    if (code != null) parts.push(describeStatus(code, message));
    const hint = hintFromMessage(message);
    if (hint) parts.push(hint);
    const entry = record('error', stage, parts.join(' ｜ '), {
      name,
      ...(code != null ? { code } : {}),
      rawMessage: message,
      ...extra,
    });
    context = { ...context, lastError: { stage, name, message } };
    return entry;
  },

  /** 在"值本来就算出来了"的地方推进来；后写覆盖先写 */
  setContext(patch: Partial<XiaomiDiagContext>): void {
    context = { ...context, ...patch };
  },

  /** 导出那一刻才求值的上下文（GATT/帧数/认证进度这类活值走这里） */
  setLiveContext(provider: () => Partial<XiaomiDiagContext> | null): void {
    liveProvider = provider;
  },

  /** 注册"authkey 在哪"：本模块只读它做脱敏，包里永远只有 authKeySet 一个布尔 */
  setSecretProvider(provider: () => string | null | undefined): void {
    secretProvider = provider;
  },

  getContext(): XiaomiDiagContext {
    return snapshot();
  },

  /** 立刻落盘（"我现在就要留痕"；测试也用它绕过去抖） */
  flushNow(): void {
    boot();
    persistNow();
  },

  list(): XiaomiDiagEntry[] {
    boot();
    return [...entries];
  },

  /** 上一轮运行（重启/崩溃前）留下的日志；没有就是空数组 */
  lastRunList(): XiaomiDiagEntry[] {
    boot();
    return [...lastRun];
  },

  buildBundle,
  copyBundle,
};

function snapshot(): XiaomiDiagContext {
  boot();
  let live: Partial<XiaomiDiagContext> | null = null;
  try {
    live = liveProvider?.() ?? null;
  } catch {
    live = null;
  }
  const g = globalThis as {
    location?: { origin?: string };
    navigator?: { userAgent?: string };
  };
  const origin = g.location?.origin;
  const ua = g.navigator?.userAgent;
  return {
    ...context,
    ...live,
    appVersion: live?.appVersion ?? context.appVersion ?? 'dev',
    // 实时值优先：实测时"壳到底加载的是哪台机器"是最关键的线索
    pageOrigin: origin ?? context.pageOrigin ?? '（无 location，非浏览器环境）',
    ua: ua ?? context.ua ?? '（非浏览器，无 UA）',
    platform: live?.platform ?? context.platform ?? 'unknown',
    authKeySet: live?.authKeySet ?? context.authKeySet ?? secrets().length > 0,
  };
}

/* ------------------------------------------------------------------ */
/* 打包                                                               */
/* ------------------------------------------------------------------ */

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function clockLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function platformLabel(v: XiaomiDiagContext['platform']): string {
  if (v === 'capacitor') return 'Capacitor 原生壳（真机）';
  if (v === 'browser') return '桌面浏览器（无 BLE）';
  if (v === 'unknown') return '未采集（还没跑过能力探测）';
  return v ? String(v) : '未采集';
}

function row(k: string, v: unknown): string {
  const text =
    v === undefined || v === null || v === ''
      ? '未采集'
      : typeof v === 'boolean'
        ? v
          ? '是'
          : '否'
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v);
  return `  ${k}：${text}`;
}

function section(title: string, lines: string[]): string {
  return `【${title}】\n${lines.filter(Boolean).join('\n')}`;
}

function renderEntry(e: XiaomiDiagEntry): string {
  const extra = e.extra ? ` ｜ ${JSON.stringify(e.extra)}` : '';
  return `  [${clockLabel(e.at)}] ${e.level.toUpperCase().padEnd(5)} ${e.stage}  ${e.msg}${extra}`;
}

/** capture.jsonl 只保留最后 N 行（上限 400 帧），空行丢掉 */
export function capCaptureJsonl(jsonl: string | null | undefined, max = XIAOMI_CAPTURE_FRAME_MAX): string[] {
  if (!jsonl) return [];
  const lines = jsonl.split('\n').filter((line) => line.trim().length > 0);
  return lines.slice(-max);
}

function renderGattDump(dump: XiaomiDiagGattService[] | null | undefined): string[] {
  if (!dump || dump.length === 0) return ['  （未采集：还没连上过设备，或 getServices 失败）'];
  const lines: string[] = [];
  for (const service of dump) {
    const chars = service.characteristics.length;
    lines.push(`  服务 ${service.uuid}（${chars} 个特征）`);
    for (const characteristic of service.characteristics) {
      const flags: string[] = [];
      if (characteristic.properties.write === true || characteristic.properties.writeWithoutResponse === true) flags.push('W');
      if (characteristic.properties.notify === true || characteristic.properties.indicate === true) flags.push('N');
      if (characteristic.properties.read === true) flags.push('R');
      lines.push(`    [${flags.join('') || ' '}] ${characteristic.uuid}`);
    }
  }
  return lines;
}

function renderAuthTimeline(timeline: XiaomiDiagAuthStep[] | null | undefined): string[] {
  if (!timeline || timeline.length === 0) return ['  （未采集：本次还没走到认证）'];
  const start = timeline[0]!.at;
  let prev = start;
  return timeline.map((entry) => {
    const sinceStart = entry.at - start;
    const sincePrev = entry.at - prev;
    prev = entry.at;
    return `  第 ${entry.step} 步  +${sinceStart}ms（距上一步 +${sincePrev}ms）  ${entry.detail}`;
  });
}

function buildBundle(): XiaomiDiagBundle {
  boot();
  const ctx = snapshot();
  const captureLines = capCaptureJsonl(ctx.captureJsonl);
  const errors = entries.filter((e) => e.level === 'error').slice(-BUNDLE_ERROR_MAX);
  const scan = ctx.scan ?? null;
  const devices = (scan?.devices ?? []).slice(0, BUNDLE_DEVICE_MAX);
  const frames = ctx.frames ?? null;
  const sync = ctx.sync ?? null;

  const struct = {
    header: `ai-sports-health 小米私有协议诊断包 v${ctx.appVersion ?? 'dev'} · run ${runId} · 生成于 ${timeLabel(Date.now())}`,
    generatedAt: Date.now(),
    runId,
    environment: {
      platform: ctx.platform ?? 'unknown',
      nativePlatform: ctx.nativePlatform ?? null,
      pageOrigin: ctx.pageOrigin,
      secureContext: (globalThis as { isSecureContext?: boolean }).isSecureContext ?? null,
      ua: ctx.ua,
      appVersion: ctx.appVersion,
      pluginLoaded: ctx.pluginLoaded ?? null,
      bleEnabled: ctx.bleEnabled ?? null,
      permissionsNote: ctx.permissionsNote ?? null,
      storageError,
      copyError,
      persistedLastRun: lastRun.length > 0 ? { entries: lastRun.length, savedAt: lastRunSavedAt } : null,
    },
    prefs: {
      deviceId: ctx.deviceId ?? null,
      deviceName: ctx.deviceName ?? null,
      authKeySet: ctx.authKeySet === true,
    },
    session: {
      state: ctx.state ?? null,
      authStep: ctx.authStep ?? null,
      authTimeline: ctx.authTimeline ?? null,
      lastHr: ctx.lastHr ?? null,
      lastBasic: ctx.lastBasic ?? null,
      todayIds: ctx.todayIds ?? null,
      sync,
    },
    scan: scan
      ? { filter: scan.filter, count: scan.count, devices }
      : { filter: null, count: null, devices: [] },
    gatt: { pick: ctx.gattPick ?? null, services: ctx.gatt ?? null },
    frames,
    lastError: ctx.lastError ?? null,
    capture: { frames: captureLines.length, cap: XIAOMI_CAPTURE_FRAME_MAX, jsonl: captureLines },
    errors: errors.map((e) => ({ at: e.at, stage: e.stage, msg: e.msg, extra: e.extra })),
    logThisRun: entries.map(toPlain),
    logLastRun: lastRun.map(toPlain),
    counts: { thisRun: entries.length, lastRun: lastRun.length, cap: XIAOMI_DIAG_ENTRY_MAX },
  };

  // 序列化前最后一遍脱敏：嵌套 extra、GATT dump、capture.jsonl、UA 一起过
  const safe = redactDeep(struct);

  const out: string[] = [safe.header, ''];
  out.push(
    section('环境', [
      row('平台', platformLabel(safe.environment.platform)),
      row('isNativePlatform', safe.environment.nativePlatform),
      row('壳加载地址', safe.environment.pageOrigin),
      row('安全上下文', safe.environment.secureContext),
      row('UA', safe.environment.ua),
      row('应用版本', safe.environment.appVersion),
      row(
        'BLE 插件',
        safe.environment.pluginLoaded == null ? '未采集' : safe.environment.pluginLoaded ? '已装载' : '未装载（能力探测失败）',
      ),
      row('蓝牙已打开', safe.environment.bleEnabled),
      row('权限备注', safe.environment.permissionsNote),
      row('本机持久化', safe.environment.storageError ? `失败：${safe.environment.storageError}` : '正常'),
      row('复制', safe.environment.copyError ? `失败：${safe.environment.copyError}` : '未触发'),
    ]),
    '',
    section('本机偏好', [
      row('deviceId', safe.prefs.deviceId),
      row('deviceName', safe.prefs.deviceName),
      row('authkey', safe.prefs.authKeySet ? '已填写（值不进诊断包）' : '未填写'),
    ]),
    '',
    section('扫描', [
      row('过滤条件', safe.scan.filter),
      row('设备数', safe.scan.count),
      ...(devices.length === 0
        ? ['  （本次没有扫描结果）']
        : devices.map((device) => {
            const flags = device.xiaomiHint ? ' [疑似小米私有服务]' : '';
            const uuids = device.uuids.length > 0 ? ` UUID: ${device.uuids.join(',')}` : '';
            return `  ${device.name ?? '（无名）'} · ${device.deviceId} · RSSI ${device.rssi ?? '未采集'}${flags}${uuids}`;
          })),
    ]),
    '',
    section('GATT', [
      row(
        '实际选中',
        safe.gatt.pick
          ? `${safe.gatt.pick.family} 家族 · service ${safe.gatt.pick.service} · write ${safe.gatt.pick.write} · notify ${safe.gatt.pick.notify}`
          : null,
      ),
      row(
        'fee0 服务',
        safe.gatt.services == null
          ? null
          : safe.gatt.services.some((s) => s.uuid.toLowerCase().replace(/-/g, '').includes('fee0'))
            ? '已发现（手环已绑定，正常）'
            : '未发现（若手环屏幕显示二维码/正在配对：先在小米运动健康里重新绑定，绑定后 authkey 会变）',
      ),
      ...renderGattDump(safe.gatt.services),
    ]),
    '',
    section('认证', [
      row('会话状态', safe.session.state),
      row('认证进度', safe.session.authStep == null ? null : `第 ${safe.session.authStep}/3 步`),
      ...renderAuthTimeline(safe.session.authTimeline),
    ]),
    '',
    section('帧统计', [
      row('取证帧数', frames ? `${frames.size} 帧可导出 / 累计 ${frames.frames} 帧（上限 ${frames.capacity}）` : null),
      row('方向', frames ? `tx ${frames.tx} 帧 / rx ${frames.rx} 帧` : null),
      row('通道', frames ? `ch1 ${frames.ch1} 帧 / ch5 ${frames.ch5} 帧` : null),
    ]),
    '',
    section('数据', [
      row('最近心率', safe.session.lastHr),
      row('最近基础数据', safe.session.lastBasic),
      row('今日可同步 id', safe.session.todayIds),
      row(
        '历史同步',
        safe.session.sync == null
          ? null
          : safe.session.sync.running
            ? `进行中 ${safe.session.sync.index}/${safe.session.sync.total}`
            : safe.session.sync.results.length === 0
              ? '未开始'
              : `${safe.session.sync.results.filter((r) => r.ok).length}/${safe.session.sync.results.length} 条成功`,
      ),
      ...(sync && sync.results.length > 0
        ? sync.results.map((r) => `  id ${r.id}：${r.ok ? `OK ${r.bytes}B/${r.chunks} 片` : `失败 · ${r.error ?? '未知原因'}`}`)
        : []),
    ]),
    '',
    section(
      '错误',
      [
        row(
          '最近一次失败',
          safe.lastError ? `${safe.lastError.stage} · ${safe.lastError.name} · ${safe.lastError.message}` : null,
        ),
        ...(errors.length === 0 ? ['  （本次没有 error 级记录）'] : safe.errors.map(errRow)),
      ],
    ),
    '',
    section(`日志（本次）· ${safe.counts.thisRun} 条`, safe.logThisRun.length ? safe.logThisRun.map(renderEntry) : ['  （空）']),
    '',
    section(
      `日志（上次运行）· ${safe.counts.lastRun} 条${lastRunSavedAt ? ` · 存于 ${timeLabel(lastRunSavedAt)}` : ''}`,
      safe.logLastRun.length
        ? safe.logLastRun.map(renderEntry)
        : ['  （上一轮没留下日志：首次运行、localStorage 被清，或写失败——看上面「本机持久化」）'],
    ),
    '',
    section(
      `取证 capture.jsonl · ${captureLines.length} 帧（上限 ${XIAOMI_CAPTURE_FRAME_MAX}）`,
      captureLines.length ? captureLines.map((line) => `  ${line}`) : ['  （空：认证三步全过之后才开始取证）'],
    ),
    '',
    '━━ 把这段整段发回（从第一行到这一行）：扫描 / GATT / 认证 / 帧统计 / capture.jsonl 都在里面，可离线定位 ━━',
  );

  return {
    text: redactText(out.join('\n')),
    json: redactText(JSON.stringify(safe, null, 2)),
    entries: entries.length,
    lastRunEntries: lastRun.length,
    captureFrames: captureLines.length,
  };
}

function toPlain(e: XiaomiDiagEntry): { at: number; level: XiaomiDiagLevel; stage: string; msg: string; extra?: Record<string, unknown> } {
  return { at: e.at, level: e.level, stage: e.stage, msg: e.msg, extra: e.extra };
}

function errRow(e: { at: number; stage: string; msg: string; extra?: Record<string, unknown> }): string {
  return renderEntry({ at: e.at, level: 'error', stage: e.stage, msg: e.msg, extra: e.extra });
}

/* ------------------------------------------------------------------ */
/* 复制：三级兜底，最后一档交给 UI 的 textarea                             */
/* ------------------------------------------------------------------ */

async function copyBundle(): Promise<XiaomiDiagCopyResult> {
  const { text } = buildBundle();

  // 1) 安全上下文里的异步剪贴板。壳里常见 http://局域网IP，这档通常直接不可用
  const nav = (globalThis as { navigator?: { clipboard?: { writeText(v: string): Promise<void> } } }).navigator;
  const secure = (globalThis as { isSecureContext?: boolean }).isSecureContext;
  try {
    if (typeof nav?.clipboard?.writeText === 'function' && secure !== false) {
      await nav.clipboard.writeText(text);
      copyError = null;
      record('info', 'diagnostics', `诊断包已复制（clipboard，${text.length} 字）`);
      return { copied: true, text, method: 'clipboard' };
    }
    copyError ??= `navigator.clipboard 用不了（有 clipboard：${typeof nav?.clipboard?.writeText === 'function'}，isSecureContext：${String(secure)}）`;
  } catch (err) {
    copyError = `clipboard.writeText 失败：${messageOf(err)}`;
  }

  // 2) 老式 execCommand + 隐藏 textarea：非安全上下文唯一可行的路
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
      if (ok) {
        copyError = null;
        record('info', 'diagnostics', `诊断包已复制（execCommand，${text.length} 字）`);
        return { copied: true, text, method: 'execCommand' };
      }
      copyError ??= 'execCommand 返回 false（多半是没有用户手势/焦点）';
    } else {
      copyError ??= '没有 document，execCommand 兜底也无从下手';
    }
  } catch (err) {
    copyError ??= `execCommand copy 失败：${messageOf(err)}`;
  }

  // 3) 两档都靠不住：把原文带回去，UI 必须把它铺成可选中/可长按全选的文本框
  record('warn', 'diagnostics', `复制没成功，改用可长按选中的文本框（${text.length} 字）：${copyError ?? '原因未记到'}`);
  return { copied: false, text, method: 'none', error: copyError ?? undefined };
}
