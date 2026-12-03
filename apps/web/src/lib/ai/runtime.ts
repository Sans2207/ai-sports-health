/**
 * AI 运行时：配置装载 + 工具上下文 + OpenAI 兼容调用
 *
 * 只有这一个文件知道"怎么跟模型说话"；工具定义与安全护栏都在 packages/ai 里，
 * 所以换服务商 / 换编排方式只需改这里。
 */

import {
  ALL_TOOLS,
  NO_PROVIDER_MESSAGE,
  buildSystemPrompt,
  decryptSecret,
  getEncryptionKey,
  pickProviderFor,
  validateProviderConfig,
  type AiProviderConfig,
  type AiPurpose,
  type ToolContext,
} from '@ash/ai';
import { offsetMinutesToLabel } from '@ash/core/timezone/index';
import { toIsoDate } from '@ash/core/format/index';
import { getAiRepository, currentDataSource, getMetabolicSnapshotToday } from '@/lib/data';
import { zodToJsonSchema } from './zod-to-json-schema.ts';

export { NO_PROVIDER_MESSAGE };

/* ------------------------------------------------------------------ */
/* 服务商配置                                                          */
/* ------------------------------------------------------------------ */

/** 读一条已启用的服务商配置（Key 在此解密，只存在于服务端内存） */
export async function loadProviderConfig(purpose: AiPurpose): Promise<AiProviderConfig | null> {
  if (currentDataSource() === 'demo') {
    // 演示模式：允许用环境变量直接注入一条配置，便于本地联调
    const raw = process.env.AI_DEMO_CONFIG;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as AiProviderConfig;
      return validateProviderConfig(parsed) === null ? parsed : null;
    } catch {
      return null;
    }
  }

  const { prisma } = await import('@ash/db');
  const userId = await currentUserId();
  const rows = await prisma.aiProviderConfig.findMany({ where: { userId: BigInt(userId) } });

  const configs: AiProviderConfig[] = rows
    .map((row) => ({
      id: row.id,
      purpose: row.purpose as AiPurpose,
      provider: row.provider as AiProviderConfig['provider'],
      baseUrl: row.baseUrl,
      apiKey: safeDecrypt(row.apiKeyEnc),
      model: row.model,
      temperature: row.temperature,
      maxTokens: row.maxTokens,
      isDefault: row.isDefault,
      enabled: row.enabled,
    }))
    .filter((config) => validateProviderConfig(config) === null);

  const picked = pickProviderFor(configs, purpose);
  if (picked) return picked;

  // 视觉识别没有单独配置时，**复用已启用的「对话」配置**。
  // 理由：现在很多对话模型本身就多模态（读图与对话同网关、同 Key），
  // 让用户为同一把 Key 再手填一遍 vision 配置是多余的。
  // 若该模型其实不支持图片，服务商会直接返回错误，届时再去「设置 → AI」单独配一条 vision 即可。
  if (purpose === 'vision') return pickProviderFor(configs, 'chat');

  return null;
}

function safeDecrypt(payload: string): string {
  try {
    return decryptSecret(payload, getEncryptionKey());
  } catch {
    return '';
  }
}

async function currentUserId(): Promise<number> {
  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findFirst({ where: { deletedAt: null }, orderBy: { id: 'asc' } });
  return user ? Number(user.id) : 0;
}

/* ------------------------------------------------------------------ */
/* 工具上下文                                                          */
/* ------------------------------------------------------------------ */

export interface ResolvedContext {
  ctx: ToolContext;
  extras: {
    userName: string;
    partnerName: string | null;
    today: string;
    now: string;
    timezoneLabel: string;
    providerConfigured: boolean;
    dailyContext: {
      targetKcal: number | null;
      intakeKcal: number;
      remainingKcal: number | null;
      steps: number | null;
      sleepMin: number | null;
    };
    /**
     * 自适应代谢引擎的标定结论。
     * 注入后模型不必为每个"我该吃多少"都去调工具，更重要的是它把
     * 「基础代谢用哪个数」写死在提示词里，防止模型退回 Mifflin 公式。
     */
    metabolicContext?: {
      calibrated: boolean;
      adaptedBmrKcal: number;
      measuredExpenditureKcal: number | null;
      adaptationFactor: number;
      trendKgPerWeek: number;
      dailyTargetKcal: number;
      confidenceLevel: 'low' | 'medium' | 'high';
      tomorrowBmrKcal: number | null;
      calibrationReason: string | null;
    };
  };
}

/**
 * 组装一次对话需要的全部上下文：身份、可见性、当日进度、数据端口。
 *
 * ⚠️ 身份必须来自**当前登录会话**，不能写死 id：
 *    写死会让 AI 把写操作落到别的账号上（数据归属错乱，且很难被发现）。
 *    这里优先读会话 Cookie；读不到（例如脚本/任务里调用）才回退到库里第一个账号。
 */
