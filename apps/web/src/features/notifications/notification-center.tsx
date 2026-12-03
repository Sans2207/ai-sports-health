'use client';

/**
 * 通知中心（总纲 §6 模板 B：分段 + 一张卡装所有行 + 空态一行）
 *
 * 数据源 notification 表，只读写当前登录用户自己的行。
 * 行内不跳详情（没有详情路由），点一下即标为已读。
 */

import * as React from 'react';
import { Bell, CalendarHeart, ChefHat, Droplets, Dumbbell, Refrigerator } from 'lucide-react';
import {
  Card,
  toast,
} from '@ash/ui';
import { BeadSegmented } from '@/features/controls/bead-segmented';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

export interface NotificationView {
  id: number;
  type: string;
  title: string;
  body: string | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationCenterProps {
  initialItems: NotificationView[];
  initialUnread: number;
}

const TYPE_ICONS: Record<string, typeof Bell> = {
  train_remind: Dumbbell,
  cycle: CalendarHeart,
  water: Droplets,
  dish_request: ChefHat,
  pantry_expire: Refrigerator,
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  const diffMs = Date.now() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function NotificationCenter({ initialItems, initialUnread }: NotificationCenterProps) {
  const [items, setItems] = React.useState<NotificationView[]>(initialItems);
  const [unreadCount, setUnreadCount] = React.useState(initialUnread);
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [busy, setBusy] = React.useState<'all' | number | null>(null);

  const refresh = React.useCallback(async (onlyUnread: boolean) => {
    const result = await fetchJson<{ data: { items: NotificationView[]; unreadCount: number } }>(
      `/api/notifications${onlyUnread ? '?unread=1' : ''}`,
    );
    if ('error' in result) return;
    setItems(result.data.items);
    setUnreadCount(result.data.unreadCount);
  }, []);

  async function selectFilter(next: boolean) {
    if (next === unreadOnly) return;
    setUnreadOnly(next);
    await refresh(next);
  }

  async function markRead(id: number) {
    setBusy(id);
    const result = await fetchJson<{ data: { unreadCount: number } }>('/api/notifications', {
      method: 'PATCH',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ id }),
    });
    setBusy(null);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    await refresh(unreadOnly);
  }

  async function markAllRead() {
    setBusy('all');
    const result = await fetchJson<{ data: { message: string } }>('/api/notifications', {
      method: 'PATCH',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ all: true }),
    });
    setBusy(null);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    toast.success(result.data.message);
    await refresh(unreadOnly);
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* 标题行：左状态、右动作 */}
      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-100 text-ink-3">
          {unreadCount > 0 ? `${unreadCount} 条未读` : `共 ${items.length} 条`}
        </p>
        <button
          type="button"
          onClick={() => void markAllRead()}
          disabled={busy === 'all' || unreadCount === 0}
          className="inline-flex min-h-tap items-center text-100 font-medium text-accent transition-opacity duration-fast disabled:opacity-45"
        >
          全部已读
        </button>
      </div>

      {/* 分段：全部 / 未读
          2026-10-30 · 批次 C（E51/E59）：换底色 → 珠滑过去。
          2026-10-30 · 批次 D：`role="tablist"` → `group`（默认）。
          理由：这两格过滤的是**同一张列表**，没有 tabpanel；tablist 会承诺
          "箭头键在面板间切换 + 存在关联面板"，这里只是重新查询 → 属于
          "看着像 tablist、行为不是"。过滤类统一 group + aria-pressed，
          与「时间范围」「指标切换」同语义（全站一致性）。 */}
      <BeadSegmented
        ariaLabel="通知筛选"
        width="fit"
        value={unreadOnly ? 'unread' : 'all'}
        onChange={(next) => void selectFilter(next === 'unread')}
        options={[
          { value: 'all', label: '全部' },
          { value: 'unread', label: '未读' },
        ]}
      />

      {items.length === 0 ? (
        <p className="py-8 text-center text-100 text-ink-3">{unreadOnly ? '没有未读通知' : '还没有通知'}</p>
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-line-soft">
            {items.map((item) => {
              const Icon = TYPE_ICONS[item.type] ?? Bell;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => void markRead(item.id)}
                    disabled={item.read || busy === item.id}
                    className="flex min-h-[56px] w-full items-center gap-3 px-4 text-left transition-colors duration-fast hover:bg-canvas disabled:cursor-default"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-200 text-ink">{item.title}</span>
                      {item.body ? (
                        <span className="block truncate text-100 text-ink-3">{item.body}</span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-100 tnum text-ink-3">{formatTime(item.createdAt)}</span>
                    {item.read ? null : (
                      <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-pill bg-accent-2" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}