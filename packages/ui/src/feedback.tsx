/**
 * 五种状态组件（规格 §11.4）
 *
 * 加载 → 骨架屏（形状与真实内容一致，不整页白屏、不布局跳动）
 * 空   → 一句说明 + 一个主操作按钮
 * 错误 → 说清"哪一步失败" + 可重试按钮；不暴露堆栈/字段名
 * 离线 → **不在本包**（2026-10-30 移除，原因见下）
 *
 * 关于「离线」：这里原本还有一个 `OfflineBanner`，与
 * `apps/web/src/components/offline-banner.tsx` **同名但观感不同**
 * （本包版是内联胶囊 `bg-kcal/10` + `role="status"`；web 版是
 * `fixed top-0` 顶条 + `border-b` + backdrop-blur，文案也不一样）。
 * 两份同名的东西挂在两个入口上，谁从 `@ash/ui` 取就会拿到错的那个；
 * 而这份本身零引用。所以删除，离线 UI 的唯一实现在 apps/web。
 * 需要"行内一句提示"时用下面的 `InlineNote`（全站已用 23 处）。
 */

import * as React from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { Button } from './button.tsx';
import { cn } from './lib/cn.ts';

/* ----------------------------- 加载 ----------------------------- */

/** 通用骨架块 */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-line', className)} />;
}

/** 卡片骨架：形状与真实卡片一致（含标题、主数字、两行元信息） */
export function CardSkeleton({ lines = 2 }: { lines?: number }) {
  return (
    <div className="rounded-lg bg-card p-4 shadow-1">
      <Skeleton className="h-3 w-16" />
      <Skeleton className="mt-3 h-8 w-28" />
      <div className="mt-3 space-y-2">
        {Array.from({ length: lines }).map((_, i) => (
          <Skeleton key={i} className="h-3 w-full" />
        ))}
      </div>
    </div>
  );
}

/** 列表骨架 */
export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-3">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-lg bg-card p-4 shadow-1">
          <Skeleton className="h-[88px] w-[88px] shrink-0 rounded-md" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** 行内加载（按钮内/小区域） */
export function InlineLoading({ label = '加载中' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-200 text-ink-3">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      {label}
    </span>
  );
}

/* ----------------------------- 空态 ----------------------------- */

export function EmptyState({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionHref,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  actionHref?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg bg-card px-6 py-12 text-center shadow-1">
      <div className="mb-3 text-ink-3" aria-hidden>
        {icon ?? <span className="text-[28px] leading-none">—</span>}
      </div>
      <p className="text-400 font-semibold text-ink">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-200 text-ink-3">{description}</p> : null}
      {actionLabel ? (
        <div className="mt-5">
          {actionHref ? (
            <Button asChild>
              <a href={actionHref}>{actionLabel}</a>
            </Button>
          ) : (
            <Button onClick={onAction}>{actionLabel}</Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/* ----------------------------- 错误态 ----------------------------- */

export function ErrorState({
  /** 说清"哪一步失败"，不要写技术细节 */
  what = '数据加载失败',
  detail,
  onRetry,
}: {
  what?: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg bg-card px-6 py-10 text-center shadow-1">
      <AlertTriangle className="mb-3 h-7 w-7 text-danger" aria-hidden />
      <p className="text-300 font-semibold text-ink">{what}</p>
      {detail ? <p className="mt-1 max-w-sm text-100 text-ink-3">{detail}</p> : null}
      {onRetry ? (
        <Button variant="outline" className="mt-4" onClick={onRetry}>
          <RefreshCw className="h-4 w-4" aria-hidden />
          重试
        </Button>
      ) : null}
    </div>
  );
}

/* --------------------------- 行内提示 --------------------------- */

export type InlineTone = 'info' | 'warning' | 'danger' | 'success';

const INLINE_TONE: Record<InlineTone, string> = {
  info: 'bg-burn/10 text-ink-2',
  warning: 'bg-kcal/10 text-ink-2',
  danger: 'bg-danger/10 text-ink-2',
  success: 'bg-intake/10 text-ink-2',
};

/** 行内提示条：用于"未匹配到食材库""AI 估算待确认"这类场景 */
export function InlineNote({
  tone = 'info',
  children,
  className,
}: {
  tone?: InlineTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={cn('rounded-md px-3 py-2 text-100', INLINE_TONE[tone], className)}>{children}</p>
  );
}
