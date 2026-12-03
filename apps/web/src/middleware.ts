import { NextResponse, type NextRequest } from 'next/server';

/**
 * 中间件（规格 §11.9 的 (app) 分组保护）
 *
 * 三层关卡，从松到紧：
 *  1. **登录 / 注册页**本身永远放行
 *  2. **免登录模式**（REQUIRE_LOGIN=false，开发默认）→ 全部放行，直接进首页
 *  3. **强制登录模式** → 未登录访问页面跳 /login、访问接口返回 401
 *
 * 中间件只判断 Cookie 里有没有会话 token，**不查库**：
 * 真正的身份校验在 Server Component / Route Handler 里做（查库 + 校验有效期）。
 * Edge 运行时连不上 Postgres，也不该连。
 *
 * 登录注册功能在两种模式下都完整保留，只是"是否强制"由环境变量决定。
 */

const PUBLIC_PATHS = ['/login', '/register'];
const PUBLIC_API_PREFIXES = ['/api/auth', '/api/health', '/api/metrics', '/api/band'];

/* ------------------------------------------------------------------ */
/* CORS：让「本地打包的 APK」能访问这台机器上的 API                        */
/* ------------------------------------------------------------------ */

/**
 * 为什么 API 必须有 CORS（真机才暴露的问题）
 *
 * Capacitor 本地打包的 App，WebView 的 origin 恒为 `https://localhost`
 * （`androidScheme: 'https'`）。它去 POST `http://<电脑IP>:3500/api/health/stream`
 * 时属于**跨源请求** —— 实测直接报：
 *
 *   Access to fetch at 'http://localhost:3500/api/health/live'
 *   from origin 'https://localhost' has been blocked by CORS policy:
 *   No 'Access-Control-Allow-Origin' header is present on the requested resource.
 *
 * 后果：手机能把数据读出来（BLE 那条链正常），但**一条也传不到电脑**，
 * 界面上只看到一条含糊的失败日志。浏览器预览（http://localhost:3500 同源）
 * 完全看不出问题 —— 所以必须真机验证。
 *
 * 允许名单只放「App 壳自己的 origin」+ 环境变量补充，不用 `*`：
 * 这些接口用 `x-bridge-token` 头认证（不是 Cookie），
 * 但也可能有走 Cookie 的接口，所以同时开 `Allow-Credentials`。
 */
const APP_SHELL_ORIGINS = [
  'https://localhost', // Android（androidScheme=https，默认）
  'http://localhost', // Android（androidScheme=http 时）
  'capacitor://localhost', // iOS
];

/** 环境变量 CORS_ALLOWED_ORIGINS：逗号分隔，用于以后部署到真实域名 */
function extraAllowedOrigins(): string[] {
  const raw = process.env.CORS_ALLOWED_ORIGINS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const CORS_ALLOW_HEADERS = [
  'content-type',
  'x-bridge-token',
  'x-device-id',
  'x-device-source',
  'authorization',
  /*
   * 写接口带幂等键（`Idempotency-Key`）防弱网双击重复提交。
   * 产品里的 `fetchJson` 会给所有写请求自动加这个头，所以**任何不是同源**
   * 的调用方（APK 的 `https://localhost`、本地预览端口）都必须把它放行，
   * 否则浏览器会在预检阶段就拦下整个写请求 —— 现象是"点了没反应"，
   * 而且因为请求没发出去，服务端一条日志都没有，最难排查。
   */
  'idempotency-key',
].join(',');

/**
 * 计算某个 Origin 该给哪些 CORS 头。
 *
 * 返回 `null` = 不在允许名单（此时**不加** Allow-Origin，浏览器会正常拦）。
 * 无论允许与否都加 `Vary: Origin`，避免中间缓存把一个 origin 的响应复用到别的。
 */
function corsHeadersFor(origin: string | null): Record<string, string> | null {
  if (!origin) return null;
  const allowed = [...APP_SHELL_ORIGINS, ...extraAllowedOrigins()];
  if (!allowed.includes(origin)) return null;

  return {
    // 回显具体 origin（不能写 `*`，否则与 Allow-Credentials 冲突）
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS,
    'Access-Control-Max-Age': '600',
    'Access-Control-Allow-Credentials': 'true',
    Vary: 'Origin',
  };
}

/** 与 lib/auth/mode.ts 同一套判定（middleware 里不能用 import，故内联一份最小实现） */
function isLoginRequired(): boolean {
  const configured = process.env.REQUIRE_LOGIN;
  if (configured !== undefined && configured !== '') {
    return configured === '1' || configured === 'true' || configured === 'TRUE';
  }
  return process.env.NODE_ENV === 'production';
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const cookieName = process.env.AUTH_COOKIE_NAME || 'ash_session';
  const hasSession = Boolean(request.cookies.get(cookieName)?.value);

  const isPublicPage = PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
  const isPublicApi = PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));

  // ---- 0. API 的 CORS 预检：直接回 204，不进入鉴权 ----
  const isApiPath = pathname.startsWith('/api/');
  const cors = corsHeadersFor(request.headers.get('origin'));

  if (isApiPath && cors && request.method === 'OPTIONS') {
    return new NextResponse(null, { status: 204, headers: cors });
  }

  // 后续所有返回都要带上 CORS 头（否则实际响应仍会被浏览器拦掉）
  const withCors = (res: NextResponse): NextResponse => {
    if (!isApiPath) return res;
    // 即使 origin 不在名单，也告诉缓存"这个响应随 Origin 变"
    res.headers.set('Vary', 'Origin');
    if (cors) {
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    }
    return res;
  };

  // ---- 1. 登录/注册页：永远放行；已登录还去登录页就回首页 ----
  if (isPublicPage) {
    if (hasSession) return NextResponse.redirect(new URL('/', request.url));
    return NextResponse.next();
  }

  if (isPublicApi) return withCors(NextResponse.next());

  // ---- 2. 免登录模式：不拦截，直接放行 ----
  // 数据层会回退到本地默认账号（lib/auth/session.ts 的 resolveUserId）
  if (!isLoginRequired()) {
    return withCors(NextResponse.next());
  }

  // ---- 3. 强制登录模式 ----
  if (hasSession) return withCors(NextResponse.next());

  if (!pathname.startsWith('/api/')) {
    const url = new URL('/login', request.url);
    if (pathname !== '/') url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }

  return withCors(
    new NextResponse(JSON.stringify({ error: { code: 'unauthorized', message: '请先登录' } }), {
      status: 401,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    }),
  );
}

export const config = {
  // 排除静态资源与图片优化
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|icon-maskable.svg|manifest.webmanifest|sw.js).*)'],
};