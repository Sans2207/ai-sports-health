'use client';

/**
 * AI 对话面板（规格 §8、§11.9 `/ai`、§11.3 法则 #14 底部弹层）
 *
 * 关键行为：
 *  - 消费 /api/ai/chat 的 SSE：meta / tool / preview / text / error / done
 *  - 写操作不会立刻落库，而是渲染**确认卡片**，点「确认」才调 /api/ai/confirm
 *  - 顶部提供「撤销上一步」（护栏②）
 *  - 未配置大模型时显示引导（规格 §8.6）
 */

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronDown,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { PreviewField, ToolPreview } from '@ash/ai';
import { Badge, Button, Card, InlineNote, cn } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { useAnim } from '@/lib/motion/use-anim';
import { useSpeechRecognition, useSpeechSynthesis } from '@/lib/ai/use-speech';
import { compressImage } from '@/lib/image/compress';
import { AiCoreCard } from '@/features/ai/ai-core-card';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** 用户消息附带的图片（data URL，客户端已压缩） */
  images?: string[];
  previews?: ToolPreview[];
  toolTrace?: Array<{ name: string; ok: boolean; message: string }>;
  pending?: boolean;
  error?: string;
}

/** 一次最多带几张图（多模态请求越少越省 token，也避免超时） */
const MAX_IMAGES = 3;

