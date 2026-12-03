/**
 * B3 · 心率山脊的纯计算（规格 §19.2「运动 /workouts」行）
 *
 * 规格原话：「运动页顶部深色卡：**3D 心率曲线地形**
 * （近 7 天心率为高度的微型山脊，**顶点色 = 心率区间五色**）」。
 * 构成写的是「程序化 heightfield（同 S5 技术）」。
 *
 * 三个关键决定：
 *  ① **高度用绝对心率带归一化**（`floorBpm` ~ `maxHr`），不用窗口内 min/max。
 *     理由：窗口归一化会把"静息 62→65"这种毫无意义的变化放大成一座山，
 *     用户会以为那天练狠了。心率本身有绝对刻度（谁都知道 170 是高、60 是低），
 *     所以这里**如实按绝对刻度画**，平的一周就是平的。
 *  ② **五区间配色沿用全站色标**：越"红"= 心率越高，与 S5 负荷曲面、
 *     2D `MuscleMap2D.heatColor` 是同一套语义，用户不用重新学一遍颜色。
 *  ③ **网格 3 行而不是 2 行**：S5 的 2 行得到的是一张"斜坡面"；
 *     这里要做的是"山脊"——中间一行是脊线，两侧按 `edgeFalloff` 塌下去，
 *     斜视角下才有"一条起伏的山脉"的读感。3 行 × 7 列 = 21 个顶点、
 *     24 个三角形，代价可以完全忽略。
 *
 * ⚠️ 纯函数：不 import three / React，直接产出顶点与颜色数组，
 * 组件那边只做一次 `BufferGeometry.setAttribute()`。
 */

/** 单日心率（驱动「心率山脊」）。数组按日期升序，尾部是最近一天 */
export interface HeartRidgePoint {
  /** ISO 日期 `YYYY-MM-DD`（只用于文案与图例，不参与排序） */
  date: string;
  /** 心率（次/分）；NaN / ≤0 视为"这天没记录" */
  bpm: number;
}

/** 归一化区间的下沿（低于此值一律画成平地） */
export const HEART_FLOOR_BPM = 40;
/** 默认最大心率（220 − 年龄的通用取值；宿主可传入用户实测值） */
export const DEFAULT_MAX_HR = 190;

/** 心率五区间（按 %HRmax 划分，运动生理学的通用五区分法） */
export type HeartZoneId = 'z1' | 'z2' | 'z3' | 'z4' | 'z5';

export interface HeartZone {
  id: HeartZoneId;
  label: string;
  /** 区间下沿（占 maxHr 的比例，含） */
  minRatio: number;
  /** 区间上沿（不含） */
  maxRatio: number;
  color: string;
}

/** 越靠后越红：与 S5 `LOAD_TIER_COLORS`、2D 热力图同一套色标 */
export const HEART_ZONES: readonly HeartZone[] = [
  { id: 'z1', label: '热身', minRatio: 0, maxRatio: 0.6, color: '#3B82F6' },
  { id: 'z2', label: '耐力', minRatio: 0.6, maxRatio: 0.7, color: '#22D3EE' },
  { id: 'z3', label: '有氧', minRatio: 0.7, maxRatio: 0.8, color: '#A3E635' },
  { id: 'z4', label: '阈值', minRatio: 0.8, maxRatio: 0.9, color: '#F59E0B' },
  { id: 'z5', label: '无氧', minRatio: 0.9, maxRatio: Number.POSITIVE_INFINITY, color: '#F43F5E' },
];

/** 没有记录那天的颜色（与 S5 的 rest 色一致：深灰，不是空白） */
export const HEART_REST_COLOR = '#1E293B';

/** 心率值清洗：NaN / Infinity / ≤0 → 0（0 表示"这天没记录"） */
export function sanitizeBpm(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value;
}

/** 落在哪一区；无记录（bpm ≤ 0）返回 null */
export function heartZoneOf(bpm: number, maxHr: number = DEFAULT_MAX_HR): HeartZone | null {
  const safe = sanitizeBpm(bpm);
  if (safe === 0) return null;

  const limit = Number.isFinite(maxHr) && maxHr > 0 ? maxHr : DEFAULT_MAX_HR;
  const ratio = safe / limit;

  for (const zone of HEART_ZONES) {
    if (ratio >= zone.minRatio && ratio < zone.maxRatio) return zone;
  }
  return HEART_ZONES[HEART_ZONES.length - 1]!;
}

/**
 * 心率 → 高度 0~1。
 *
 * `floorBpm` 以下一律 0（静息心率不该有"山"），`maxHr` 以上一律 1。
 * 区间跨度退化（maxHr ≤ floorBpm）时返回 0，不会除零。
 */
