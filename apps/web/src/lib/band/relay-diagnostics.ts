/**
 * 手机中继的**诊断包**（真机联调唯一的证据出口）。
 *
 * 为什么要有这个文件：真机 BLE 这条路在本机跑不了（缺 Android SDK 的 platforms/，
 * 也扫不到真手环），第一次实测发生在用户的手机上，而我只能凭他复制过来的一段文本判断。
 * 所以这里每个设计都为"采一次、离线可读、不用重跑"服务：
 *
 * 1. **持久化**：条目实时镜像到 localStorage（Capacitor 的 WebView 按 origin 落盘，
 *    应用重启/崩溃后仍在）。上一轮的条目单独读出来存成 `lastRun`——崩溃前最后几行往往就是答案。
 * 2. **上下文在导出时组装**，不在记录时组装：`sentTotal`、`deviceId`、订阅状态这些
 *    只有"点复制那一刻"的最新值有意义，记录时的快照会过期。
 * 3. **令牌绝不出现在包里**：记录前与序列化前各做一遍脱敏（原文 → `[令牌]`），
 *    包里只留 `tokenPresent` 一个布尔。这条不变量优先级高于诊断信息本身。
 * 4. **复制必须有兜底**：壳里常见 `http://<局域网 IP>` 这种非安全上下文，
 *    `navigator.clipboard` 在那儿直接不可用；兜底也失败就把原文交给一个可长按全选的
 *    textarea——"按钮按了没反应"是这套东西最不可接受的失败模式。
 *
 * 解读状态的克制：`describeStatus()` 只收录 4 个公认码，其余一律"未收录，保留原文"，
 * 并且永远把原始码和插件原文并排带着走——判断由人做，不由这张表做。
 *
 * 分层：与 `hr-measurement.ts` 同一约定，**本文件不 import 任何东西**（不碰 `@/` 别名、
 * 不碰 'use client' 模块、不碰 phone-relay），这样 `node --test` 能直接跑起来，
 * 依赖方向也只有 phone-relay → 这里一条。上下文由调用方单向推进来。
 */

/* ------------------------------------------------------------------ */
/* 类型与常量                                                          */
/* ------------------------------------------------------------------ */

export type DiagLevel = 'info' | 'warn' | 'error';

/** 一条结构化诊断记录（UI 上的「连接日志」是它的文本投影） */
export interface DiagEntry {
  at: number;
  level: DiagLevel;
  /** 发生在哪一步：probe / scan / connect / subscribe / report / ingest / … */
  stage: string;
  msg: string;
  /** 已深度脱敏；只作证据，不参与界面渲染 */
  extra?: Record<string, unknown>;
}

/** 运行上下文。缺字段就显示「未采集」——"没跑过"和"跑过但没问题"是两件事，别混 */
export interface RelayDiagContext {
  platform?: 'capacitor' | 'browser' | 'unknown';
  pageOrigin?: string;
  ingestUrl?: string;
  blePluginLoaded?: boolean;
  bleEnabled?: boolean | null;
  /** 现有链路没调 checkPermissions，这一项通常是 null，包里会写明原因 */
  permissions?: Record<string, unknown> | null;
  scanFilter?: string;
  lastScanCounts?: { devices: number; withHeartRateService: number } | null;
  connectedDevice?: { deviceId: string; label: string | null } | null;
  subscribed?: boolean;
  /** 本轮扫描到的前几台设备（一行一台，失败时"到底扫到了什么"唯一证据） */
  lastScanDevices?: string[];
  /** 链路当前是否已断开（报告常在断开之后生成：断开≠没连过，别把上面几项抹成"未采集"） */
  disconnected?: boolean;
  lastDisconnectAt?: number;
  /** 连接本身失败（与"连上了但后来断了"区分开） */
  connectFailed?: boolean;
  /** 连接后 getServices() 实际发现的 GATT 服务（判断"没广播 180D"的直接证据） */
  gattServices?: string[];
  /** 0x2A37 通知回调里解出心率的帧数（跨连接累计）：链路通没通看它 */
  framesReceived?: number;
  sampleIntervalMs?: number;
  deviceId?: string;
  source?: string;
  counters?: { sentTotal: number; droppedTotal: number; bufferedNow: number; httpFailures: number };
  lastError?: { stage: string; name: string; message: string } | null;
  ua?: string;
  appVersion?: string;
  tokenPresent?: boolean;
}

