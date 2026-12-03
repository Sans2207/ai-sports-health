'use client';

/**
 * 登录 / 注册表单（规格 §11.3 法则 #10：一屏一个主按钮）
 *
 * 两个模式共用一个组件：字段差异小，拆两个组件反而重复。
 * 错误文案只描述问题、不暴露字段名（规格 §11.4）。
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, LogIn, UserPlus } from 'lucide-react';
import { Button, Field, InlineNote, Input } from '@ash/ui';
import { fetchJson } from '@/lib/utils';

type Mode = 'login' | 'register';

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [name, setName] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [inviteCode, setInviteCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const isRegister = mode === 'register';

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    const result = await fetchJson<{ data: { message?: string } }>(`/api/auth/${mode}`, {
      method: 'POST',
      body: JSON.stringify(
        isRegister ? { email, name, password, inviteCode } : { email, password },
      ),
    });

    if ('error' in result) {
      setError(result.error.message);
      setBusy(false);
      return;
    }

    if (result.data.message) setNotice(result.data.message);

    // 注册/登录成功后回首页（服务端已经把会话 Cookie 写好了）
    router.push('/');
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="邮箱">
        <Input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
        />
      </Field>

      {isRegister ? (
        <Field label="昵称">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="昵称"
            maxLength={24}
            autoComplete="nickname"
            required
          />
        </Field>
      ) : null}

      <Field
        label="密码"
        hint={isRegister ? '至少 8 位，需含字母与数字' : undefined}
      >
        <Input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="密码"
          autoComplete={isRegister ? 'new-password' : 'current-password'}
          required
        />
      </Field>

      {isRegister ? (
        <Field label="家庭组邀请码（可选）">
          <Input
            value={inviteCode}
            onChange={(event) => setInviteCode(event.target.value)}
            placeholder="邀请码"
            autoComplete="off"
          />
        </Field>
      ) : null}

      {error ? <InlineNote tone="danger">{error}</InlineNote> : null}
      {notice ? <InlineNote tone="success">{notice}</InlineNote> : null}

      {/* shimmer-btn：规格 §19.2 登录行的按钮高光扫过（reduced-motion 自动静止） */}
      <Button type="submit" size="lg" block disabled={busy} className="shimmer-btn">
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : isRegister ? (
          <UserPlus className="h-4 w-4" aria-hidden />
        ) : (
          <LogIn className="h-4 w-4" aria-hidden />
        )}
        {isRegister ? '创建账号' : '登录'}
      </Button>

      <p className="text-center text-100 text-ink-3">
        {isRegister ? '已经有账号了？' : '还没有账号？'}
        <Link href={isRegister ? '/login' : '/register'} className="ml-1 font-medium text-accent underline">
          {isRegister ? '去登录' : '去注册'}
        </Link>
      </p>
    </form>
  );
}
