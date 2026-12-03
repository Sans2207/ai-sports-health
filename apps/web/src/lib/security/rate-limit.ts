/**
 * 内存限流（零外部依赖）
 *
 * ── 为什么要它 ─────────────────────────────────────────────────────
 * 全站 53 个 API 路由此前**没有任何限流**（`rateLimit|RateLimiter` 全仓 0 命中）。
 * 最贵的两个面：
 *   · `POST /api/ai/chat` 会打到**付费 LLM**，一个循环脚本就能把额度烧光；
 *   · 登录 / 注册（`/api/auth/[...all]`）可被用来做密码爆破。
 *
 * ── 为什么是「滑动窗口」而不是「令牌桶」 ────────────────────────────
 * 令牌桶允许突发（桶容量决定），对本项目不是想要的性质：
 * 这里是「一个人一分钟内最多问 AI 20 次」，语义就是硬上限，滑动窗口最直白、
 * 也最好向人解释（`retryAfterMs` 能精确算出"最早哪一刻能再试"）。
 *
 * ── 为什么是内存 ───────────────────────────────────────────────────
 * 约束是**不许引入新依赖**（没有 Redis）。所以这层只在**单实例**下真正成立：
 *   · 单容器 / 本机 / `next start` 单进程 → 有效；
 *   · 多实例 / Serverless 多副本 → **每个副本各算一份**，实际额度 = 配置 × 副本数。
 * 这条限制写在 `docs` 与报告里，不粉饰。
 *
 * ── 内存安全（防泄漏）──────────────────────────────────────────────
 * 桶是 Map，键含 userId/IP。如果不清理，攻击者用海量随机 IP 就能把 Map 撑爆
 * （这本身就是一个**内存耗尽型 DoS**）。三道防线：
 *   1. 每次 `consume()` 顺带做**摊销清理**（每 N 次操作清一次，不是每次都全表扫）；
 *   2. 桶一旦「窗口已过且无未完成等待」即可删；
 *   3. `maxBuckets` 硬上限：真的被灌满时，宁可**放行**也不让进程 OOM
 *      （可用性优先，且此时限流已经不准确了，见 `overflowPolicy`）。
 *
 * 纯函数 + 可注入 `now`，所以 `node --test` 能直接、确定性地覆盖时间行为。
 */

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

/** 一次限流判定的结果 */
export interface RateLimitResult {
  /** 是否放行 */
  ok: boolean;
  /** 本窗口内**还剩几次**（放行时是扣减后的值；拒绝时为 0） */
  remaining: number;
  /** 被拒时：距离可以再试还有多少毫秒（放行时为 0） */
  retryAfterMs: number;
  /** 本窗口的总额度（方便上层写 Retry-After / 调试头） */
  limit: number;
  /** 窗口长度（毫秒） */
  windowMs: number;
}

/** 一个限流规则的配置 */
export interface RateLimitRule {
  /** 窗口内允许的最大次数 */
  limit: number;
  /** 窗口长度（毫秒） */
  windowMs: number;
}

export interface RateLimiterOptions {
  /**
   * 桶数量上限。超过后按 `overflowPolicy` 处理。
   * 默认 50_000：按每个桶约 100~200 字节估算，约 5~10 MB 封顶。
   */
  maxBuckets?: number;
  /**
   * 桶满了怎么办：
   *   · `'allow'`（默认）— 放行。宁可少挡一次，也不能因为被灌桶而让**所有**用户 429；
   *   · `'deny'`  — 拒绝。安全优先场景（例如登录爆破防护）可选。
   */
  overflowPolicy?: 'allow' | 'deny';
  /** 每多少次 consume 触发一次摊销清理（默认 500） */
  sweepEvery?: number;
}

/** 单个桶的内部状态 */
interface Bucket {
  /** 窗口内命中的时间戳（升序） */
  hits: number[];
  /** 最近一次访问时间，用于清理判断 */
  touchedAt: number;
}

/* ------------------------------------------------------------------ */
/* 键构造                                                              */
/* ------------------------------------------------------------------ */

