/**
 * 同源校验（CSRF 防线）
 *
 * ── 为什么需要它 ───────────────────────────────────────────────────
 * 会话 Cookie 是 `SameSite=Lax`（见 `lib/auth/session.ts`）。Lax 能挡住
 * `<form action="https://目标/api/..." method="POST">` 这类**跨站顶层导航**提交，
 * 但挡不住两种情况：
 *   1. **同站不同子域**（`evil.example.com` → `app.example.com` 算 same-site，
 *      Lax 放行）。docker-compose 里挂多个服务时这是真实存在的面。
 *   2. 未来若有人为了 PWA / iframe 需求把 SameSite 改成 `None`，Lax 的保护**瞬间归零**，
 *      而代码里没有任何地方会因此报错 —— 这类"静默退化"最难发现。
 *
 * 所以在**应用层再挡一道**：对写方法校验请求来源，不依赖 Cookie 属性这一个开关。
 *
 * ── 判定规则（重要：**有 Origin 才校验，没有 Origin 一律放行**）────────
 * 对 POST / PUT / PATCH / DELETE：
 *   · `Sec-Fetch-Site` 存在时**优先信它**（浏览器强制的结构化头，JS 改不了）：
 *       - `same-origin` → 放行
 *       - `none`        → 放行（用户在地址栏直接输入 / 服务端调用）
 *       - `same-site`   → 交给 Origin 二次判断（同站不同子域要按 Origin 比）
 *       - `cross-site`  → **拒绝**
 *   · 无 `Sec-Fetch-Site`（老浏览器）或 `same-site` 时，看 `Origin`：
 *       - **无 `Origin` → 放行**。这是刻意设计，不是遗漏：
 *           `curl`、验收脚本、离线队列回放、服务端到服务端调用**都不带 Origin**。
 *           如果改成"没有 Origin 就拒绝"，本地验收与自动化脚本会全部被打成 403，
 *           而真正的浏览器 CSRF 攻击**一定**会带 `Origin`（浏览器强制加）。
 *           所以"缺 Origin 放行"不会削弱对浏览器 CSRF 的防护。
 *       - 与请求自身 host 同源 → 放行
 *       - 否则 **拒绝**
 *
 * ── 已知残余风险 ───────────────────────────────────────────────────
 * `Origin` 可以被**非浏览器**客户端随意伪造。这层的价值是防「浏览器发起的 CSRF」，
 * 不是防「脚本直连」。防脚本靠的是限流 + 鉴权（见 `guards.ts`）。
 * 真正的浏览器侧防线还应有 CSP + `__Host-` Cookie 前缀，本次未做（见交付报告）。
 */

/** 写方法集合：只有这些方法需要 CSRF 防护（GET/HEAD 按规范应是安全方法） */
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** 校验结果：ok 时 `reason` 说明为什么放行（便于日志与单测断言） */
export interface OriginCheck {
  ok: boolean;
  /** 放行/拒绝的原因（英文短标识，便于测试稳定断言） */
  reason: string;
  /** 拒绝时给用户看的中文说明 */
  message: string;
}

const ALLOW: (reason: string) => OriginCheck = (reason) => ({ ok: true, reason, message: '' });

/**
 * 从 URL 取「源」（scheme + host + port）。
 * `new URL(...).origin` 对 http(s) 已经够用；非法 URL 返回 null。
 */
function originOf(value: string, base?: string): string | null {
  try {
    return new URL(value, base).origin;
  } catch {
    return null;
  }
}

/**
 * 判断这个请求是不是同源发起的。
 *
 * @param request 请求
 * @param selfOrigin 可选：覆盖"自身源"。默认从 `request.url` 推导；
 *   **反代场景**（Nginx 终止 TLS）下外部是 https、内部是 http，
 *   此时应由调用方显式传入 `APP_ORIGIN` 环境变量，否则会误判。
 */
export function checkSameOrigin(request: Request, selfOrigin?: string): OriginCheck {
  const method = request.method.toUpperCase();

  // 安全方法不做来源校验：GET 被 CSRF 利用的前提是"读响应"，那是另一类问题
  if (!UNSAFE_METHODS.has(method)) return ALLOW('safe_method');

  // 1) Sec-Fetch-Site 优先（浏览器强制写入，页面 JS 无法伪造）
  const site = request.headers.get('sec-fetch-site')?.toLowerCase();
  if (site === 'same-origin' || site === 'none') return ALLOW('sec_fetch_site_ok');
  if (site === 'cross-site') {
    return {
      ok: false,
      reason: 'cross_site',
      message: '跨站请求被拒绝',
    };
  }

  // 2) Origin 头
  const origin = request.headers.get('origin');
  const expected = selfOrigin ?? originOf(request.url);

  // 没有 Origin：curl / 服务端到服务端 / 部分老客户端。
  // 刻意放行 —— 见文件头注释；否则会误伤离线队列之类的正常调用。
  if (!origin) {
    // 但 "same-site" 已明确说明是浏览器发的跨子域请求，此时缺 Origin 就很可疑
    if (site === 'same-site') {
      return {
        ok: false,
        reason: 'same_site_without_origin',
        message: '同站但跨子域的请求缺少来源信息，已拒绝',
      };
    }
    return ALLOW('no_origin');
  }

  if (!expected) {
    // 自身源都解析不出来（理论上不该发生）→ 拒绝，安全侧默认
    return { ok: false, reason: 'unknown_self_origin', message: '无法确认请求来源' };
  }

  const actualOrigin = originOf(origin);
  if (!actualOrigin) {
    return { ok: false, reason: 'invalid_origin', message: '来源信息不合法' };
  }

  if (actualOrigin === expected) return ALLOW('same_origin');

  return {
    ok: false,
    reason: 'origin_mismatch',
    message: '请求来源与站点不一致，已拒绝',
  };
}

/**
 * 直接给 Route Handler 用的便捷版：不通过就返回 403 Response，通过返回 null。
 *
 * 用法（放在 `guarded()` 里、鉴权之前或之后都行，建议紧贴最前）：
 * ```ts
 * export async function POST(request: Request) {
 *   return guarded(async () => {
 *     const bad = assertSameOrigin(request);
 *     if (bad) return bad;
 *     ...
 *   });
 * }
 * ```
 *
 * @param selfOrigin 反代场景下显式传 `process.env.APP_ORIGIN`
 */
export function assertSameOrigin(request: Request, selfOrigin?: string): Response | null {
  const result = checkSameOrigin(request, selfOrigin);
  if (result.ok) return null;

  return new Response(
    JSON.stringify({ error: { code: 'forbidden_origin', message: result.message } }),
    {
      status: 403,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        // 便于排查：不暴露内部细节，只给一个稳定的短标识
        'x-origin-check': result.reason,
      },
    },
  );
}

/**
 * 反代场景的自身源。
 *
 * 生产部署在 Nginx / Caddy 之后时，`request.url` 可能看到内网 http，
 * 而浏览器带的是 `https://域名`。此时设 `APP_ORIGIN=https://your.domain`
 * 就能让两者对上；不设则退回从 `request.url` 推导（本机开发正好正确）。
 */
export function selfOriginFromEnv(): string | undefined {
  const configured = process.env.APP_ORIGIN?.trim();
  if (!configured) return undefined;
  return originOf(configured) ?? undefined;
}
