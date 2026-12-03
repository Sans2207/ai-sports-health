/* ==========================================================================
 * 运动健康 · Service Worker（规格 §3.8 离线 / §11.4「离线」状态）
 *
 * ⚠️ 浏览器直接加载本文件，**不经过构建，不能写 TypeScript**，只能写纯 JS。
 * ⚠️ 修改后请把下面的 SW_VERSION 加一（新版本会接管，旧缓存被清理）。
 *
 * 缓存策略（重点）：
 *   - 静态资源（/_next/static/、图片、字体、CSS/JS）→ stale-while-revalidate
 *   - 导航请求（打开页面）→ network-first：在线永远拿最新 HTML，断网才回退缓存
 *     （Next App Router 的 HTML **绝不做长期缓存**，否则页面会「发布后不更新」）
 *   - **API 请求（/api/**）绝不缓存**：健康数据必须新鲜，离线写靠 IndexedDB 队列补传
 *   - 其它同源 GET → network-first，失败回退缓存
 *
 * 离线写队列在 IndexedDB（apps/web/src/lib/offline/queue.ts），与本 SW 无关；
 * SW 只负责「让页面在断网时还能打开」，数据同步由队列负责。
 * ========================================================================== */

const SW_VERSION = 'v1';

// 版本化缓存名：改版本号 → activate 时清掉旧的两个缓存
const CACHE_SHELL = `ash-shell-${SW_VERSION}`;
const CACHE_STATIC = `ash-static-${SW_VERSION}`;

// App Shell：应用外壳路由（首次安装时尽力预缓存；失败不影响安装）
// 只预缓存「路由入口」，HTML 实际内容仍以网络优先为准，不长期缓存
const APP_SHELL = ['/', '/workouts', '/nutrition', '/recipes', '/ai', '/me', '/settings', '/manifest.webmanifest'];

/* ----------------------------- 安装 ----------------------------- */

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_SHELL);
      // 逐条预缓存：单条失败（例如未登录被重定向）不阻断整体安装
      await Promise.all(
        APP_SHELL.map(async (url) => {
          try {
            await cache.add(new Request(url, { credentials: 'same-origin' }));
          } catch {
            /* 忽略：断网或该路由不可达时跳过该项 */
          }
        }),
      );
      // 立即接管，不必等旧标签页关闭（配合下面的 clients.claim）
      await self.skipWaiting();
    })(),
  );
});

/* ----------------------------- 激活 ----------------------------- */

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // 清理本版本之外的旧缓存
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name !== CACHE_SHELL && name !== CACHE_STATIC).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

/* ----------------------------- 请求拦截 ----------------------------- */

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // 只处理 GET；写请求（POST/PUT/...）交给离线队列
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 只管同源；跨域（CDN、外部图片）直接放行
  if (url.origin !== self.location.origin) return;

  // ① API 绝不缓存：健康数据必须新鲜（离线写走 IndexedDB 队列补传）
  if (url.pathname.startsWith('/api/')) return;
  // Next 的 RSC 数据请求同样不能缓存
  if (url.pathname.startsWith('/_next/data/')) return;

  // ② 导航请求：网络优先，断网回退缓存（HTML 不做长期缓存）
  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  // ③ 静态资源：stale-while-revalidate（先给缓存、后台更新）
  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, CACHE_STATIC));
    return;
  }

  // ④ 其它同源 GET：网络优先，失败回退缓存
  event.respondWith(networkFirstNavigation(request));
});

/** 是否属于可长期缓存的静态资源 */
function isStaticAsset(url) {
  const path = url.pathname;
  if (path.startsWith('/_next/static/')) return true;
  if (path.startsWith('/icons/') || path.startsWith('/images/')) return true;
  return /\.(?:js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|webp|avif|gif|ico)$/i.test(path);
}

/**
 * 导航/同源 GET：网络优先。
 * 成功就顺手写入缓存（供断网时回退）；失败则回退缓存，仍无则给离线兜底页。
 */
async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    // 只缓存「正常 + 同源」的响应，避免把错误页或重定向缓存住
    if (response && response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE_SHELL);
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    if (cached) return cached;
    // 完全没网又没缓存：返回内联离线页（不发请求，规格 §11.4「离线」）
    const shell = await caches.match('/');
    if (shell) return shell;
    return offlineFallbackResponse();
  }
}

/**
 * 静态资源：stale-while-revalidate。
 * 立即返回缓存（若命中），同时在后台拉新并更新缓存 —— 首屏快、又不会长期过期。
 */
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);

  const network = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);

  return cached || (await network) || Response.error();
}

/** 离线兜底页：纯内联 HTML，不依赖任何外部资源 */
function offlineFallbackResponse() {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>离线 · 运动健康</title>
  <style>
    body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center;
           background: #F4F6F8; color: #1A2230;
           font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
    .card { background: #fff; border-radius: 20px; padding: 32px 24px; max-width: 320px; text-align: center;
            box-shadow: 0 0 0 1px rgba(16,24,40,.04), 0 2px 4px rgba(16,24,40,.05), 0 8px 16px rgba(16,24,40,.06); }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #8A94A6; margin: 0 0 20px; line-height: 1.6; }
    button { min-height: 44px; padding: 0 20px; border: 0; border-radius: 999px; background: #1A2230; color: #fff;
             font-size: 14px; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <h1>当前处于离线状态</h1>
    <p>可以查看已缓存的内容；断网期间的记录会先存在本地，恢复网络后自动同步。</p>
    <button onclick="location.reload()">重试</button>
  </div>
</body>
</html>`;
  return new Response(html, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/* ----------------------------- 推送（Web Push） ----------------------------- */

/**
 * 收到推送：展示系统通知。
 * 数据形如 { title, body, url, tag }（由服务端 / 后续推表决定）。
 */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || '运动健康';
  const options = {
    body: payload.body || '有一条新的健康提醒',
    icon: '/icon.svg',
    badge: '/icon.svg',
    tag: payload.tag || 'ash-default',
    data: { url: payload.url || '/' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

/** 点击通知：聚焦已有窗口或新开一个 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of all) {
        if (client.url.includes(target) && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(target);
    })(),
  );
});
