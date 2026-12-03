/**
 * 统计（本地 App · `/stats`）—— **产品 `app/(app)/stats/page.tsx` 的 JSX 逐行照抄**，只换数据来源。
 *
 * ## 为什么是"照抄"而不是"照着手搓"
 *
 * 2026-11-02 用户要求「每一个界面、每一个组件、每一个效果百分百像素级复刻」。
 * 手搓版（自己排版、自己给标题、自己算派生量）实测与产品站差 10.64% —— 差的不是数据，
 * 是**结构**：产品把「训练统计 + 记录按钮」「近 7 天负荷锚点」「3D 负荷曲面」
 * 「4 张图表」按固定间距堆在一列里，任何一处自己发明 wrapper 都会让后面整块错位。
 *
 * 所以本文件 `return (...)` 之后的部分必须与产品页**逐字一致**；
 * 顶部只允许三类差异：
 *   ① `await …()` → `useApi(...)`；
 *   ② 加载/错误态（产品由 Next 的 Suspense/错误边界承担，这里必须自己给）；
 *   ③ 注释。
 *
 * 数据仍然来自服务端整页组合（`/api/mobile/workout-plans/stats`），它调的是产品
 * **同一份** `@/features/workouts/stats-aggregate` 的 `buildStatsPeriods` /
 * `summarizeExercises` —— 手机上不重算任何聚合口径。
 *
 * ## 3D 负荷曲面（用户点名的"特效"）
 *
 * `<LoadSurfaceCard>` 是产品原组件原样复用，它内部 `next/dynamic` 懒加载
 * `@ash/three/client`。它自己有严格的三档降级（`detectCapability()` 探测 GPU →
 * 软件渲染/无 WebGL 直接不建 canvas）。也就是说：**能不能出 canvas 由浏览器 GPU 决定，
 * 不由本页决定**；本页绝不能为了"看起来有 3D"而绕过这层判断。
 */

import type { ComponentProps } from 'react';
import Link from 'next/link';
import { BarChart3, Plus } from 'lucide-react';
import { Button, Card, CardSkeleton, EmptyState, ErrorState } from '@ash/ui';
import { LoadSurfaceCard } from '@/features/workouts/load-surface-card';
import { StatsPanel } from '@/features/workouts/stats-panel';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';

/* ------------------------------------------------------------------ */
/* payload 形状（**本地推导**，不从 web 侧 import type）                 */
/*                                                                    */
/* 字段类型直接从「要传进去的那个组件」反推（`ComponentProps<typeof X>`）：
 *   · 保证与组件签名永远一致，不用手抄一遍 `StatsPeriodPayload`（抄错一个
 *     nullable 字段就编译不过，或更糟——编译过但渲染时崩）；
 *   · 又不会像 `import type { … } from '@/lib/views/…'` 那样把 web 侧
 *     整棵树拉进 App 的 tsc 程序里（会冒出与 App 无关的报错）。
 */

type PanelProps = ComponentProps<typeof StatsPanel>;
type SurfaceProps = ComponentProps<typeof LoadSurfaceCard>;

interface Payload {
  dataSource: 'demo' | 'database';
  /** 一条可统计的训练都没有时的整页空态开关（与产品页同一个判据） */
  empty: boolean;
  loadSeries: SurfaceProps['series'];
  periods: PanelProps['periods'];
  exercises: PanelProps['exercises'];
  weekLoad: number;
  weekSessions: number;
}

export function StatsPage() {
  const { data, loading, error, reload } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/workout-plans/stats'),
    [],
  );

  /* ① 加载/错误态：产品由 Suspense 承担，这里必须自己给（否则首屏一片白） */
  if (error) {
    return <ErrorState what="统计没取到" detail={error} onRetry={reload} />;
  }
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="正在加载统计">
        <CardSkeleton lines={2} />
        <CardSkeleton lines={5} />
      </div>
    );
  }

  if (!data) {
    return <ErrorState what="统计没取到" detail="接口没有返回数据" onRetry={reload} />;
  }

  const { empty, loadSeries, periods, exercises: exerciseOptions, weekLoad, weekSessions } = data;

  /* ② 产品在这里是 `if (statsSessions.length === 0) return <Card><EmptyState/></Card>`。
        判据放在服务端算好并回传 `empty`，保证"没有训练"这个结论只有一处口径。 */
  if (empty) {
    return (
      <Card>
        <EmptyState
          icon={<BarChart3 className="h-7 w-7" strokeWidth={1.5} />}
          title="还没有可统计的训练"
          description="统计基于已完成的运动记录；记一次或同步手环后，这里会出现趋势与个人纪录。"
          actionLabel="记录"
          actionHref="/workouts/new"
        />
      </Card>
    );
  }

  /* ↓↓↓ 从这里开始与产品页 `app/(app)/stats/page.tsx` 的 return 逐字一致 ↓↓↓ */
  return (
    <div className="space-y-3 lg:space-y-4">
      <div className="flex items-end justify-between gap-3">
        <p className="text-200 font-semibold tracking-title text-ink">训练统计</p>
        <Button size="sm" asChild>
          <Link href="/workouts/new">
            <Plus className="h-4 w-4" strokeWidth={1.5} aria-hidden />
            记录
          </Link>
        </Button>
      </div>

      <div className="flex items-baseline justify-between gap-3">
        <div>
          <p className="text-100 font-medium text-ink-2">近 7 天负荷</p>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="tnum text-hero font-semibold leading-none tracking-tight text-ink">
              {weekLoad.toLocaleString('zh-CN')}
            </span>
            <span className="text-200 font-medium text-ink-3">负荷</span>
          </div>
        </div>
        <p className="tnum text-100 text-ink-3">{weekSessions} 次训练</p>
      </div>

      <LoadSurfaceCard series={loadSeries} />

      <StatsPanel periods={periods} exercises={exerciseOptions} />
    </div>
  );
}

export default StatsPage;