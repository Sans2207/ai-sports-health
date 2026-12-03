/**
 * 轨迹数据归一化与派生计算（规格 §3.1 A6「路线地图与轨迹」）
 *
 * 这一层是**纯函数**、不依赖 Leaflet / React，因此：
 *  - Server Component 可以在服务端算好再传给客户端组件；
 *  - 同一份口径不会在地图、剖面、热力图三处各写一遍。
 *
 * 计算口径全部来自 packages/core（`getPace` / `formatPace` / `formatDistanceKm` /
 * `getSpeed` / `round` / `safeDivide` / `clamp`），这里只做「形状归一 + 组装」。
 */

import { clamp, getPace, getSpeed, round, safeDivide } from '@ash/core/units/index';

/* ------------------------------------------------------------------ */
/* 类型                                                                */
/* ------------------------------------------------------------------ */

/** 归一化后的轨迹点 */
export interface RoutePoint {
  lat: number;
  lng: number;
  /** 海拔（米）；无海拔数据为 null */
  ele: number | null;
  /** 采集时刻（毫秒）；无时间戳为 null */
  timeMs: number | null;
}

export interface RouteStats {
  /** 点数 */
  pointCount: number;
  /** 累计距离（km，按 Haversine 累加） */
  distanceKm: number;
  /** 爬升（米）：相邻点海拔差为正的部分求和 */
  elevationGainM: number;
  /** 下降（米） */
  elevationLossM: number;
  /** 最高海拔 / 最低海拔（米），无海拔数据为 null */
  maxEleM: number | null;
  minEleM: number | null;
  /** 是否有海拔数据（决定剖面图渲不渲染） */
  hasElevation: boolean;
}

/* ------------------------------------------------------------------ */
/* 归一化                                                              */
/* ------------------------------------------------------------------ */

/**
 * 把数据库里 `workout_session.route_geojson` 的两种形状统一成 `RoutePoint[]`。
 *
 * ⚠️ 必须兼容两种形状（规格 A6 的「GPX 导入」与手写/外部接口写进来的数据形状不同）：
 *
 *   形状 A —— GeoJSON FeatureCollection / Feature / 几何体：
 *     {
 *       "type": "FeatureCollection",
 *       "features": [
 *         { "type": "Feature", "properties": { "ele": 42.1 }, "geometry": { "type": "LineString",
 *           "coordinates": [[116.39, 39.90, 42.1], ...] } }
 *       ]
 *     }
 *     —— 坐标顺序是 **GeoJSON 规范：[经度, 纬度, (海拔)]**，海拔也可放在 properties.ele
 *
 *   形状 B —— 裸数组：
 *     [ [116.39, 39.90, 42.1], ... ]          ← 数组的数组，按 GeoJSON 顺序
 *     [ { "lat": 39.90, "lng": 116.39, "ele": 42.1 }, ... ]   ← 对象数组，本项目内部形状
 *     [ { "latitude": 39.90, "longitude": 116.39 }, ... ]     ← GPX 解析器常见的字段名
 *
 * 无法识别的输入一律返回空数组，调用方据此渲染空态（规格 §11.4：不做白屏）。
 */
