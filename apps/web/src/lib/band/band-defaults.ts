/**
 * 手环直连的**免配置默认值**与服务器自动探测。
 *
 * ## 为什么需要这个文件
 *
 * 原来的「手环直连」卡要求用户先填 4 个东西：authkey、手环 MAC、服务端地址、
 * 入库令牌。少填一个按钮就是灰的，只给一句"先填 authkey"。
 * 对第一次用的人来说，这等于"功能不可用" —— 而这几项**本来就是我们自己的**，
 * 用户凭什么要背下来。
 *
 * 这里把三项固定值内置成默认值，第四项（服务端地址）做成**自动探测**，
 * 于是"点一下就能同步"才成立。
 *
 * ## 安全边界（必须说清楚）
 *
 * `DEFAULT_AUTHKEY` 是这台手环的配对密钥，写进 APK 等于把它放进二进制里。
 * 这对"**只有我自己用、只装我自己手机**"的场景是合理取舍（否则做不到一键）；
 * 但**绝不能把这个 APK 发给别人**。要换手机/换手环时，改这里或直接在
 * 「高级设置」里覆盖即可 —— 界面里改过的值优先，且只存在本机 localStorage。
 *
 * `DEFAULT_BRIDGE_TOKEN` 是服务端的入库令牌（`BRIDGE_INGEST_TOKEN`）。
 * 它本来就是个开发期共享密钥，同样只适用于本机自用。
 */

/**
 * 手环的**身份地址**（认证只认这个）。
 *
 * 手环 7 会暴露两个地址，混用会直接导致认证失败：
 *
 *  · 身份地址（本常量）—— 印在「设置 → 关于 → 蓝牙地址」，不随重绑/重启改变。
 *    认证三步走的是这个地址。
 *  · 随机静态地址 —— 首字节最高两位是 `11`（本机实测 `EE:F7:4B:77:F2:93`），
 *    会随重启/重绑变化。用它去认证，手环回 `认证失败，状态 0x2`
 *    （2026-11-04 真机实测，排查了大半天）。
 *
 * 这里的值是从 `features/band/xiaomi-protocol-card.tsx` 提上来的 ——
 * 之前界面把它硬编码在那张调试卡片里，页面一旦不复用那张卡就丢了。
 */
export const DEFAULT_BAND_IDENTITY_ADDR = '74:FB:17:98:EA:42';

/** 小米手环 7（`Xiaomi Smart Band 7 F293`）的蓝牙 MAC */
export const DEFAULT_BAND_MAC = 'EE:F7:4B:77:F2:93';

/** 这台手环的 16 字节配对密钥（32 位十六进制） */
export const DEFAULT_AUTHKEY = '39b714ce837634d1bc7e214c8aa2cbae';

/** 服务端入库令牌，对应 `.env` 的 `BRIDGE_INGEST_TOKEN` */
export const DEFAULT_BRIDGE_TOKEN = 'dev-bridge-token-change-me';

/**
 * 服务端地址候选（按优先级）。
 *
 * - `localhost` —— 走 USB 线 + `adb reverse tcp:3500 tcp:3500`。
 *   这是**目前唯一稳定可用**的通路：Windows 防火墙把 node 的入站挡在
 *   Public 配置文件上，局域网直连（下面那条）会被丢包；改防火墙要管理员权限。
 * - `192.168.0.79` —— 电脑的 WLAN 地址。如果哪天防火墙放开（或换台机器），
 *   拔掉数据线也能用，所以留着当第二个候选。
 *
 * 探测是**并发**的：两条一起发，谁先回就用谁，都不会一直卡住。
 */
export const SERVER_CANDIDATES: string[] = [
  'http://localhost:3500',
  'http://192.168.0.79:3500',
];

/** 探测结果缓存键（避免每次开 App 都探一遍） */
const DETECT_CACHE_KEY = 'ash.band.direct.server.auto';

/** 单个候选的探测超时：超过就别等了，换下一个 */
const PROBE_TIMEOUT_MS = 2_500;

/**
 * 探测一个地址是否是我们自己的服务端。
 *
 * 用 `GET /api/band/ping`（见 `app/api/band/ping/route.ts`）：
 * 零依赖、零查询、恒定极快，而且**不鉴权** —— 探测必须能在未登录时跑。
 * 还要求返回体里 `service === 'ash-band'`：只连得通不够，得确认对面
 * 真是这个项目，别把一个占着 3500 端口的别的服务当成自家的。
 */
async function probe(base: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/api/band/ping`, {
      signal: ctrl.signal,
      // 探测不涉及登录态，别带 cookie 触发 CORS 预检
      credentials: 'omit',
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { service?: string };
    if (body?.service !== 'ash-band') throw new Error('不是本项目服务端');
    return base;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 自动找出一个能连上的服务端地址。
 *
 * @param saved 用户手动填过/上次探测成功的地址。**先试它** —— 尊重用户设置，
 *              也避免"用户故意填了另一台机器，却被自动探测顶掉"。
 * @returns 可用的 base url（不带末尾斜杠）；一个都连不上则返回 null
 *
 * ## 为什么不串行试（为什么不 for 循环一个一个来）
 *
 * 连不上的候选只能靠超时放弃。串行两条最坏要等 5 秒，用户会以为点了没反应。
 * 并发发出去、谁先回用谁，最坏也只等 2.5 秒。
 */
export async function detectServerBase(saved?: string | null): Promise<string | null> {
  const manual = (saved ?? '').trim().replace(/\/+$/, '');
  const candidates = manual
    ? [manual, ...SERVER_CANDIDATES.filter((c) => c !== manual)]
    : [...SERVER_CANDIDATES];

  try {
    const base = await Promise.any(candidates.map((c) => probe(c)));
    try {
      localStorage.setItem(DETECT_CACHE_KEY, base);
    } catch {
      /* localStorage 不可用：不影响本次使用 */
    }
    return base;
  } catch {
    // 全部失败：退回上次探测成功的缓存，总比空着强
    try {
      const cached = localStorage.getItem(DETECT_CACHE_KEY);
      if (cached) return cached;
    } catch {
      /* 同上 */
    }
    return null;
  }
}

/** 读上次探测成功的地址（同步、零网络，用于首屏先填上） */
export function cachedServerBase(): string | null {
  try {
    return localStorage.getItem(DETECT_CACHE_KEY);
  } catch {
    return null;
  }
}