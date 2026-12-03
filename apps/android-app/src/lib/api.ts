/**
 * 本地 App 的数据访问层。
 *
 * ## 为什么需要它（这是"完整版装进手机"的关键一层）
 *
 * 产品页（`apps/web` 的今日/运动/饮食/我的）是 **Next.js 服务端组件**：
 * 页面里直接 `await getDashboardData()` 查数据库，浏览器只会收到渲染好的 HTML。
 * 这种东西**没法静态打包进 APK** —— APK 里没有 Node、没有 Postgres。
 *
 * 所以要把它搬进手机，只有一条路：**界面留在本地、数据走 HTTP 接口**。
 * 好在这套项目本来就有完整的 `/api/*` 路由，`apps/web` 的页面也是从同一批
 * 数据函数取的数，所以口径能对上（这一点很关键：如果两边各算一套，
 * 手机上看到的"今日结余"会和电脑上不一样）。
 *
 * ## 鉴权（实测结论，别自己加登录）
 *
 * 这台机器上 `.env` 是 `REQUIRE_LOGIN="false"` + `ASH_ALLOW_ANON_FALLBACK="1"`
 * + `DEFAULT_USER_EMAIL="test-owner@ash.local"`：
 *   - middleware 里 `isLoginRequired()` 为 false → 不拦截任何请求
 *   - 路由里 `resolveUserId()` 回退到库里第一个账号（被 `DEFAULT_USER_EMAIL` 钉住）
 * 所以 APK 里**不需要登录、也没有 cookie**，直接 fetch 就能拿到数据。
 *
 * ⚠️ 一旦把 `REQUIRE_LOGIN` 改成 true，这个 App 会全线 401 —— 那时要么在 App 里
 * 做登录，要么继续用免登录模式（自用场景）。见 `constants.ts` 的说明。
 */

import { cachedServerBase, detectServerBase } from '@/lib/band/band-defaults';

/** 与服务端地址相关的本地存储键（与手环直连卡共用同一个地址来源） */
const SERVER_KEY = 'ash.band.direct.server';

let resolvedBase: string | null = null;
let resolving: Promise<string | null> | null = null;

/** 读用户/上次探测存下的地址（同步，零网络） */
export function currentBase(): string {
  if (resolvedBase) return resolvedBase;
  try {
    const saved = localStorage.getItem(SERVER_KEY);
    if (saved) {
      resolvedBase = saved.replace(/\/+$/, '');
      return resolvedBase;
    }
  } catch {
    /* localStorage 不可用 */
  }
  return cachedServerBase() ?? '';
}

/**
 * 确保拿到一个可用的服务端地址。
 *
 * 并发安全：多个组件同时调用只会真的探测一次（`resolving` 复用同一个 Promise）。
 * 这一点在首页同时发 5 个请求时很重要 —— 否则会并发探 5 轮。
 */
export async function ensureBase(): Promise<string> {
  const now = currentBase();
  if (now) return now;
  if (!resolving) {
    resolving = detectServerBase(null).finally(() => {
      resolving = null;
    });
  }
  const found = await resolving;
  if (found) {
    resolvedBase = found.replace(/\/+$/, '');
    try {
      localStorage.setItem(SERVER_KEY, resolvedBase);
    } catch {
      /* 存不了不影响本次 */
    }
  }
  return resolvedBase ?? '';
}

/** 手动改地址后要清掉缓存，否则一直用旧地址 */
export function setBase(base: string): void {
  resolvedBase = base.trim().replace(/\/+$/, '');
  try {
    localStorage.setItem(SERVER_KEY, resolvedBase);
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * 丢掉缓存的地址，下次重新探测。
 *
 * ## 为什么必须有这一步（真机上很容易踩）
 *
 * 地址会被写进 localStorage 长期复用。一旦它失效 —— 比如上次是用 USB +
 * `adb reverse` 连的 `localhost:3500`，这次拔了线；或者电脑换了 IP ——
 * 缓存的地址就变成了**毒地址**：之后每次请求都连不上，而因为我们"有地址"，
 * 永远不会再探测，App 就永久瘫痪在"连不上服务器"上，用户除了重装没别的办法。
 *
 * 所以：网络层失败（不是 4xx/5xx 那种业务失败）时清掉缓存，下一次请求重新探测。
 */
function invalidateBase(): void {
  resolvedBase = null;
  try {
    localStorage.removeItem(SERVER_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * 发一个 GET 并取出 `{ data: T }` 里的 `data`。
 *
 * 服务端所有路由的统一形状是 `{ data: ... }`（见 `lib/api.ts` 的 `ok()`），
 * 所以这里统一拆包，调用方只关心业务数据。
 *
 * 超时用 `AbortSignal.timeout`：手机在 WiFi 信号差的时候 fetch 会挂很久，
 * 不设超时界面会永远转圈。12 秒对局域网接口足够宽了。
 */
export async function apiGet<T>(path: string, timeoutMs = 12_000): Promise<T> {
  return request<T>('GET', path, undefined, timeoutMs);
}

/**
 * 真正的请求实现（带"死地址自愈"）。
 *
 * @param retryOnNetworkFail 网络层失败时是否清缓存重探一次。
 *        对外只重试一次，避免"断网时无限重试"把界面卡住。
 */
async function request<T>(
  method: string,
  path: string,
  body: unknown,
  timeoutMs: number,
  retryOnNetworkFail = true,
): Promise<T> {
  const base = await ensureBase();
  if (!base) {
    throw new ApiError('没找到数据服务器：请确认电脑上的服务在跑，并用 USB 连上手机', 0);
  }

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // 不带 cookie：服务端走免登录回退（见文件头说明）
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // 网络层失败 = 地址可能已经失效。清缓存，重探一次再试。
    if (retryOnNetworkFail) {
      invalidateBase();
      return request<T>(method, path, body, timeoutMs, false);
    }
    const msg = e instanceof Error ? e.message : String(e);
    throw new ApiError(`连不上数据服务器（${base}）：网络不通或服务没开`, 0);
  }

  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON（比如 500 的 HTML 错误页） */
  }

  if (!res.ok) {
    const errMsg =
      (json as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }

  return ((json as { data?: T } | null)?.data ?? null) as T;
}

/** 同上，但发 POST/PUT/PATCH/DELETE，带 JSON body */
export async function apiSend<T>(
  path: string,
  body: unknown,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST',
  timeoutMs = 20_000,
): Promise<T> {
  return request<T>(method, path, body, timeoutMs);
}