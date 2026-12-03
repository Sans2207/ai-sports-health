/**
 * 轨迹几何与统计计算
 *
 * 口径与规格 §3.1 A1 / A6 一致：
 *  - 距离用 Haversine 球面距离（不是平面欧氏距离，长距离误差明显）
 *  - 累计爬升要过滤**噪声抖动**：GPS 高程在 ±5m 内乱跳，逐点累加会算出几百米假爬升
 *  - 配速用**移动平均**后再分段：逐点瞬时配速会被 GPS 抖动打碎成几百段
 */

import type { ParsedTrack, TrackFormat, TrackPoint } from './types.ts';

const EARTH_RADIUS_M = 6371008.8;
/** 高程抖动阈值（米）：小于这个幅度的变化当作噪声，不计入爬升 */
export const ELEVATION_NOISE_THRESHOLD_M = 3;
/** 配速平滑窗口（个点） */
export const PACE_SMOOTH_WINDOW = 5;

/** 两点间球面距离（米） */
export function haversineDistanceM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 累计距离（米），逐点累加 */
export function totalDistanceM(points: TrackPoint[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += haversineDistanceM(points[i - 1]!, points[i]!);
  }
  return sum;
}

/**
 * 累计爬升 / 下降（米）。
 *
 * 做法：维护一个"锚点"，只有当高程相对锚点变化超过阈值时才更新锚点并累加。
 * 这比逐点比较相邻差值稳得多，能过滤 GPS 高程噪声。
 */
export function elevationChange(
  points: TrackPoint[],
  thresholdM = ELEVATION_NOISE_THRESHOLD_M,
): { gain: number; loss: number } {
  let gain = 0;
  let loss = 0;
  let anchor: number | null = null;

  for (const point of points) {
    if (point.ele == null) continue;
    if (anchor == null) {
      anchor = point.ele;
      continue;
    }
    const delta = point.ele - anchor;
    if (Math.abs(delta) < thresholdM) continue;

    if (delta > 0) gain += delta;
    else loss += -delta;
    anchor = point.ele;
  }

  return { gain: Math.round(gain), loss: Math.round(loss) };
}

/** 逐段距离与用时，算出每段配速（秒/公里），无时间戳的点用 null 占位 */
export function segmentPacesSecPerKm(points: TrackPoint[]): Array<number | null> {
  const out: Array<number | null> = [];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;

    const distKm = haversineDistanceM(prev, curr) / 1000;
    if (distKm <= 0) {
      out.push(null);
      continue;
    }

    if (prev.timeMs == null || curr.timeMs == null) {
      out.push(null);
      continue;
    }

    const dtS = (curr.timeMs - prev.timeMs) / 1000;
    out.push(dtS > 0 ? dtS / distKm : null);
  }

  return out;
}

/** 配速滑动平均（规格要求的"分段配速"前置处理） */
export function smoothSeries(values: Array<number | null>, window = PACE_SMOOTH_WINDOW): Array<number | null> {
  const out: Array<number | null> = [];

  for (let i = 0; i < values.length; i++) {
    const from = Math.max(0, i - Math.floor(window / 2));
    const to = Math.min(values.length, i + Math.floor(window / 2) + 1);

    const slice = values.slice(from, to).filter((v): v is number => v != null);
    out.push(slice.length === 0 ? null : slice.reduce((a, b) => a + b, 0) / slice.length);
  }

  return out;
}

/** 轨迹时长（秒）：优先用首尾时间戳，缺失时回退到分段累计 */
export function trackDurationS(points: TrackPoint[]): number | null {
  const first = points.find((p) => p.timeMs != null);
  const last = [...points].reverse().find((p) => p.timeMs != null);

  if (first?.timeMs != null && last?.timeMs != null && last.timeMs > first.timeMs) {
    return Math.round((last.timeMs - first.timeMs) / 1000);
  }

  // 没有时间戳：只统计有时间的相邻点对
  let sum = 0;
  let counted = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    if (prev.timeMs == null || curr.timeMs == null) continue;
    const dt = (curr.timeMs - prev.timeMs) / 1000;
    if (dt > 0) {
      sum += dt;
      counted += 1;
    }
  }

  return counted > 0 ? Math.round(sum) : null;
}

/** 平均心率与最大心率 */
export function heartRateStats(points: TrackPoint[]): { avg: number | null; max: number | null } {
  const values = points.map((p) => p.hr).filter((v): v is number => typeof v === 'number' && v > 0);
  if (values.length === 0) return { avg: null, max: null };

  return {
    avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    max: Math.max(...values),
  };
}

