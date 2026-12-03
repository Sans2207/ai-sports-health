/**
 * /api/ai/config/test —— 大模型「测试连接」（规格 §8.6 大模型配置页）
 *
 * POST { provider, baseUrl, apiKey, model, purpose }
 *   - 优先用请求里临时填的 Key（用户还没保存也能测）；没有则取库里配置并**解密**使用
 *   - 向 `{baseUrl}/chat/completions` 发一次最小请求（messages: "ping"，max_tokens: 8）
 *   - 5 秒硬超时；区分：网络不可达 / 401 鉴权失败 / 404 端点不对 / 模型名不存在 / 超时
 *   - 返回 { ok: true, latencyMs, model, reply } 或 { ok: false, code, message }
 *
 * 安全：绝不回显 API Key（日志与响应里都只有掩码或干脆没有）。
 */

import { z } from 'zod';
import { decryptSecret, getEncryptionKey, PROVIDER_PRESETS, type AiProviderId, type AiPurpose } from '@ash/ai';
import { checkIdempotency, fail, guarded, readJson, rememberIdempotency, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 测试连接的超时（毫秒） */
const TIMEOUT_MS = 5000;

const testSchema = z.object({
  provider: z.string().trim().min(1),
  baseUrl: z.string().trim().optional(),
  apiKey: z.string().trim().optional(),
  model: z.string().trim().optional(),
  purpose: z.enum(['chat', 'vision', 'stt', 'embedding']).optional(),
});

type TestErrorCode =
  | 'timeout'
  | 'network_unreachable'
  | 'auth_failed'
  | 'endpoint_not_found'
  | 'model_not_found'
  | 'upstream_error'
  | 'not_configured';

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(testSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const purpose = (input.purpose ?? 'chat') as AiPurpose;

    // 1) 组装实际要用的 baseUrl / model / apiKey
    let baseUrl = input.baseUrl?.trim() ?? '';
    let model = input.model?.trim() ?? '';
    let apiKey = input.apiKey?.trim() ?? '';

    if ((!baseUrl || !model || !apiKey) && currentDataSource() === 'database') {
      const stored = await loadStoredConfig(purpose);
      if (stored) {
        if (!baseUrl) baseUrl = stored.baseUrl;
        if (!model) model = stored.model;
        if (!apiKey) apiKey = stored.apiKey;
      }
    }

    // provider 预设可补齐空 baseUrl（用户只选了服务商没填地址时）
    if (!baseUrl && input.provider in PROVIDER_PRESETS) {
      baseUrl = PROVIDER_PRESETS[input.provider as AiProviderId].baseUrl;
    }

    if (!baseUrl) return result({ ok: false, code: 'not_configured', message: '还没有填写 Base URL' });
    if (!model) return result({ ok: false, code: 'not_configured', message: '还没有填写模型名' });

    let endpoint: URL;
    try {
      endpoint = new URL(`${baseUrl.replace(/\/+$/, '')}/chat/completions`);
    } catch {
      return fail('invalid_args', 'Base URL 不是合法的地址', 400);
    }

    // 2) 发最小请求（5 秒超时）
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const startedAt = Date.now();

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 8,
          temperature: 0,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      const aborted = error instanceof Error && (error.name === 'AbortError' || controller.signal.aborted);
      if (aborted) {
        return result({
          ok: false,
          code: 'timeout',
          message: `连接超时（超过 ${TIMEOUT_MS / 1000} 秒）：地址能解析但没在限定时间内响应，请检查网络或端点是否可达`,
        });
      }
      return result({
        ok: false,
        code: 'network_unreachable',
        message: '网络不可达：无法连接到该地址，请检查 Base URL 是否写错、是否离线，或服务是否在运行',
      });
    } finally {
      clearTimeout(timer);
    }

    const latencyMs = Date.now() - startedAt;
    const text = await response.text().catch(() => '');

    if (!response.ok) {
      return result(classifyError(response.status, text));
    }

    // 3) 解析成功响应（只取第一段回复文本）
    // ⚠️ 只有能解析成 JSON 才算真正连通：避免地址指向一个普通网页 /
    // 被重定向到登录页（也是 HTTP 200）时误判为「连接成功」。
    let reply = '';
    try {
      const payload = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      reply = payload.choices?.[0]?.message?.content ?? '';
    } catch {
      return result({
        ok: false,
        code: 'upstream_error',
        message: '地址能连上，但返回的不是标准模型响应：请确认 Base URL 指向的是 OpenAI 兼容端点（通常以 /v1 结尾）',
      });
    }

    const body = JSON.stringify({ ok: true, latencyMs, model, reply });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

interface TestError {
  ok: false;
  code: TestErrorCode;
  message: string;
}

/** 按 HTTP 状态 + 响应体判定失败原因（人话文案，不暴露字段名/表名） */
function classifyError(status: number, text: string): TestError {
  const lower = text.toLowerCase();

  if (status === 401 || status === 403) {
    return { ok: false, code: 'auth_failed', message: '鉴权失败（401/403）：API Key 不正确或没有权限' };
  }
  if (status === 404) {
    return { ok: false, code: 'endpoint_not_found', message: '端点不对（404）：Base URL 可能多了或少了路径，请核对是否以 /v1 结尾' };
  }
  if (status === 400 && (lower.includes('model') || lower.includes('模型'))) {
    return { ok: false, code: 'model_not_found', message: '模型名不存在：该服务商不认这个模型，请核对模型名' };
  }
  return {
    ok: false,
    code: 'upstream_error',
    message: `服务返回错误（${status}）：请检查模型名与参数是否正确`,
  };
}

function result(payload: TestError | { ok: true; latencyMs: number; model: string; reply: string }): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** 读库里某用途的配置并解密 Key（Key 只在服务端内存出现） */
async function loadStoredConfig(purpose: AiPurpose): Promise<{ baseUrl: string; model: string; apiKey: string } | null> {
  const { prisma } = await import('@ash/db');
  const row =
    (await prisma.aiProviderConfig.findFirst({ where: { purpose, isDefault: true, enabled: true } })) ??
    (await prisma.aiProviderConfig.findFirst({ where: { purpose, enabled: true } }));
  if (!row) return null;

  let apiKey = '';
  try {
    apiKey = decryptSecret(row.apiKeyEnc, getEncryptionKey());
  } catch {
    apiKey = ''; // 解不出来就当作没填，交由上层决定
  }
  return { baseUrl: row.baseUrl, model: row.model, apiKey };
}