export function normalizeBpm(
  bpm: number,
  maxHr: number = DEFAULT_MAX_HR,
  floorBpm: number = HEART_FLOOR_BPM,
): number {
  const safe = sanitizeBpm(bpm);
  if (safe === 0) return 0;

  const limit = Number.isFinite(maxHr) && maxHr > 0 ? maxHr : DEFAULT_MAX_HR;
  const floor = Number.isFinite(floorBpm) ? floorBpm : HEART_FLOOR_BPM;
  const span = limit - floor;
  if (span <= 0) return 0;

  const raw = (safe - floor) / span;
  return Math.round(Math.min(Math.max(raw, 0), 1) * 1000) / 1000;
}

/** 一天的采样结果 */
export interface HeartSample {
  date: string;
  /** 清洗后的心率（0 = 没记录） */
  bpm: number;
  /** 占 maxHr 的比例（0~1+，仅用于文案） */
  ratio: number;
  /** 归一化高度 0~1 */
  normalized: number;
  height: number;
  zone: HeartZoneId | null;
  color: string;
}

export interface HeartSeriesOptions {
  maxHr?: number;
  floorBpm?: number;
}

/** 取最近 N 天并归一化（数组尾部是最新） */
export function normalizeHeartSeries(
  points: ReadonlyArray<HeartRidgePoint> | undefined | null,
  days = 7,
  options: HeartSeriesOptions = {},
): HeartSample[] {
  if (!points || points.length === 0) return [];

  const { maxHr = DEFAULT_MAX_HR, floorBpm = HEART_FLOOR_BPM } = options;
  const windowDays = Math.max(Math.floor(days), 1);
  const windowed = points.slice(Math.max(points.length - windowDays, 0));

  return windowed.map((point) => {
    const bpm = sanitizeBpm(point?.bpm);
    const zone = heartZoneOf(bpm, maxHr);
    const normalized = normalizeBpm(bpm, maxHr, floorBpm);
    const limit = Number.isFinite(maxHr) && maxHr > 0 ? maxHr : DEFAULT_MAX_HR;

    return {
      date: point?.date ?? '',
      bpm,
      ratio: Math.round((bpm / limit) * 1000) / 1000,
      normalized,
      height: normalized,
      zone: zone?.id ?? null,
      color: zone?.color ?? HEART_REST_COLOR,
    };
  });
}

/* ------------------------------------------------------------------ */
/* heightfield：把 7 天心率摊成一条山脊                                  */
/* ------------------------------------------------------------------ */

export interface HeartRidgeVertex {
  x: number;
  y: number;
  z: number;
  r: number;
  g: number;
  b: number;
}

export interface HeartRidgeOptions extends HeartSeriesOptions {
  /** 脊线长度（世界单位） */
  width?: number;
  /** 山脊进深（世界单位） */
  depth?: number;
  /** 最高心率对应的高度（世界单位） */
  maxHeight?: number;
  /** 网格行数（默认 3：脊线 + 两侧塌坡） */
  rows?: number;
  /** 两侧相对脊线的高度比例（0 = 只有一条线，1 = 变成一张平板） */
  edgeFalloff?: number;
}

export interface HeartRidge {
  samples: HeartSample[];
  vertices: HeartRidgeVertex[];
  /** 三角形索引（每 3 个一组） */
  indices: number[];
  columns: number;
  rows: number;
  width: number;
  depth: number;
  maxHeight: number;
  /** 窗口内最高心率（文案用） */
  peakBpm: number;
  peakDate: string | null;
  averageBpm: number;
  /** 有数据 = 至少一天有有效心率（全部没记录时不画空山脊） */
  hasData: boolean;
  /** 三角面数（网格化后的实际上限，用于 §19.5 B3 的 300k 验收） */
  triangleCount: number;
}

/** 顶点色的 RGB 分量表（与 `HEART_ZONES` 的 hex 一一对应，0~1 线性值） */
const COLOR_TABLE: Record<HeartZoneId, [number, number, number]> = {
  z1: [0.231, 0.51, 0.965],
  z2: [0.133, 0.827, 0.933],
  z3: [0.639, 0.902, 0.208],
  z4: [0.961, 0.62, 0.043],
  z5: [0.957, 0.247, 0.369],
};

const REST_RGB: [number, number, number] = [0.118, 0.161, 0.231];

/**
 * 生成心率山脊的 heightfield。
 *
 * 网格结构：`columns = 天数` × `rows = 3`。
 * 三角面数 = (columns − 1) × (rows − 1) × 2 ≤ (7 − 1) × 2 × 2 = 24，
 * 远低于 §19.5 B3 的 300k 上限，**不需要任何抽稀**。
 */
