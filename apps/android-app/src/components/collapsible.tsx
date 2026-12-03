/**
 * 可折叠区块（本地 App 共用）。
 *
 * 与 `apps/web` 里同名组件的视觉一致，但**故意不复用**那一份：
 * web 的那份依赖 `'use client'` 与 Next 的若干约定，搬进来徒增耦合；
 * 这里只有 20 行，自己写更可控。
 */

import type { ReactNode } from 'react';

export function Collapsible(props: {
  title: string;
  subtitle?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-line bg-card">
      <button
        type="button"
        onClick={props.onToggle}
        aria-expanded={props.open}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
      >
        <span className="min-w-0">
          <span className="block text-100 font-medium text-ink">{props.title}</span>
          {props.subtitle ? (
            <span className="mt-0.5 block text-75 text-ink-3">{props.subtitle}</span>
          ) : null}
        </span>
        <span className="shrink-0 text-75 text-ink-3">{props.open ? '收起' : '展开'}</span>
      </button>
      {props.open ? <div className="px-2 pb-2">{props.children}</div> : null}
    </div>
  );
}