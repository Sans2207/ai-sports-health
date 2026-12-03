/**
 * POST /api/ai/chat —— AI 对话（规格 §8.7、§8.2）
 *
 * 流程（与护栏对齐）：
 *   1. 无可用模型配置 → 直接返回 provider_not_configured（前端显示「点此前往设置」）
 *   2. 调模型（OpenAI 兼容）→ 模型可能请求调用工具
 *   3. 读/生成工具：立即执行，把结果回灌给模型
 *      写工具：**只产出预览卡片**，绝不落库（护栏①）
 *   4. 把最终文本 + 预览卡片用 SSE 推给前端
 *
 * 传输：`text/event-stream`
 *   event: meta    → { today, provider }
 *   event: tool    → { name, ok, message }     （工具执行轨迹，可折叠展示）
 *   event: preview → ToolPreview               （确认卡片）
 *   event: text    → { delta }                 （正文分片）
 *   event: error   → { code, message }
 *   event: done    → { }
 *
 * 正文走**真·流式**：上游 `stream: true`，逐 token 增量直接转发给前端；
 * 上游若声明支持却返回普通 JSON，`streamChatModel` 会自动退化为一次吐完。
 */

import { executeTool, getTool, isWriteTool, previewWrite, type ToolContext } from '@ash/ai';
import { guarded } from '@/lib/api';
import { RATE_LIMITS, guardRequest } from '@/lib/security/guards';
import {
  buildPrompt,
  streamChatModel,
  NO_PROVIDER_MESSAGE,
  type ChatContentPart,
  type ChatOutboundMessage,
} from '@/lib/ai/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface IncomingMessage {
  role: 'user' | 'assistant';
  content: string;
  /** 图片附件（data URL）。客户端已压缩到 ≤500KB/张（规格 §11.12①） */
  images?: string[];
}

/** 单张 data URL 的字符上限（≈1.1MB 二进制），比客户端 500KB 留出余量 */
const MAX_IMAGE_CHARS = 1_500_000;
/** 单条消息最多几张图 */
const MAX_IMAGES = 3;
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i;

/** 一轮对话里最多让模型连续调几轮工具 */
const MAX_TOOL_ROUNDS = 4;

