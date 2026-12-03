/**
 * S5 · 训练负荷曲面的纯计算（规格 §16.2 S5）
 *
 * 规格原话：「近 30 天训练量 × 时间曲面，**隆起 = 高负荷日**」，
 * 构成是「程序化 heightfield + 顶点色」。
 *
 * 两个关键决定：
 *  ① **归一化用窗口内峰值**（而不是绝对值），理由和 `normalizeMuscleLoad`
 *     同源：轻量级用户和举重运动员看到的是同一张"形状图"，而不是
 *     一个人全是平原、一个人全是尖峰。
 *  ② **没记录的那天画成 0 高度而不是插值补齐**。规格 §16.1 只对
 *     "缺失的食材/未达成的配重片"要求画幽灵；训练负荷里"那天没练"
 *     就是一个真实的 0（休息日本来就该是平的），补齐反而在骗人。
 *     所以这里 0 是 0，不参与插值。
 *
 * ⚠️ 纯函数：不 import three。直接产出 `Float32Array` 顶点数据，
 * 组件那边只做一次 `<bufferGeometry><bufferAttribute …/>`。
 */

/** 近 N 天的训练负荷（数据来自 `VisualDataSet.loadSurface`） */
export interface LoadPoint {
  date: string;
  load: number;
}

/** 负荷档位（配色语义与 2D `MuscleMap2D.heatColor` 对齐：越高越红） */
export type LoadTier = 'peak' | 'high' | 'mid' | 'low' | 'rest';

export const LOAD_TIER_THRESHOLDS = { peak: 0.8, high: 0.5, mid: 0.25 } as const;

export const LOAD_TIER_COLORS: Record<LoadTier, string> = {
  peak: '#F43F5E',
  high: '#F59E0B',
  mid: '#3B82F6',
  low: '#22D3EE',
  rest: '#1E293B',
};

export function loadTier(normalized: number): LoadTier {
  if (!Number.isFinite(normalized) || normalized <= 0) return 'rest';
  if (normalized >= LOAD_TIER_THRESHOLDS.peak) return 'peak';
  if (normalized >= LOAD_TIER_THRESHOLDS.high) return 'high';
  if (normalized >= LOAD_TIER_THRESHOLDS.mid) return 'mid';
  return 'low';
}

/**
 * 把一天的负荷夹到 0 以上（NaN / 负数 → 0）。
 * 单独抽出来是因为它同时被"取值"与"归一化"两处用到。
 */
