/**
 * `/api/mobile/me-tools` —— 本地 App「设置」页用的一点点服务端信息。
 *
 * ## 为什么需要它
 *
 * 设置页要显示两样客户端拿不到的东西：
 *   · 当前登录状态（`getCurrentUser()` 读的是会话 Cookie）；
 *   · 鉴权模式（`describeAuthMode()` 读的是服务端环境变量 `REQUIRE_LOGIN`）。
 * 这两个都是**服务端事实**，浏览器里没有任何途径读出来，所以只能开个口子。
 *
 * 返回形状刻意做得很小 —— 不把用户对象整个吐出去（邮箱、家庭组 id 之类
 * 对"显示一下当前是谁"没有用，属于不必要的暴露）。
 */

import { describeAuthMode } from '@/lib/auth/mode';
import { getCurrentUser } from '@/lib/auth/session';
import { guarded, ok } from '@/lib/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const authMode = describeAuthMode();
    const user = await getCurrentUser();

    return ok({
      authMode: {
        mode: authMode.mode,
        label: authMode.label,
        description: authMode.description,
      },
      /** 没登录就是 null；免登录模式下 App 仍能读数据（数据层会回退到默认账号） */
      user: user ? { name: user.name, email: user.email } : null,
    });
  });
}