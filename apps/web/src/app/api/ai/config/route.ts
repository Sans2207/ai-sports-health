/**
 * /api/ai/config —— 大模型接入配置（规格 §8.6、§8.7）
 *
 * GET    列出配置（**只返回掩码**，真实 Key 永不下发浏览器）
 * POST   新增/更新（Key 用 AES-256-GCM 加密后存 ai_provider_config.api_key_enc）
 * DELETE 删除（?id=）
 *
 * 安全要点：
 *  - 不在代码里硬编码任何 Key
 *  - 主密钥来自环境变量 APP_ENCRYPTION_KEY，不入库、不进 Git
 *  - 所有 AI 调用都在服务端转发，浏览器拿不到明文 Key
 */

import {
  AI_PURPOSE_LABELS,
  PROVIDER_PRESETS,
  decryptSecret,
  encryptSecret,
  getEncryptionKey,
  maskSecret,
  validateProviderConfig,
  type AiProviderConfig,
  type AiProviderId,
  type AiPurpose,
} from '@ash/ai';
import { currentDataSource } from '@/lib/data';
import { requireUser } from '@/lib/api';
import { RATE_LIMITS, guardMutation, guardRequest } from '@/lib/security/guards';

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  // ── 安全：这里能读出**用户配置过哪些 API Key（掩码）**与 baseUrl ──
  // 改之前：无鉴权 —— 任何人能看到对方接的是哪家模型、地址是什么，
  //   也是"探测有没有配 Key"的信息源。
  // 改之后：必须登录（GET 不校验 origin）。
  const guard = await guardRequest(request, { route: 'GET /api/ai/config' });
  if (!guard.ok) return guard.response;

  if (currentDataSource() === 'demo') {
    return respond({
      data: {
        configured: false,
        presets: Object.values(PROVIDER_PRESETS).map((preset) => ({
          id: preset.id,
          label: preset.label,
          baseUrl: preset.baseUrl,
          requiresApiKey: preset.requiresApiKey,
          suggestedModels: preset.suggestedModels,
        })),
        purposes: Object.entries(AI_PURPOSE_LABELS).map(([value, label]) => ({ value, label })),
        configs: [],
        notice: '当前为演示模式（未连接数据库），配置无法保存。',
      },
    });
  }

  /*
    ⚠️ 2026-11-02 修复（审计 P1-5）：原来这里只调了 `guardRequest`（同源校验），
    **没有 `requireUser()`**，而 `findMany` 也没有 `where` —— 结果是：
      · 任何人能列出**所有用户**的 AI 配置（含 baseUrl 与掩码 Key）；
      · 下面的 POST/DELETE 把 `userId` 硬编码成 `1n`，配置写到 user 1 名下，
        而当前有效用户是 11 —— 写了看不见、看见了不是自己的。
    schema 里有 `userId_purpose_provider_model` 唯一键，说明本意就是按用户隔离。
  */
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const { prisma } = await import('@ash/db');
  const rows = await prisma.aiProviderConfig.findMany({
    where: { userId: BigInt(auth.userId) },
    orderBy: [{ purpose: 'asc' }, { id: 'asc' }],
  });

  return respond({
    data: {
      configured: rows.some((row) => row.enabled),
      presets: Object.values(PROVIDER_PRESETS).map((preset) => ({
        id: preset.id,
        label: preset.label,
        baseUrl: preset.baseUrl,
        requiresApiKey: preset.requiresApiKey,
        suggestedModels: preset.suggestedModels,
      })),
      purposes: Object.entries(AI_PURPOSE_LABELS).map(([value, label]) => ({ value, label })),
      configs: rows.map((row) => ({
        id: Number(row.id),
        purpose: row.purpose,
        provider: row.provider,
        baseUrl: row.baseUrl,
        model: row.model,
        temperature: row.temperature,
        maxTokens: row.maxTokens,
        isDefault: row.isDefault,
        enabled: row.enabled,
        // ⚠️ 只回掩码
        apiKeyMasked: maskSecret(safeDecryptPreview(row.apiKeyEnc)),
      })),
    },
  });
}

/* ----------------------------- POST ----------------------------- */

interface ConfigPayload {
  id?: number;
  purpose: AiPurpose;
  provider: AiProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  isDefault?: boolean;
  enabled?: boolean;
}

