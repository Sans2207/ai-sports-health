/**
 * `(auth)` 分组的壳 —— 与产品 `apps/web/src/app/(auth)/layout.tsx` 逐行一致。
 *
 * 认证两页（`/login`、`/register`）**不属于 (app) 分组**：没有顶栏、没有底栏、
 * 没有二级导航，只有「全屏氛围背景 + 品牌字 + 居中一张 m2 卡」。
 * 所以 `App.tsx` 按路径选壳，这里就是那一层。
 *
 * 几个照抄时容易漏、但缺了就明显不对的点：
 *   · `<LoginBackdrop />` 是**固定定位的全屏背景层**，内容层必须 `relative`，
 *     否则会被背景盖住（产品布局注释里写了这个坑：与深色主题"黑屏"同源）；
 *   · 品牌字用 `text-white` 而不是 `text-ink`：背景两种情况都是深色，`ink` 读不清；
 *   · 卡片是 `<Card material="m2">`（内发光 + 边缘色散），且带 `blur-fade-in`
 *     入场 —— 这是"登录行的 BlurFade"那条规格；
 *   · `p-5` 覆盖 Card 默认的 `p-4`（`cn` 用 tailwind-merge，后者赢）。
 */

import Link from 'next/link';
import { Card } from '@ash/ui';
import { LoginBackdrop } from '@/components/login-backdrop';

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <LoginBackdrop />

      <div className="relative w-full max-w-sm">
        <div className="mb-6 text-center">
          <Link href="/" className="inline-block">
            <span className="text-500 font-semibold text-white">运动健康</span>
          </Link>
        </div>
        <Card material="m2" className="blur-fade-in p-5">
          {children}
        </Card>
      </div>
    </div>
  );
}