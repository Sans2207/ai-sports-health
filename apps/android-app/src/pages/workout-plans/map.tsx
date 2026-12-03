/**
 * 全局热力图（本地 App · `/map` · 2026-11 改版 v3）
 *
 * ## 与产品页的关系
 *
 * 产品 `app/(app)/map/page.tsx` 现在是「服务端取数 → 填 `MapShell` 的槽」，
 * 而 `MapShell` / `EmptyCanvas` / `ImportCard` 已经抽到
 * `features/map/map-shell.tsx`。本页 import **同一个模块**，
 * 所以外壳、类名、文案不会再漂移。
 *
 * 改版前本页是「逐行照抄产品 JSX」，抄的是旧版面（`Card` + `CardHeader` 外壳）。
 * 产品页改版后如果继续照抄，这里就必须重抄一遍整个 246 行 —— 而现在的做法是
 * 只要填五个槽。
 *
 * ## 取数为什么必须在服务端
 *
 * `route_geojson` 是每条会话一个 JSON（几千点）。200 条全量下发是十几 MB，
 * 手机必超时。产品页也是这么切的：服务端 `normalizeRoute` + `toHeatmapPoints`
 * 归一化/抽稀后，只把热力点交给客户端。本页的接口调的就是**同一份**
 * `@/features/map/route-geo`（`normalizeRoute / routeStats / toHeatmapPoints`）。
 *
 * 因此本页与产品页有一处**合理差异**：产品在行内算 `routeStats(session.points)`，
 * 本页用接口算好的 `session.stats`（同一份实现，只是算在服务端）。
 *
 * ## Leaflet 在 APK 里能不能跑
 *
 * 能。`leaflet / react-leaflet / leaflet.heat` 声明在 `apps/web` 依赖里，而本 App
 * 的 `@/` 别名指向 `apps/web/src`，所以按 Node 解析规则就能找到那些包，不需要
 * 给 android-app 再装一份。Leaflet 是纯 DOM + canvas 库，WebView 里可跑；
 * 它要在模块顶层摸 `window`，所以必须 `next/dynamic({ ssr: false })` ——
 * 产品里就是这么写的，App 里由 `next/dynamic` 的 shim 翻成 `React.lazy + Suspense`。
 *
 * ⚠️ 底图瓦片来自公网 `tile.openstreetmap.org`。出不了公网时瓦片连续失败，
 * `<HeatmapShell>` 会切到它既有的「底图加载失败」降级（列表照常显示）。
 * 这是产品原有行为，本页不画假地图。
 */

import type { ComponentProps } from 'react';
import Link from 'next/link';
import { ChevronRight, Route } from 'lucide-react';
import { formatDistanceKm } from '@ash/core/format/index';
import { getSportLabel } from '@ash/core/domain/index';
import { round } from '@ash/core/units/index';
import { CardSkeleton, ErrorState, InlineNote, MetaRow, NumberStat } from '@ash/ui';
import { HeatmapPanel } from '@/features/map/heatmap-panel';
import { EmptyCanvas, ImportCard, MapShell } from '@/features/map/map-shell';
import { apiGet } from '../../lib/api';
import { useApi } from '../../lib/use-api';

/* ------------------------------------------------------------------ */
/* payload 形状：热力图 props 从组件反推，列表行按产品的 routeStats 结果给  */
/* ------------------------------------------------------------------ */

type PanelProps = ComponentProps<typeof HeatmapPanel>;

/** 一条可用轨迹：会话字段 + 服务端算好的 `routeStats()` 结果 */
interface UsableRoute {
  id: number;
  sportType: string;
  startAt: string;
  distanceKm: number | null;
  stats: {
    distanceKm: number;
    pointCount: number;
    elevationGainM: number;
    hasElevation: boolean;
  };
}

interface Payload {
  dataSource: 'demo' | 'database';
  /** 演示模式：产品给「演示模式下没有轨迹数据」空态 */
  demo: boolean;
  /** 有库但没用户：产品给「请先登录」空态 */
  needsLogin: boolean;
  points: PanelProps['points'];
  rawCount: number;
  usable: UsableRoute[];
  /** 所有带 route_geojson 的会话数（含没有可用经纬度点的） */
  sessionCount: number;
  totalDistanceKm: number;
  withElevation: number;
  sportBreakdown: Array<{ code: string; count: number }>;
}

/** 与产品页同一个常量（产品从 `route-geo` import，这里也 import 同一份） */
const MAX_SESSIONS = 200;

