/**
 * B3 · 轨迹飘带的纯计算（规格 §19.2「运动详情 /workouts/[id]」行）
 *
 * 规格原话：「**3D 轨迹飘带**：GPX 路线拉成发光丝带
 * （`TubeGeometry` + **顶点色 = 配速**），相机缓慢环绕；
 * **无 GPX 时用心率飘带**」。技术栏写的是 `three TubeGeometry`。
 *
 * 三个关键决定：
 *  ① **经纬度先投成米制局部坐标再归一化**，而不是直接把经纬度当坐标用。
 *     经纬度的量纲差了一个 cos(纬度)（北京 1° 经度 ≈ 85km，1° 纬度 ≈ 111km），
 *     直接画会把一条环线压成一根扁条，形状全错。
 *  ② **抽稀必须保证 ≤ maxPoints**：一条 5km 的 GPX 动辄 1000~4000 点，
 *     全量灌进 `CatmullRomCurve3` 会让曲线自交出毛刺，
 *     `TubeGeometry` 的管段数也会失控（1000 段 × 8 边 = 16k 三角面还行，
 *     但 4000 段就是 64k，而轨迹形状在 220 段时肉眼已经分辨不出差别）。
 *     所以先按 **Ramer–Douglas–Peucker 容差抽稀**保形状，
 *     再按**等间距抽样**兜底把点数硬压到上限（两条都是纯函数，可单测）。
 *  ③ **配速色沿用 2D 地图的 PACE 分档阈值**（270/300/330/390 秒每公里），
 *     这样地图上的配色和飘带的配色说的是同一件事，越红越快。
 *
 * ⚠️ 纯函数：不 import three / React / @ash/core（Haversine 公式与
 * apps/web 的 `route-geo.ts` 同口径：IUGG 平均地球半径，此处内联一份，
 * 因为增强层不允许反向依赖页面层）。
 */

/** 轨迹点（形状与 apps/web `RoutePoint` 对齐，额外接受 `hr`） */
export interface RibbonPoint {
  lat: number;
  lng: number;
  /** 海拔（米）；无数据为 null */
  ele?: number | null;
  /** 采集时刻（毫秒）；无数据为 null */
  timeMs?: number | null;
  /** 心率（次/分）；无 GPX 时的心率飘带用它 */
  hr?: number | null;
}

import { heartZoneOf, normalizeBpm } from './heart-ridge.ts';

const EARTH_RADIUS_M = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;

/** 抽稀后的默认上限（管段数上限 = 它 − 1） */
export const DEFAULT_MAX_RIBBON_POINTS = 220;

/* ------------------------------------------------------------------ */
/* 投影：经纬度 → 米制局部坐标                                          */
/* ------------------------------------------------------------------ */

/** 经纬度合法性（|lat| ≤ 90，|lng| ≤ 180 且都是有限数） */
export function isUsablePoint(point: RibbonPoint | null | undefined): boolean {
  if (!point) return false;
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lat) <= 90 &&
    Math.abs(point.lng) <= 180
  );
}

/** 两点大圆距离（米）—— Haversine，与 apps/web `haversineMeters` 同口径 */
export function haversineMeters(a: RibbonPoint, b: RibbonPoint): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 投影后的点（米制局部坐标 + 派生量） */
export interface ProjectedPoint {
  lat: number;
  lng: number;
  /** 东向偏移（米），首点为原点 */
  x: number;
  /** 北向偏移取负（米）：three 里 −Z 是"前方"，这样北在屏幕上方 */
  z: number;
  /** 相对首点的海拔差（米）；无海拔数据为 0 */
  eleDelta: number;
  /** 距起点累计距离（米） */
  distanceM: number;
  /** 进入该点时的配速（秒/km）；无时间戳为 null */
  paceSecKm: number | null;
  hr: number | null;
}

export interface RouteProjection {
  points: ProjectedPoint[];
  /** 总距离（米） */
  distanceM: number;
  /** 总时长（秒）；时间戳不足时为 0 */
  durationS: number;
  /** 爬升（米） */
  elevationGainM: number;
  hasElevation: boolean;
}

