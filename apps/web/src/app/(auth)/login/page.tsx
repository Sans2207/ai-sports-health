import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/features/auth/auth-form';
import { getCurrentUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: '登录 · 运动健康' };
export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  // 已登录就别再看到登录页
  const user = await getCurrentUser();
  if (user) redirect('/');

  return (
    <>
      <h1 className="mb-4 text-400 font-semibold text-ink">登录</h1>
      <AuthForm mode="login" />
    </>
  );
}
