/**
 * 通知中心（`/me/notifications`）—— 本地 App 版。
 *
 * ## 为什么这一页**不**新开 `/api/mobile/me-profile/notifications`
 *
 * 产品页 `app/(app)/me/notifications/page.tsx` 服务端那段（查 notification、
 * 按 `TYPE_TITLES` 兜底标题、数未读）与现成的 `GET /api/notifications`
 * **逐字段完全一致**（same where / orderBy / take: 60 / 同一张 TYPE_TITLES 表 / 同样的映射）。
 * 为一个已经存在的接口再写一份"搬运版"，等于凭空多维护一份查询。
 *
 * 所以这一页直接用 `/api/notifications`：它不是"另算一套"，而是**同一份服务端实现**。
 * 写操作（单条已读 / 全部已读）也在组件里直连同一个接口的 PATCH。
 *
 * ## 组件状态
 *
 * `<NotificationCenter>` 自己持有 items / unread 并用同一接口做「只看未读」的分段切换，
 * 所以本页只需要把首屏两条初始值递进去。
 */

import { NotificationCenter } from '@/features/notifications/notification-center';
import type { NotificationView } from '@/features/notifications/notification-center';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

interface NotificationsPayload {
  items: NotificationView[];
  unreadCount: number;
}

export function NotificationsPage() {
  const refreshSignal = useRefreshSignal();
  const data = useApi(() => apiGet<NotificationsPayload>('/api/notifications'), [refreshSignal]);

  if (data.loading || data.error || !data.data) {
    return <PageState loading={data.loading} error={data.error} reload={data.reload} what="通知" />;
  }

  /* 空态由组件自己画（它有一行"暂时没有通知"），这里不重复 */
  return <NotificationCenter initialItems={data.data.items} initialUnread={data.data.unreadCount} />;
}