/**
 * 以首点为原点做**局部米制投影**（等距圆柱近似的足够精度版）。
 *
 * 为什么不用严格的大地投影：飘带只需要"形状对"，
 * 5~40km 尺度下首点切平面近似的误差在米级，肉眼完全看不出来，
 * 换来的是零依赖的纯函数（可以在 node 里单测）。
 */
export function projectRoute(points: ReadonlyArray<RibbonPoint>): RouteProjection {
  const usable = points.filter(isUsablePoint);

  if (usable.length === 0) {
    return { points: [], distanceM: 0, durationS: 0, elevationGainM: 0, hasElevation: false };
  }

  const first = usable[0]!;
  const lat0 = first.lat * DEG_TO_RAD;
  // 经度 1° 对应的米数随纬度收缩；纬度 1° 基本恒定
  const metersPerDegLng = DEG_TO_RAD * EARTH_RADIUS_M * Math.cos(lat0);
  const metersPerDegLat = DEG_TO_RAD * EARTH_RADIUS_M;
  const ele0 = Number.isFinite(first.ele) ? (first.ele as number) : 0;

  const projected: ProjectedPoint[] = [];
  let distanceM = 0;
  let durationS = 0;
  let gain = 0;
  let eleCount = 0;

  for (const [index, point] of usable.entries()) {
    const x = (point.lng - first.lng) * metersPerDegLng;
    const z = (first.lat - point.lat) * metersPerDegLat;
    const ele = Number.isFinite(point.ele) ? (point.ele as number) : null;

    if (index > 0) {
      const prev = usable[index - 1]!;
      distanceM += haversineMeters(prev, point);

      const prevEle = Number.isFinite(prev.ele) ? (prev.ele as number) : null;
      if (ele != null && prevEle != null && ele > prevEle) gain += ele - prevEle;

      const dt = legSeconds(prev, point);
      if (dt != null) durationS += dt;
    }
    if (ele != null) eleCount += 1;

    projected.push({
      lat: point.lat,
      lng: point.lng,
      x,
      z,
      eleDelta: ele != null ? ele - ele0 : 0,
      distanceM,
      paceSecKm: null,
      hr: Number.isFinite(point.hr) ? (point.hr as number) : null,
    });
  }

  // 配速：相邻两点的用时 / 距离（秒每公里）。无时间戳 → 保持 null
  for (let i = 1; i < projected.length; i += 1) {
    const prev = usable[i - 1]!;
    const cur = usable[i]!;
    const seconds = legSeconds(prev, cur);
    const meters = haversineMeters(prev, cur);
    projected[i]!.paceSecKm = seconds != null && meters > 0 ? (seconds * 1000) / meters : null;
  }
  // 起点沿用第二点的配速（否则丝带头永远是无色的灰）
  if (projected.length > 1 && projected[1]!.paceSecKm != null) {
    projected[0]!.paceSecKm = projected[1]!.paceSecKm;
  }

  return {
    points: projected,
    distanceM,
    durationS,
    elevationGainM: Math.round(gain),
    hasElevation: eleCount >= 2,
  };
}

/** 相邻两点的用时（秒）；异常值（倒流 / 跨天 / 超 1 小时）视为无效 */
function legSeconds(prev: RibbonPoint, cur: RibbonPoint): number | null {
  if (!Number.isFinite(prev.timeMs) || !Number.isFinite(cur.timeMs)) return null;
  const delta = ((cur.timeMs as number) - (prev.timeMs as number)) / 1000;
  if (!Number.isFinite(delta) || delta <= 0 || delta >= 3600) return null;
  return delta;
}

/* ------------------------------------------------------------------ */
/* 抽稀：RDP 保形状 + 等间距兜底压上限                                   */
/* ------------------------------------------------------------------ */

