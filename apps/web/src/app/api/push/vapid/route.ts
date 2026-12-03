/**
 * GET /api/push/vapid —— 下发 Web Push 的 VAPID **公钥**（规格 §3.8 通知、§8.7）
 *
 * 安全：
 *  - 公钥本来就是给浏览器用的，可以公开下发；
 *  - **私钥（VAPID_PRIVATE_KEY）只在服务端使用，绝不经过这里、绝不下发前端**。
 *
 * 未配置时返回 configured=false，前端据此**优雅降级**并提示（不假装成功）。
 */

import { guarded, ok } from '@/lib/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null;
    const hasPrivateKey = Boolean(process.env.VAPID_PRIVATE_KEY?.trim());

    return ok({
      configured: Boolean(publicKey),
      publicKey,
      // 仅暴露布尔值：让前端能区分「完全没配」与「只配了一半」
      serverHasPrivateKey: hasPrivateKey,
      hint: publicKey
        ? undefined
        : '服务端未配置 NEXT_PUBLIC_VAPID_PUBLIC_KEY，推送不可用。生成命令：npx web-push generate-vapid-keys',
    });
  });
}