/** 只放行合法图片 data URL，其余一律丢掉（不信任前端） */
function sanitizeImages(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item): item is string => typeof item === 'string')
    .filter((item) => item.length <= MAX_IMAGE_CHARS && IMAGE_DATA_URL.test(item))
    .slice(0, MAX_IMAGES);
}

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    // ── 安全：本接口会打**付费 LLM**，是全站最贵的调用，必须最严的守卫 ──
    // 改之前：无鉴权、无限流 —— 任何人写个 for 循环就能把 API 额度烧光。
    // 改之后：① 同源校验挡跨站；② 必须先登录；③ 每用户 20 次/分钟。
    const guard = await guardRequest(request, {
      route: 'POST /api/ai/chat',
      rateLimit: RATE_LIMITS.aiChat,
    });
    if (!guard.ok) return guard.response;

    let payload: { messages?: IncomingMessage[] };
    try {
      payload = (await request.json()) as { messages?: IncomingMessage[] };
    } catch {
      return json({ error: { code: 'invalid_json', message: '请求体不是合法 JSON' } }, 400);
    }

    // 只有图片、没有文字的「纯图片消息」也要放行
    const history = (payload.messages ?? [])
      .map((m) => ({ ...m, images: sanitizeImages(m.images) }))
      .filter((m) => m.content?.trim() || m.images.length > 0);
    if (history.length === 0) {
      return json({ error: { code: 'empty_message', message: '请输入内容' } }, 400);
    }

    const { system, ctx, provider } = await buildPrompt();

    if (!provider) {
      // 规格 §8.6：未配置时明确引导，且不影响其它功能使用
      return json({ error: { code: 'provider_not_configured', message: NO_PROVIDER_MESSAGE } }, 400);
    }

    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      try {
        send('meta', { today: ctx.today, provider: provider.provider, model: provider.model });

        const messages: ChatOutboundMessage[] = [
          { role: 'system', content: system },
          ...history.map((m): ChatOutboundMessage => {
            // 无图 = 纯字符串 content（省 token，也兼容不支持多模态的端点）
            if (m.images.length === 0) return { role: m.role, content: m.content };

            const parts: ChatContentPart[] = [];
            if (m.content.trim()) parts.push({ type: 'text', text: m.content });
            for (const url of m.images) parts.push({ type: 'image_url', image_url: { url } });
            return { role: m.role, content: parts };
          }),
        ];

        let finalText = '';
        /** 本轮对话生成的确认卡片数量（用于收尾时给用户一句引导） */
        let pendingPreviewCount = 0;

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          // 真·流式：正文增量一边收一边下发（首字延迟 = 上游首个 token 的时间）
          let roundText = '';
          let pendingCalls: Array<{ id: string; name: string; arguments: string }> = [];

          for await (const event of streamChatModel(provider, messages)) {
            if (event.type === 'text') {
              roundText += event.delta;
              send('text', { delta: event.delta });
            } else if (event.type === 'tool_calls') {
              pendingCalls = event.calls;
            }
          }

          if (pendingCalls.length === 0) {
            finalText = roundText;
            break;
          }

          // 工具轮：本轮可能已经吐了一些前置说明文字，也要记进对话历史
          messages.push({
            role: 'assistant',
            content: roundText,
            tool_calls: pendingCalls.map((call) => ({
              id: call.id,
              type: 'function' as const,
              function: { name: call.name, arguments: call.arguments },
            })),
          });

          for (const call of pendingCalls) {
            const toolResult = await runTool(call.name, call.arguments, ctx, send);
            if ((toolResult as { awaitingConfirmation?: boolean }).awaitingConfirmation) {
              pendingPreviewCount += 1;
            }
            messages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(toolResult).slice(0, 8000),
            });
          }

          // 最后一轮如果模型还在调工具，就用已有内容收尾，避免无限循环
          if (round === MAX_TOOL_ROUNDS - 1) {
            finalText = roundText || '这轮工具调用有点多，我先停下来，你可以补充一下具体想做什么。';
          }
        }

        // 工具轮结束后模型通常不再输出文字，兜底给一句引导（前端已有卡片可点确认）
        if (!finalText && pendingPreviewCount > 0) {
          finalText = '上面是要写入的内容，确认无误就点「确认写入」；写错了可以用「撤销上一步」回滚。';
          send('text', { delta: finalText });
        }

        send('done', {});
      } catch (error) {
        send('error', {
          code: 'upstream_failed',
          message: error instanceof Error ? error.message : '模型调用失败',
        });
      } finally {
        controller.close();
      }
    },
  });

    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
        // 让客户端能看到自己还剩多少额度（不影响安全，纯可观测性）
        ...(guard.rate
          ? {
              'x-ratelimit-limit': String(guard.rate.limit),
              'x-ratelimit-remaining': String(guard.rate.remaining),
            }
          : {}),
      },
    });
  });
}

/** 执行一次工具调用：写工具走预览，其余立即执行 */
async function runTool(
  name: string,
  rawArguments: string,
  ctx: ToolContext,
  send: (event: string, data: unknown) => void,
): Promise<unknown> {
  const tool = getTool(name);
  if (!tool) {
    send('tool', { name, ok: false, message: '未注册的工具' });
    return { ok: false, message: `未注册的工具：${name}` };
  }

  let args: unknown;
  try {
    args = rawArguments ? JSON.parse(rawArguments) : {};
  } catch {
    send('tool', { name, ok: false, message: '参数不是合法 JSON' });
    return { ok: false, message: '工具参数解析失败' };
  }

  if (isWriteTool(name)) {
    // 护栏①：写工具只出预览卡片
    const preview = await previewWrite(name, args, ctx);
    if (preview.ok) {
      send('tool', { name, ok: true, message: '已生成确认卡片' });
      send('preview', preview.data);
      return {
        ok: true,
        awaitingConfirmation: true,
        message: '已生成预览卡片，等待用户点击确认后才写入数据库',
        preview: preview.data,
      };
    }
    send('tool', { name, ok: false, message: preview.error.message });
    return { ok: false, message: preview.error.message, details: preview.error.details };
  }

  const result = await executeTool(name, args, ctx);
  if (result.ok) {
    send('tool', { name, ok: true, message: '已执行' });
    return result.data;
  }
  send('tool', { name, ok: false, message: result.error.message });
  return { ok: false, message: result.error.message };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