export function normalizeRoute(raw: unknown): RoutePoint[] {
  const out: RoutePoint[] = [];

  const pushPoint = (lng: unknown, lat: unknown, ele: unknown, timeMs: unknown) => {
    const lngNum = toFiniteNumber(lng);
    const latNum = toFiniteNumber(lat);
    if (lngNum == null || latNum == null) return;
    // 经纬度合法性：|lat| ≤ 90，|lng| ≤ 180
    if (Math.abs(latNum) > 90 || Math.abs(lngNum) > 180) return;
    out.push({
      lat: latNum,
      lng: lngNum,
      ele: toFiniteNumber(ele),
      timeMs: toFiniteNumber(timeMs),
    });
  };

  /** 处理一个「坐标项」：number[] | {lat,lng} | {latitude,longitude} | [lng,lat,ele,time] */
  const pushCoord = (coord: unknown, fallback?: { ele: unknown; timeMs: unknown }) => {
    if (Array.isArray(coord)) {
      // GeoJSON 顺序：[经度, 纬度, (海拔), (时间戳秒)]
      pushPoint(coord[0], coord[1], coord[2] ?? fallback?.ele, toEpochMs(coord[3]));
      return;
    }
    if (coord && typeof coord === 'object') {
      const obj = coord as Record<string, unknown>;
      const lat = obj.lat ?? obj.latitude ?? obj.Lat ?? obj.Latitude;
      const lng = obj.lng ?? obj.lon ?? obj.long ?? obj.longitude ?? obj.Lon ?? obj.Lng;
      pushPoint(lng, lat, obj.ele ?? obj.elevation ?? obj.alt ?? obj.altitude ?? fallback?.ele, obj.timeMs ?? obj.timestamp ?? obj.time ?? fallback?.timeMs);
    }
  };

  const pushGeometry = (geometry: unknown) => {
    if (!geometry || typeof geometry !== 'object') return;
    const g = geometry as Record<string, unknown>;
    const coords = g.coordinates;
    if (!Array.isArray(coords)) return;
    switch (g.type) {
      case 'Point':
        pushCoord(coords);
        break;
      case 'MultiPoint':
      case 'LineString':
        for (const coord of coords) pushCoord(coord);
        break;
      case 'MultiLineString':
      case 'Polygon':
        // 多段 / 带环：逐层展开（环的首尾闭合点会重复，但按相邻点处理时距离为 0，不影响结果）
        for (const line of coords) if (Array.isArray(line)) for (const coord of line) pushCoord(coord);
        break;
      case 'MultiPolygon':
        for (const poly of coords) {
          if (!Array.isArray(poly)) continue;
          for (const ring of poly) if (Array.isArray(ring)) for (const coord of ring) pushCoord(coord);
        }
        break;
      default:
        break;
    }
  };

  if (Array.isArray(raw)) {
    // 形状 B：裸数组
    for (const item of raw) pushCoord(item);
    return out;
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type : '';

    if (type === 'FeatureCollection' && Array.isArray(obj.features)) {
      for (const feature of obj.features) pushFeature(feature);
      return out;
    }
    if (type === 'Feature') {
      pushFeature(raw);
      return out;
    }
    // 没有 type 但有 geometry：按 Feature 处理（容错）
    if (obj.geometry) {
      pushFeature(raw);
      return out;
    }
    if (Array.isArray(obj.coordinates)) {
      pushGeometry(raw);
      return out;
    }
    // { points: [...] } 这类包装写法
    if (Array.isArray(obj.points)) {
      for (const item of obj.points) pushCoord(item);
      return out;
    }
  }

  return out;

  function pushFeature(feature: unknown) {
    if (!feature || typeof feature !== 'object') return;
    const f = feature as Record<string, unknown>;
    const props = (f.properties && typeof f.properties === 'object' ? f.properties : {}) as Record<string, unknown>;
    const fallback = { ele: props.ele ?? props.elevation ?? props.alt, timeMs: props.timeMs ?? props.time };
    if (f.geometry) {
      const geometry = f.geometry as Record<string, unknown>;
      const coords = geometry.coordinates;
      // 几何体里所有点共用同一份 properties 兜底（GPX 转出来常常只在 properties 上放 ele）
      if (Array.isArray(coords) && Array.isArray(coords[0])) {
        for (const coord of coords) pushCoord(coord, fallback);
      } else {
        pushGeometry(geometry);
      }
      return;
    }
    // 也可能是 { type:'Feature', points:[...] } 的自造形状
    if (Array.isArray(f.points)) for (const item of f.points) pushCoord(item, fallback);
  }
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 时间戳：数字按「毫秒或秒」自适应（> 1e11 视为已是毫秒），ISO 字符串直接解析 */
function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e11 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 几何量与派生统计                                                     */
/* ------------------------------------------------------------------ */

const EARTH_RADIUS_M = 6371008.8; // IUGG 平均地球半径（米）

/** 两点大圆距离（米）—— Haversine */
export function haversineMeters(a: RoutePoint, b: RoutePoint): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLng = (b.lng - a.lng) * toRad;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 轨迹外包框；点数为 0 时返回 null */
export function routeBounds(points: RoutePoint[]): { minLat: number; maxLat: number; minLng: number; maxLng: number } | null {
  if (points.length === 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  return { minLat, maxLat, minLng, maxLng };
}

/** 轨迹总览统计（距离 / 爬升 / 极值）；点不足 2 个时距离为 0 */
export function routeStats(points: RoutePoint[]): RouteStats {
  let meters = 0;
  let gain = 0;
  let loss = 0;
  let maxEle: number | null = null;
  let minEle: number | null = null;

  for (let i = 0; i < points.length; i += 1) {
    const point = points[i]!;
    if (point.ele != null) {
      if (maxEle == null || point.ele > maxEle) maxEle = point.ele;
      if (minEle == null || point.ele < minEle) minEle = point.ele;
    }
    if (i === 0) continue;
    const prev = points[i - 1]!;
    meters += haversineMeters(prev, point);
    const dEle = point.ele != null && prev.ele != null ? point.ele - prev.ele : 0;
    if (dEle > 0) gain += dEle;
    else loss += -dEle;
  }

  // 海拔数据有效性：至少 2 个点带 ele 才认为能画剖面（一个点画不出起伏）
  const eleCount = points.reduce((sum, p) => sum + (p.ele != null ? 1 : 0), 0);

  return {
    pointCount: points.length,
    distanceKm: round(meters / 1000, 3),
    elevationGainM: Math.round(gain),
    elevationLossM: Math.round(loss),
    maxEleM: maxEle == null ? null : Math.round(maxEle),
    minEleM: minEle == null ? null : Math.round(minEle),
    hasElevation: eleCount >= 2,
  };
}

/* ------------------------------------------------------------------ */
/* 配速分段                                                            */
/* ------------------------------------------------------------------ */

/**
 * 配速分档（秒/km）。数值越**小**越快。
 * 阈值参考跑步常用强度分档（轻松跑 / 巡航 / 节奏跑 / 间歇 / 冲刺），
 * 用 `getPace` 算出的秒/km 直接比对这些上限。
 */
export const PACE_BANDS = [
  { id: 'sprint', label: '冲刺', maxSecKm: 270, tone: 'danger' as const, desc: '< 4:30 /km' },
  { id: 'interval', label: '间歇', maxSecKm: 300, tone: 'kcal' as const, desc: '4:30–5:00 /km' },
  { id: 'tempo', label: '节奏', maxSecKm: 330, tone: 'key' as const, desc: '5:00–5:30 /km' },
  { id: 'steady', label: '巡航', maxSecKm: 390, tone: 'burn' as const, desc: '5:30–6:30 /km' },
  { id: 'easy', label: '轻松', maxSecKm: Infinity, tone: 'intake' as const, desc: '> 6:30 /km' },
];

export type PaceBandId = (typeof PACE_BANDS)[number]['id'];

export interface PaceSegment {
  bandId: PaceBandId;
  /** 该段落在折线里的下标区间（含首含尾） */
  fromIndex: number;
  toIndex: number;
  /** 该段距离（km） */
  distanceKm: number;
  /** 该段用时（秒） */
  durationS: number;
  /** 该段配速（秒/km），由 getPace 算出 */
  paceSecKm: number | null;
}

/** 把配速落到某一档；无配速（静止段 / 距离为 0）落到 id=null */
export function paceBandOf(paceSecKm: number | null): (typeof PACE_BANDS)[number] | null {
  if (paceSecKm == null || !Number.isFinite(paceSecKm) || paceSecKm <= 0) return null;
  return PACE_BANDS.find((band) => paceSecKm < band.maxSecKm) ?? PACE_BANDS[PACE_BANDS.length - 1]!;
}

/**
 * 配速平滑窗口（单位：条小段）。
 *
 * GPS 逐点配速天然抖动——定位误差、信号丢失、人为的一两个坏点，
 * 都会让相邻小段的配速差出几十秒，直接分档会把一条完整轨迹切成上百个碎段
 * （实测 400 点的匀速环线会切出 200+ 段，图上一片"碎钻"，完全读不出跑法）。
 * 所以分档前先用「前后各取一半窗口」的距离与用时求滑动平均配速：
 * 窗口 5 条时，抖动被抹平，真实的配速变化（爬坡、进入节奏段）仍然保留。
 */
const PACE_SMOOTH_WINDOW = 5;

/**
 * 一段配速分区的最短距离（km）。
 *
 * 配速恰好压在档位边界上时（比如 5:00 上下摆动），会切出一堆几米长的碎段：
 * 图上看不见，却把"共 N 个配速分段"这个数字撑得很虚。
 * 短于这个长度的段一律并入前一段（保持时间顺序），颜色也跟着前段。
 */
const MIN_SEGMENT_KM = 0.05;

/** 滑动平均配速（秒/km）；窗口内无有效配速时返回 null */
function smoothedPace(
  legs: Array<{ meters: number; seconds: number | null }>,
  index: number,
): number | null {
  const half = Math.floor(PACE_SMOOTH_WINDOW / 2);
  const from = Math.max(0, index - half);
  const to = Math.min(legs.length - 1, index + half);

  let meters = 0;
  let seconds = 0;
  let usable = 0;
  for (let i = from; i <= to; i += 1) {
    meters += legs[i]!.meters;
    seconds += legs[i]!.seconds ?? 0;
    if (legs[i]!.seconds != null) usable += 1;
  }
  if (usable === 0 || meters <= 0) return null;
  // 距离与用时都做区间合计后再求比值，等价于"这段的平均速度"，
  // 不需要对每条小段的配速取算术平均（后者会被极短小段带偏）
  return getPace(meters / 1000, seconds);
}

/**
 * 按配速分段：把轨迹切成若干「同档连续段」，每段带距离、时长与平均配速。
 *
 * 配速的来源（按优先级）：
 *  1. 点带时间戳 → 逐点速度再换算成配速（真实）；
 *  2. 没有时间戳，但会话有总时长与总距离 → 按时长在点间均摊（估算，页面会标注"估算"）。
 *
 * 两者都会先过 <PACE_SMOOTH_WINDOW> 的滑动平均再分档，原因见上面的注释。
 * 速度 → 配速用 core 的 `getSpeed` / `getPace`，不在这里重写公式。
 */
export function paceSegments(
  points: RoutePoint[],
  fallback?: { durationS: number | null; distanceKm: number | null },
): PaceSegment[] {
  if (points.length < 2) return [];

  // 1) 算每一小段的距离（米）与用时（秒）
  const legs: Array<{ meters: number; seconds: number | null }> = [];
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const meters = haversineMeters(prev, cur);
    let seconds: number | null = null;
    if (cur.timeMs != null && prev.timeMs != null) {
      const delta = (cur.timeMs - prev.timeMs) / 1000;
      if (delta > 0 && delta < 3600) seconds = delta;
    }
    legs.push({ meters, seconds });
  }

  const hasTimestamps = legs.some((leg) => leg.seconds != null);
  const allMeters = legs.reduce((sum, leg) => sum + leg.meters, 0);

  // 没有时间戳时按时长均摊：先把总时长按里程比例摊到每一小段
  if (!hasTimestamps && fallback?.durationS != null && fallback.durationS > 0 && allMeters > 0) {
    for (const leg of legs) leg.seconds = (leg.meters / allMeters) * fallback.durationS;
  }

  // 2) 逐段算配速 → 分档 → 合并同档连续段
  const segments: PaceSegment[] = [];
  let current: PaceSegment | null = null;

  for (const [index, leg] of legs.entries()) {
    const pointIndex = index + 1; // legs[0] 对应 points[1]
    const legKm = leg.meters / 1000;
    // 分档用滑动平均配速（抹掉 GPS 抖动），里程为 0 的段（原地停留）不切段
    const pace = smoothedPace(legs, index);
    const band = paceBandOf(pace);

    if (band == null) continue;

    if (current && current.bandId === band.id) {
      current.toIndex = pointIndex;
      current.distanceKm = round(current.distanceKm + legKm, 3);
      current.durationS += Math.round(leg.seconds ?? 0);
    } else {
      if (current) segments.push(current);
      current = {
        bandId: band.id,
        fromIndex: pointIndex - 1,
        toIndex: pointIndex,
        distanceKm: round(legKm, 3),
        durationS: Math.round(leg.seconds ?? 0),
        paceSecKm: pace,
      };
    }
  }
  if (current) segments.push(current);

  // 3) 吸收过短的碎段：并入前一段，避免边界抖动切出一堆几米长的段
  const merged: PaceSegment[] = [];
  for (const segment of segments) {
    const previous = merged[merged.length - 1];
    if (previous && segment.distanceKm < MIN_SEGMENT_KM) {
      previous.toIndex = segment.toIndex;
      previous.distanceKm = round(previous.distanceKm + segment.distanceKm, 3);
      previous.durationS += segment.durationS;
      continue;
    }
    merged.push({ ...segment });
  }

  // 4) 每段用 getPace 重算一次段配速（段内平均），避免逐点配速抖动误导
  return merged.map((segment) => ({
    ...segment,
    paceSecKm: getPace(segment.distanceKm, segment.durationS),
  }));
}

/* ------------------------------------------------------------------ */
/* 海拔剖面                                                            */
/* ------------------------------------------------------------------ */

export interface ElevationSample {
  /** 累计距离（km） */
  distanceKm: number;
  /** 海拔（米） */
  ele: number;
}

/**
 * 构造「海拔 - 累计距离」剖面数据。
 * 只有当轨迹里**至少两个点带 ele** 才返回数组，否则返回空数组
 * —— 调用方据此整块不渲染（规格：没有海拔数据就不出现空图）。
 *
 * 同时算出爬升总量；坡度显示用 core 的 `safeDivide` 防 0 除。
 */
export function elevationProfile(points: RoutePoint[]): { samples: ElevationSample[]; gainM: number; lossM: number } {
  const samples: ElevationSample[] = [];
  let meters = 0;
  let gainM = 0;
  let lossM = 0;

  for (const [index, point] of points.entries()) {
    if (index > 0) meters += haversineMeters(points[index - 1]!, point);
    if (point.ele == null) continue;
    const distanceKm = round(meters / 1000, 3);
    if (index > 0 && point.ele != null) {
      const prevEle = points[index - 1]!.ele;
      if (prevEle != null) {
        const delta = point.ele - prevEle;
        if (delta > 0) gainM += delta;
        else lossM += -delta;
      }
    }
    samples.push({ distanceKm, ele: round(point.ele, 1) });
  }

  if (samples.length < 2) return { samples: [], gainM: 0, lossM: 0 };
  return { samples, gainM: Math.round(gainM), lossM: Math.round(lossM) };
}

/** 平均坡度（百分比）；距离为 0 时返回 null */
export function averageGrade(gainM: number, distanceKm: number): number | null {
  const ratio = safeDivide(gainM, distanceKm * 1000);
  return ratio == null ? null : round(ratio * 100, 1);
}

/* ------------------------------------------------------------------ */
/* 热力图                                                              */
/* ------------------------------------------------------------------ */

/**
 * 全局热力图渲染点数阈值。
 *
 * 来源：规格 §3.1 A6 第 3 条「超 3000 个轨迹点时先弹确认再渲染
 * （FitTrackee 现成交互）」；§11 路线表 `WorkoutsMap` 也标注「超 3000 点先确认」。
 * 超过这个量级一次性把点灌进 Leaflet 会明显卡顿，所以先问一次。
 */
export const HEATMAP_CONFIRM_THRESHOLD = 3000;

/** 一次热力图最多渲染多少条轨迹会话（防止历史全量把浏览器拖死） */
export const HEATMAP_MAX_SESSIONS = 200;

export interface HeatmapSession {
  id: number;
  sportType: string;
  startAt: string;
  distanceKm: number | null;
  /** 归一化后的轨迹点 */
  points: RoutePoint[];
}

export interface HeatmapPoint {
  lat: number;
  lng: number;
  /** 归权（0–1）：默认统一 1，热力图内部会按半径半径累加 */
  intensity: number;
}

/**
 * 汇总成 leaflet.heat 要的 `[lat, lng, intensity]` 三元组。
 *
 * 点太多时按 `stride` 均匀抽稀 —— 抽稀只影响"热力密度"的视觉平滑度，
 * 不影响"哪里跑得勤"的结论；抽稀后点数仍超阈值时说明取舍已生效。
 */
export function toHeatmapPoints(sessions: HeatmapSession[]): { points: HeatmapPoint[]; rawCount: number } {
  const all: HeatmapPoint[] = [];
  for (const session of sessions) {
    for (const point of session.points) {
      all.push({ lat: point.lat, lng: point.lng, intensity: 1 });
    }
  }

  const rawCount = all.length;
  if (rawCount > HEATMAP_CONFIRM_THRESHOLD) {
    // 已确认渲染时仍然抽稀，避免真到几万点时 canvas 绘制卡死
    const stride = Math.ceil(rawCount / HEATMAP_CONFIRM_THRESHOLD);
    const thinned: HeatmapPoint[] = [];
    for (let i = 0; i < all.length; i += stride) thinned.push(all[i]!);
    return { points: thinned, rawCount };
  }

  return { points: all, rawCount };
}

/** 地图中心点（有外包框取中心，否则给北京，不让地图开在几内亚湾） */
export function centerOf(points: RoutePoint[], fallback: RoutePoint = { lat: 39.9042, lng: 116.4074, ele: null, timeMs: null }): RoutePoint {
  const bounds = routeBounds(points);
  if (!bounds) return fallback;
  return {
    lat: round((bounds.minLat + bounds.maxLat) / 2, 6),
    lng: round((bounds.minLng + bounds.maxLng) / 2, 6),
    ele: null,
    timeMs: null,
  };
}

/** 计算平均速度（km/h），供地图卡头部复用 core 的口径 */
export function averageSpeedKmh(distanceKm: number | null, durationS: number | null): number | null {
  if (distanceKm == null || durationS == null) return null;
  const speed = getSpeed(distanceKm, durationS);
  return speed == null ? null : round(speed, 1);
}

/** 经纬度数值裁剪（给外部输入用） */
export function clampLat(lat: number): number {
  return clamp(lat, -90, 90);
}

export function clampLng(lng: number): number {
  return clamp(lng, -180, 180);
}
