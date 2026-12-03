/**
 * 运动详情（`/workouts/:id`）—— 本地 App 版
 *
 * ## 这一页为什么不像另外两页那样"一个组件搞定"
 *
 * 产品页 `apps/web/src/app/(app)/workouts/[id]/page.tsx` 是 265 行的**服务端组件**，
 * 详情页没有对应的单个客户端组件可复用。它在服务端把数算完，再用一批客户端件拼出来：
 *
 *   <Card> 摘要卡（类型 / 时间 / 时长 / 千卡 / 心率 / 容量 / 距离·负荷·备注）
 *   <WorkoutRoutePanel>  轨迹（配速分段配色）
 *   <ElevationProfile>   海拔剖面（有海拔才出现）
 *   <WorkoutSetsPanel>   逐组数据（力量训练才有）
 *   <Card> 心率区间（五行进度条）
 *
 * 本地做法：**服务端那一段原样搬到接口里**（`/api/mobile/workout-records/detail/:id`，
 * 同一段 Prisma 查询 + 同一批 `@ash/core` 函数，见接口文件头），本页只负责摆组件 +
 * 摆状态。容量 / 1RM / 配速 / 区间占比一个都不在手机里重算 —— 那是"两个界面说两个数"
 * 的唯一来源。
 *
 * ## 与产品页的差异（只有一处，故意）
 *
 * 产品页把摘要卡的图标瓦片包在 `<Morph id={sessionId}>` 里，做列表 → 详情的共享元素
 * 形变（React `<ViewTransition>`）。它依赖 Next 的**整页预取 + 同一次 commit 渲染**
 * 才能配成对；本地是 hash 路由、页面同步挂载，转场不成立，因此这里去掉 `<Morph>`、
 * 只留同样尺寸（56px）的图标瓦片。列表行那一端（WorkoutRow）保持不变 ——
 * 形变不播时它就是一个普通瓦片，视觉、无障碍、点击目标都不受影响。
 */

import type { ComponentProps } from 'react';
import { ArrowLeft } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardSkeleton,
  ErrorState,
  ListSkeleton,
  MetaRow,
  NumberStat,
  Progress,
} from '@ash/ui';
import { sportIcon } from '@/features/workouts/workout-row';
import { Morph } from '@/lib/motion/morph';
import { WorkoutSetsPanel } from '@/features/workouts/workout-sets-panel';
import { WorkoutRoutePanel } from '@/features/map/workout-route-panel';
import { ElevationProfile } from '@/features/map/elevation-profile';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';
import { useRefreshSignal } from '../../lib/next-navigation';
import { navigate } from '../../lib/router';
import type { PageProps } from '../../routes/types';

/* ------------------------------------------------------------------ */
/* 类型：全部从产品组件的 props 反推（不引入 @ash/ai 这个产品侧依赖）      */
/* ------------------------------------------------------------------ */

type SetsPanelProps = ComponentProps<typeof WorkoutSetsPanel>;
type RoutePanelProps = ComponentProps<typeof WorkoutRoutePanel>;

/** 心率区间进度条的语义色（与接口返回的 `zones.rows[].tone` 同一枚举） */
type ZoneTone = 'accent' | 'intake' | 'burn' | 'kcal' | 'danger';

interface WorkoutDetailPayload {
  id: number;
  sportType: string;
  sportLabel: string;
  sportColor: string | null;
  isImported: boolean;
  source: string;

  /* 摘要 */
  timeLabel: string;
  durationLabel: string;
  durationS: number | null;
  distanceKm: number | null;
  calories: number | null;
  avgHr: number | null;
  volumeKg: number;
  volumeValue: string | null;
  volumeUnit: string | null;
  metaItems: string[];

  /* 组数据 */
  sets: SetsPanelProps['sets'];

  /* 轨迹 */
  hasRoute: boolean;
  route: {
    points: RoutePanelProps['points'];
    stats: RoutePanelProps['stats'];
    segments: RoutePanelProps['segments'];
    hasTimestamps: boolean;
  };

  /* 心率区间 */
  zones: {
    total: number;
    rows: Array<{
      zone: string;
      label: string;
      seconds: number;
      share: number;
      pct: number;
      durationLabel: string;
      tone: ZoneTone;
    }>;
  };
}

/* ------------------------------------------------------------------ */
/* 页面                                                               */
/* ------------------------------------------------------------------ */

