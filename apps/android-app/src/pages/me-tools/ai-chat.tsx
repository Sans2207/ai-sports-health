/**
 * AI 助手（`/ai`）—— **产品 `app/(app)/ai/page.tsx` 的逐行照抄版**
 *
 * ## 产品页一共两行逻辑，这里也只做两件事
 *
 * ```tsx
 * const provider = await loadProviderConfig('chat');
 * return <AiChatPanel providerConfigured={provider != null} />;
 * ```
 *
 * 本地：`providerConfigured` 改由 `GET /api/mobile/ai-view` 提供
 * （那个路由调的就是产品页同一个 `loadProviderConfig('chat')`），
 * 面板本身**原样渲染产品那一个组件** —— 输入框、语音按钮、拍照按钮、
 * 撤销 / 设置、光核、空态文案全部来自 `@/features/ai/ai-chat-panel`，本页不写业务。
 *
 * ## 为什么不能用 `/api/ai/config`（踩过，8.60% 全来自这里）
 *
 * 之前这里读 `/api/ai/config` 的 `configured`，本机实测回 `false`；而产品页判的是
 * `loadProviderConfig('chat') != null` = `true` —— 两套用户解析
 * （`requireUser()` 的 `auth.userId` vs `currentUserId()` 的匿名兜底）看的是不同的行。
 * 结果 App 顶部卡多出「未配置模型」徽标 + 一条告警提示，整卡变高、下面内容整体下移。
 * 现在改调产品页同一个函数，差异归零。
 *
 * ## 3D 光核
 *
 * `AiCoreCard` 在 `@ash/three` 的门控下工作：构建期 `NEXT_PUBLIC_ENABLE_3D='1'`
 * （见 `apps/android-app/vite.config.ts` 的 `define`）+ 设备能力探测通过 +
 * 用户没开「减少动效」时，才挂 `<canvas>` 跑 three.js；否则显示同构图同配色的
 * `AiCoreStill` SVG —— 那是**产品自己的降级路径**，不是我们退化成 2D 静态球。
 * 也就是说这一页不需要为 3D 做任何事，照抄产品组件即可，门控全在包里。
 *
 * 顶部状态卡在 360px 下要放「光核 72 + 徽标 + 撤销/设置 168」，物理上排不下一行，
 * 产品已用 `flex-wrap` 让徽标换行（见 `features/ai/ai-chat-panel.tsx` 里那段注释）。
 * 我们渲染的是同一个组件，所以既不会压字、也不会把这个修复回退掉。
 */

import { AiChatPanel } from '@/features/ai/ai-chat-panel';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';

/* ------------------------------------------------------------------ */
/* 接口契约（与 apps/web/src/app/api/mobile/ai-view/route.ts 一一对应）  */
/* ------------------------------------------------------------------ */

interface AiViewPayload {
  providerConfigured: boolean;
}

const ENDPOINT = '/api/mobile/ai-view';

async function loadAiView(): Promise<AiViewPayload> {
  const payload = await apiGet<AiViewPayload>(ENDPOINT);
  /* 形状不对就当失败：宁可给"重试"，也不要因为一个 undefined 把面板误判成"未配置" */
  if (!payload || typeof payload.providerConfigured !== 'boolean') {
    throw new Error('服务端返回的数据不完整（缺 providerConfigured）');
  }
  return payload;
}

/* ------------------------------------------------------------------ */
/* 页面                                                                */
/* ------------------------------------------------------------------ */

export function AiChatPage() {
  const { data, loading, error, reload } = useApi<AiViewPayload>(loadAiView, []);

  /*
   * 产品是服务端组件，providerConfigured 在输出 HTML 前就算好了，所以它没有加载态。
   * 本地必须给一个：面板要先知道这个布尔值才决定"可对话 / 未配置引导"，
   * 先渲染错的那一种会在屏幕上闪一下。骨架按面板实际三段高度给。
   */
  if (loading && !data) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="正在读取 AI 配置">
        <div className="h-[104px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[240px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[56px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }

  /* 配置读不到：不假装"未配置"（那会骗用户去改一个其实没坏的设置），给重试 */
  if (!data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">AI 配置没取到</p>
        <p className="mt-1 app-break text-75 text-ink-3">{error}</p>
        <button
          type="button"
          onClick={reload}
          className="mt-4 min-h-11 rounded-pill bg-ink px-4 text-100 font-medium text-canvas"
        >
          重试
        </button>
      </div>
    );
  }

  /* 产品页最后一行原样：不加任何包裹元素，面板自己就是整页的根 */
  return <AiChatPanel providerConfigured={data.providerConfigured} />;
}