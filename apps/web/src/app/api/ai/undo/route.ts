/**
 * POST /api/ai/undo —— 撤销上一步 AI 变更（规格 §8.2 护栏②、§8.7）
 *
 * 通过 audit_log 回放实现；数据库侧调用 fn_audit_rollback（sql/004_functions.sql）。
 */

import { undoLastAiChange } from '@ash/ai';
import { guarded } from '@/lib/api';
import { RATE_LIMITS, guardMutation } from '@/lib/security/guards';
import { resolveContext } from '@/lib/ai/runtime';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    // ── 安全：**写操作**（按 audit_log 回滚数据），改之前完全裸奔 ──
    // 改之前：任何人一个 POST 就能把用户上一步 AI 写入的记录回滚掉
    //   （不知情的数据丢失，比"篡改"更隐蔽）。
    // 改之后：① 同源校验；② 必须登录；③ 每用户 30 次/分钟。
    const guard = await guardMutation(request, {
      route: 'POST /api/ai/undo',
      rateLimit: RATE_LIMITS.aiWrite,
    });
    if (!guard.ok) return guard.response;

    const { ctx } = await resolveContext();
    if (!ctx.userId) {
      return respond({ error: { code: 'unauthorized', message: '请先登录' } }, 401);
    }

    const result = await undoLastAiChange(ctx);

    if (!result.ok) {
      return respond({ error: result.error }, 400);
    }

    return respond({ data: result.data });
  });
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