export function WorkoutDetailPage({ params }: PageProps) {
  const id = params.id ?? '';
  /* 复刻产品的 router.refresh()（表单提交后重新取数） */
  const refreshTick = useRefreshSignal();

  const { data, loading, error, reload } = useApi<WorkoutDetailPayload>(
    () => apiGet<WorkoutDetailPayload>(`/api/mobile/workout-records/detail/${encodeURIComponent(id)}`),
    [id, refreshTick],
  );

  const back = (
    <Button variant="outline" className="mt-4" onClick={() => navigate('/workouts')}>
      <ArrowLeft className="h-4 w-4" aria-hidden />
      回运动页
    </Button>
  );

  if (loading && !data) return <DetailSkeleton />;

  if (error && !data) {
    return (
      <div className="flex flex-col items-center">
        {/*
         * 404（记录被删 / 编号不合法 / 演示模式）与网络失败走同一个错误态：
         * useApi 只把 message 传出来，没带状态码。文案说清"可能已删除 + 可重试"，
         * 两种情况都能自助 —— 刷新能好的话刷新就好，真的没了就回运动页。
         */}
        <ErrorState what="这条运动记录打不开" detail={error} onRetry={reload} />
        {back}
      </div>
    );
  }

  if (!data) return null;

  const SportIcon = sportIcon(data.sportType);
  const routeStats = data.route.stats;

  return (
    <div className="space-y-3 lg:space-y-4">
      {error ? (
        <p className="rounded-md bg-kcal/10 px-3 py-2 text-100 text-ink-2">刷新失败：{error}</p>
      ) : null}

      {/* ---------- 摘要 ---------- */}
      <Card>
        <CardHeader
          leading={
            /*
             * 共享元素形变的**详情端**：列表行的 44px 瓦片 ↔ 这里的 56px 瓦片。
             * 两端必须传同一个 id（`sessionId`），名字由 `morphName()` 统一生成。
             *
             * `always` = 常驻命名：详情页同一时刻只有一个瓦片，不需要等手指碰；
             * 而列表端只给"手指底下那一行"命名（300 行全命名会让低端机卡死）。
             *
             * 形变由 `lib/router.ts` 的导航调 `document.startViewTransition` 驱动；
             * 不支持 / 开了「减少动态效果」时它就是个普通瓦片，视觉与点击都不受影响。
             */
            <Morph id={id} always>
              <span className="flex h-14 w-14 items-center justify-center rounded-md bg-canvas">
                <SportIcon className="h-6 w-6 text-accent" strokeWidth={1.5} aria-hidden />
              </span>
            </Morph>
          }
          title={data.sportLabel}
          action={
            data.isImported ? <Badge tone="neutral">导入</Badge> : <Badge tone="accent">手动</Badge>
          }
        />

        {/*
          E25 纵深视差：滚动 0→400px 之间，卡内内容再往下挪 12px
          （= 方案 §3.4 的 0.03 系数，上限 12px）。chrome（卡框、顶栏、底栏）不动。
          ⚠️ `translate` 会新建 backdrop root，所以它**只能挂在玻璃子树内部**：
            这里它是卡片的子孙（卡片的 backdrop-filter 采样不受子孙影响），
             而不是卡片的祖先（那会让整张卡的玻璃失效）。
        */}
        <div className="fx-parallax">
          <p className="tnum mb-3 text-100 text-ink-3">{data.timeLabel}</p>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <NumberStat label="时长" value={data.durationLabel} size="sm" tone="burn" />
            <NumberStat
              label="主动消耗"
              value={data.calories ?? '--'}
              unit="千卡"
              size="sm"
              tone="kcal"
            />
            <NumberStat label="平均心率" value={data.avgHr ?? '--'} unit="次/分" size="sm" tone="danger" />
            <NumberStat
              label="训练容量"
              value={data.volumeValue ?? '--'}
              unit={data.volumeUnit ?? undefined}
              size="sm"
              tone="key"
            />
          </div>

          <MetaRow className="mt-3" items={data.metaItems} />
        </div>
      </Card>

      {/* ---------- 轨迹（有 GPS 点时才出现；产品页也是这个条件） ---------- */}
      {data.hasRoute ? (
        <WorkoutRoutePanel
          points={data.route.points}
          stats={routeStats}
          segments={data.route.segments}
          durationS={data.durationS}
          distanceKm={data.distanceKm}
          hasTimestamps={data.route.hasTimestamps}
          sportColor={data.sportColor ?? undefined}
        />
      ) : null}

      {/* ---------- 海拔（轨迹带 ele 时才出现） ---------- */}
      {data.hasRoute && routeStats.hasElevation ? <ElevationProfile points={data.route.points} /> : null}

      {/* ---------- 组数据（力量训练才有） ---------- */}
      {data.sets.length > 0 ? <WorkoutSetsPanel sets={data.sets} volumeKg={data.volumeKg} /> : null}

      {/* ---------- 心率区间 ---------- */}
      <Card>
        <CardHeader title="心率区间" />
        {data.zones.total === 0 ? (
          <p className="text-100 text-ink-3">这次记录没有心率区间数据</p>
        ) : (
          <div className="space-y-3">
            {data.zones.rows.map((item) => (
              <div key={item.zone} className="flex items-center gap-3">
                <span className="w-12 shrink-0 text-100 text-ink-3">{item.label}</span>
                <Progress
                  value={item.share}
                  tone={item.tone}
                  className="flex-1"
                  label={item.label}
                />
                <span className="tnum w-20 shrink-0 text-right text-100 text-ink-3">
                  {item.durationLabel} · {item.pct}%
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 骨架屏                                                             */
/* ------------------------------------------------------------------ */

function DetailSkeleton() {
  return (
    <div className="space-y-3">
      <CardSkeleton lines={3} />
      <ListSkeleton rows={2} />
    </div>
  );
}