export async function resolveContext(): Promise<ResolvedContext> {
  const repo = await getAiRepository();
  const now = new Date();
  const today = toIsoDate(now);

  const { userId, userHouseholdId, partnerId, partnerName, partnerVisibility } = await resolveIdentity();

  const [profile, daily, nutrition, provider, metabolic] = await Promise.all([
    repo.getProfile(userId),
    repo.getDailySummary(userId, today),
    repo.getNutritionSummary(userId, today),
    loadProviderConfig('chat'),
    // 惰性取今日代谢快照：没有就算一次（每天只算一次，之后是纯读）。
    // 失败不影响其余上下文，所以这里是容错的。
    getMetabolicSnapshotToday(today),
  ]);

  const offsetMinutes = -now.getTimezoneOffset();

  return {
    ctx: {
      userId,
      householdId: userHouseholdId,
      partnerId,
      today,
      visibility: {},
      partnerVisibility,
      repo,
    },
    extras: {
      userName: profile?.name ?? '我',
      partnerName,
      today,
      now: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
      timezoneLabel: offsetMinutesToLabel(offsetMinutes),
      providerConfigured: provider != null,
      dailyContext: {
        targetKcal: nutrition.targetKcal,
        intakeKcal: nutrition.kcal,
        remainingKcal: nutrition.remainingKcal,
        steps: daily?.steps ?? null,
        sleepMin: daily?.sleepMin ?? null,
      },
      ...(metabolic
        ? {
            metabolicContext: {
              calibrated: metabolic.calibrated,
              adaptedBmrKcal: metabolic.adaptedBmrKcal,
              measuredExpenditureKcal: metabolic.measuredExpenditureKcal,
              adaptationFactor: metabolic.adaptationFactor,
              trendKgPerWeek: metabolic.trendKgPerWeek,
              dailyTargetKcal: metabolic.dailyTargetKcal,
              confidenceLevel: metabolic.confidenceLevel,
              tomorrowBmrKcal: metabolic.tomorrow?.predictedBmrKcal ?? null,
              calibrationReason: metabolic.calibrationReason,
            },
          }
        : {}),
    },
  };
}

/** 拼系统提示词 */
export async function buildPrompt(): Promise<{ system: string; ctx: ToolContext; provider: AiProviderConfig | null }> {
  const [{ ctx, extras }, profile, provider] = await Promise.all([
    resolveContext(),
    getAiRepository().then((repo) => repo.getProfile(1)),
    loadProviderConfig('chat'),
  ]);

  const system = buildSystemPrompt({
    ...extras,
    providerConfigured: provider != null,
    profile,
    partnerVisibility: ctx.partnerVisibility,
  });

  return { system, ctx, provider };
}

/* ------------------------------------------------------------------ */
/* OpenAI 兼容调用（不引 AI SDK，便于替换与排查）                        */
/* ------------------------------------------------------------------ */

/** 构造 OpenAI function calling 的工具声明（zod → JSON Schema） */
export function buildToolPayload() {
  return ALL_TOOLS.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: zodToJsonSchema(tool.schema),
    },
  }));
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * OpenAI 兼容的多模态内容分片。
 * 纯文本消息仍可直接用字符串 content（省 token，兼容不支持多模态的端点）。
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatOutboundMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[];
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface ChatResult {
  content: string;
  toolCalls: ChatToolCall[];
}

/**
 * 调用 OpenAI 兼容的 /chat/completions。
 * 支持 DeepSeek / 通义 / 智谱 / Moonshot / Ollama / 自建端点（规格 §8.6）。
 */
