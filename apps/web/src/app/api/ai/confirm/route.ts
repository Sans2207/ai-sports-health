/**
 * POST /api/ai/confirm —— 写操作确认落库（规格 §8.2 护栏①、§8.7）
 *
 * 前端把预览卡片里的 args 原样回传；服务端**二次 zod 校验**后落库，
 * 并以 actor='ai' 写 audit_log（护栏②）。
 */

import { confirmToolCall } from '@ash/ai';
import { guarded } from '@/lib/api';
import { RATE_LIMITS, guardMutation } from '@/lib/security/guards';
import { resolveContext } from '@/lib/ai/runtime';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    // ── 安全：这是**写操作**（落库 + 写 audit_log），改之前完全裸奔 ──
    // 改之前：无鉴权、无 CSRF 校验 —— 任何跨站页面都能诱导浏览器
    //   替当前登录用户提交一次写操作（SameSite=Lax 挡不住同站不同子域）。
    // 改之后：① 同源校验挡跨站；② 必须登录；③ 每用户 30 次/分钟。
    const guard = await guardMutation(request, {
      route: 'POST /api/ai/confirm',
      rateLimit: RATE_LIMITS.aiWrite,
    });
    if (!guard.ok) return guard.response;

    let payload: { tool?: string; args?: Record<string, unknown> };
    try {
      payload = (await request.json()) as { tool?: string; args?: Record<string, unknown> };
    } catch {
      return response({ error: { code: 'invalid_json', message: '请求体不是合法 JSON' } }, 400);
    }

    if (!payload.tool) {
      return response({ error: { code: 'missing_tool', message: '缺少工具名' } }, 400);
    }

    const { ctx } = await resolveContext();

    // 双保险：resolveContext 在极端情况下可能给不出身份（userId=0），
    // 此时绝不能落库 —— 否则写操作会落到"没有主人"的记录上。
    if (!ctx.userId) {
      return response({ error: { code: 'unauthorized', message: '请先登录' } }, 401);
    }

    const result = await confirmToolCall(ctx, payload.tool, payload.args ?? {});

    if (!result.ok) {
      return response({ error: result.error }, 400);
    }

    return response({ data: result.data });
  });
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