export function buildHeartRidge(
  points: ReadonlyArray<HeartRidgePoint> | undefined | null,
  days = 7,
  options: HeartRidgeOptions = {},
): HeartRidge {
  const {
    width = 3.4,
    depth = 0.9,
    maxHeight = 1.15,
    rows: requestedRows = 3,
    edgeFalloff = 0.34,
    maxHr,
    floorBpm,
  } = options;

  const rows = Math.max(Math.floor(requestedRows), 2);
  const samples = normalizeHeartSeries(points, days, { maxHr, floorBpm });
  const columns = samples.length;

  const recorded = samples.filter((sample) => sample.bpm > 0);
  const peak = recorded.reduce<HeartSample | null>(
    (best, sample) => (best == null || sample.bpm > best.bpm ? sample : best),
    null,
  );
  const averageBpm =
    recorded.length > 0
      ? Math.round((recorded.reduce((sum, sample) => sum + sample.bpm, 0) / recorded.length) * 10) / 10
      : 0;

  if (columns === 0) {
    return {
      samples,
      vertices: [],
      indices: [],
      columns: 0,
      rows,
      width,
      depth,
      maxHeight,
      peakBpm: 0,
      peakDate: null,
      averageBpm: 0,
      hasData: false,
      triangleCount: 0,
    };
  }

  // 单点时也占满整条宽度，否则画面退化成一个点，读不出"山脊"
  const stepX = columns > 1 ? width / (columns - 1) : width;
  const x0 = columns > 1 ? -width / 2 : 0;

  // 脊线在正中间那一行，两侧按到脊线的距离线性塌到 edgeFalloff
  const midRow = (rows - 1) / 2;

  const vertices: HeartRidgeVertex[] = [];
  for (let column = 0; column < columns; column += 1) {
    const sample = samples[column]!;
    const x = x0 + column * stepX;
    const [r, g, b] = sample.zone == null ? REST_RGB : COLOR_TABLE[sample.zone];

    for (let row = 0; row < rows; row += 1) {
      const falloff = midRow > 0 ? 1 - (Math.abs(row - midRow) / midRow) * (1 - edgeFalloff) : 1;
      vertices.push({
        x,
        y: sample.height * maxHeight * Math.max(falloff, 0),
        z: rows > 1 ? -depth / 2 + (row / (rows - 1)) * depth : 0,
        r,
        g,
        b,
      });
    }
  }

  const indices: number[] = [];
  for (let column = 0; column < columns - 1; column += 1) {
    for (let row = 0; row < rows - 1; row += 1) {
      const a = column * rows + row;
      const b = (column + 1) * rows + row;
      const c = (column + 1) * rows + (row + 1);
      const d = column * rows + (row + 1);
      indices.push(a, b, d, b, c, d);
    }
  }

  return {
    samples,
    vertices,
    indices,
    columns,
    rows,
    width,
    depth,
    maxHeight,
    peakBpm: peak?.bpm ?? 0,
    peakDate: peak?.date ?? null,
    averageBpm,
    hasData: recorded.length > 0,
    triangleCount: indices.length / 3,
  };
}

/**
 * 顶点数据 → three 需要的三个 typed array。
 *
 * 抽出来是为了让"数组长度自洽"能被单测覆盖（顶点/颜色长度 = 顶点数 × 3，索引不越界）。
 * 索引用 Uint16：顶点数 = 天数 × 3 ≤ 270，远小于 65535。
 */
export function heartRidgeBuffers(ridge: HeartRidge): {
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
} {
  const positions = new Float32Array(ridge.vertices.length * 3);
  const colors = new Float32Array(ridge.vertices.length * 3);

  ridge.vertices.forEach((vertex, index) => {
    positions[index * 3 + 0] = vertex.x;
    positions[index * 3 + 1] = vertex.y;
    positions[index * 3 + 2] = vertex.z;
    colors[index * 3 + 0] = vertex.r;
    colors[index * 3 + 1] = vertex.g;
    colors[index * 3 + 2] = vertex.b;
  });

  return { positions, colors, indices: Uint16Array.from(ridge.indices) };
}

/* ------------------------------------------------------------------ */
/* 可访问文本摘要                                                       */
/* ------------------------------------------------------------------ */

export function heartRidgeSummary(
  points: ReadonlyArray<HeartRidgePoint> | undefined | null,
  days = 7,
  options: HeartSeriesOptions = {},
): {
  label: string;
  hasData: boolean;
  peakBpm: number;
  peakDate: string | null;
  averageBpm: number;
  windowDays: number;
} {
  const samples = normalizeHeartSeries(points, days, options);
  const recorded = samples.filter((sample) => sample.bpm > 0);

  if (recorded.length === 0) {
    return {
      label: `暂无近 ${days} 天的心率记录`,
      hasData: false,
      peakBpm: 0,
      peakDate: null,
      averageBpm: 0,
      windowDays: samples.length,
    };
  }

  const peak = recorded.reduce((best, sample) => (sample.bpm > best.bpm ? sample : best), recorded[0]!);
  const averageBpm =
    Math.round((recorded.reduce((sum, sample) => sum + sample.bpm, 0) / recorded.length) * 10) / 10;

  return {
    label: `近 ${samples.length} 天心率：最高 ${Math.round(peak.bpm)} 次/分（${peak.date}），日均 ${averageBpm} 次/分`,
    hasData: true,
    peakBpm: peak.bpm,
    peakDate: peak.date,
    averageBpm,
    windowDays: samples.length,
  };
}