export function sanitizeLoad(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/** 窗口内的峰值（归一化的分母）。全 0 / 空数组 → 0 */
export function peakLoad(points: ReadonlyArray<LoadPoint>): number {
  return points.reduce((max, point) => Math.max(max, sanitizeLoad(point.load)), 0);
}

/** 单个采样点归一化后的结果 */
export interface LoadSample {
  date: string;
  /** 原始负荷 */
  load: number;
  /** 归一化 0~1（以窗口峰值为 1） */
  normalized: number;
  /** 归一化高度 0~1（= normalized，保留独立字段便于组件直接用） */
  height: number;
  tier: LoadTier;
  color: string;
}

/**
 * 取窗口内最近 N 天并归一化。
 *
 * 约定：
 *  - 按**数组末尾**为最新（后端给的是升序，所以尾部切片就是"最近 N 天"）
 *  - 峰值为 0（全休息）→ 全部归一化为 0，不会除零
 *  - 保留 3 位小数：heightfield 顶点用 Float32，3 位足够肉眼分辨
 */
export function normalizeLoadSeries(points: ReadonlyArray<LoadPoint> | undefined | null, days = 30): LoadSample[] {
  if (!points || points.length === 0) return [];

  const windowDays = Math.max(Math.floor(days), 1);
  const windowed = points.slice(Math.max(points.length - windowDays, 0));
  const peak = peakLoad(windowed);

  return windowed.map((point) => {
    const load = sanitizeLoad(point.load);
    const normalized = peak > 0 ? Math.round((load / peak) * 1000) / 1000 : 0;

    return {
      date: point.date,
      load,
      normalized,
      height: normalized,
      tier: loadTier(normalized),
      color: LOAD_TIER_COLORS[loadTier(normalized)],
    };
  });
}

/* ------------------------------------------------------------------ */
/* heightfield：把一天序列摊成一张可渲染的曲面                          */
/* ------------------------------------------------------------------ */

export interface LoadSurfaceVertex {
  x: number;
  y: number;
  z: number;
  /** 顶点色（RGBA 分量 0~1，three 的 vertexColors 需要线性值） */
  r: number;
  g: number;
  b: number;
}

export interface LoadSurfaceOptions {
  /** 曲面宽度（世界单位） */
  width?: number;
  /** 曲面进深（世界单位） */
  depth?: number;
  /** 峰值对应的高度（世界单位） */
  maxHeight?: number;
  /** 顶点配色：'gradient' = §19.2 的蓝→红渐变（默认），'tier' = 初版的 5 档离散色 */
  colorMode?: LoadColorMode;
}

export interface LoadSurface {
  samples: LoadSample[];
  vertices: LoadSurfaceVertex[];
  /** 三角形索引（每 6 个一组：一个 quad = 2 tri） */
  indices: number[];
  /** 网格列数 = 采样点数 */
  columns: number;
  /** 网格行数（固定 2：进深方向的两条边） */
  rows: number;
  width: number;
  depth: number;
  maxHeight: number;
  peakLoad: number;
  averageLoad: number;
  hasData: boolean;
}

const COLOR_TABLE: Record<LoadTier, [number, number, number]> = {
  peak: [0.957, 0.247, 0.369],
  high: [0.961, 0.62, 0.043],
  mid: [0.231, 0.51, 0.965],
  low: [0.133, 0.827, 0.933],
  rest: [0.118, 0.161, 0.231],
};

/* ------------------------------------------------------------------ */
/* B3 升级①：顶点色蓝→红渐变（规格 §19.2「统计 /stats」行）             */
/* ------------------------------------------------------------------ */

/**
 * 连续渐变色标（蓝 → 青 → 琥珀 → 红）。
 *
 * 为什么换成连续渐变：初版用的是 5 档离散色（`LOAD_TIER_COLORS`），
 * 相邻两天一个 24%、一个 26% 就会被涂成两种颜色，看起来像"数据跳变"，
 * 其实只是压在档位边界上。规格 §19.2 要的是「**顶点色蓝→红渐变**」，
 * 连续色标顺带把这个假跳变消掉了。
 *
 * 端点是刻意选的：0 负荷 = rest 深灰（休息日不该有颜色），
 * 低负荷 = 蓝，峰值 = 红 —— 与 2D 热力图「越高越红」仍然同源。
 * 身体页的水晶柱也复用这份渐变（`crystal-columns.ts`），
 * 全站一个色标，用户不用学两遍。
 */
export const LOAD_GRADIENT_STOPS: ReadonlyArray<{ stop: number; rgb: [number, number, number] }> = [
  { stop: 0, rgb: [0.118, 0.161, 0.231] }, // #1E293B rest
  { stop: 0.15, rgb: [0.231, 0.51, 0.965] }, // #3B82F6 蓝
  { stop: 0.5, rgb: [0.133, 0.827, 0.933] }, // #22D3EE 青
  { stop: 0.75, rgb: [0.961, 0.62, 0.043] }, // #F59E0B 琥珀
  { stop: 1, rgb: [0.957, 0.247, 0.369] }, // #F43F5E 红
];

/** 归一化值 → 渐变色（0~1 三分量）。输入越界会被夹住，不会返回 NaN */
export function loadGradientColor(normalized: number): [number, number, number] {
  const t = Number.isFinite(normalized) ? Math.min(Math.max(normalized, 0), 1) : 0;

  for (let i = 1; i < LOAD_GRADIENT_STOPS.length; i += 1) {
    const prev = LOAD_GRADIENT_STOPS[i - 1]!;
    const next = LOAD_GRADIENT_STOPS[i]!;
    if (t <= next.stop) {
      const span = next.stop - prev.stop;
      const local = span > 0 ? (t - prev.stop) / span : 0;
      return [
        Math.round((prev.rgb[0] + (next.rgb[0] - prev.rgb[0]) * local) * 1000) / 1000,
        Math.round((prev.rgb[1] + (next.rgb[1] - prev.rgb[1]) * local) * 1000) / 1000,
        Math.round((prev.rgb[2] + (next.rgb[2] - prev.rgb[2]) * local) * 1000) / 1000,
      ];
    }
  }

  return [...LOAD_GRADIENT_STOPS[LOAD_GRADIENT_STOPS.length - 1]!.rgb];
}

/**
 * 顶点配色模式。
 *
 * `gradient`（默认）= §19.2 要求的蓝→红渐变；`tier` = 初版的 5 档离散色。
 * 保留 `tier` 不是为兼容，是因为"哪天进了高负荷档"这件事用离散色更好读，
 * 需要时（比如截图对比）能一键切回。
 */
export type LoadColorMode = 'gradient' | 'tier';

/**
 * 生成 heightfield。
 *
 * 网格结构：`columns = 采样点数` × `rows = 2`。
 * 为什么只有 2 行：规格说的是"训练量 × 时间曲面"，第二个维度就是时间本身，
 * 再加一维只会得到一张看不懂的网。2 行足够在斜视角下读出"曲面"，
 * 并且把 draw call 压到最低（低端机上这是硬指标）。
 */
export function buildLoadSurface(
  points: ReadonlyArray<LoadPoint> | undefined | null,
  days = 30,
  options: LoadSurfaceOptions = {},
): LoadSurface {
  const { width = 4.2, depth = 1.15, maxHeight = 1.05, colorMode = 'gradient' } = options;

  const samples = normalizeLoadSeries(points, days);
  const columns = samples.length;
  const rows = 2;

  const averageLoad =
    samples.length > 0 ? Math.round((samples.reduce((sum, s) => sum + s.load, 0) / samples.length) * 10) / 10 : 0;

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
      peakLoad: 0,
      averageLoad: 0,
      hasData: false,
    };
  }

  // 单点时也要有宽度，否则场景会退化成一条线（读不出"曲面"）
  const stepX = columns > 1 ? width / (columns - 1) : width;
  const x0 = columns > 1 ? -width / 2 : 0;

  const vertices: LoadSurfaceVertex[] = [];

  for (let column = 0; column < columns; column += 1) {
    const sample = samples[column]!;
    const x = x0 + column * stepX;
    const [r, g, b] = colorMode === 'tier' ? COLOR_TABLE[sample.tier] : loadGradientColor(sample.height);

    for (let row = 0; row < rows; row += 1) {
      vertices.push({
        x,
        y: sample.height * maxHeight,
        // 进深方向居中：z ∈ [-depth/2, +depth/2]
        z: rows > 1 ? -depth / 2 + (row / (rows - 1)) * depth : 0,
        r,
        g,
        b,
      });
    }
  }

  // quad → 2 triangles；顶点索引 = column * rows + row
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
    peakLoad: peakLoad(samples.map((s) => ({ date: s.date, load: s.load }))),
    averageLoad,
    hasData: true,
  };
}