/** 点到线段的垂距（米，二维局部坐标） */
function perpendicularDistance(
  point: { x: number; z: number },
  start: { x: number; z: number },
  end: { x: number; z: number },
): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSq = dx * dx + dz * dz;
  if (lengthSq === 0) return Math.hypot(point.x - start.x, point.z - start.z);
  const t = Math.min(Math.max(((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSq, 0), 1);
  return Math.hypot(point.x - (start.x + t * dx), point.z - (start.z + t * dz));
}

/**
 * Ramer–Douglas–Peucker：保住"拐弯"的点，丢掉直线上的点。
 * 返回**要保留的下标**（升序、含首尾）。
 */
export function decimateByTolerance(
  points: ReadonlyArray<{ x: number; z: number }>,
  toleranceM: number,
): number[] {
  const count = points.length;
  if (count <= 2) return points.map((_, index) => index);

  const tolerance = Number.isFinite(toleranceM) && toleranceM > 0 ? toleranceM : 0;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;

  // 迭代式（不是递归）：轨迹点数可能上千，递归会把栈打满
  const stack: Array<[number, number]> = [[0, count - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    if (to - from < 2) continue;

    let farthest = -1;
    let farthestDistance = 0;
    for (let i = from + 1; i < to; i += 1) {
      const distance = perpendicularDistance(points[i]!, points[from]!, points[to]!);
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthest = i;
      }
    }

    if (farthest > 0 && farthestDistance > tolerance) {
      keep[farthest] = 1;
      stack.push([from, farthest], [farthest, to]);
    }
  }

  const out: number[] = [];
  for (let i = 0; i < count; i += 1) if (keep[i] === 1) out.push(i);
  return out;
}

/**
 * 等间距抽样：把 `count` 个点硬压到 `maxPoints` 个（必含首尾）。
 *
 * 这是**兜底**：RDP 只看形状不看数量，一条曲折的轨迹抽完仍可能上千点。
 * 均匀抽样会牺牲一点细节，但绝不会超过上限 —— §19.5 B3 的
 * 「三角面 ≤300k」是硬指标，必须有这么一道保底。
 */
export function thinToMax(count: number, maxPoints: number): number[] {
  if (count <= 0) return [];

  const limit = Math.max(Math.floor(maxPoints), 1);
  // 只剩一个名额时给首点（整条轨迹退化成一个点，画不出管子，由调用方判无数据）
  if (limit === 1) return [0];
  if (count <= limit) return Array.from({ length: count }, (_, index) => index);

  const step = (count - 1) / (limit - 1);
  const out: number[] = [];
  for (let i = 0; i < limit; i += 1) {
    const index = i === limit - 1 ? count - 1 : Math.round(i * step);
    // 步长为 0 或重复时不产生重复下标（limit 为 1 时只保留首点）
    if (out.length === 0 || out[out.length - 1] !== index) out.push(index);
  }
  return out;
}

/** 组合拳：先 RDP 保形状，再等间距兜底压上限 */
export function simplifyProjected(
  points: ReadonlyArray<ProjectedPoint>,
  maxPoints: number = DEFAULT_MAX_RIBBON_POINTS,
  toleranceM: number = 6,
): ProjectedPoint[] {
  if (points.length === 0) return [];

  const kept = decimateByTolerance(points, toleranceM).map((index) => points[index]!);
  if (kept.length <= maxPoints) return kept;

  return thinToMax(kept.length, maxPoints).map((index) => kept[index]!);
}

/* ------------------------------------------------------------------ */
/* 配速 → 颜色                                                          */
/* ------------------------------------------------------------------ */

/** 配速分档（秒/km），阈值与 apps/web `PACE_BANDS` 一致：数值越**小**越快 */
export const RIBBON_PACE_BANDS = [
  { id: 'sprint', label: '冲刺', maxSecKm: 270, color: '#F43F5E' },
  { id: 'interval', label: '间歇', maxSecKm: 300, color: '#F59E0B' },
  { id: 'tempo', label: '节奏', maxSecKm: 330, color: '#A3E635' },
  { id: 'steady', label: '巡航', maxSecKm: 390, color: '#22D3EE' },
  { id: 'easy', label: '轻松', maxSecKm: Number.POSITIVE_INFINITY, color: '#3B82F6' },
] as const;

/** 拿不到配速（无时间戳 / 静止段）时的颜色：中性灰，不谎报强度 */
export const RIBBON_UNKNOWN_COLOR = '#475569';

/** 配速 → 颜色（越红越快，与 2D 地图配色同源） */
export function paceColorOf(paceSecKm: number | null): string {
  if (paceSecKm == null || !Number.isFinite(paceSecKm) || paceSecKm <= 0) return RIBBON_UNKNOWN_COLOR;
  for (const band of RIBBON_PACE_BANDS) {
    if (paceSecKm < band.maxSecKm) return band.color;
  }
  return RIBBON_PACE_BANDS[RIBBON_PACE_BANDS.length - 1]!.color;
}

/** `#RRGGBB` → 0~1 三分量（与 S5 顶点色的口径一致：直接按 sRGB 数值给） */
export function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return [0.28, 0.33, 0.41];
  const value = Number.parseInt(match[1]!, 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/* ------------------------------------------------------------------ */
/* 飘带几何                                                            */
/* ------------------------------------------------------------------ */

export interface RouteRibbon {
  /** 管道中心线（世界坐标，已归一化到 `size` 量级） */
  path: Array<[number, number, number]>;
  /** 每个中心线点的颜色（0~1 三分量） */
  colors: Array<[number, number, number]>;
  /** 包围半径（相机取景用） */
  radius: number;
  pointCount: number;
  distanceKm: number;
  durationS: number;
  elevationGainM: number;
  /** 数据来源：route = 真实轨迹，heart = 无 GPX 时退化的心率飘带 */
  source: 'route' | 'heart';
  hasData: boolean;
  /** 三角面数（TubeGeometry: 管段 × 径向段 × 2），用于 §19.5 B3 验收 */
  triangleCount: number;
}

export interface RouteRibbonOptions {
  /** 抽稀上限（= 管段数上限 + 1） */
  maxPoints?: number;
  /** RDP 容差（米） */
  toleranceM?: number;
  /** 归一化后的最大边长（世界单位） */
  size?: number;
  /** 管道径向段数（默认 8：六~八边已经足够"丝带"，再多是浪费面数） */
  radialSegments?: number;
  /** 海拔夸张倍数（真实海拔差常常只有几十米，不夸张看不出起伏） */
  elevationExaggeration?: number;
}

/**
 * 把轨迹算成一条可以直接喂给 `TubeGeometry` 的飘带。
 *
 * 三角面数上限 = (maxPoints − 1) × radialSegments × 2
 *             = 219 × 8 × 2 = **3504**，远低于 300k 上限。
 */
export function buildRouteRibbon(
  rawPoints: ReadonlyArray<RibbonPoint> | undefined | null,
  options: RouteRibbonOptions = {},
): RouteRibbon {
  const {
    maxPoints = DEFAULT_MAX_RIBBON_POINTS,
    toleranceM = 6,
    size = 3.2,
    radialSegments = 8,
    elevationExaggeration = 1.6,
  } = options;

  const radial = Math.max(Math.floor(radialSegments), 3);
  const empty: RouteRibbon = {
    path: [],
    colors: [],
    radius: 0,
    pointCount: 0,
    distanceKm: 0,
    durationS: 0,
    elevationGainM: 0,
    source: 'route',
    hasData: false,
    triangleCount: 0,
  };

  if (!rawPoints || rawPoints.length === 0) return empty;

  const projection = projectRoute(rawPoints);
  const simplified = simplifyProjected(projection.points, maxPoints, toleranceM);

  // 抽稀后不足 2 点（比如全部重合）→ 画不出管子，直接判无数据
  if (simplified.length < 2) {
    return { ...empty, distanceKm: round(projection.distanceM / 1000, 3) };
  }

  const path: Array<[number, number, number]> = [];
  const colors: Array<[number, number, number]> = [];
  let radius = 0;

  const { offsetX, offsetZ, offsetY, scale } = frameTransform(simplified, size, elevationExaggeration);

  for (const point of simplified) {
    const x = (point.x - offsetX) * scale;
    const z = (point.z - offsetZ) * scale;
    const y = (point.eleDelta - offsetY) * scale * elevationExaggeration;
    path.push([round(x, 4), round(y, 4), round(z, 4)]);
    colors.push(hexToRgb(paceColorOf(point.paceSecKm)));
    radius = Math.max(radius, Math.hypot(x, y, z));
  }

  return {
    path,
    colors,
    radius: round(radius, 4),
    pointCount: path.length,
    distanceKm: round(projection.distanceM / 1000, 3),
    durationS: Math.round(projection.durationS),
    elevationGainM: projection.elevationGainM,
    source: 'route',
    hasData: true,
    triangleCount: (path.length - 1) * radial * 2,
  };
}

/** 归一化变换：把米制坐标缩放并居中到原点 */
function frameTransform(
  points: ReadonlyArray<ProjectedPoint>,
  size: number,
  elevationExaggeration: number,
): { offsetX: number; offsetZ: number; offsetY: number; scale: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.z < minZ) minZ = point.z;
    if (point.z > maxZ) maxZ = point.z;
    const y = point.eleDelta * elevationExaggeration;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const spanY = maxY - minY;
  const span = Math.max(spanX, spanZ, spanY, 1);

  // 正方形取景：整条轨迹塞进 size × size 的框里，相机不用为长条形轨迹改 fov
  const scale = size / span;

  return {
    offsetX: (minX + maxX) / 2,
    offsetZ: (minZ + maxZ) / 2,
    offsetY: (minY + maxY) / 2,
    scale,
  };
}

/**
 * 无 GPX 时的**心率飘带**（规格原话："无 GPX 时用心率飘带"）。
 *
 * 沿 X 轴按时间铺开，高度 = 心率归一化值，Z 方向给一个很浅的正弦摆动，
 * 让"飘带"在 3D 里有厚度而不是一条平面折线。颜色 = 心率五区间色。
 */
export function buildHeartRibbon(
  heart: ReadonlyArray<{ bpm: number }> | undefined | null,
  options: { size?: number; radialSegments?: number; amplitude?: number; maxHr?: number; floorBpm?: number } = {},
): RouteRibbon {
  const { size = 3.2, radialSegments = 8, amplitude = 0.9, maxHr, floorBpm } = options;
  const radial = Math.max(Math.floor(radialSegments), 3);

  const empty: RouteRibbon = {
    path: [],
    colors: [],
    radius: 0,
    pointCount: 0,
    distanceKm: 0,
    durationS: 0,
    elevationGainM: 0,
    source: 'heart',
    hasData: false,
    triangleCount: 0,
  };

  if (!heart || heart.length === 0) return empty;

  // 复用心率山脊的同一套归一化与区间色（保证"同一个心率 = 同一个颜色"）
  const samples = heart
    .map((point) => point?.bpm)
    .map((bpm) => ({ bpm: Number.isFinite(bpm) ? Math.max(bpm, 0) : 0 }))
    .filter((point) => point.bpm > 0);

  if (samples.length < 2) return empty;

  const path: Array<[number, number, number]> = [];
  const colors: Array<[number, number, number]> = [];
  const span = samples.length - 1;

  for (const [index, sample] of samples.entries()) {
    const t = index / span;
    const normalized = normalizeBpm(sample.bpm, maxHr, floorBpm);
    const x = (-size / 2 + t * size) * 1;
    const y = normalized * amplitude - amplitude / 2;
    // 浅浅的 S 形摆动：让丝带在环绕时有正反面变化，不是一根平面线
    const z = Math.sin(t * Math.PI * 2) * 0.28;

    path.push([round(x, 4), round(y, 4), round(z, 4)]);
    colors.push(hexToRgb(heartZoneColor(sample.bpm, maxHr)));
  }

  const radius = path.reduce((max, [x, y, z]) => Math.max(max, Math.hypot(x, y, z)), 0);

  return {
    path,
    colors,
    radius: round(radius, 4),
    pointCount: path.length,
    distanceKm: 0,
    durationS: 0,
    elevationGainM: 0,
    source: 'heart',
    hasData: true,
    triangleCount: (path.length - 1) * radial * 2,
  };
}

/** 心率 → 区间色（拿不到区间时给中性灰，不谎报强度） */
function heartZoneColor(bpm: number, maxHr?: number): string {
  return heartZoneOf(bpm, maxHr)?.color ?? '#475569';
}

/* ------------------------------------------------------------------ */
/* 管道顶点色                                                          */
/* ------------------------------------------------------------------ */

/**
 * 生成 `TubeGeometry` 的顶点色数组。
 *
 * three 的 `TubeGeometry` 顶点排布是**确定的**：
 * 每个管段 i（0..tubularSegments）有 radialSegments + 1 个环向顶点，
 * 顶点下标 = i × (radialSegments + 1) + j。所以只要知道管段序号就能
 * 按弧长比例取到配速色 —— 这一步是纯计算，能脱离 WebGL 单测。
 *
 * @returns 长度 = (tubularSegments + 1) × (radialSegments + 1) × 3
 */
export function ribbonTubeColors(
  ribbon: RouteRibbon,
  tubularSegments: number,
  radialSegments: number,
): Float32Array {
  const tubular = Math.max(Math.floor(tubularSegments), 1);
  const radial = Math.max(Math.floor(radialSegments), 3);
  const ringCount = radial + 1;
  const colors = new Float32Array((tubular + 1) * ringCount * 3);

  if (ribbon.colors.length === 0) return colors;

  const lastIndex = ribbon.colors.length - 1;

  for (let i = 0; i <= tubular; i += 1) {
    const t = i / tubular;
    const [r, g, b] = ribbon.colors[Math.round(t * lastIndex)]!;
    for (let j = 0; j < ringCount; j += 1) {
      const offset = (i * ringCount + j) * 3;
      colors[offset + 0] = r;
      colors[offset + 1] = g;
      colors[offset + 2] = b;
    }
  }

  return colors;
}

/* ------------------------------------------------------------------ */
/* 文案                                                                */
/* ------------------------------------------------------------------ */

/** 秒/km → `m:ss` 文案（与 core 的 formatPace 同口径，此处内联避免反向依赖） */
export function formatPaceLabel(paceSecKm: number | null): string {
  if (paceSecKm == null || !Number.isFinite(paceSecKm) || paceSecKm <= 0) return '—';
  const minutes = Math.floor(paceSecKm / 60);
  const seconds = Math.round(paceSecKm % 60);
  const carry = seconds === 60;
  return `${minutes + (carry ? 1 : 0)}:${String(carry ? 0 : seconds).padStart(2, '0')}`;
}

export function routeRibbonSummary(ribbon: RouteRibbon): string {
  if (!ribbon.hasData) {
    return ribbon.source === 'heart' ? '暂无心率数据，无法生成心率飘带' : '本次训练没有轨迹数据';
  }

  if (ribbon.source === 'heart') {
    return `心率飘带：${ribbon.pointCount} 个采样点`;
  }

  const pace = ribbon.durationS > 0 && ribbon.distanceKm > 0 ? (ribbon.durationS / ribbon.distanceKm) : null;
  const parts = [`${ribbon.distanceKm} 公里`];
  if (ribbon.durationS > 0) parts.push(`${Math.round(ribbon.durationS / 60)} 分钟`);
  if (pace != null) parts.push(`平均配速 ${formatPaceLabel(pace)} /公里`);
  if (ribbon.elevationGainM > 0) parts.push(`爬升 ${ribbon.elevationGainM} 米`);

  return `轨迹飘带：${parts.join('，')}`;
}

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