export function AiChatPanel({ providerConfigured }: { providerConfigured: boolean }) {
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [configHint, setConfigHint] = React.useState(!providerConfigured);
  /** 待发送的图片（data URL，已压缩） */
  const [images, setImages] = React.useState<string[]>([]);
  const [attaching, setAttaching] = React.useState(false);
  const [attachError, setAttachError] = React.useState<string | null>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  // ---- 图片：客户端先压缩再转 data URL（3Mbps 带宽红线，规格 §11.12①）----
  const addFiles = React.useCallback(async (files: Array<File | Blob>) => {
    const picked = files.filter((file) => file.type.startsWith('image/')).slice(0, MAX_IMAGES);
    if (picked.length === 0) return;

    setAttaching(true);
    setAttachError(null);
    try {
      const encoded: string[] = [];
      for (const file of picked) {
        const { blob, mimeType } = await compressImage(file);
        encoded.push(await blobToDataUrl(blob, mimeType));
      }
      setImages((prev) => [...prev, ...encoded].slice(0, MAX_IMAGES));
    } catch {
      setAttachError('这张图读不出来，换一张试试');
    } finally {
      setAttaching(false);
    }
  }, []);

  // ---- 语音：说一句话就能记账（规格 §8.4，低摩擦入口）----
  const speech = useSpeechRecognition({
    // 中间结果实时填进输入框，用户能看到自己在说什么
    onInterim: (text) => setInput(text),
    onFinal: (text) => setInput(text),
  });
  const tts = useSpeechSynthesis();

  React.useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  async function send(text: string, attached: string[] = []) {
    const content = text.trim();
    if ((!content && attached.length === 0) || busy) return;

    const userMessage: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content,
      ...(attached.length > 0 ? { images: attached } : {}),
    };
    const assistantId = `a-${Date.now()}`;
    const history = [...messages, userMessage];

    setMessages([...history, { id: assistantId, role: 'assistant', content: '', pending: true }]);
    setInput('');
    setImages([]);
    setBusy(true);

    // 只把**最后一条**用户消息的图片带给模型：历史图片每轮重传会让请求体积与 token 暴涨
    const lastIndex = history.length - 1;

    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({
          messages: history.map((m, index) => ({
            role: m.role,
            content: m.content,
            ...(index === lastIndex && m.images?.length ? { images: m.images } : {}),
          })),
        }),
      });

      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => null);
        const message =
          payload && typeof payload === 'object' && 'error' in payload
            ? (payload as { error: { message: string } }).error.message
            : `请求失败（${response.status}）`;
        if (response.status === 400 && message.includes('尚未配置')) setConfigHint(true);
        updateAssistant(assistantId, { pending: false, error: message });
        return;
      }

      await consumeStream(response.body, (event, data) => {
        if (event === 'text') {
          const delta = (data as { delta: string }).delta;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta, pending: false } : m)),
          );
        } else if (event === 'preview') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, previews: [...(m.previews ?? []), data as ToolPreview], pending: false } : m,
            ),
          );
        } else if (event === 'tool') {
          const trace = data as { name: string; ok: boolean; message: string };
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, toolTrace: [...(m.toolTrace ?? []), trace] } : m)),
          );
        } else if (event === 'error') {
          updateAssistant(assistantId, { pending: false, error: (data as { message: string }).message });
        } else if (event === 'done') {
          setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, pending: false } : m)));
        }
      });
    } catch (error) {
      updateAssistant(assistantId, {
        pending: false,
        error: error instanceof Error ? error.message : '网络异常，请稍后重试',
      });
    } finally {
      setBusy(false);
    }
  }

  function updateAssistant(id: string, patch: Partial<ChatMessage>) {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  }

  async function confirmPreview(messageId: string, preview: ToolPreview) {
    const result = await fetchJson<{ data: { recordId: number; message: string } }>('/api/ai/confirm', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ tool: preview.tool, args: preview.args }),
    });

    if ('error' in result) {
      updateAssistant(messageId, { error: result.error.message });
      return;
    }

    // 已确认的卡片就地替换成"已写入"，避免重复点击
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? { ...m, previews: m.previews?.filter((p) => p !== preview) }
          : m,
      ),
    );
    setMessages((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}`,
        role: 'assistant',
        content: `✅ 已写入：${result.data.message}`,
      },
    ]);
  }

  async function undo() {
    const result = await fetchJson<{ data: { message: string } }>('/api/ai/undo', { method: 'POST' });
    setMessages((prev) => [
      ...prev,
      {
        id: `undo-${Date.now()}`,
        role: 'assistant',
        content: 'error' in result ? `撤销失败：${result.error.message}` : `↩️ ${result.data.message}`,
      },
    ]);
  }

  // ---- 消息入场（GSAP）：只给**新出现**的那条播，历史消息不重播 ----
  // 为什么需要单独记一份"已播过"的 id：`messages` 每次更新都会重渲染整个列表，
  // 如果无脑对 [data-chat-row] 全体做 from()，每发一条消息整个对话区都会集体
  // 抖一下 —— 这是聊天界面最常见的翻车方式。
  //
  // 身份用 DOM 上的 `data-chat-id`（可靠），而不是数组下标（列表会增长，下标会漂）。
  const animatedIdsRef = React.useRef<Set<string>>(new Set());
  const chatScopeRef = React.useRef<HTMLDivElement>(null);

  useAnim(
    (gsap) => {
      const rows = chatScopeRef.current?.querySelectorAll<HTMLElement>('[data-chat-row]');
      if (!rows) return;

      const fresh: HTMLElement[] = [];
      rows.forEach((row) => {
        const id = row.dataset.chatId;
        if (!id || animatedIdsRef.current.has(id)) return;
        animatedIdsRef.current.add(id);
        fresh.push(row);
      });

      // 首屏若一次进来一批（例如路由回退恢复的会话），不逐条播 —— 那是"页面在抽搐"。
      // 只给最新 1 条播，其余静默落位。
      const targets = fresh.length > 2 ? fresh.slice(-1) : fresh;
      if (targets.length === 0) return;

      gsap.from(targets, {
        y: 10,
        autoAlpha: 0,
        duration: 0.34,
        ease: 'power2.out',
        stagger: 0.04,
        // 动画结束后清掉内联样式，避免和 hover / 选中态的 transform 打架
        clearProps: 'transform,opacity,visibility',
      });
    },
    { scope: chatScopeRef, deps: [messages.length] },
  );

  // 状态徽标文案：空闲态返回空（不占位），只有"确实在做事"或"需要用户处理"才显示。
  // 这样同一块区域不会同时说「待机中」和「就绪」两遍。
  const statusChip = configHint ? '未配置模型' : busy ? '思考中' : tts.speaking ? '朗读中' : '';

  return (
    <div ref={chatScopeRef} className="flex h-[calc(100dvh-13rem)] flex-col gap-3">
      {/* ---------- 顶部：光核 + 状态 + 撤销 / 设置 ----------
          2026-10-31 文案审查：
            改前这张卡上同时有「AI 助手」(页面标题) + 「AI 助手待机中」(光核可见文字)
            + 「就绪」(Badge) —— 三份同义信息说同一件事（当前空闲）。
            现在：光核只留图（showLabel={false}，aria-label 仍保留给读屏），
            状态**只由下面这个 Badge 表达**；且**空闲态不出 Badge** ——
            "没在做事"是默认态，不需要被宣告，只有思考 / 朗读 / 未配置才占位。
        ---------- */}
      <Card className="flex items-center justify-between gap-3 py-3">
        {/*
          2026-11-02 修复（手机 360px 下文字压在光球上）：
            这一行原本是 `flex min-w-0 items-center gap-3`，而卡片宽度扣掉内边距只有 ~328px，
            里面要放 光核(72) + 状态徽标(85) + 撤销/设置两个按钮(168) 再加大间隙 —— 共 ~349px，
            物理上排不下一行。`min-w-0` 允许左组被压到 116px，于是徽标溢出左组、
            直接叠在「撤销」按钮和光球上（不是"稍微挤"，是**文字互相压住**）。
            加 `flex-wrap` 让徽标在放不下时换到第二行：一行时观感不变，窄屏时自动变成两行。
        */}
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {/* S12 光核陪伴体：待机呼吸 / 思考加速变色 / 语音随音量起伏 */}
          <AiCoreCard
            state={busy ? 'thinking' : tts.speaking ? 'speaking' : 'idle'}
            speaking={tts.speaking}
            showLabel={false}
          />
          {statusChip ? (
            <Badge tone={configHint ? 'kcal' : busy ? 'burn' : 'intake'} className="min-w-0">
              {statusChip}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="sm" onClick={undo} title="撤销上一步写入">
            <RotateCcw className="h-4 w-4" aria-hidden />
            撤销
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link href="/settings/ai">
              <Settings2 className="h-4 w-4" aria-hidden />
              设置
            </Link>
          </Button>
        </div>
      </Card>

      {/* ---------- 未配置引导（规格 §8.6） ---------- */}
      {configHint ? (
        <InlineNote tone="warning">
          AI 入口需要先填写大模型 Key 才能使用；其余功能不受影响。
          <Link href="/settings/ai" className="ml-1 font-medium text-accent underline">
            去设置
          </Link>
        </InlineNote>
      ) : null}

      {/* ---------- 消息区 ---------- */}
      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 ? (
          /**
           * 空状态（2026-10-31 信息密度审查）
           *
           * 改前只有一句「想记什么，直接说」：整页可见文字 = 标题 + 状态 + 撤销 + 设置
           * + 这一句，信息密度过低，用户不知道这个框**能记什么**、**记了会怎样**。
           *
           * 现在补两行**有实际信息**的内容（不是营销体）：
           *   · 一行说清能记哪几类（对应该页真实支持的写操作）
           *   · 一行说清写操作的**安全语义**（先出确认卡片再落库、可撤销）——
           *     这是本产品区别于"随便写库"的地方，也是用户最该知道的
           * 仍然只保留一句主问话，不堆功能卡片（遵守该页"不放功能说明"的既有决定）。
           */
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="text-300 font-semibold tracking-title text-ink">想记什么，直接说</p>
            <p className="max-w-md text-200 text-ink-3">
              吃了什么、练了什么、体重变化、睡了几小时，说一句就能记。
            </p>
            <p className="max-w-md text-100 text-ink-4">
              写入前会先给你一张确认卡片，确认后才存进数据库；存错了可以点上方「撤销」。
            </p>
            <p className="max-w-md text-100 text-ink-4">
              打字、说一句、或者传一张照片都行（餐盘、体脂秤的读数都可以）—— 不用先自己算好再输进来。
            </p>
          </div>
        ) : null}

        {messages.map((message) => (
          <div
            key={message.id}
            // 新消息入场：用 data 属性标记，由 GSAP 统一接管（见上方 useAnim）。
            // 不加 className 上的初始 opacity —— 那样在降级/JS 未跑时内容会永久不可见。
            data-chat-row
            data-chat-id={message.id}
            className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
          >
            <div className={cn('max-w-[92%] space-y-2', message.role === 'user' && 'items-end')}>
              {message.images?.length ? (
                <div className={cn('flex flex-wrap gap-2', message.role === 'user' ? 'justify-end' : 'justify-start')}>
                  {message.images.map((src, index) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={index}
                      src={src}
                      alt={`附件 ${index + 1}`}
                      className="max-h-44 max-w-full rounded-lg object-cover shadow-1"
                    />
                  ))}
                </div>
              ) : null}

              {message.content ? (
                <div
                  className={cn(
                    'whitespace-pre-wrap rounded-lg px-4 py-3 text-200',
                    message.role === 'user' ? 'bg-ink text-white' : 'bg-card text-ink shadow-1',
                  )}
                >
                  {message.content}
                </div>
              ) : null}

              {message.pending ? (
                <div className="rounded-lg bg-card px-4 py-3 text-100 text-ink-3 shadow-1">正在思考…</div>
              ) : null}

              {message.error ? (
                <InlineNote tone="danger" className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  {message.error}
                </InlineNote>
              ) : null}

              {message.toolTrace?.length ? <ToolTrace trace={message.toolTrace} /> : null}

              {message.previews?.map((preview, index) => (
                <ToolPreviewCard
                  key={`${preview.tool}-${index}`}
                  preview={preview}
                  onConfirm={() => confirmPreview(message.id, preview)}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* ---------- 输入区（底部弹层规范：大输入区 + 贴键盘） ---------- */}
      <div className="space-y-2">
        {/* 待发送图片预览（可逐张移除） */}
        {images.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {images.map((src, index) => (
              <span key={index} className="relative inline-flex">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt={`待发送图片 ${index + 1}`}
                  className="h-16 w-16 rounded-md object-cover shadow-1"
                />
                <button
                  type="button"
                  aria-label={`移除第 ${index + 1} 张图片`}
                  onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-pill bg-ink text-white"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <form
          className="flex items-end gap-1.5 rounded-lg bg-card p-2 shadow-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (speech.listening) speech.stop();
            void send(input, images);
          }}
        >
          {/* 图片：点按钮选文件，或在输入框里直接粘贴截图 */}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files?.length) void addFiles([...event.target.files]);
              event.target.value = '';
            }}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="上传图片"
            title={images.length >= MAX_IMAGES ? `最多 ${MAX_IMAGES} 张` : '上传图片'}
            disabled={attaching || images.length >= MAX_IMAGES}
            onClick={() => fileRef.current?.click()}
          >
            {attaching ? (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            ) : (
              <ImagePlus className="h-5 w-5" aria-hidden />
            )}
          </Button>

          {/* 语音输入：浏览器不支持时按钮 disabled 并给出 title 说明，不做假按钮 */}
          <Button
            type="button"
            variant={speech.listening ? 'primary' : 'ghost'}
            size="icon"
            aria-label={speech.listening ? '停止语音输入' : '语音输入'}
            title={
              speech.supported
                ? speech.listening
                  ? '正在听'
                  : '语音输入'
                : '不支持语音输入'
            }
            disabled={!speech.supported}
            onClick={speech.toggle}
          >
            {speech.supported ? <Mic className="h-5 w-5" aria-hidden /> : <MicOff className="h-5 w-5" aria-hidden />}
          </Button>

          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(input, images);
              }
            }}
            onPaste={(event) => {
              // 截图直接粘贴：Ctrl/⌘+V 之后立刻出现在待发送区
              const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
                file.type.startsWith('image/'),
              );
              if (files.length > 0) {
                event.preventDefault();
                void addFiles(files);
              }
            }}
            rows={1}
            placeholder={speech.listening ? '正在听…' : '说点什么…'}
            aria-label="输入消息"
            className="max-h-32 min-h-11 flex-1 resize-none bg-transparent px-2 py-2.5 text-200 text-ink outline-none placeholder:text-ink-3"
          />

          {tts.supported ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={tts.speaking ? '停止朗读' : '朗读最新回复'}
              title={tts.speaking ? '停止朗读' : '朗读最新回复'}
              onClick={() => {
                if (tts.speaking) {
                  tts.cancel();
                  return;
                }
                const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.content);
                if (last) tts.speak(last.content);
              }}
            >
              {tts.speaking ? <VolumeX className="h-5 w-5" aria-hidden /> : <Volume2 className="h-5 w-5" aria-hidden />}
            </Button>
          ) : null}

          <Button
            type="submit"
            size="icon"
            disabled={busy || (!input.trim() && images.length === 0)}
            aria-label="发送"
          >
            <ArrowUp className="h-5 w-5" aria-hidden />
          </Button>
        </form>

        {/* 语音识别 / 图片的提示单独占一行，不打断输入 */}
        {speech.error ? <InlineNote tone="warning">{speech.error}</InlineNote> : null}
        {attachError ? <InlineNote tone="warning">{attachError}</InlineNote> : null}
      </div>
    </div>
  );
}

/** Blob → data URL（多模态请求用；客户端已压缩，不会超限） */
function blobToDataUrl(blob: Blob, mimeType: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('图片读取失败'));
    reader.readAsDataURL(new Blob([blob], { type: mimeType }));
  });
}

/* ------------------------------------------------------------------ */
/* 预览确认卡片（规格 §8.2 护栏①的界面呈现）                             */
/* ------------------------------------------------------------------ */

function ToolPreviewCard({ preview, onConfirm }: { preview: ToolPreview; onConfirm: () => void }) {
  const [expanded, setExpanded] = React.useState(true);

  return (
    <div className="rounded-lg bg-card p-4 shadow-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-100 font-semibold text-ink-2">待确认 · {preview.title}</p>
          <p className="mt-0.5 truncate text-300 font-semibold text-ink">{preview.summary}</p>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-label={expanded ? '收起明细' : '展开明细'}
          className="mt-1 shrink-0 text-ink-3"
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', !expanded && '-rotate-90')} aria-hidden />
        </button>
      </div>

      {expanded ? (
        <dl className="mt-3 space-y-1.5">
          {preview.fields.map((field, index) => (
            <PreviewFieldRow key={`${field.label}-${index}`} field={field} />
          ))}
        </dl>
      ) : null}

      {preview.warnings.length > 0 ? (
        <div className="mt-3 space-y-1">
          {preview.warnings.map((warning) => (
            <InlineNote key={warning} tone="warning">
              {warning}
            </InlineNote>
          ))}
        </div>
      ) : null}

      <div className="mt-4 flex gap-2">
        <Button size="md" className="flex-1" onClick={onConfirm}>
          <Check className="h-4 w-4" aria-hidden />
          确认写入
        </Button>
      </div>
    </div>
  );
}

function PreviewFieldRow({ field }: { field: PreviewField }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="flex items-center gap-1.5 text-100 text-ink-3">
        {field.label}
        {field.estimated ? <Badge tone="kcal">AI 估算</Badge> : null}
        {field.needsAttention ? <Badge tone="danger">待补录</Badge> : null}
      </dt>
      <dd className={cn('tnum text-200 text-right', field.needsAttention ? 'text-danger' : 'text-ink')}>
        {field.value}
        {field.unit ? <span className="ml-0.5 text-100 text-ink-3">{field.unit}</span> : null}
      </dd>
    </div>
  );
}

function ToolTrace({ trace }: { trace: Array<{ name: string; ok: boolean; message: string }> }) {
  const [open, setOpen] = React.useState(false);

  return (
    <div className="rounded-md bg-canvas px-3 py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between text-100 text-ink-3"
      >
        <span>调用了 {trace.length} 个工具</span>
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', !open && '-rotate-90')} aria-hidden />
      </button>
      {open ? (
        <ul className="mt-1.5 space-y-1">
          {trace.map((item, index) => (
            <li key={index} className="flex items-center gap-2 text-100">
              <span className={cn('h-1.5 w-1.5 rounded-pill', item.ok ? 'bg-intake' : 'bg-danger')} aria-hidden />
              <code className="text-ink-2">{item.name}</code>
              <span className="text-ink-3">{item.message}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* SSE 消费                                                            */
/* ------------------------------------------------------------------ */

async function consumeStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: string, data: unknown) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE 以空行分隔事件块
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const eventLine = block.split('\n').find((line) => line.startsWith('event:'));
      const dataLine = block.split('\n').find((line) => line.startsWith('data:'));
      if (!eventLine || !dataLine) continue;

      const event = eventLine.slice(6).trim();
      const raw = dataLine.slice(5).trim();
      try {
        onEvent(event, JSON.parse(raw));
      } catch {
        onEvent(event, raw);
      }
    }
  }
}