export interface DiagBundle {
  text: string;
  json: string;
  entries: number;
  lastRunEntries: number;
}

export interface CopyResult {
  copied: boolean;
  /** 成没成功都带上原文：UI 靠它在 copied=false 时把 textarea 铺出来 */
  text: string;
  method: 'clipboard' | 'execCommand' | 'none';
  error?: string;
}

/** 环形上限：比界面的 LOG_MAX(200) 大一倍，崩溃前那段别被界面滚掉 */
export const DIAG_ENTRY_MAX = 400;
/** localStorage 的 key（沿用 `ash.` 前缀约定，见 connection.ts） */
export const DIAG_STORE_KEY = 'ash.band.relay.diag';
const PERSIST_DEBOUNCE_MS = 1_000;
const PERSIST_SCHEMA = 1;
/** 包里最多列几条错误（再多也读不动了） */
const BUNDLE_ERROR_MAX = 20;

interface PersistShape {
  schema: number;
  savedAt: number;
  runId: string;
  entries: DiagEntry[];
}

/* ------------------------------------------------------------------ */
/* 内部状态                                                            */
/* ------------------------------------------------------------------ */

let entries: DiagEntry[] = [];
let lastRun: DiagEntry[] = [];
let lastRunSavedAt: number | null = null;
let context: RelayDiagContext = {};
/** 导出那一刻才调，用来取 store 里的活值（省得 phone-relay 每个字段手动同步） */
let liveProvider: (() => Partial<RelayDiagContext> | null) | null = null;
/** 令牌在哪：只读它用来脱敏 + 算 tokenPresent，值本身不落日志、不进包 */
let secretProvider: (() => string | null | undefined) | null = null;
const runId = Math.random().toString(36).slice(2, 8);
let booted = false;
let storageError: string | null = null;
let copyError: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/* ------------------------------------------------------------------ */
/* localStorage：每一处都可能抛（Safari 隐私模式 / 配额满 / 非浏览器）      */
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
    return ls.getItem(DIAG_STORE_KEY);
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
    ls.setItem(DIAG_STORE_KEY, JSON.stringify(payload));
    storageError = null;
    return;
  } catch (err) {
    // 最常见是配额满：缩到最近 80 条再试一次，还不行就只记失败原因，绝不向上抛
    storageError ??= `写 localStorage 失败：${messageOf(err)}`;
    try {
      ls.setItem(DIAG_STORE_KEY, JSON.stringify({ ...payload, entries: payload.entries.slice(-80) }));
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
  // Node 侧别把进程吊住；浏览器里 setTimeout 返回数字，没有 unref，?. 即可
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
 * 懒初始化。刻意的：模块初始化时读 localStorage 会造成服务端/客户端首帧不一致
 * （与 connection.ts 把 loadRelayPrefs 放 useEffect 的同一套约定）。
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

function isEntry(v: unknown): v is DiagEntry {
  const e = v as Partial<DiagEntry> | null;
  return !!e && typeof e.at === 'number' && typeof e.stage === 'string' && typeof e.msg === 'string';
}

function redactEntry(e: DiagEntry): DiagEntry {
  const next: DiagEntry = { at: e.at, level: e.level ?? 'info', stage: e.stage, msg: redactText(e.msg) };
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
    // 空串/极短串会把正文整个打成 [令牌]，反而毁掉证据，跳过
    if (typeof s === 'string' && s.trim().length >= 4) out.push(s.trim());
  } catch {
    /* 拿不到就只剩序列化前那一遍兜底 */
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 序列化时整个包要走上千次替换，正则按令牌值缓存一份，别每条都 new 一次 */
let tokenReCache: { secret: string; re: RegExp } | null = null;

function tokenRe(secret: string): RegExp {
  if (tokenReCache?.secret === secret) return tokenReCache.re;
  tokenReCache = { secret, re: new RegExp(escapeRe(secret), 'gi') };
  return tokenReCache.re;
}

/** 大小写不敏感地把令牌原文换成 [令牌] */
function redactText(input: string): string {
  let out = input;
  for (const secret of secrets()) {
    out = out.replace(tokenRe(secret), '[令牌]');
  }
  return out;
}

/** extra 里的值可能嵌套对象/数组，逐个走一遍（key 也过，防 "token=xxx" 这种拼法） */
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

function record(level: DiagLevel, stage: string, msg: string, extra?: Record<string, unknown>): DiagEntry {
  boot();
  const entry: DiagEntry = { at: Date.now(), level, stage: stage || 'other', msg: redactText(msg) };
  const clean = extra ? redactDeep(extra) : undefined;
  if (clean && Object.keys(clean).length > 0) entry.extra = clean;
  entries.push(entry);
  if (entries.length > DIAG_ENTRY_MAX) entries.splice(0, entries.length - DIAG_ENTRY_MAX);
  schedulePersist();
  return entry;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 从插件/系统的报错文本里把状态码捞出来（Android 常见 `status: 133`、`code 8`、也可能只回裸码） */
export function extractStatusCode(text: string): number | null {
  const named = /(?:status|code|错误码|状态码)\D{0,3}(\d{1,6})/i.exec(text);
  if (named) return Number(named[1]);
  const bare = /^\s*(\d{1,6})\s*$/.exec(text);
  return bare ? Number(bare[1]) : null;
}

/**
 * 状态码解读：**只收录 4 个公认码**，其余明确说"未收录，保留原文"。
 * 原始码与插件原文永远并排输出——这张表只负责提醒"这个码历来有几种解释"，不负责下结论。
 */
export function describeStatus(code: number, original?: string): string {
  const notes: Record<number, string> = {
    0: 'GATT_SUCCESS，本次调用本身成功（不代表数据对）',
    5: '鉴权不足（Android GATT_INSUFFICIENT_AUTHENTICATION / ATT 0x05）：标准 0x180D 不需要鉴权，出现它多半是被配对/加密要求挡住了',
    8: '两种解释都有：鉴权/授权不足（ATT 0x08 官方口径是 Unlikely Error）与连接超时，不猜，看原文',
    133: '通用失败，含义最宽：链路被占用/不可连/超时都归它（Android GATT_ERROR）',
  };
  const note = notes[code] ?? '未收录，保留原文';
  const raw = original && original.trim() ? original.trim() : '（插件未给出原文）';
  return `状态码 ${code}（${note}）｜原文：${raw}`;
}

/**
 * 权限/未启用这类问题插件是按字符串回的不是按码：只复述它的措辞并说明"看着像"，
 * 不翻译、不断言。
 */
function hintFromMessage(text: string): string | null {
  if (/permission|not authorized|denied|权限/i.test(text)) return '按插件原文看像是权限问题';
  if (/not\s+enabled|isEnabled|bluetooth.*(not|off)|蓝牙.*(没|未)/i.test(text)) return '按插件原文看像是蓝牙没打开';
  if (/busy|in use|already connected|connect(ing)? in progress/i.test(text)) return '按插件原文看像是链路被占用（Mi Fitness 抢连）';
  if (/not found|no device|unknown device|disconnected/i.test(text)) return '按插件原文看像是设备不在了（走远/被系统断开）';
  return null;
}

/* ------------------------------------------------------------------ */
/* 对外 API                                                           */
/* ------------------------------------------------------------------ */

export const relayDiagnostics = {
  /** 本次运行的 runId：同一台手机多次采集靠它区分（也写进持久化记录里） */
  runId,

  info: (stage: string, msg: string, extra?: Record<string, unknown>) => record('info', stage, msg, extra),
  warn: (stage: string, msg: string, extra?: Record<string, unknown>) => record('warn', stage, msg, extra),
  error: (stage: string, msg: string, extra?: Record<string, unknown>) => record('error', stage, msg, extra),

  /**
   * 现有 catch 统一走这里：把 name / 状态码 / 原文一次捞全，顺手记进 lastError。
   * 用户可见那句 log 由调用方按原样保留，这里只管证据。
   */
  captureError(stage: string, err: unknown, extra?: Record<string, unknown>): DiagEntry {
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
  setContext(patch: Partial<RelayDiagContext>): void {
    context = { ...context, ...patch };
  },

  /** 导出那一刻才求值的上下文（计数、deviceId 这类活值走这里，别在记录时抓快照） */
  setLiveContext(provider: () => Partial<RelayDiagContext> | null): void {
    liveProvider = provider;
  },

  /** 注册"令牌在哪"：本模块只读它做脱敏，包里永远只有 tokenPresent 一个布尔 */
  setSecretProvider(provider: () => string | null | undefined): void {
    secretProvider = provider;
  },

  getContext(): RelayDiagContext {
    return snapshot();
  },

  /** 立刻落盘（"我现在就要留痕"；测试也用它绕过去抖） */
  flushNow(): void {
    boot();
    persistNow();
  },

  list(): DiagEntry[] {
    boot();
    return [...entries];
  },

  /** 上一轮运行（重启/崩溃前）留下的日志；没有就是空数组 */
  lastRunList(): DiagEntry[] {
    boot();
    return [...lastRun];
  },

  buildBundle,
  copyBundle,
};

function snapshot(): RelayDiagContext {
  boot();
  let live: Partial<RelayDiagContext> | null = null;
  try {
    live = liveProvider?.() ?? null;
  } catch {
    live = null;
  }
  const g = globalThis as {
    location?: { origin?: string };
    navigator?: { userAgent?: string };
    isSecureContext?: boolean;
  };
  const origin = g.location?.origin;
  const ua = g.navigator?.userAgent;
  return {
    ...context,
    ...live,
    appVersion: context.appVersion ?? process.env.NEXT_PUBLIC_APP_VERSION ?? 'dev',
    // 实时值优先：实测时"壳到底加载的是哪台机器"是最关键的线索，不能用旧值
    pageOrigin: origin ?? context.pageOrigin ?? '（无 location，非浏览器环境）',
    ua: ua ?? context.ua ?? '（非浏览器，无 UA）',
    platform: context.platform ?? 'unknown',
    tokenPresent: secrets().length > 0,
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

/** 平台只翻译 phone-relay 会写进来的那三个值，别的东西原样带出（不猜） */
function platformLabel(v: RelayDiagContext['platform']): string {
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

function renderEntry(e: DiagEntry): string {
  const extra = e.extra ? ` ｜ ${JSON.stringify(e.extra)}` : '';
  return `  [${clockLabel(e.at)}] ${e.level.toUpperCase().padEnd(5)} ${e.stage}  ${e.msg}${extra}`;
}

function buildBundle(): DiagBundle {
  boot();
  const ctx = snapshot();
  const counters = ctx.counters ?? { sentTotal: 0, droppedTotal: 0, bufferedNow: 0, httpFailures: 0 };
  const errors = entries.filter((e) => e.level === 'error').slice(-BUNDLE_ERROR_MAX);

  const struct = {
    header: `ai-sports-health 手机中继诊断包 v${ctx.appVersion ?? 'dev'} · run ${runId} · 生成于 ${timeLabel(Date.now())}`,
    generatedAt: Date.now(),
    runId,
    environment: {
      platform: ctx.platform ?? 'unknown',
      pageOrigin: ctx.pageOrigin,
      ingestUrl: ctx.ingestUrl ?? null,
      secureContext: (globalThis as { isSecureContext?: boolean }).isSecureContext ?? null,
      ua: ctx.ua,
      appVersion: ctx.appVersion,
      blePluginLoaded: ctx.blePluginLoaded ?? null,
      bleEnabled: ctx.bleEnabled ?? null,
      permissions: ctx.permissions ?? null,
      permissionsNote:
        ctx.permissions == null
          ? '现有链路只调了 isEnabled()，没调 checkPermissions()，所以这里是"未采集"而不是"没问题"'
          : undefined,
      tokenPresent: ctx.tokenPresent === true,
      storageError,
      copyError,
      persistedLastRun: lastRun.length > 0 ? { entries: lastRun.length, savedAt: lastRunSavedAt } : null,
    },
    scan: {
      filter: ctx.scanFilter ?? null,
      lastScanCounts: ctx.lastScanCounts ?? null,
      devices: ctx.lastScanDevices ?? null,
    },
    link: {
      deviceId: ctx.deviceId ?? null,
      source: ctx.source ?? null,
      sampleIntervalMs: ctx.sampleIntervalMs ?? null,
      connectedDevice: ctx.connectedDevice ?? null,
      subscribed: ctx.subscribed ?? null,
      framesReceived: ctx.framesReceived ?? null,
      gattServices: ctx.gattServices ?? null,
      // 断开只是"现在没连着"，不抹掉上面几项：报告常在断开后才生成
      disconnected: ctx.disconnected === true,
      lastDisconnectAt: ctx.lastDisconnectAt ?? null,
      connectFailed: ctx.connectFailed === true,
    },
    report: {
      sentTotal: counters.sentTotal,
      droppedTotal: counters.droppedTotal,
      bufferedNow: counters.bufferedNow,
      httpFailures: counters.httpFailures,
      lastError: ctx.lastError ?? null,
    },
    errors: errors.map((e) => ({ at: e.at, stage: e.stage, msg: e.msg, extra: e.extra })),
    logThisRun: entries.map(toPlain),
    logLastRun: lastRun.map(toPlain),
    counts: { thisRun: entries.length, lastRun: lastRun.length, cap: DIAG_ENTRY_MAX },
  };

  // 序列化前最后一遍脱敏：嵌套 extra、location/UA 这些没经过 record() 的字段也一起过
  const safe = redactDeep(struct);

  const out: string[] = [safe.header, ''];
  out.push(
    section('环境', [
      row('平台', platformLabel(safe.environment.platform)),
      row('壳加载地址', safe.environment.pageOrigin),
      row('上报落点', safe.environment.ingestUrl),
      row('安全上下文', safe.environment.secureContext),
      row(
        'BLE 插件',
        safe.environment.blePluginLoaded == null
          ? '未采集'
          : safe.environment.blePluginLoaded
            ? '已装载'
            : '未装载（能力探测失败）',
      ),
      row('蓝牙已打开', safe.environment.bleEnabled),
      row(
        '权限结果',
        safe.environment.permissions == null
          ? `未采集（${safe.environment.permissionsNote}）`
          : JSON.stringify(safe.environment.permissions),
      ),
      row('令牌', safe.environment.tokenPresent ? '已填写（值不进诊断包）' : '未填写'),
      row('本机持久化', safe.environment.storageError ? `失败：${safe.environment.storageError}` : '正常'),
      row('复制', safe.environment.copyError ? `失败：${safe.environment.copyError}` : '未触发'),
      row('UA', safe.environment.ua),
      row('应用版本', safe.environment.appVersion),
    ]),
    '',
    section('扫描', [
      row('过滤条件', safe.scan.filter),
      row(
        '上次扫描结果',
        safe.scan.lastScanCounts
          ? `扫到 ${safe.scan.lastScanCounts.devices} 台，带 0x180D 的 ${safe.scan.lastScanCounts.withHeartRateService} 台`
          : null,
      ),
      // 扫到了什么必须留证据：失败时"里面没有目标手环"和"根本没扫到设备"是两种完全不同的病
      ...(safe.scan.devices && safe.scan.devices.length > 0
        ? safe.scan.devices.map((d, i) => `  ${i === 0 ? '前几台' : '      '}：${d}`)
        : []),
    ]),
    '',
    section('链路', [
      row('入库 deviceId', safe.link.deviceId),
      row('source', safe.link.source),
      row('采样间隔', safe.link.sampleIntervalMs == null ? null : `${safe.link.sampleIntervalMs} ms`),
      row(
        '连接设备',
        safe.link.connectedDevice
          ? `${safe.link.connectedDevice.label ?? '（无名）'} · ${safe.link.connectedDevice.deviceId}`
          : null,
      ),
      row('订阅 0x2A37', safe.link.subscribed),
      row('解出心率的帧数', safe.link.framesReceived),
      row('发现的 GATT 服务', safe.link.gattServices),
      row(
        '链路现状',
        safe.link.connectFailed
          ? '连接失败（从未连上）'
          : safe.link.disconnected
            ? `已断开${safe.link.lastDisconnectAt ? `（${timeLabel(safe.link.lastDisconnectAt)}）` : ''}（上面几项是**断开前**的现场，不是未采集）`
            : safe.link.connectedDevice
              ? '连接中'
              : null,
      ),
    ]),
    '',
    section('上报', [
      row('已上报', `${safe.report.sentTotal} 条`),
      row('待发送', `${safe.report.bufferedNow} 条`),
      row('丢弃', `${safe.report.droppedTotal} 条`),
      row('HTTP 失败次数', safe.report.httpFailures),
      row(
        '最近一次失败',
        safe.report.lastError
          ? `${safe.report.lastError.stage} · ${safe.report.lastError.name} · ${safe.report.lastError.message}`
          : null,
      ),
    ]),
    '',
    section('错误', errors.length === 0 ? ['  （本次没有 error 级记录）'] : safe.errors.map(errRow)),
    '',
    section(`日志（本次）· ${safe.counts.thisRun} 条`, safe.logThisRun.length ? safe.logThisRun.map(renderEntry) : ['  （空）']),
    '',
    section(
      `日志（上次运行）· ${safe.counts.lastRun} 条${safe.environment.persistedLastRun?.savedAt ? ` · 存于 ${timeLabel(safe.environment.persistedLastRun.savedAt)}` : ''}`,
      safe.logLastRun.length
        ? safe.logLastRun.map(renderEntry)
        : ['  （上一轮没留下日志：首次运行、localStorage 被清，或写失败——看上面「本机持久化」）'],
    ),
  );

  return {
    text: redactText(out.join('\n')),
    json: redactText(JSON.stringify(safe, null, 2)),
    entries: entries.length,
    lastRunEntries: lastRun.length,
  };
}

function toPlain(e: DiagEntry): { at: number; level: DiagLevel; stage: string; msg: string; extra?: Record<string, unknown> } {
  return { at: e.at, level: e.level, stage: e.stage, msg: e.msg, extra: e.extra };
}

function errRow(e: { at: number; stage: string; msg: string; extra?: Record<string, unknown> }): string {
  return renderEntry({ at: e.at, level: 'error', stage: e.stage, msg: e.msg, extra: e.extra });
}

/* ------------------------------------------------------------------ */
/* 复制：三级兜底，最后一档交给 UI 的 textarea                             */
/* ------------------------------------------------------------------ */

async function copyBundle(): Promise<CopyResult> {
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
