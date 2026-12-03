'use client';

/**
 * 待同步徽标（规格 §3.8 离线：断网记录 + 联网自动同步的可见反馈）
 *
 * 显示离线队列里待同步的条数；点击即手动触发一次同步。
 * 没有任何待同步项时**不渲染**，不占用界面（§11.4：空状态不硬凑）。
 */

import { Loader2, RefreshCw } from 'lucide-react';
import { useOfflineQueue } from '@/lib/offline/network';
import {
  cn,
  toast,
} from '@ash/ui';

export interface SyncBadgeProps {
  className?: string;
  /** 是否在同步完成后用 toast 提示（默认 true） */
  withToast?: boolean;
}

export function SyncBadge({ className, withToast = true }: SyncBadgeProps) {
  const { count, syncing, flushNow } = useOfflineQueue();

  if (count === 0 && !syncing) return null;

  async function sync() {
    const result = await flushNow();
    if (!withToast) return;
    if (result.offline) {
      toast.warning('当前离线');
    } else if (result.succeeded > 0 || result.parked > 0) {
      toast.success(`已同步 ${result.succeeded} 条${result.parked > 0 ? `，${result.parked} 条需手动处理` : ''}`);
    } else if (result.failed > 0) {
      toast.error('同步失败');
    }
  }

  return (
    <button
      type="button"
      onClick={() => void sync()}
      disabled={syncing}
      aria-label={`待同步 ${count} 条，点击立即同步`}
      className={cn(
        'inline-flex min-h-9 items-center gap-1.5 rounded-pill bg-kcal/12 px-3 text-100 font-medium text-ink-2',
        'transition-colors duration-fast hover:bg-kcal/20 disabled:opacity-60',
        className,
      )}
    >
      {syncing ? (
        <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} aria-hidden />
      ) : (
        <RefreshCw className="h-4 w-4" strokeWidth={1.5} aria-hidden />
      )}
      待同步 <span className="tnum font-semibold text-ink">{count}</span>
    </button>
  );
}
