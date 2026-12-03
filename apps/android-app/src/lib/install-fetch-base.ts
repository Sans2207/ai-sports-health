/**
 * 全局 fetch 补丁：把相对 `/api/...` 请求打到真正的数据服务器，
 * **并在连不上时回落到本地缓存**。
 *
 * ## 为什么必须存在这个补丁（不装它会有大片功能静默失效）
 *
 * 产品里大量**客户端组件**直接写相对路径，比如：
 *
 *   features/workouts/plan-board.tsx   → fetchJson('/api/plans')
 *   features/workouts/import-panel.tsx → fetch('/api/workouts/import?dryRun=1')
 *   features/foods/quick-log-sheet-*.tsx → fetch('/api/foods?q=...')
 *
 * 在浏览器里（页面本身就由 3500 端口提供）这是对的：相对路径 = 同源。
 *
 * 但在 APK 里，WebView 的 origin 是 **`https://localhost`**（Capacitor 的本地资产），
 * 相对 `/api/plans` 会变成「向 APK 自己的 assets 要这个文件」→ 404。
 * 后果不是报错，而是**按钮点了没反应 / 列表永远是空的** —— 这种静默失效
 * 最难排查，因为你连一条错误日志都看不到。
 *
 * ## 离线回落（2026-11-05 加）
 *
 * 这个 App 的数据在电脑上的 Postgres 里，电脑不在线时页面全是
 * 「连不上数据服务器」。所以在**同一个拦截点**加一层缓存
 * （`offline-cache.ts`）：
 *
 *  · 请求成功 → 把响应体写进 localStorage
 *  · 请求失败（网络错误 / 5xx）→ 读缓存，命中就当成成功返回
 *
 * 选在这里而不是各页面里做的原因：这是**唯一**的统一出口，
 * 一处接线全 App 生效，不会漏。
 *
 * ## 做法与边界
 *
 * 只改写「字符串 且 以 `/` 开头但不是 `//`」的请求，其它一律原样透传：
 *   · `https://...`、`//cdn...`   → 不碰（可能是外部资源）
 *   · `data:` / `blob:` / `file:` → 不碰
 *   · `Request` / `URL` 对象       → 不碰（产品里几乎不用；碰了容易改错语义）
 *   · 非 `/api/` 的本地相对路径     → 不碰（比如 `/icons/x.svg`，那是 App 自己的资源）
 *
 * **离线回落只管 GET**：写请求断网必须失败，假装成功会让用户
 * 以为记下来了 —— 那是最糟的一类 bug（静默丢数据）。
 */

import { ensureBase } from './api';
import { readCache, writeCache } from './offline-cache';

/** 幂等标记：挂在 globalThis 上，热重载/重复调用都不会叠多层 */
const FLAG = '__ashFetchBasePatched';

interface PatchedGlobal {
  [FLAG]?: boolean;
}

/**
 * 给相对 `/api/*` 请求补上前缀。
 *
 * 返回 `null` = 不改写（调用方原样透传）。
 */
function prefixIfApiPath(input: RequestInfo | URL): string | null {
  if (typeof input !== 'string') return null;
  if (!input.startsWith('/')) return null;
  /*
   * `//host/path` 是**协议相对 URL**，指向外部资源，绝不能改写。
   *
   * ⚠️ 这里必须是 `if (input.startsWith('//'))`，**不能写成 `!startsWith`**。
   * 曾经写成 `!startsWith('//')` —— 于是 `/api/mobile/band-view` 不以 `//`
   * 开头 → 取反为 true → 直接 return null → **所有 /api 请求都不改写**，
   * 全部打到 WebView 自身的 origin（`https://localhost`，或 preview 的 4173），
   * 表现成整页「连不上数据服务器」。压缩器把几个 if 合成一条 `||` 链后
   * 这个错误更隐蔽（`typeof!==string || !startsWith("/") || !startsWith("//") || !startsWith("/api/")`），
   * 2026-11-05 排查了整整一轮才定位到。
   */
  if (input.startsWith('//')) return null;
  if (!input.startsWith('/api/')) return null;
  return input;
}

/** 取请求方法（默认 GET，与 fetch 语义一致） */
function methodOf(init?: RequestInit): string {
  return (init?.method ?? 'GET').toUpperCase();
}

/**
 * 这个响应该不该被当成"失败"而回落到缓存。
 *
 * 5xx 算：那是服务端有问题（数据库没起来等），旧数据比空白页好。
 * 4xx **不**算：那是请求本身错了（参数不合法、没权限），
 * 拿旧数据顶替会把错误掩盖掉。
 */
function isServerFault(status: number): boolean {
  return status >= 500;
}

/** 把缓存的响应体回放成一个 Response */
function replay(body: string, contentType: string, cachedAt: number): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      /* 让调用方/界面能看出这是旧数据，而不是刚拉的 */
      'x-ash-cached-at': String(cachedAt),
      'x-ash-offline': '1',
    },
  });
}

/** 把成功响应的文本写进缓存；失败静默（缓存坏了不能影响主流程） */
async function cacheResponse(res: Response, url: string): Promise<void> {
  try {
    const contentType = res.headers.get('content-type') ?? 'application/json';
    /* 只缓存 JSON：二进制的图片/文件走缓存没有意义，还占配额 */
    if (!contentType.includes('json')) return;
    const body = await res.text();
    writeCache(url, body, contentType);
  } catch {
    /* 读体失败（连接中断等）→ 不缓存 */
  }
}

export function installFetchBase(): void {
  const g = globalThis as unknown as PatchedGlobal;
  if (g[FLAG]) return;

  const original = globalThis.fetch.bind(globalThis);

  const patched: typeof fetch = async (input, init) => {
    const relative = prefixIfApiPath(input);

    /* 非 /api 相对路径：原样透传 */
    if (!relative) return original(input, init);

    const base = await ensureBase();
    const absolute = base ? `${base}${relative}` : relative;
    const isRead = methodOf(init) === 'GET';

    let res: Response;
    try {
      res = await original(absolute, init);
    } catch (err) {
      /*
       * 连不上（离线 / 服务没起来 / DNS 失败）。
       * 读请求尝试缓存回落；写请求必须把这个错误交给调用方。
       */
      if (isRead) {
        const hit = readCache(relative);
        if (hit) return replay(hit.body, hit.contentType, hit.cachedAt);
      }
      throw err;
    }

    if (isRead) {
      if (res.ok) {
        /*
         * 成功：把响应体复制一份写缓存。
         * 必须 `clone()` 后异步读，否则会把原响应的 body 消费掉，
         * 调用方拿到的就是空流。
         */
        void cacheResponse(res.clone(), relative);
        return res;
      }
      if (isServerFault(res.status)) {
        /* 服务端挂了：旧数据比整页「连不上」好 */
        const hit = readCache(relative);
        if (hit) return replay(hit.body, hit.contentType, hit.cachedAt);
      }
    }

    return res;
  };

  globalThis.fetch = patched;
  g[FLAG] = true;
}
