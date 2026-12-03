/**
 * 全部运动记录（`/workouts/all`）—— 本地 App 版（数据走接口，界面原样复用产品组件）
 *
 * ## 为什么不是"照着网页抄一遍界面"
 *
 * 产品页 `apps/web/src/app/(app)/workouts/all/page.tsx` 是服务端组件：
 * 它只做两件事 —— `getWorkoutHistory()` + `getPersonalRecords()` 查库，
 * 然后把结果丢给两个**客户端组件**（`AllWorkoutsView` / `PersonalRecordsCard`）。
 *
 * 所以本地这一页要做的事情只有三件：
 *   1. `fetch` 我们自己的 `/api/mobile/workout-records/all`（服务端调的是**同一批**
 *      数据函数，口径物理一致，见接口文件头）；
 *   2. 把三块状态补齐：加载 / 错误（带重试）/ 空；
 *   3. 渲染产品里那两个组件，props 形状照抄产品页。
 *
 * 分桶（周 / 月 / 年 / 总）、类型分布、个人纪录的筛选全部发生在
 * `AllWorkoutsView` / `@ash/core` 内部，本地**一行聚合都不写**。
 *
 * ## 口径：`?period=` 查询参数
 *
 * 产品页从 `searchParams.period` 读（白名单 `WORKOUT_PERIODS`，其余回落到 `month`）。
 * 本地对应 hash 路由里的 `?period=year`。`AllWorkoutsView` 把 period 放在内部
 * state 里（切换分段不再改 URL），所以这里用 `key={period}` 让它**在 URL 口径变化时
 * 重新挂载**，`initialPeriod` 才会真正生效；否则从 `#/workouts/all?period=year`
 * 再跳到 `?period=week` 时组件会沿用旧 state。
 *
 * ## 唯一一处与产品页不同的渲染（空态）
 *
 * `AllWorkoutsView` 内部的空态用的是 `EmptyState actionHref="/workouts/new"`，
 * 而 `@ash/ui` 的 EmptyState 渲染的是**裸 `<a href>`**（不经过 next/link shim）。
 * 在 APK 里那是 `https://localhost/workouts/new` —— 本地资源里没有这个文件，
 * 点下去整页白屏。所以"一条记录都没有"这个分支改由本页自己渲染：
 * 卡片 + `EmptyState`（`onAction` 走本地 hash 路由）+ 个人纪录卡，
 * 视觉与产品页一致，只是按钮不再跳出路由。
 */

import type { ComponentProps } from 'react';
import { Activity } from 'lucide-react';
import { Card, CardSkeleton, EmptyState, ErrorState, InlineNote, ListSkeleton } from '@ash/ui';
import { WORKOUT_PERIODS } from '@ash/core/training/index';
import type { WorkoutPeriod } from '@ash/core/training/index';
import { AllWorkoutsView } from '@/features/workouts/all-workouts-view';
import { PersonalRecordsCard } from '@/features/workouts/personal-records-card';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { navigate, useLocation } from '../../lib/router';

/* ------------------------------------------------------------------ */
/* 类型：一律从产品组件的 props 反推                                     */
/* ------------------------------------------------------------------ */

/**
 * 不 import `@ash/ai` 的 `WorkoutSnapshot` / `RecordSnapshot`：
 * 那个包只是产品的类型来源，android-app 并没有声明依赖它（运行时也不需要）。
 * 用 `ComponentProps<typeof 组件>` 反推 = 同一个类型，且不会把 @ash/ai 拉进依赖图。
 */
type WorkoutsProp = ComponentProps<typeof AllWorkoutsView>['workouts'];
type RecordsProp = ComponentProps<typeof PersonalRecordsCard>['records'];

interface AllPayload {
  today: string;
  workouts: WorkoutsProp;
  total: number;
  records: RecordsProp;
}

/* ------------------------------------------------------------------ */
/* 页面                                                               */
/* ------------------------------------------------------------------ */

/** 只认白名单里的口径，其余（含没传）一律回落到「月」——与产品页同一个判断 */
function normalizePeriod(raw: string | null): WorkoutPeriod {
  return (WORKOUT_PERIODS as readonly string[]).includes(raw ?? '') ? (raw as WorkoutPeriod) : 'month';
}

export function AllWorkoutsPage() {
  const location = useLocation();
  const period = normalizePeriod(location.query.get('period'));
  /* 复刻产品的 router.refresh()：表单提交后让本页重新取数 */
  const refreshTick = useRefreshSignal();

  const { data, loading, error, reload } = useApi<AllPayload>(
    () => apiGet<AllPayload>('/api/mobile/workout-records/all'),
    [refreshTick],
  );

  /* ---------- 加载态：骨架屏，形状与真实页面一致 ---------- */
  if (loading && !data) return <AllWorkoutsSkeleton />;

  /* ---------- 错误态：说清哪一步失败 + 能用的重试 ---------- */
  if (error && !data) {
    return <ErrorState what="全部记录没加载出来" detail={error} onRetry={reload} />;
  }

  /* 理论到不了（上面两个分支已覆盖 loading/error），留着收窄类型 */
  if (!data) return null;

  const { workouts, records, today, total } = data;

  /* ---------- 空态（见文件头最后一段：这里接管产品的空分支） ---------- */
  if (workouts.length === 0) {
    return (
      <div className="space-y-3">
        <Card>
          <EmptyState
            icon={<Activity className="h-7 w-7" strokeWidth={1.5} />}
            title="还没有运动记录"
            description="这一个时间段里没有已完成的训练；换到「全部」看看更早的记录。"
            actionLabel="记录"
            onAction={() => navigate('/workouts/new')}
          />
        </Card>
        <PersonalRecordsCard records={records} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 重新取数失败但手上还有旧数据：不整页报错，只在顶部提示一句 */}
      {error ? <InlineNote tone="warning">刷新失败：{error}</InlineNote> : null}

      <AllWorkoutsView
        /* key 见文件头「?period= 查询参数」 */
        key={period}
        workouts={workouts}
        today={today}
        total={total}
        initialPeriod={period}
        extraSections={<PersonalRecordsCard records={records} />}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 骨架屏                                                             */
/* ------------------------------------------------------------------ */

function AllWorkoutsSkeleton() {
  return (
    <div className="space-y-3">
      <CardSkeleton lines={1} />
      <CardSkeleton lines={2} />
      <ListSkeleton rows={3} />
    </div>
  );
}