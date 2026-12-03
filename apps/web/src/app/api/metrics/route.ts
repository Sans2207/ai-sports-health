/**
 * POST /api/metrics —— Web Vitals 上报（规格 §11.12②、§8.7）
 *
 * 红线：LCP ≤2.5s（3G 节流）、INP ≤200ms、CLS ≤0.1；连续超线自动在降级阶梯降一档。
 * 这里只做记录与判定，实际降档开关由前端 capability provider 读取（暂未接入 3D，故只记录）。
 */

import { guardAnonymous, RATE_LIMITS } from '@/lib/security/guards';

export const runtime = 'nodejs';

const THRESHOLDS: Record<string, number> = {
  LCP: 2500,
  INP: 200,
  CLS: 0.1,
  FCP: 1800,
  TTFB: 800,
};

interface MetricPayload {
  name?: string;
  value?: number;
  id?: string;
  rating?: string;
  path?: string;
}

export async function POST(request: Request): Promise<Response> {
  // ── 安全取舍：为什么 metrics 保持公开，但必须限流 + 收敛日志内容 ──
  //
  // 为什么不能要求登录：Web Vitals 由 `web-vitals` 在**首屏**就上报，
  // 而首屏可能是未登录的落地页/登录页。加了鉴权等于把真实用户的性能数据全丢掉，
  // 反而失去这条指标的意义。
  //
  // 那么它的攻击面是什么，怎么收敛：
  //  ① **日志注入 / 刷屏**：`name` 与 `path` 是攻击者完全可控的字符串，
  //     原样拼进 `console.info` 就等于给了对方一个"往服务端日志里写任意内容"的口子
  //     （伪造日志、撑爆磁盘、污染告警）。→ 现在只接受**白名单里的指标名**，
  //     `path` 做长度截断 + 去控制字符，且不再把未知指标打进日志。
  //  ② **无限刷**：无凭据接口，任何人都能循环 POST 把日志打爆。
  //     → 按 IP 限流 60 次/分钟（正常页面一次导航发 3~6 条，够用）。
  //  ③ **信息泄露**：原实现会把调用方提供的 path 回显到服务端日志，可能被用来
  //     探测/记录他人路径。→ 只保留站点内相对路径形态，超长或含控制字符的一律丢弃。
  const limit = guardAnonymous(request, {
    route: 'POST /api/metrics',
    rateLimit: RATE_LIMITS.metrics,
  });
  if (!limit.ok) return limit.response;

  let payload: MetricPayload | MetricPayload[];
  try {
    payload = (await request.json()) as MetricPayload | MetricPayload[];
  } catch {
    return respond({ error: { code: 'invalid_json', message: '请求体不是合法 JSON' } }, 400);
  }

  const metrics = Array.isArray(payload) ? payload : [payload];

  for (const metric of metrics) {
    if (!metric.name || typeof metric.value !== 'number') continue;
    // 白名单：只记录本服务认可的指标名，未知名字直接忽略（不写日志）
    if (!(metric.name in THRESHOLDS)) continue;
    // 数值必须是有限数：NaN/Infinity 原样拼进日志会让整行失去意义
    if (!Number.isFinite(metric.value)) continue;

    const limitValue = THRESHOLDS[metric.name];
    const exceeded = limitValue != null && metric.value > limitValue;

    const line = [
      `[web-vitals] ${metric.name}=${Math.round(metric.value * 100) / 100}`,
      metric.rating ? `rating=${sanitizeToken(metric.rating, 24)}` : '',
      metric.path ? `path=${sanitizePath(metric.path)}` : '',
      exceeded ? '⚠️ 超出红线' : '',
    ]
      .filter(Boolean)
      .join(' ');

    // 两人自用场景：写 stdout 即可，无需引入监控栈（规格 §10.3 用 Uptime Kuma + docker stats）
    if (exceeded) console.warn(line);
    else console.info(line);
  }

  return respond({ data: { received: metrics.length } });
}

/**
 * 只保留"看起来像站内相对路径"的值，其余丢弃。
 *
 * 目的不是校验正确性，而是**不让攻击者控制写进日志的字节**：
 * 换行符可以把一行日志伪造成多行（伪造告警），超长字符串可以撑日志。
 */
function sanitizePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // 去掉所有 ASCII 控制字符（含 \n \r \t 与 ESC，后者可用于终端转义注入）
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '');
  if (!cleaned.startsWith('/')) return '';
  return cleaned.slice(0, 120);
}

/** 短标识（如 rating: good / needs-improvement）：只留可控字符集 */
function sanitizeToken(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, maxLen);
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
