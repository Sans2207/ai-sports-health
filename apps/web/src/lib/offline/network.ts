/**
 * 网络状态与离线队列的 React 绑定（规格 §3.8、§11.4「离线」状态）
 *
 * - `useOnlineStatus()` 监听 online / offline 事件；**恢复在线时自动触发一次同步**
 * - `useOfflineQueue()` 订阅队列快照，给「待同步徽标」「立即同步」按钮用
 *
 * 用的是原生 API（navigator.onLine / online / offline 事件），不引第三方库。
 */

'use client';

import * as React from 'react';
import { flush, isOnline, subscribe, type FlushResult, type OfflineQueueSnapshot } from './queue.ts';

/** 订阅浏览器在线状态；恢复在线时自动 flush（并发保护在 queue.ts 内） */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = React.useState(true);

  React.useEffect(() => {
    // 首帧先用真实值（SSR 阶段默认 true，避免闪一下离线条）
    const current = isOnline();
    setOnline(current);
    // 应用启动时若在线且队列有积压，立刻尝试同步一次
    if (current) void flush();

    function handleOnline() {
      setOnline(true);
      // 联网 → 自动同步（规格 §3.8：联网自动同步）
      void flush();
    }
    function handleOffline() {
      setOnline(false);
    }

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return online;
}

export interface OfflineQueueState extends OfflineQueueSnapshot {
  /** 是否正在同步 */
  syncing: boolean;
  /** 手动触发同步（「立即同步」按钮）；返回本次结果供 UI 提示 */
  flushNow: () => Promise<FlushResult>;
}

/** 订阅离线队列（待同步条数 + 明细）+ 提供手动同步 */
export function useOfflineQueue(): OfflineQueueState {
  const [state, setState] = React.useState<OfflineQueueSnapshot>({ ops: [], count: 0 });
  const [syncing, setSyncing] = React.useState(false);

  React.useEffect(() => subscribe((next) => setState(next)), []);

  const flushNow = React.useCallback(async () => {
    setSyncing(true);
    try {
      return await flush();
    } finally {
      setSyncing(false);
    }
  }, []);

  return { ops: state.ops, count: state.count, syncing, flushNow };
}
