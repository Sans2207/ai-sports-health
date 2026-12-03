/**
 * GET /api/health —— 健康检查（给 Caddy / Uptime Kuma / docker healthcheck 用）
 *
 * 规格 §10.3：用 Uptime Kuma 做外部探活，这个端点就是它的靶子。
 * 只暴露"活得怎样"，不暴露任何业务数据与配置。
 *
 * ── 安全取舍：为什么不给这个端点加限流 ────────────────────────────
 * 它**含一次数据库查询**，理论上可被用来消耗连接池（匿名 DoS）。
 * 但仍然刻意**不加**限流，理由：
 *   1. 它是 docker healthcheck 与 Uptime Kuma 的靶子，频率由基础设施决定；
 *      一旦被限流打成 429，容器会被判定 unhealthy 并**触发重启循环** ——
 *      用限流保护可用性，反而制造了更大的不可用。这是老牌反模式。
 *   2. 容器内 healthcheck 通常不带 `x-forwarded-for`，所有探活会共用
 *      `clientIp()` 的 'unknown' 桶，一旦打满就是全站探活一起失败。
 * 缓解手段放在别处：数据库查询已有 3 秒超时（避免占住连接），
 * 且响应体已收敛为不含主机名/凭据（见下方 catch）。
 * 残余风险：公网直连且无前置限流时，仍可能被高频探测消耗连接池 —— 已写入交付报告。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const checks: Record<string, { ok: boolean; detail?: string; ms?: number }> = {};

  // 进程本身
  checks.process = { ok: true, detail: `uptime ${Math.round(process.uptime())}s` };

  // 数据库（3 秒超时，避免探活把连接池占满）
  const dbStart = Date.now();
  try {
    const { prisma } = await import('@ash/db');
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000)),
    ]);
    checks.database = { ok: true, ms: Date.now() - dbStart };
  } catch (error) {
    // ── 安全：**不要把原始错误信息返回给调用方** ──────────────────────
    // 这个端点是公开的（探活靶子，不能要求登录）。而 Prisma 的连接错误
    // 会把完整连接串、库名、内网主机名、端口、有时还有用户名一起带出来
    // （例如 `Can't reach database server at postgres:5432`）——
    // 等于给扫描器免费提供内网拓扑。所以对外只给一个固定的粗粒度原因，
    // 详细信息只写服务端日志（运维照样能看到）。
    const raw = error instanceof Error ? error.message : String(error);
    console.error('[health] 数据库探活失败：', raw);

    const timedOut = raw === 'timeout';
    checks.database = {
      ok: false,
      // 只区分"超时"与"不可用"两种，不含任何主机名/凭据/库名
      detail: timedOut ? '数据库响应超时' : '数据库不可用',
      ms: Date.now() - dbStart,
    };
  }

  const healthy = Object.values(checks).every((check) => check.ok);

  return new Response(
    JSON.stringify({
      status: healthy ? 'ok' : 'degraded',
      version: process.env.APP_VERSION ?? 'dev',
      time: new Date().toISOString(),
      checks,
    }),
    {
      status: healthy ? 200 : 503,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    },
  );
}