/**
 * 把顶点数据转成 three 需要的三个 `Float32Array`。
 *
 * 抽出来是为了让"数组长度自洽"这件事能被单测覆盖：
 *  positions.length === vertices.length × 3，且索引不越界。
 */
export function surfaceBuffers(surface: LoadSurface): {
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint16Array;
} {
  const positions = new Float32Array(surface.vertices.length * 3);
  const colors = new Float32Array(surface.vertices.length * 3);

  surface.vertices.forEach((vertex, index) => {
    positions[index * 3 + 0] = vertex.x;
    positions[index * 3 + 1] = vertex.y;
    positions[index * 3 + 2] = vertex.z;
    colors[index * 3 + 0] = vertex.r;
    colors[index * 3 + 1] = vertex.g;
    colors[index * 3 + 2] = vertex.b;
  });

  // Uint16 而不是 Uint32：顶点数 = columns × 2 ≤ 60，远小于 65535；
  // 用 16 位索引能少一半上传带宽（低端机带宽比算力更早成为瓶颈）。
  return { positions, colors, indices: Uint16Array.from(surface.indices) };
}

/* ------------------------------------------------------------------ */
/* B3 升级②：时间扫描线（规格 §19.2「统计 /stats」行）                   */
/* ------------------------------------------------------------------ */

