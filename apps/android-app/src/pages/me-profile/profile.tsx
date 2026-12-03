/**
 * 个人档案（`/body/profile`）—— 本地 App 版。
 *
 * ## 取数
 *
 * `GET /api/mobile/me-profile/profile` → `<ProfileForm initial>` 的初值。
 * 那个接口是产品页 `app/(app)/body/profile/page.tsx` 服务端那段的逐行搬运，
 * 两处以页面为准（也是不直接调 `/api/profile` 的原因）：
 *   · `weightKg` 取「最近一条**带体重**的体测」；
 *   · `unitPrefs` 在服务端补齐四个默认档。
 *
 * ## 写
 *
 * 表单自己的 `PUT /api/profile`（`features/body/profile-form.tsx` 内），
 * 保存成功后调 `router.refresh()` → 这里的 `useRefreshSignal()` → 重新拉初值。
 *
 * 注意：**不用 key 重挂载表单**。表单保存后自己持有最新输入值，重挂载会把它
 * 刚弹出来的「已保存」提示一起清掉 —— 用户会以为没存上。重拉的意义是
 * 「下次进这一页拿到的是新值」，这一点靠接口保证（实测见验收记录）。
 */

import { ProfileForm } from '@/features/body/profile-form';
import type { ProfileFormInitial } from '@/features/body/profile-form';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

interface ProfilePayload {
  initial: ProfileFormInitial;
  dataSource: string;
}

export function BodyProfilePage() {
  const refreshSignal = useRefreshSignal();
  const data = useApi(() => apiGet<ProfilePayload>('/api/mobile/me-profile/profile'), [refreshSignal]);

  if (data.loading || data.error || !data.data) {
    return <PageState loading={data.loading} error={data.error} reload={data.reload} what="个人档案" />;
  }

  return <ProfileForm initial={data.data.initial} />;
}