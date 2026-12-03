/**
 * AI 助手（规格 §8、§11.9 路由表 `/ai`）
 *
 * 服务端先判定是否已配置大模型，再决定是否渲染可用对话；
 * 未配置时仍能进来（不白屏），只是给出引导（规格 §8.6）。
 *
 * 注意：这里**不放功能说明**（「它能做什么」那类卡片已按需求移除），
 * 面板本身自带必要的状态与引导。
 */

import { AiChatPanel } from '@/features/ai/ai-chat-panel';
import { loadProviderConfig } from '@/lib/ai/runtime';

export const dynamic = 'force-dynamic';

export default async function AiPage() {
  const provider = await loadProviderConfig('chat');

  return <AiChatPanel providerConfigured={provider != null} />;
}
