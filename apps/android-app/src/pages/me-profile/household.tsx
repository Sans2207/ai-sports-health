/**
 * 家庭组（`/me/household`）—— 本地 App 版。
 *
 * ## 取数
 *
 * `GET /api/mobile/me-profile/household` → `<VisibilityEditor members initialVisibility>`。
 * 接口是产品页 `app/(app)/me/household/page.tsx` 服务端那段的逐行搬运，
 * 包括「没有家庭组时成员列表兜底为我自己」这一条 —— 一个人用也必须看到自己那一行。
 *
 * ## 写
 *
 * 三档可见性保存走组件内部的 `PUT /api/household`；邀请码走 `GET /api/household/invite`。
 * 两者都原样复用，这里不做第二套写逻辑。
 *
 * 组件自己不调 `router.refresh()`（保存后它用本地 state + toast 表达结果），
 * 所以本页仍订阅 refresh 信号：只要将来产品组件补上 refresh，这里自动跟上。
 */

import { VisibilityEditor } from '@/features/household/visibility-editor';
import type { MemberView } from '@/features/household/visibility-editor';
import type { VisibilityModule, VisibilityScope } from '@ash/core/domain/index';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

interface HouseholdPayload {
  members: MemberView[];
  visibility: Record<VisibilityModule, VisibilityScope>;
  dataSource: string;
}

export function HouseholdPage() {
  const refreshSignal = useRefreshSignal();
  const data = useApi(() => apiGet<HouseholdPayload>('/api/mobile/me-profile/household'), [refreshSignal]);

  if (data.loading || data.error || !data.data) {
    return <PageState loading={data.loading} error={data.error} reload={data.reload} what="家庭组" />;
  }

  return <VisibilityEditor members={data.data.members} initialVisibility={data.data.visibility} />;
}