/**
 * 扫描线的全部可调参数。
 *
 * **刻意做成有限时长**（默认跑 2 圈约 8.4 秒就停），不是无限循环：
 * `frameloop="demand"` 要求每一帧都自己判断"还要不要再画一帧"，
 * 无限循环的扫描线等于让浏览器一直烧电，与 §16.4③「静止场景不烧电」冲突。
 * 规格 §19.5 B3 允许"该效果需要常驻帧"，但那要**只在 full 档开**；
 * 这里选了更省的那条路：跑完两圈自动停，standard 档也能看。
 */
export interface ScanlineOptions {
  /** 扫完一整条时间轴需要的毫秒数 */
  periodMs?: number;
  /** 扫描带的宽度（归一化时间轴上的比例） */
  width?: number;
  /** 隆起 + 发光的强度倍率 */
  intensity?: number;
  /** 扫几圈（≥1；跑完 `loops × periodMs` 后 `active` 归 0） */
  loops?: number;
}

export const SCANLINE_DEFAULTS = {
  periodMs: 4200,
  width: 0.12,
  intensity: 1,
  loops: 2,
} as const;

/** 扫描线这一帧要写进 shader 的四个 uniform */
export interface ScanlineState {
  /** 扫描位置（归一化时间轴 0~1） */
  progress: number;
  /** 扫描带宽度（0~1，已被夹到安全域） */
  width: number;
  /** 强度（0~2） */
  intensity: number;
  /** 1 = 还在扫；0 = 已结束，调用方据此停 `invalidate()` */
  active: number;
}

/** 参数清洗：NaN / 0 / 负数一律退回默认值，保证 uniform 永远落在合法域里 */
function sanitizeScanlineOptions(options: ScanlineOptions = {}): Required<ScanlineOptions> {
  // 周期非法（NaN / ≤0）→ 退回默认；给得太小 → 夹到 200ms（再快就闪成噪点了）
  const periodMs =
    Number.isFinite(options.periodMs) && options.periodMs! > 0
      ? Math.max(Math.floor(options.periodMs!), 200)
      : SCANLINE_DEFAULTS.periodMs;
  const width = Number.isFinite(options.width)
    ? Math.min(Math.max(options.width!, 0.02), 0.5)
    : SCANLINE_DEFAULTS.width;
  const intensity = Number.isFinite(options.intensity)
    ? Math.min(Math.max(options.intensity!, 0), 2)
    : SCANLINE_DEFAULTS.intensity;
  const loops = Number.isFinite(options.loops) ? Math.max(Math.floor(options.loops!), 1) : SCANLINE_DEFAULTS.loops;

  return { periodMs, width, intensity, loops };
}

/**
 * 某一时刻的扫描线 uniform。
 *
 * 取值域是硬约束（写进 shader 的 uniform 越界会直接把画面画穿）：
 *  - `progress ∈ [0, 1]`（含 1：扫完停在最右端）
 *  - `width ∈ [0.02, 0.5]`
 *  - `intensity ∈ [0, 2]`
 *  - `active ∈ {0, 1}`
 * 非法 `elapsedMs`（NaN / 负数 / Infinity）一律按 0 处理。
 */
export function scanlineUniforms(elapsedMs: number, options: ScanlineOptions = {}): ScanlineState {
  const { periodMs, width, intensity, loops } = sanitizeScanlineOptions(options);
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(elapsedMs, 0) : 0;
  const totalMs = periodMs * loops;

  // 跑完预定圈数：停在末端、强度归零、active=0（组件据此停 invalidate）
  if (elapsed >= totalMs) {
    return { progress: 1, width, intensity: 0, active: 0 };
  }

  const phase = (elapsed % periodMs) / periodMs;
  return {
    progress: Math.round(Math.min(Math.max(phase, 0), 1) * 1000) / 1000,
    width,
    intensity,
    active: 1,
  };
}