export function MapPage() {
  const { data, loading, error, reload } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/workout-plans/map'),
    [],
  );

  /* ① 加载/错误态：产品由 Suspense 承担，这里必须自己给 */
  if (error) {
    return <ErrorState what="轨迹数据没取到" detail={error} onRetry={reload} />;
  }
  if (loading && !data) {
    return (
      <div className="flex flex-col gap-3" aria-busy="true" aria-label="正在加载轨迹">
        <CardSkeleton lines={1} />
        <CardSkeleton lines={4} />
      </div>
    );
  }

  if (!data) {
    return <ErrorState what="轨迹数据没取到" detail="接口没有返回数据" onRetry={reload} />;
  }

  const {
    demo,
    needsLogin,
    points,
    rawCount,
    usable,
    sessionCount,
    totalDistanceKm,
    withElevation,
    sportBreakdown,
  } = data;

  /*
   * ② 演示 / 未登录：产品是「登录后才能读取你的运动轨迹」+「去登录」按钮。
   *
   * ⚠️ 产品那条分支给的是 `actionHref="/login"`。本地 App 自用场景
   * `REQUIRE_LOGIN=false`，走不到这一支；但万一走到，`/login` 在 App 里
   * 是注册过的（`routes/entry.routes.tsx`），所以这次**照抄产品**，
   * 不再像改版前那样换成「重试」—— 换掉的理由（"没有 /login 路由"）已经过期。
   */
  if (demo) {
    return (
      <MapShell
        maxSessions={MAX_SESSIONS}
        canvas={
          <EmptyCanvas
            title="演示模式下没有轨迹数据"
            hint="接上数据库并同步手环后，跑步与骑行会自动画成线。"
          />
        }
        footer={<ImportCard />}
      />
    );
  }

  if (needsLogin) {
    return (
      <MapShell
        maxSessions={MAX_SESSIONS}
        canvas={<EmptyCanvas title="请先登录" hint="登录后才能读取你的运动轨迹。" />}
        footer={<ImportCard />}
      />
    );
  }

  /* ---------------- 画布 ---------------- */

  const canvas =
    points.length > 0 ? (
      <HeatmapPanel
        points={points}
        rawCount={rawCount}
        sessionCount={usable.length}
        totalDistanceKm={round(totalDistanceKm, 1)}
      />
    ) : (
      <EmptyCanvas
        title="还没有带轨迹的运动"
        hint="带 GPS 的记录才会画成线。导入一个 .gpx / .fit 文件，或从手环同步一次户外跑步。"
      />
    );

  /* ---------------- 总览 ---------------- */

  const summary =
    usable.length > 0 ? (
      <section aria-labelledby="map-summary-heading">
        <div className="wk-sechead">
          <h3 id="map-summary-heading">轨迹总览</h3>
          <span className="wk-sechead-tail">{usable.length} 条线</span>
        </div>
        <div className="wk-card p-4">
          <div className="grid grid-cols-3 gap-3">
            <NumberStat label="带轨迹运动" value={usable.length} unit="次" size="sm" tone="burn" />
            <NumberStat
              label="轨迹总里程"
              value={formatDistanceKm(totalDistanceKm, 1)}
              unit="km"
              size="sm"
              tone="burn"
            />
            <NumberStat label="含海拔" value={withElevation} unit="次" size="sm" tone="kcal" />
          </div>
          <MetaRow
            className="mt-3"
            items={sportBreakdown.map((row) => `${getSportLabel(row.code)} ${row.count} 次`)}
          />
        </div>
      </section>
    ) : null;

  /* ---------------- 列表 ---------------- */

  const list =
    sessionCount === 0 ? null : usable.length === 0 ? (
      <InlineNote tone="warning">有 {sessionCount} 条记录没有可用的经纬度点</InlineNote>
    ) : (
      <section aria-labelledby="map-list-heading">
        <div className="wk-sechead">
          <h3 id="map-list-heading">轨迹记录</h3>
          <Link
            href="/workouts/all"
            className="ml-auto inline-flex min-h-tap items-center gap-0.5 text-75 font-bold text-key"
          >
            全部运动
            <ChevronRight className="h-3 w-3" strokeWidth={2.4} aria-hidden />
          </Link>
        </div>
        <div className="wk-card px-4 py-1">
          <ul className="divide-y divide-line-soft">
            {usable.slice(0, 20).map((session) => {
              /* 唯一的数据差异：产品在这里 `routeStats(session.points)`，
                 本页用接口算好的结果（同一份 `route-geo` 模块，只是算在服务端） */
              const stats = session.stats;
              return (
                <li key={session.id}>
                  <Link
                    href={`/workouts/${session.id}`}
                    className="flex min-h-tap items-center justify-between gap-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-200 font-semibold text-ink">
                        <Route className="h-3.5 w-3.5 shrink-0 text-key" strokeWidth={2} aria-hidden />
                        {getSportLabel(session.sportType)}
                      </p>
                      <MetaRow
                        items={[
                          session.startAt.slice(0, 10),
                          `${formatDistanceKm(stats.distanceKm || session.distanceKm)} km`,
                          `${stats.pointCount} 点`,
                          stats.hasElevation ? `爬升 ${stats.elevationGainM} m` : null,
                        ]}
                      />
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </section>
    );

  return (
    <MapShell
      maxSessions={MAX_SESSIONS}
      canvas={canvas}
      summary={summary}
      footer={<ImportCard />}
      list={list}
    />
  );
}
