/**
 * `GET /api/mobile/workout-plans/map` —— `/map`（全局热力图）的**整页数据**。
 *
 * 这个路由存在的唯一理由：产品页 `app/(app)/map/page.tsx` 是 Server Component，
 * 它把「取 route_geojson → 归一化 → 算里程/爬升 → 抽稀成热力点」全在服务端做完，
 * 只把结果交给客户端组件。手机端要复刻同一份界面，就必须拿到**同一批结果**，
 * 否则要么把十几 MB 的原始 GeoJSON 塞给 WebView，要么在手机上重写一套算法
 * （那就是两个口径，早晚不一致）。
 *
 * 因此本路由逐行复制页面里那段计算，并调用**同一个模块**
 * `@/features/map/route-geo`（`normalizeRoute` / `routeStats` / `toHeatmapPoints`）。
 * 返回的字段形状刻意与页面 `return (...)` 里用到的变量一一对应
 * （`points / rawCount / usable / sessionCount / totalDistanceKm / withElevation / sportBreakdown`），
 * 这样本地页面可以**逐字照抄页面的 JSX**，只把 `routeStats(session.points)`
 * 换成服务端已算好的 `session.stats`。
 *
 * ⚠️ `usable` 里每一行都带 `stats`（里程/点数/爬升），不是只给前 20 条：
 * 页面是 `usable.slice(0, 20)` 在渲染时切，这里保持"全量给、前端切"，
 * 免得把 `20` 这个数字抄成两份。
 */

import type { HeatmapPoint, HeatmapSession } from '@/features/map/route-geo';
import {
  HEATMAP_MAX_SESSIONS,
  normalizeRoute,
  routeStats,
  toHeatmapPoints,
} from '@/features/map/route-geo';
import { guarded, ok } from '@/lib/api';
import { resolveUserId } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RouteSessionRow {
  id: number;
  sportType: string;
  startAt: string;
  distanceKm: number | null;
  routeGeojson: unknown;
}

/** 一条可用轨迹：会话字段 + `routeStats()` 的结果（页面里现算，这里预算好） */
export interface MapUsableRoute {
  id: number;
  sportType: string;
  /** ISO 字符串；页面用 `startAt.slice(0, 10)` 显示日期 */
  startAt: string;
  distanceKm: number | null;
  stats: {
    distanceKm: number;
    pointCount: number;
    elevationGainM: number;
    hasElevation: boolean;
  };
}

export interface MapPayload {
  dataSource: 'demo' | 'database';
  /** 演示模式：页面给「演示模式下没有轨迹数据」空态 */
  demo: boolean;
  /** 有库但没有用户：页面给「请先登录」空态 */
  needsLogin: boolean;
  /** 热力点（页面 `points.length > 0` 才画地图） */
  points: HeatmapPoint[];
  /** 抽稀前的原始点数（地图面板上「x / y 点」那行） */
  rawCount: number;
  /** 真正能画的会话（页面 `usable`），已带 stats */
  usable: MapUsableRoute[];
  /** 所有带 route_geojson 的会话数（含没有可用经纬度点的）→ 页面的 `sessions.length` */
  sessionCount: number;
  /** 未取整：页面自己 `round(totalDistanceKm, 1)` / `formatDistanceKm(..., 1)` */
  totalDistanceKm: number;
  withElevation: number;
  /** 每种运动各几条；文案由客户端 `getSportLabel()` 生成 */
  sportBreakdown: Array<{ code: string; count: number }>;
}

const EMPTY: Omit<MapPayload, 'dataSource' | 'demo' | 'needsLogin'> = {
  points: [],
  rawCount: 0,
  usable: [],
  sessionCount: 0,
  totalDistanceKm: 0,
  withElevation: 0,
  sportBreakdown: [],
};

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const dataSource = currentDataSource();

    /* ---------- 页面里的两个提前返回，判据与顺序逐字一致 ---------- */
    if (dataSource === 'demo') {
      return ok<MapPayload>({ dataSource, demo: true, needsLogin: false, ...EMPTY });
    }

    const userId = await resolveUserId();
    if (userId == null) {
      return ok<MapPayload>({ dataSource, demo: false, needsLogin: true, ...EMPTY });
    }

    const rows = await loadRouteSessions(userId, HEATMAP_MAX_SESSIONS);

    /* ---------------- 归一化 + 汇总（与页面逐行一致） ---------------- */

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
    const usableRoutes: MapUsableRoute[] = [];
    for (const session of usable) {
      const stats = routeStats(session.points);
      totalDistanceKm += stats.distanceKm > 0 ? stats.distanceKm : (session.distanceKm ?? 0);
      if (stats.hasElevation) withElevation += 1;
      usableRoutes.push({
        id: session.id,
        sportType: session.sportType,
        startAt: session.startAt,
        distanceKm: session.distanceKm,
        stats: {
          distanceKm: stats.distanceKm,
          pointCount: stats.pointCount,
          elevationGainM: stats.elevationGainM,
          hasElevation: stats.hasElevation,
        },
      });
    }

    const sportBreakdown = new Map<string, number>();
    for (const session of usable) {
      sportBreakdown.set(session.sportType, (sportBreakdown.get(session.sportType) ?? 0) + 1);
    }

    return ok<MapPayload>({
      dataSource,
      demo: false,
      needsLogin: false,
      points,
      rawCount,
      usable: usableRoutes,
      sessionCount: sessions.length,
      totalDistanceKm,
      withElevation,
      sportBreakdown: [...sportBreakdown.entries()].map(([code, count]) => ({ code, count })),
    });
  });
}

/**
 * 取该用户所有带轨迹的运动会话（规格 §3.1 A6 热力图数据源）。
 *
 * Prisma 客户端动态 import（README §4 数据源约定：未 generate 也不让 dev 崩）。
 * `take` 限量：历史轨迹点动辄上万，全量拉会把浏览器拖死；
 * `routeGeojson: { not: Prisma.DbNull }` 只排掉 SQL NULL，
 * 空 FeatureCollection 之类由上层 `normalizeRoute` 过滤掉。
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