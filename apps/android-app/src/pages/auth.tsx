/**
 * 认证两页：`/login`、`/register`（产品 `app/(auth)/login|register`）。
 *
 * ## 为什么现在才补
 *
 * 这两页一直没搬 —— 理由是"产品支持免登录，APK 里用不到账号"。
 * 但设置页的两行「登录 / 注册」是**产品页里真实存在的入口**，
 * 点下去落到「这个页面还没接进来 · 路径：/login」，这是实打实的坏体验
 * （2026-11-02 由 today-page 在真机上点出来）。
 *
 * ## 与 (app) 分组的区别
 *
 * 产品这两页挂在 `(auth)` 分组下，**没有顶栏、没有底栏、没有二级导航**，
 * 而是「全屏氛围背景 + 居中一张卡」+ 顶部品牌字。所以 App.tsx 里按路径切壳
 * （见 `shells/auth-shell.tsx`），不能套 (app) 的外壳 —— 否则会多出两条导航。
 *
 * ## 服务端那两行 `await getCurrentUser(); if (user) redirect('/')`
 *
 * 本地判定不了"当前是否已登录"（没有服务端会话），所以照产品的**未登录分支**渲染。
 * 真机上即使已登录，看到表单也不会造成数据错乱 —— 提交由 `/api/auth/*` 判。
 */

import { AuthForm } from '@/features/auth/auth-form';

export function LoginPage() {
  return (
    <>
      <h1 className="mb-4 text-400 font-semibold text-ink">登录</h1>
      <AuthForm mode="login" />
    </>
  );
}

export function RegisterPage() {
  return (
    <>
      <h1 className="mb-4 text-400 font-semibold text-ink">创建账号</h1>
      <AuthForm mode="register" />
    </>
  );
}