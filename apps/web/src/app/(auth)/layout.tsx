import Link from 'next/link';
import { Card } from '@ash/ui';
import { LoginBackdrop } from '@/components/login-backdrop';

/**
 * 认证分组布局（规格 §11.9 路由表 `(auth)/`）
 *
 * 不套 (app) 外壳（没有底部 Tab、没有应用 Header），
 * 用一块居中的卡片承载表单。
 *
 * 第 19 章追加：全屏氛围背景（`LoginBackdrop`）。因此：
 *  - 品牌行改用白色系（背景在两种主题下都是深色，`text-ink` 会读不清）
 *  - 内容层 `relative`：背景是 `fixed` 层，不给内容层建层叠上下文会被它盖住
 *    （与深色主题首页"黑屏"同源的坑，见 DEVIATIONS / 历史修复记录）
 *  - 表单卡 `blur-fade-in`（规格 §19.2 登录行的 BlurFade）
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center bg-canvas px-4 py-10">
      <LoginBackdrop />

      <div className="relative w-full max-w-sm">
        <div className="mb-6 text-center">
          <Link href="/" className="inline-block">
            <span className="text-500 font-semibold text-white">运动健康</span>
          </Link>
        </div>
        {/*
          用 <Card material="m2">：登录卡是"一屏只有一个的表面"，正对方案 §2.2 的 M2。
          m2 = 内发光 + 边缘色散 + --sh-2；再叠 `.fx-surface` 给顶光与颗粒。
          为什么这里能真的生效：`.glass-scope` 只在 `(app)` 布局里，
          auth 页没有那层玻璃覆盖，(app) 页里那套"卡片阴影被玻璃接管"的规则管不到它。
          p-5 覆盖 Card 默认的 p-4（cn 用 tailwind-merge，后者赢）。
        */}
        <Card material="m2" className="blur-fade-in p-5">
          {children}
        </Card>
      </div>
    </div>
  );
}