/* ------------------------------------------------------------------ */
/* 扫描线要用的两个额外顶点属性                                         */
/* ------------------------------------------------------------------ */

/**
 * 每个顶点在**时间轴**上的归一化位置（0 = 最老的一天，1 = 最近一天）。
 *
 * 为什么不直接在 shader 里用 `position.x` 换算：曲面会被 `scale.y` 做生长动画，
 * 而 X 不变倒还好；真正的问题是宿主可能改 `width` ——
 * 把归一化位置**烘进顶点属性**后，shader 只管比大小，宿主怎么改尺寸都不会错。
 */
export function surfaceProgress(surface: LoadSurface): Float32Array {
  const progress = new Float32Array(surface.vertices.length);
  const lastColumn = Math.max(surface.columns - 1, 1);

  surface.vertices.forEach((_, index) => {
    const column = Math.floor(index / surface.rows);
    progress[index] = column / lastColumn;
  });

  return progress;
}

/**
 * 顶点法线（扫描线的隆起要靠它做光照）。
 *
 * 网格只有 2 行，进深方向 `y` 恒定，所以法线只在 X–Y 平面里倾斜：
 * 用相邻列的中心差分求 `dy`，法线 = normalize(−dy·stepZ, stepX·stepZ, 0)。
 * 比 `computeVertexNormals()` 便宜（不用建面法线再平均），
 * 而且是**纯函数**，能被单测覆盖。
 */
export function surfaceNormals(surface: LoadSurface): Float32Array {
  const normals = new Float32Array(surface.vertices.length * 3);
  if (surface.columns === 0) return normals;

  const stepX = surface.columns > 1 ? surface.width / (surface.columns - 1) : surface.width;
  const stepZ = surface.rows > 1 ? surface.depth / (surface.rows - 1) : surface.depth;

  for (let column = 0; column < surface.columns; column += 1) {
    const prev = surface.samples[Math.max(column - 1, 0)]!;
    const next = surface.samples[Math.min(column + 1, surface.columns - 1)]!;
    const dy = (next.height - prev.height) * surface.maxHeight;

    const nx = -dy * stepZ;
    const ny = stepX * stepZ;
    const length = Math.hypot(nx, ny) || 1;

    for (let row = 0; row < surface.rows; row += 1) {
      const offset = (column * surface.rows + row) * 3;
      normals[offset + 0] = nx / length;
      normals[offset + 1] = ny / length;
      normals[offset + 2] = 0;
    }
  }

  return normals;
}

/* ------------------------------------------------------------------ */
/* 可访问文本摘要                                                      */
/* ------------------------------------------------------------------ */

export function loadSurfaceSummary(points: ReadonlyArray<LoadPoint> | undefined | null, days = 30): {
  label: string;
  hasData: boolean;
  peakDate: string | null;
  peakValue: number;
  averageValue: number;
  windowDays: number;
} {
  const samples = normalizeLoadSeries(points, days);

  if (samples.length === 0) {
    return {
      label: `暂无近 ${days} 天的训练负荷记录`,
      hasData: false,
      peakDate: null,
      peakValue: 0,
      averageValue: 0,
      windowDays: days,
    };
  }

  const peak = samples.reduce((best, sample) => (sample.load > best.load ? sample : best), samples[0]!);
  const averageValue =
    Math.round((samples.reduce((sum, sample) => sum + sample.load, 0) / samples.length) * 10) / 10;

  const label =
    samples.length === 0
      ? '暂无训练负荷记录'
      : `近 ${samples.length} 天训练负荷：峰值 ${Math.round(peak.load)}（${peak.date}），日均 ${averageValue}`;

  return {
    label,
    hasData: true,
    peakDate: peak.date,
    peakValue: peak.load,
    averageValue,
    windowDays: samples.length,
  };
}
