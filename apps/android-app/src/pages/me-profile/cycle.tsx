/**
 * 周期（`/cycle`）—— 本地 App 版。
 *
 * ## 取数
 *
 * `GET /api/mobile/me-profile/cycle` → `<CycleTracker logs prediction remind>`。
 * 那个接口是产品页 `app/(app)/cycle/page.tsx` 服务端的逐行搬运：
 * `summarizeCycleLog` 算每条持续天数 → 升序历史 → `predictCycle` / `shouldRemindCycle`。
 * 预测口径一行都没在这里重算。
 *
 * ## 写
 *
 * 新增 / 编辑 / 删除都在 `features/cycle/cycle-tracker.tsx` 里直连
 * `POST|PATCH|DELETE /api/cycle`（原样复用，含 Idempotency-Key），
 * 每次成功后都会 `router.refresh()` → `useRefreshSignal()` → 这里重拉整页。
 *
 * ## 未登录
 *
 * 服务端回 401「请先登录」，这里把 message 原样显示在错误态里（与网页
 * `<ErrorState what="请先登录" />` 等价），并给重试按钮。
 */

import { CycleTracker } from '@/features/cycle/cycle-tracker';
import type { CycleLogView } from '@/features/cycle/cycle-tracker';
import type { CyclePredictionResult } from '@ash/core/cycle/index';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { PageState } from './page-state';

interface CyclePayload {
  logs: CycleLogView[];
  prediction: CyclePredictionResult;
  remind: boolean;
  dataSource: string;
}

export function CyclePage() {
  const refreshSignal = useRefreshSignal();
  const data = useApi(() => apiGet<CyclePayload>('/api/mobile/me-profile/cycle'), [refreshSignal]);

  if (data.loading || data.error || !data.data) {
    return <PageState loading={data.loading} error={data.error} reload={data.reload} what="周期记录" />;
  }

  return <CycleTracker logs={data.data.logs} prediction={data.data.prediction} remind={data.data.remind} />;
}