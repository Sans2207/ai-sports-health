/**
 * `/api/mobile/me` —— 本地 App「我的」页要的那几项。
 *
 * ## 为什么不能复用现成接口
 *
 * 产品页用 `getDashboardData()` 一次拿到 `profile`（含昵称、目标体重、目标类型）
 * 与 `weightSeries`（体重序列，用来画「起点 → 现在 / 目标」的进度条）。
 *
 * 现有 `/api/profile` 只给档案本身、**不给序列**；`/api/body/measurements` 给序列
 * 但不给昵称/目标类型。两个都拉再在客户端拼，等于把 `getDashboardData()` 的
 * 组装逻辑抄一遍 —— 那就是第二份口径。所以这里直接调同一个函数。
 *
 * `aiConfigured` 同理：判断"配没配大模型"要看解密后的配置状态（服务端才知道）。
 */

import { getDashboardData } from '@/lib/data';
import { loadProviderConfig } from '@/lib/ai/runtime';
import { guarded, ok } from '@/lib/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const { profile, weightSeries } = await getDashboardData();

    /* 只透出页面要用的字段：昵称、体重目标、序列的两端值 */
    const provider = await loadProviderConfig('chat').catch(() => null);

    return ok({
      name: profile.name ?? null,
      goalType: profile.goalType,
      weightKg: profile.weightKg ?? null,
      targetWeightKg: profile.targetWeightKg ?? null,
      /** 序列只给首尾 —— 页面只用它算进度，传全量没有意义 */
      startWeightKg: weightSeries[0]?.value ?? null,
      latestWeightKg: weightSeries.at(-1)?.value ?? null,
      aiConfigured: provider != null,
    });
  });
}