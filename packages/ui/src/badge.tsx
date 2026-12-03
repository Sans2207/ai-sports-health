/**
 * Badge / Tag（规格 §11.3 法则 #10 的"标签=浅色胶囊"）
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export type BadgeTone = 'neutral' | 'accent' | 'intake' | 'burn' | 'key' | 'kcal' | 'danger';

const TONE: Record<BadgeTone, string> = {
  neutral: 'bg-canvas text-ink-2',
  accent: 'bg-accent-2/10 text-accent',
  intake: 'bg-intake/10 text-intake',
  burn: 'bg-burn/10 text-burn',
  key: 'bg-key/10 text-key',
  kcal: 'bg-kcal/10 text-kcal',
  danger: 'bg-danger/10 text-danger',
};

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-pill px-2.5 py-0.5 text-100 font-medium',
        TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * 优先级标签（规格 §2 的 P0~P6）
 * 保留在 UI 中用于「我的 → 开发进度」，不要出现在面向用户的正文里（§11.8 禁令 #1）。
 */
export function PriorityTag({ level }: { level: 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' }) {
  const tone: BadgeTone = level === 'P0' ? 'danger' : level === 'P1' ? 'kcal' : 'burn';
  return <Badge tone={tone}>{level}</Badge>;
}
