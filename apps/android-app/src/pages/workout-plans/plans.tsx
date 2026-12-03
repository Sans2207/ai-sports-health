/**
 * 训练计划与递进（本地 App · `/workouts/plans`）—— **产品 `app/(app)/workouts/plans/page.tsx` 的 JSX 照抄**。
 *
 * ## 这一页其实"没有 JSX"
 *
 * 产品页 `return` 里**只有一个组件**：
 *
 *     <PlanBoard initialDays={days} exercises={…} lastPerformance={…}
 *                projection={projection} hasPlan={…} planId={…} />
 *
 * 也就是说界面 100% 在 `<PlanBoard>` 里（它自己管排期表、递进建议、
 * 「本次建议 x kg × y 次」、错误的输入高亮、保存按钮）。像素级复刻的正确做法
 * 因此**不是**去重写那张周计划表，而是：**原样渲染同一个 `<PlanBoard>`，
 * 把 props 按同一形状喂进去**。
 *
 * 数据来自 `/api/mobile/workout-plans/plans`，它逐行复制了产品页里那几段
 * Prisma 查询（动作库 300 条 / 当前激活计划 / 近 120 天力量训练 80 条）与
 * **同一个** `@ash/core` 的 `summarizeLastPerformance`，并把产品页算好的
 * `days / projection` 原样回传 —— 客户端不重算任何排期口径。
 *
 * ## 口径陷阱（照抄，不要"修"）
 *
 * 日历投影只认 `sportType: 'strength_training'` 的会话（产品页注释的依据是
 * "计划是力量训练计划"）。所以「今天只跑了步」在投影里仍显示为 `skipped`。
 * 这是**产品既有行为**，两边必须一致；顺手"修"会让手机与电脑说两个数 ——
 * 那才是真 bug。
 *
 * ## 保存
 *
 * `<PlanBoard>` 内部自己 `POST /api/plans` 或 `PUT /api/plans/{planId}`（带
 * `Idempotency-Key`），成功后调 `router.refresh()`。本地 App 里：
 *   · 相对 `/api/*` 由 `lib/install-fetch-base.ts` 的全局补丁补上服务器地址；
 *   · `router.refresh()` 被 shim 成 refresh 信号，本页订阅它 → 保存后重拉数据。
 */

import type { ComponentProps } from 'react';
import { Card, CardSkeleton, EmptyState, ErrorState } from '@ash/ui';
import { CalendarDays } from 'lucide-react';
import { PlanBoard } from '@/features/workouts/plan-board';
import { apiGet } from '../../lib/api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';

/* ------------------------------------------------------------------ */
/* payload 形状：直接从 `<PlanBoard>` 的 props 反推（见 stats.tsx 的说明）*/
/* ------------------------------------------------------------------ */

type BoardProps = ComponentProps<typeof PlanBoard>;

interface Payload {
  dataSource: 'demo' | 'database';
  days: BoardProps['initialDays'];
  exercises: BoardProps['exercises'];
  lastPerformance: BoardProps['lastPerformance'];
  projection: BoardProps['projection'];
  hasPlan: BoardProps['hasPlan'];
  planId: BoardProps['planId'];
}

export function PlansPage() {
  const refreshTick = useRefreshSignal();
  const { data, loading, error, reload } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/workout-plans/plans'),
    [refreshTick],
  );

  /* ① 加载/错误态：产品由 Suspense/错误边界承担，这里必须自己给 */
  if (error) {
    return <ErrorState what="训练计划没取到" detail={error} onRetry={reload} />;
  }
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="正在加载训练计划">
        <CardSkeleton lines={4} />
        <CardSkeleton lines={3} />
      </div>
    );
  }

  /* ② 兜底：接口形状正常时 days 恒为 7 天，走不到这里；留着是为了半坏状态下不白屏 */
  if (!data || !Array.isArray(data.days) || data.days.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<CalendarDays className="h-7 w-7" strokeWidth={1.5} />}
          title="暂时没有计划数据"
          description="接口返回了空内容。检查电脑上的服务是否正常，然后重试。"
          actionLabel="重试"
          onAction={reload}
        />
      </Card>
    );
  }

  /* ↓↓↓ 与产品页 return 逐字一致（产品页这里就是这一个组件）↓↓↓ */
  return (
    <PlanBoard
      initialDays={data.days}
      exercises={data.exercises}
      lastPerformance={data.lastPerformance}
      projection={data.projection}
      hasPlan={data.hasPlan}
      planId={data.planId}
    />
  );
}

export default PlansPage;