export async function callChatModel(
  config: AiProviderConfig,
  messages: ChatOutboundMessage[],
): Promise<ChatResult> {
  const body: Record<string, unknown> = {
    model: config.model,
    temperature: config.temperature,
    messages,
    tools: buildToolPayload(),
    tool_choice: 'auto',
  };
  if (config.maxTokens > 0) body.max_tokens = config.maxTokens;

  const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`模型调用失败（${response.status}）：${text.slice(0, 200)}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
      };
    }>;
  };

  const message = json.choices?.[0]?.message;
  return {
    content: message?.content ?? '',
    toolCalls:
      message?.tool_calls?.map((call) => ({
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })) ?? [],
  };
}

/* ------------------------------------------------------------------ */
/* 流式调用（真·逐 token，规格 §8.4「流式」）                            */
/* ------------------------------------------------------------------ */

export type ChatStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_calls'; calls: ChatToolCall[] }
  | { type: 'done'; finishReason: string | null };

/**
 * 流式调用 OpenAI 兼容端点。
 *
 * 协议要点：
 *  - `stream: true` 后上游返回 `text/event-stream`，每行形如 `data: {...}`，末尾是 `data: [DONE]`
 *  - 正文增量在 `choices[0].delta.content`
 *  - 工具调用是**分片**下发的：`delta.tool_calls[i]` 上只带 `index` 与部分字段，
 *    需要按 index 累积 name/arguments，最后一个分片才拿到完整参数
 *
 * 兜底：有些自建端点声明支持 stream 却返回普通 JSON，这里检测到非 SSE 会退化为一次吐完。
 */
export async function* streamChatModel(
  config: AiProviderConfig,
  messages: ChatOutboundMessage[],
): AsyncGenerator<ChatStreamEvent> {
  const body: Record<string, unknown> = {
    model: config.model,
    temperature: config.temperature,
    messages,
    tools: buildToolPayload(),
    tool_choice: 'auto',
    stream: true,
  };
  if (config.maxTokens > 0) body.max_tokens = config.maxTokens;

  const response = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`模型调用失败（${response.status}）：${text.slice(0, 200)}`);
  }

  const contentType = response.headers.get('content-type') ?? '';

  // ---- 退化路径：上游没真的流式，就一次解析完 ----
  if (!contentType.includes('text/event-stream') || !response.body) {
    const json = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
        finish_reason?: string;
      }>;
    };
    const choice = json.choices?.[0];
    if (choice?.message?.content) yield { type: 'text', delta: choice.message.content };
    if (choice?.message?.tool_calls?.length) {
      yield {
        type: 'tool_calls',
        calls: choice.message.tool_calls.map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
      };
    }
    yield { type: 'done', finishReason: choice?.finish_reason ?? null };
    return;
  }

  // ---- 正常流式 ----
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  /** index → 正在累积的工具调用 */
  const partialCalls = new Map<number, { id: string; name: string; arguments: string }>();
  let finishReason: string | null = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE 以换行分隔；保留最后一段不完整的行
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;

      const payload = line.slice(5).trim();
      if (payload === '[DONE]') continue;

      let chunk: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
      };
      try {
        chunk = JSON.parse(payload);
      } catch {
        continue; // 忽略心跳/注释行
      }

      const choice = chunk.choices?.[0];
      if (!choice) continue;

      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta;
      if (!delta) continue;

      if (delta.content) yield { type: 'text', delta: delta.content };

      for (const call of delta.tool_calls ?? []) {
        const current = partialCalls.get(call.index) ?? { id: '', name: '', arguments: '' };
        if (call.id) current.id = call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        partialCalls.set(call.index, current);
      }
    }
  }

  if (partialCalls.size > 0) {
    yield {
      type: 'tool_calls',
      calls: [...partialCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([index, call]) => ({
          // 少数端点不给 id，这里补一个稳定的合成 id（tool 结果要用它回填）
          id: call.id || `call_${index}`,
          name: call.name,
          arguments: call.arguments || '{}',
        })),
    };
  }

  yield { type: 'done', finishReason };
}

/** 规格 §F5 的默认可见性：伴侣的运动 / 身体 / 经期为私有 → AI 同样读不到 */
const DEFAULT_PARTNER_VISIBILITY: Record<string, string> = {
  workout: 'private',
  body: 'private',
  nutrition: 'partner',
  cycle: 'private',
  dishRequest: 'shared',
};

interface ResolvedIdentity {
  userId: number;
  userHouseholdId: number | null;
  partnerId: number | null;
  partnerName: string | null;
  partnerVisibility: Record<string, string>;
}

/**
 * 解析"我是谁 / 对方是谁 / 对方开放了什么"。
 *
 * 演示模式或读不到会话时：userId 回退到 1、partnerId 回退到 2（保持旧行为不崩）。
 */
async function resolveIdentity(): Promise<ResolvedIdentity> {
  const { getCurrentUser, resolveUserId } = await import('@/lib/auth/session');
  const current = await getCurrentUser();

  // 演示模式：没有真实数据库可查
  if (currentDataSource() === 'demo') {
    return {
      userId: current?.id ?? 1,
      userHouseholdId: 1,
      partnerId: current ? 2 : null,
      partnerName: '她',
      partnerVisibility: { ...DEFAULT_PARTNER_VISIBILITY },
    };
  }

  // 没会话时走 resolveUserId：免登录模式下它会回退到本地默认账号（必要时自动建号），
  // 绝不会退化成写死的 id=1 —— 那会让 AI 的写操作落到别的账号上。
  const { prisma } = await import('@ash/db');
  const userId = current?.id ?? (await resolveUserId());

  if (!userId) {
    // 强制登录且未登录：AI 侧不应有身份，调用方会返回 401
    return {
      userId: 0,
      userHouseholdId: null,
      partnerId: null,
      partnerName: null,
      partnerVisibility: { ...DEFAULT_PARTNER_VISIBILITY },
    };
  }

  const me = await prisma.user.findUnique({
    where: { id: BigInt(userId) },
    select: { id: true, name: true, householdId: true },
  });

  const partner = me?.householdId
    ? await prisma.user.findFirst({
        where: { householdId: me.householdId, id: { not: me.id }, deletedAt: null },
        select: { id: true, name: true, profile: { select: { visibility: true } } },
        orderBy: { id: 'asc' },
      })
    : null;

  return {
    userId,
    userHouseholdId: me?.householdId ? Number(me.householdId) : null,
    partnerId: partner ? Number(partner.id) : null,
    partnerName: partner?.name ?? null,
    // 对方的可见性以**对方自己的设置**为准；没设置就用保守默认值
    partnerVisibility: {
      ...DEFAULT_PARTNER_VISIBILITY,
      ...((partner?.profile?.visibility as Record<string, string> | null) ?? {}),
    },
  };
}
