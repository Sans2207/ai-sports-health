/**
 * 通知中心页（总纲 §2.3 / T-ME）
 *
 * 服务端取通知与未读数，交互交给 features/notifications 的客户端组件。
 * 页面本身不再有「说明卡」——标题由顶栏负责。
 */

import { ErrorState } from '@ash/ui';
import { NotificationCenter, type NotificationView } from '@/features/notifications/notification-center';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

const TYPE_TITLES: Record<string, string> = {
  train_remind: '该训练了',
  cycle: '经期提醒',
  water: '别忘了喝水',
  dish_request: '点菜互动',
  pantry_expire: '食材快过期',
};

export default async function NotificationsPage() {
  const user = await resolveCurrentUser();
  if (!user) {
    return <ErrorState what="请先登录" />;
  }

  let items: NotificationView[] = [];
  let unreadCount = 0;

  if (currentDataSource() === 'database') {
    const { prisma } = await import('@ash/db');
    const [rows, unread] = await Promise.all([
      prisma.notification.findMany({
        where: { userId: BigInt(user.id) },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
      prisma.notification.count({ where: { userId: BigInt(user.id), readAt: null } }),
    ]);

    unreadCount = unread;
    items = rows.map((row) => {
      const payload = (row.payload as Record<string, unknown> | null) ?? {};
      return {
        id: Number(row.id),
        type: row.type,
        title: typeof payload.title === 'string' ? payload.title : (TYPE_TITLES[row.type] ?? '通知'),
        body: typeof payload.body === 'string' ? payload.body : null,
        read: row.readAt != null,
        readAt: row.readAt ? row.readAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  return <NotificationCenter initialItems={items} initialUnread={unreadCount} />;
}