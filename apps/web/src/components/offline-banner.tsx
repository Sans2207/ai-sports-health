'use client';

/**
 * 离线顶部条（规格 §11.4「离线/PWA」状态：顶部条 + 只读缓存内容 + 不发请求）
 *
 * 断网时固定显示在页面顶部；恢复在线自动消失（状态由 useOnlineStatus 提供）。
 * 本身不发任何请求，符合「离线时只读缓存」的要求。
 */

import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '@/lib/offline/network';

export function OfflineBanner() {
  const online = useOnlineStatus();

  // 在线时不占位、不改布局
  if (online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 top-0 z-sticky flex items-center justify-center gap-2 border-b border-line bg-kcal/15 px-4 py-2 text-100 text-ink-2 backdrop-blur"
    >
      <WifiOff className="h-4 w-4 shrink-0 text-kcal" strokeWidth={1.5} aria-hidden />
      <span className="text-center">
        当前处于离线状态：可查看已缓存内容，新记录会暂存本地，联网后自动同步
      </span>
    </div>
  );
}
