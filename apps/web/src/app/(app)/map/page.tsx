/**
 * 轨迹地图（`/map` · 2026-11 改版 v3）
 *
 * ## 这一页在改版前的问题（实测）
 *
 * 库里 21 条室外运动、**0 条带 GPS 轨迹**（`route_geojson` 全为空）。
 * 于是页面上只剩一张「还没有带轨迹的运动」的空态卡 —— 空态还套在 `Card` 里，
 * 卡里再套卡，双层圆角。整页 `<main>` 的 innerText 只有 97 个字符，
 * 连 e2e 的「> 100 字符」门槛都过不去。
 *
 * ## 改版后：空的时候也要是一张"页面"，不是一张便条
 *
 *   ① **地图画布** —— 永远在。有轨迹时是热力图本体；没有时是一个点阵背景 + 一句提示，
 *      视觉上仍然是"一张地图"，而不是"一块空白"。这很重要：用户点「地图」
 *      想看的是地图，看到的却是一行字，会觉得功能没做。
 *   ② 轨迹总览（有数据才出现）
 *   ③ **导入轨迹文件** —— 从 `/workouts/import` 提到这里。
 *      用户要的是"把跑步机/GPS 文件变成地图上的线"，这是**这一页的动作**，
 *      不是和「计划」「统计」并列的一个浏览维度（所以二级导航那格让给了手环）。
 *   ④ 轨迹记录列表
 *
 * ## 页面骨架在 `features/map/map-shell.tsx`
 *
 * `MapShell` / `EmptyCanvas` / `ImportCard` 全部抽到 `features/map/map-shell.tsx`，
 * 因为手机端（`apps/android-app`）要渲染**同一套外壳** —— 抽出去之后两边只各写
 * "取数 + 填槽"，不会像改版前那样手机端停在旧版面。
 *
 * `HeatmapPanel` 仍然只在这个文件里懒加载：它是真·3D/WebGL 组件（80KB+），
 * 空态时必须完全不挂载。
 */

import Link from 'next/link';
import { ChevronRight, Route } from 'lucide-react';
import { formatDistanceKm } from '@ash/core/format/index';
import { getSportLabel } from '@ash/core/domain/index';
import { round } from '@ash/core/units/index';
import { Button, InlineNote, MetaRow, NumberStat } from '@ash/ui';
import { HeatmapPanel } from '@/features/map/heatmap-panel';
import { EmptyCanvas, ImportCard, MapShell } from '@/features/map/map-shell';
import {
  HEATMAP_MAX_SESSIONS,
  normalizeRoute,
  routeStats,
  toHeatmapPoints,
  type HeatmapSession,
} from '@/features/map/route-geo';
import { resolveUserId } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

export default async function MapPage() {
  /* ---------- 演示 / 未登录：仍然给完整页面结构，只是画布上是提示 ---------- */

  if (currentDataSource() === 'demo') {
    return (
      <MapShell
        maxSessions={HEATMAP_MAX_SESSIONS}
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

  const userId = await resolveUserId();
  if (userId == null) {
    return (
      <MapShell
        maxSessions={HEATMAP_MAX_SESSIONS}
        canvas={<EmptyCanvas title="请先登录" hint="登录后才能读取你的运动轨迹。" />}
        footer={
          <Button asChild block>
            <Link href="/login">去登录</Link>
          </Button>
        }
      />
    );
  }

  const rows = await loadRouteSessions(userId, HEATMAP_MAX_SESSIONS);

  /* ---------------- 归一化 + 汇总 ---------------- */

  const sessions: HeatmapSession[] = rows.map((row) => ({
    id: row.id,
    sportType: row.sportType,
    startAt: row.startAt,
    distanceKm: row.distanceKm,
    points: normalizeRoute(row.routeGeojson),
  }));

  // 只有真正带点的会话才算数（route_geojson 非空不代表里面有坐标）
  const usable = sessions.filter((session) => session.points.length >= 2);
  const { points, rawCount } = toHeatmapPoints(usable);

  // 轨迹实际里程优先（比记录里的 distanceKm 准），没有才回落到会话距离
  let totalDistanceKm = 0;
  let withElevation = 0;
  for (const session of usable) {
    const stats = routeStats(session.points);
    totalDistanceKm += stats.distanceKm > 0 ? stats.distanceKm : (session.distanceKm ?? 0);
    if (stats.hasElevation) withElevation += 1;
  }

  const sportBreakdown = new Map<string, number>();
  for (const session of usable) {
    sportBreakdown.set(session.sportType, (sportBreakdown.get(session.sportType) ?? 0) + 1);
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
        /*
         * 这里是**事实**不是解释：库里确实有 21 次室外记录，但都没有 GPS 坐标。
         * 说清"什么才会出现在这里"，用户才知道该做什么（导入一个 GPX）。
         */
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
            items={[...sportBreakdown.entries()].map(
              ([code, count]) => `${getSportLabel(code)} ${count} 次`,
            )}
          />
        </div>
      </section>
    ) : null;

  /* ---------------- 列表 ---------------- */

  const list =
    sessions.length === 0 ? null : usable.length === 0 ? (
      <InlineNote tone="warning">
        有 {sessions.length} 条运动记录，但都没有可用的经纬度点
      </InlineNote>
    ) : (
      <section aria-labelledby="map-list-heading">
        <div className="wk-sechead">
          <h3 id="map-list-heading">轨迹记录</h3>
          <Link
            href="/workouts/all"
            className="ml-auto inline-flex min-h-tap items-center gap-0.5 text-75 font-semibold text-key"
          >
            全部运动
            <ChevronRight className="h-3 w-3" strokeWidth={2.4} aria-hidden />
          </Link>
        </div>
        <div className="wk-card px-4 py-1">
          <ul className="divide-y divide-line-soft">
            {usable.slice(0, 20).map((session) => {
              const stats = routeStats(session.points);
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
      maxSessions={HEATMAP_MAX_SESSIONS}
      canvas={canvas}
      summary={summary}
      footer={<ImportCard />}
      list={list}
    />
  );
}

/* ------------------------------------------------------------------ */
/* 取数                                                                */
/* ------------------------------------------------------------------ */

interface RouteSessionRow {
  id: number;
  sportType: string;
  startAt: string;
  distanceKm: number | null;
  routeGeojson: unknown;
}

/**
 * 取该用户所有带轨迹的运动会话（规格 §3.1 A6 热力图数据源）。
 *
 * Prisma 客户端动态 import（README §4 数据源约定：未 generate 也不让 dev 崩），
 * 与 `/workouts/[id]` 详情页同一套写法。
 *
 * `take` 限量：历史轨迹点动辄上万，全量拉会把浏览器拖死；
 * `routeGeojson: { not: Prisma.DbNull }` 只排掉 SQL NULL，
 * 空 FeatureCollection 之类由上层 normalizeRoute 过滤掉。
 */
async function loadRouteSessions(userId: number, take: number): Promise<RouteSessionRow[]> {
  const { prisma, Prisma } = await import('@ash/db');

  const rows = await prisma.workoutSession.findMany({
    where: {
      userId: BigInt(userId),
      deletedAt: null,
      routeGeojson: { not: Prisma.DbNull },
    },
    orderBy: { startAt: 'desc' },
    take,
    select: {
      id: true,
      sportType: true,
      startAt: true,
      distanceKm: true,
      routeGeojson: true,
    },
  });

  return rows.map((row) => ({
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt.toISOString(),
    distanceKm: row.distanceKm,
    routeGeojson: row.routeGeojson,
  }));
}
