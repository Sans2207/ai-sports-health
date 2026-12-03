/**
 * GET /api/mobile/ai-view —— 本地 App「AI 助手」页要的那**一个布尔值**
 *
 * ## 为什么需要它
 *
 * 产品 `app/(app)/ai/page.tsx` 是服务端组件，全部逻辑只有两行：
 *
 * ```ts
 * const provider = await loadProviderConfig('chat');
 * return <AiChatPanel providerConfigured={provider != null} />;
 * ```
 *
 * 本接口就是把这两行原样搬过来 —— **同一个函数、同一个判定**。
 *
 * ## 为什么不复用已有的 `GET /api/ai/config`
 *
 * 那两个接口看起来都回答"配没配模型"，但**用的是两套用户解析**，实测结果不同：
 *   · `GET /api/ai/config` → `requireUser()` 拿 `auth.userId`，查 `aiProviderConfig`
 *     有没有 `enabled` 的行 → 本机实测 `configured: false`；
 *   · 产品页的 `loadProviderConfig('chat')` → `currentUserId()`（带匿名兜底），
 *     再走 `pickProviderFor()` 挑出**当前用途**那份有效配置 → 本机实测 `非 null`。
 *
 * 直接用第 1 个会让 App 顶部卡多出「未配置模型」徽标 + 一条「请先填写大模型 Key」
 * 提示，整卡变高、下面内容整体下移 —— 实测 `/ai` 像素差 **8.60%**，几乎全来自这一处。
 *
 * 像素级复刻的判据是"和产品页同一口径"，所以这里必须调产品页**自己那个**函数，
 * 而不是另找一个语义相近的接口。
 *
 * ## 安全
 *
 * 只回一个布尔值，不下发 baseUrl / 模型名 / Key 掩码，比 `/api/ai/config` 更保守；
 * 与产品页一致地**不加 `requireUser()`**：`loadProviderConfig` 内部自带用户解析
 * （免登录模式下走匿名兜底用户），加了反而会让免登录的手机端整页 401。
 */

import { loadProviderConfig } from '@/lib/ai/runtime';
import { guarded, ok } from '@/lib/api';

export const runtime = 'nodejs';
/* 每次按当前用户现查库：不允许缓存或构建期预渲染 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const provider = await loadProviderConfig('chat');
    return ok({ providerConfigured: provider != null });
  });
}