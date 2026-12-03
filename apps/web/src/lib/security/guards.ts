/**
 * 组合守卫：鉴权 + 限流 + 同源 —— Route Handler 的单一入口
 *
 * ── 为什么要有这一层 ───────────────────────────────────────────────
 * 改之前的问题（实测）：53 个 `route.ts` 里 **9 个完全没有守卫**，
 * 且其中 `ai/confirm`、`ai/undo` 是**写操作**、`ai/chat` 会打**付费 LLM**。
 * 逐个手写 `requireUser()` + 限流 + origin 校验，必然有人漏写——因为
 * "忘了加"和"加了"在代码审阅时看起来一样（都是能跑通的函数）。
 *
 * 所以把三件事收成一个函数，让"加了守卫"成为一次可见的调用。
 *
 * ── 使用顺序很重要 ─────────────────────────────────────────────────
 *   1. `origin`：最便宜（只读 header），先挡掉跨站，别让攻击流量走到数据库；
 *   2. `auth`  ：确定身份（限流要按用户分桶，所以必须在限流之前）；
 *   3. `rate`  ：按「路由 + 用户」扣额度。
 * 顺序反过来的话，未登录请求会按 IP 一起挤进同一个桶，
 * 一个 NAT 后面的两个人会互相误伤。
 */

import { fail, requireUser } from '@/lib/api';
import { assertSameOrigin, selfOriginFromEnv } from './origin.ts';
import {
  RATE_LIMITS,
  clientIp,
  getRateLimiter,
  rateLimitKey,
  type RateLimitResult,
  type RateLimitRule,
} from './rate-limit.ts';

export interface GuardedOptions {
  /** 路由标识（用于分桶）。建议直接用 `'POST /api/ai/chat'` 这种可读形式 */
  route: string;
  /** 限流规则；省略则不限流（但**不推荐**省略，见文件头） */
  rateLimit?: RateLimitRule;
  /** 是否校验同源（默认对写方法自动校验；传 false 可关闭，仅用于确定无 Cookie 依赖的接口） */
  checkOrigin?: boolean;
  /** 覆盖自身源（反代场景）；默认读 `APP_ORIGIN` 环境变量 */
  selfOrigin?: string;
}

export type GuardedResult =
  | { ok: true; userId: number; rate: RateLimitResult | null }
  | { ok: false; response: Response };

/**
 * 写操作 / 需要身份的接口统一入口。
 *
 * ```ts
 * export async function POST(request: Request) {
 *   return guarded(async () => {
 *     const g = await guardMutation(request, {
 *       route: 'POST /api/ai/chat',
 *       rateLimit: RATE_LIMITS.aiChat,
 *     });
 *     if (!g.ok) return g.response;
 *     // g.userId 可用
 *     ...
 *   });
 * }
 * ```
 *
 * 名字叫 `guardRequest` 而不是 `guardedMutation`：读接口（如 `GET /api/export`）
 * 也需要鉴权 + 限流，只是不做 origin 校验（安全方法）。
 * 需要严格写作语义时用 `guardMutation` 这个别名。
 */
export async function guardRequest(
  request: Request,
  options: GuardedOptions,
): Promise<GuardedResult> {
  const method = request.method.toUpperCase();

  // ── 1. 同源校验（只对写方法生效，函数内部会自己判断）──
  // 默认开启：GET 之类由 `checkSameOrigin` 内部直接放行，开关留 false 只为极少数例外
  if (options.checkOrigin !== false) {
    const bad = assertSameOrigin(request, options.selfOrigin ?? selfOriginFromEnv());
    if (bad) {
      return {
        ok: false,
        response: bad,
      };
    }
  }

  // ── 2. 鉴权 ──
  const auth = await requireUser();
  if (!auth.ok) return { ok: false, response: auth.response };

  // ── 3. 限流（按「路由 + 用户」分桶，不是按 IP）──
  let rate: RateLimitResult | null = null;
  if (options.rateLimit) {
    const key = rateLimitKey(options.route, `u:${auth.userId}`);
    rate = getRateLimiter().consume(key, options.rateLimit);

    if (!rate.ok) {
      const seconds = Math.ceil(rate.retryAfterMs / 1000);
      const response = fail(
        'rate_limited',
        `操作太频繁，请 ${seconds} 秒后再试`,
        429,
      );
      // 429 带上标准头，浏览器/客户端可以据此退避
      response.headers.set('retry-after', String(seconds));
      response.headers.set('x-ratelimit-limit', String(rate.limit));
      response.headers.set('x-ratelimit-remaining', '0');
      return { ok: false, response };
    }
  }

  return { ok: true, userId: auth.userId, rate };
}

/** 语义别名：写操作用它，读起来更清楚 */
export const guardMutation = guardRequest;

/**
 * **匿名**限流：用于不能要求登录、但必须限流的接口
 * （`/api/health` 探活、`/api/metrics` 上报、登录/注册）。
 *
 * 按 IP 分桶。登录接口也走这里 —— 此时还没有 userId 可用。
 */
export function guardAnonymous(
  request: Request,
  options: { route: string; rateLimit: RateLimitRule; bucket?: string },
): { ok: true; rate: RateLimitResult } | { ok: false; response: Response } {
  const who = options.bucket ?? clientIp(request);
  const key = rateLimitKey(options.route, `ip:${who}`);
  const rate = getRateLimiter().consume(key, options.rateLimit);

  if (!rate.ok) {
    const seconds = Math.ceil(rate.retryAfterMs / 1000);
    const response = fail('rate_limited', `请求太频繁，请 ${seconds} 秒后再试`, 429);
    response.headers.set('retry-after', String(seconds));
    response.headers.set('x-ratelimit-limit', String(rate.limit));
    response.headers.set('x-ratelimit-remaining', '0');
    return { ok: false, response };
  }

  return { ok: true, rate };
}

/** 便捷：把一个成功额度结果写进响应头（便于前端/观测看到余量） */
export function withRateHeaders(response: Response, rate: RateLimitResult | null): Response {
  if (!rate) return response;
  response.headers.set('x-ratelimit-limit', String(rate.limit));
  response.headers.set('x-ratelimit-remaining', String(rate.remaining));
  return response;
}

/** 让路由能直接引用规则常量，不必再 import 两个文件 */
export { RATE_LIMITS };
export type { RateLimitRule, RateLimitResult };