/** 最高速度（km/h）：只在相邻点都有时间戳且距离合理时统计 */
export function maxSpeedKmh(points: TrackPoint[]): number | null {
  let best: number | null = null;

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    if (prev.timeMs == null || curr.timeMs == null) continue;

    const dtS = (curr.timeMs - prev.timeMs) / 1000;
    if (dtS <= 0) continue;

    const distKm = haversineDistanceM(prev, curr) / 1000;
    // 间隔过长多半是丢点导致，算出来的"速度"没有意义
    if (dtS > 30) continue;

    const speed = distKm / (dtS / 3600);
    if (best == null || speed > best) best = speed;
  }

  return best == null ? null : Math.round(best * 10) / 10;
}

/**
 * 由轨迹点汇总出完整的 ParsedTrack。
 * 所有格式的解析器都把点抽出来之后调这个函数，保证**统计口径完全一致**。
 */
export function summarizeTrack(
  points: TrackPoint[],
  format: TrackFormat,
  name: string | null,
  warnings: string[] = [],
): ParsedTrack {
  const distanceM = totalDistanceM(points);
  const durationS = trackDurationS(points);
  const { gain, loss } = elevationChange(points);
  const hr = heartRateStats(points);

  const warningsOut = [...warnings];
  if (points.length > 0 && points.every((p) => p.timeMs == null)) {
    warningsOut.push('这个文件里没有时间信息，配速与速度是按距离均摊估算的');
  }
  if (points.length > 0 && points.every((p) => p.ele == null)) {
    warningsOut.push('这个文件里没有海拔信息，无法绘制海拔剖面');
  }

  return {
    format,
    name,
    points,
    distanceKm: Math.round((distanceM / 1000) * 100) / 100,
    durationS,
    elevationGainM: gain,
    elevationLossM: loss,
    avgPaceSecPerKm: durationS != null && distanceM > 0 ? Math.round(durationS / (distanceM / 1000)) : null,
    maxSpeedKmh: maxSpeedKmh(points),
    avgHr: hr.avg,
    maxHr: hr.max,
    warnings: warningsOut,
  };
}

/**
 * 抽稀轨迹点。
 *
 * 规格 §A6 要求「超 3000 个轨迹点时先弹确认再渲染」——
 * 确认之后就用这个函数均匀抽稀，保证地图不卡。
 * 用的是**等索引抽稀**而不是道格拉斯-普克（Douglas-Peucker）：实现简单、
 * 保留原始顺序、结果可复现。
 */
export function downsampleTrack(points: TrackPoint[], maxPoints: number): TrackPoint[] {
  if (maxPoints <= 0 || points.length <= maxPoints) return points;

  const step = points.length / maxPoints;
  const out: TrackPoint[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const index = Math.min(points.length - 1, Math.floor(i * step));
    const point = points[index];
    if (point) out.push(point);
  }
  // 终点必须保留，否则"终点"标记会消失
  const last = points[points.length - 1];
  if (last && out[out.length - 1] !== last) out.push(last);

  return out;
}

/** 判断是否需要提示用户确认（规格 §A6 的 3000 点门槛） */
export function needsRenderConfirmation(pointCount: number, threshold = 3000): boolean {
  return pointCount > threshold;
}

/** 轨迹点转 GeoJSON FeatureCollection 的 LineString（存进 route_geojson 列） */
export function trackToGeoJson(points: TrackPoint[]): {
  type: 'FeatureCollection';
  features: Array<{
    type: 'Feature';
    geometry: { type: 'LineString'; coordinates: Array<[number, number, number?]> };
    properties: Record<string, unknown>;
  }>;
} {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'LineString',
          // GeoJSON 顺序是 [经度, 纬度, 海拔]，别写反
          coordinates: points.map((p) =>
            p.ele == null ? [p.lng, p.lat] : [p.lng, p.lat, p.ele],
          ),
        },
        properties: {
          pointCount: points.length,
          hasElevation: points.some((p) => p.ele != null),
          hasTime: points.some((p) => p.timeMs != null),
        },
      },
    ],
  };
}

/** 轨迹点的经纬度包围盒（地图自动 fitBounds 用） */
export function boundsOf(
  points: TrackPoint[],
): { south: number; west: number; north: number; east: number } | null {
  if (points.length === 0) return null;

  let south = Number.POSITIVE_INFINITY;
  let west = Number.POSITIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;

  for (const p of points) {
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
    west = Math.min(west, p.lng);
    east = Math.max(east, p.lng);
  }

  return { south, west, north, east };
}