/**
 * 取调用方 IP。
 *
 * ⚠️ **安全前提**：只有在「前面有可信反代」时 `x-forwarded-for` 才可信。
 * 本项目部署形态是 docker-compose + Nginx / Caddy（规格 §10），
 * 因此信任第一跳；若直接暴露到公网且无代理，**任何人都能伪造这个头绕开限流**。
 * 这条限制是已知残余风险，已在交付报告里写明。
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    // 取最左侧（原始客户端）；链路上可能有多个代理
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

/**
 * 构造分桶键：`路由 + 身份`。
 *
 * 为什么带路由：不同接口的额度是**独立**的。
 * 不然「查了一次健康数据」会吃掉「问 AI」的额度。
 *
 * 为什么登录用户用 id 而不是 IP：同一 WiFi 下的两个人（本项目就是两人家庭共享）
 * 不应该互相挤掉额度。
 */
export function rateLimitKey(route: string, identity: string): string {
  // 键里不允许出现分隔符，避免 route/identity 相互"越界"拼接出同一个桶
  const safeRoute = route.replace(/\|/g, '/');
  const safeIdentity = identity.replace(/\|/g, '/');
  return `${safeRoute}|${safeIdentity}`;
}

/* ------------------------------------------------------------------ */
/* 限流器                                                              */
/* ------------------------------------------------------------------ */

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxBuckets: number;
  private readonly overflowPolicy: 'allow' | 'deny';
  private readonly sweepEvery: number;
  private consumeCount = 0;
  /** 被清理掉的桶总数（调试 / 单测用） */
  private swept = 0;
  /** 因桶满而被降级的次数（调试 / 单测用） */
  private overflowed = 0;

  constructor(options: RateLimiterOptions = {}) {
    this.maxBuckets = options.maxBuckets ?? 50_000;
    this.overflowPolicy = options.overflowPolicy ?? 'allow';
    this.sweepEvery = options.sweepEvery ?? 500;
  }

  /**
   * 消耗一次额度。
   *
   * @param key  分桶键（用 `rateLimitKey()` 构造）
   * @param rule 规则（次数 + 窗口）
   * @param now  当前时间戳（毫秒）。**可注入**，单测靠它把时间"快进"。
   */
  consume(key: string, rule: RateLimitRule, now: number = Date.now()): RateLimitResult {
    const { limit, windowMs } = rule;
    const windowStart = now - windowMs;

    // 摊销清理：不是每次全表扫，避免 O(桶数) 的高频开销
    this.consumeCount += 1;
    if (this.consumeCount % this.sweepEvery === 0) {
      this.sweep(now, windowMs);
    }

    let bucket = this.buckets.get(key);

    if (!bucket) {
      // 桶满：按策略降级，绝不因为被灌桶而 OOM
      if (this.buckets.size >= this.maxBuckets) {
        this.overflowed += 1;
        if (this.overflowPolicy === 'deny') {
          return { ok: false, remaining: 0, retryAfterMs: windowMs, limit, windowMs };
        }
        return { ok: true, remaining: limit, retryAfterMs: 0, limit, windowMs };
      }
      bucket = { hits: [], touchedAt: now };
      this.buckets.set(key, bucket);
    }

    bucket.touchedAt = now;

    // 滑动窗口：丢掉窗口外的历史命中
    // 桶内 hits 天然升序（只 push 当前时间），所以可以从头部截断
    let cut = 0;
    while (cut < bucket.hits.length) {
      const at = bucket.hits[cut];
      // noUncheckedIndexedAccess 下 at 可能是 undefined；循环条件已保证 cut 在范围内，
      // 这里显式判一下既满足类型检查，也让"越界"这种情况安全退出。
      if (at === undefined || at > windowStart) break;
      cut += 1;
    }
    if (cut > 0) bucket.hits.splice(0, cut);

    if (bucket.hits.length >= limit) {
      // 最早那次命中「滑出窗口」的时刻，就是可以再试的时刻
      const earliest = bucket.hits[0] ?? now;
      const retryAfterMs = Math.max(1, earliest + windowMs - now);
      return { ok: false, remaining: 0, retryAfterMs, limit, windowMs };
    }

    bucket.hits.push(now);
    return {
      ok: true,
      remaining: Math.max(0, limit - bucket.hits.length),
      retryAfterMs: 0,
      limit,
      windowMs,
    };
  }

  /**
   * 只看不扣（用于「预检」或在响应头里回填额度）。
   * 不会污染计数。
   */
  peek(key: string, rule: RateLimitRule, now: number = Date.now()): RateLimitResult {
    const windowStart = now - rule.windowMs;
    const bucket = this.buckets.get(key);
    const hits = bucket ? bucket.hits.filter((at) => at > windowStart) : [];
    if (hits.length >= rule.limit) {
      const earliest = hits[0] ?? now;
      return {
        ok: false,
        remaining: 0,
        retryAfterMs: Math.max(1, earliest + rule.windowMs - now),
        limit: rule.limit,
        windowMs: rule.windowMs,
      };
    }
    return {
      ok: true,
      remaining: Math.max(0, rule.limit - hits.length),
      retryAfterMs: 0,
      limit: rule.limit,
      windowMs: rule.windowMs,
    };
  }

  /** 主动清掉某个键（例如用户登出、或测试清理） */
  reset(key: string): void {
    this.buckets.delete(key);
  }

  /** 清空全部（单测用） */
  clear(): void {
    this.buckets.clear();
    this.consumeCount = 0;
    this.swept = 0;
    this.overflowed = 0;
  }

  /** 诊断信息（不在 API 响应里暴露给用户，只在服务端日志/测试用） */
  stats(): { buckets: number; swept: number; overflowed: number } {
    return { buckets: this.buckets.size, swept: this.swept, overflowed: this.overflowed };
  }

  /**
   * 清掉「窗口已过」的桶。
   *
   * 判据：最后一次访问距今超过 `windowMs`，说明这个键的命中全部过期，
   * 桶内的数据已经不可能再影响任何判定 → 可以安全删除。
   *
   * 阈值额外乘 2 是刻意的保守：宁可多留一会儿，也不要刚删就有人又来了
   * （那样会重新建桶，反而更贵）。
   */
  private sweep(now: number, windowMs: number): void {
    const cutoff = now - windowMs * 2;
    for (const [key, bucket] of this.buckets) {
      if (bucket.touchedAt < cutoff) {
        this.buckets.delete(key);
        this.swept += 1;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 预置规则（集中在这里，避免每个路由各写一份数字）                       */
/* ------------------------------------------------------------------ */

/**
 * 全站默认规则表。
 *
 * 数字怎么定的：
 *  · `aiChat` 20 次/分钟 —— 正常用户一轮对话问 3~8 句，20 留足余量；
 *    同时把「付费 LLM 被脚本刷」的成本压到 20 次/分钟/IP。
 *  · `aiWrite` 30 次/分钟 —— confirm/undo 是点击触发，比对话更频繁但仍有限。
 *  · `export` 5 次/分钟 —— 全量导出要查十几张表，是**最重的读接口**。
 *  · `auth` 10 次/分钟 —— 登录/注册，防密码爆破。
 *  · `metrics` 60 次/分钟 —— Web Vitals 上报，一个页面可能发多条，给宽一点。
 *  · `write` 60 次/分钟 —— 其余写接口的兜底。
 */
export const RATE_LIMITS = {
  aiChat: { limit: 20, windowMs: 60_000 },
  aiWrite: { limit: 30, windowMs: 60_000 },
  auth: { limit: 10, windowMs: 60_000 },
  export: { limit: 5, windowMs: 60_000 },
  metrics: { limit: 60, windowMs: 60_000 },
  write: { limit: 60, windowMs: 60_000 },
} as const satisfies Record<string, RateLimitRule>;

/**
 * 进程级单例。
 *
 * 挂到 `globalThis` 的原因：Next.js 的 dev 模式会热重载模块，
 * 普通模块级变量会被重置（限流就形同虚设）；生产下模块只加载一次，无副作用。
 * 这是 Next 官方文档里推荐的「跨热重载保住状态」的写法。
 */
const GLOBAL_KEY = '__ash_rate_limiter__';

type GlobalWithLimiter = typeof globalThis & {
  [GLOBAL_KEY]?: RateLimiter;
};

export function getRateLimiter(): RateLimiter {
  const g = globalThis as GlobalWithLimiter;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = new RateLimiter();
  }
  return g[GLOBAL_KEY];
}