export async function POST(request: Request): Promise<Response> {
  // ── 安全：**写操作**（保存/覆盖加密后的 API Key）──
  // 改之前：无鉴权 + 无 CSRF —— 跨站页面可以诱导浏览器覆盖掉用户的 Key 配置，
  //   把请求指向攻击者自己的 baseUrl（等于劫持后续所有 AI 调用与数据）。
  // 改之后：同源校验 + 必须登录 + 每用户 60 次/分钟的兜底额度。
  const guard = await guardMutation(request, {
    route: 'POST /api/ai/config',
    rateLimit: RATE_LIMITS.write,
  });
  if (!guard.ok) return guard.response;

  /* P1-5 修复：写操作同样必须有会话用户 —— 否则下面的 userId 只能硬编码 */
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  if (currentDataSource() === 'demo') {
    return respond(
      { error: { code: 'demo_mode', message: '演示模式下无法保存配置，请先连接数据库' } },
      400,
    );
  }

  let payload: ConfigPayload;
  try {
    payload = (await request.json()) as ConfigPayload;
  } catch {
    return respond({ error: { code: 'invalid_json', message: '请求体不是合法 JSON' } }, 400);
  }

  /*
    P1-4 修复（2026-11-02 审计）：原来 `purpose` **完全没校验**就落库 ——
    POST `{purpose:"bogus"}` 返回 200 并且真的写进了 ai_provider_config。
    脏 purpose 会让下游「按 purpose 取模型」的查询全部落空，
    而且这类脏数据不会自己消失（要手工清）。
    `provider` 同理：不在预设里就没法拼出正确的请求地址。
  */
  const validPurposes = Object.keys(AI_PURPOSE_LABELS) as string[];
  if (!payload || typeof payload.purpose !== 'string' || !validPurposes.includes(payload.purpose)) {
    return respond(
      {
        error: {
          code: 'invalid_args',
          message: `purpose 必须是以下之一：${validPurposes.join(' / ')}`,
        },
      },
      400,
    );
  }
  if (typeof payload.provider !== 'string' || !(payload.provider in PROVIDER_PRESETS)) {
    return respond(
      {
        error: {
          code: 'invalid_args',
          message: `provider 必须是以下之一：${Object.keys(PROVIDER_PRESETS).join(' / ')}`,
        },
      },
      400,
    );
  }

  const candidate: AiProviderConfig = {
    id: payload.id,
    purpose: payload.purpose,
    provider: payload.provider,
    baseUrl: payload.baseUrl,
    apiKey: payload.apiKey,
    model: payload.model,
    temperature: payload.temperature ?? 0.7,
    maxTokens: payload.maxTokens ?? 4096,
    isDefault: payload.isDefault ?? true,
    enabled: payload.enabled ?? true,
  };

  const validationError = validateProviderConfig(candidate);
  if (validationError) {
    return respond({ error: { code: 'invalid_config', message: validationError } }, 400);
  }

  let apiKeyEnc: string;
  try {
    apiKeyEnc = encryptSecret(candidate.apiKey, getEncryptionKey());
  } catch (error) {
    return respond(
      {
        error: {
          code: 'encryption_unavailable',
          message:
            error instanceof Error
              ? `${error.message}（请在服务器 .env 里配置 APP_ENCRYPTION_KEY）`
              : '主密钥不可用',
        },
      },
      500,
    );
  }

  const { prisma } = await import('@ash/db');

  // 同一用途下只保留一个默认
  if (candidate.isDefault) {
    await prisma.aiProviderConfig.updateMany({
      where: { purpose: candidate.purpose },
      data: { isDefault: false },
    });
  }

  const row = await prisma.aiProviderConfig.upsert({
    where:
      candidate.id != null
        ? { id: BigInt(candidate.id) }
        : {
            userId_purpose_provider_model: {
              userId: BigInt(auth.userId),
              purpose: candidate.purpose,
              provider: candidate.provider,
              model: candidate.model,
            },
          },
    update: {
      baseUrl: candidate.baseUrl,
      apiKeyEnc,
      model: candidate.model,
      temperature: candidate.temperature,
      maxTokens: candidate.maxTokens,
      isDefault: candidate.isDefault,
      enabled: candidate.enabled,
    },
    create: {
      userId: BigInt(auth.userId),
      purpose: candidate.purpose,
      provider: candidate.provider,
      baseUrl: candidate.baseUrl,
      apiKeyEnc,
      model: candidate.model,
      temperature: candidate.temperature,
      maxTokens: candidate.maxTokens,
      isDefault: candidate.isDefault,
      enabled: candidate.enabled,
    },
  });

  return respond({
    data: {
      id: Number(row.id),
      apiKeyMasked: maskSecret(candidate.apiKey),
      message: '已保存。API Key 已加密存储，页面与日志里只会显示掩码。',
    },
  });
}

/* ---------------------------- DELETE ---------------------------- */

export async function DELETE(request: Request): Promise<Response> {
  // ── 安全：**破坏性写操作**（删除模型配置）──
  const guard = await guardMutation(request, {
    route: 'DELETE /api/ai/config',
    rateLimit: RATE_LIMITS.write,
  });
  if (!guard.ok) return guard.response;

  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const id = new URL(request.url).searchParams.get('id');
  if (!id) return respond({ error: { code: 'missing_id', message: '缺少 id 参数' } }, 400);

  /*
    `BigInt('abc')` 会抛 SyntaxError → 冒泡成 500。
    这里先判格式，非法直接 400；`/^\d+$/` 同时挡掉了负数与小数（id 是 bigint 序列）。
  */
  if (!/^\d+$/.test(id)) {
    return respond({ error: { code: 'invalid_args', message: 'id 必须是正整数' } }, 400);
  }

  if (currentDataSource() === 'demo') {
    return respond({ error: { code: 'demo_mode', message: '演示模式下无法删除配置' } }, 400);
  }

  const { prisma } = await import('@ash/db');
  /*
    P1-5 修复：原来 `delete({ where: { id } })` 只按 id 删，**不校验这条配置属于谁** ——
    知道（或猜到）别人的配置 id 就能删掉它。
    改成 `deleteMany` + `userId` 条件：不存在或不属于你，都是「受影响 0 行」，
    既不泄露「这个 id 存在」，也不会误删。
  */
  const removed = await prisma.aiProviderConfig.deleteMany({
    where: { id: BigInt(id), userId: BigInt(auth.userId) },
  });
  if (removed.count === 0) {
    return respond({ error: { code: 'not_found', message: '配置不存在或不属于当前用户' } }, 404);
  }

  return respond({ data: { message: '已删除' } });
}

/* ----------------------------- 工具 ----------------------------- */

/** 仅用于生成掩码的"预览解密"：解不出来就返回空串，绝不抛错打断列表 */
function safeDecryptPreview(payload: string): string {
  try {
    return decryptSecret(payload, getEncryptionKey());
  } catch {
    return '';
  }
}

function respond(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
