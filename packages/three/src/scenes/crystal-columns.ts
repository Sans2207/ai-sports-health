/**
 * B3 · 水晶柱阵的纯计算（规格 §19.2「身体 /body」行）
 *
 * 规格原话：「体重曲线卡：**3D 水晶柱阵**（90 天体重为柱高，
 * 玻璃感 `MeshPhysicalMaterial`，standard 档）」，技术栏写的是
 * 「Instances + physical material」。
 *
 * 四个关键决定：
 *  ① **玻璃感用 clearcoat，不用 transmission**。规格 §19.4 明令：
 *     「真折射仍禁止（每帧重渲染）」。transmission 会把整帧拷进
 *     一张 render target 再采样，等于每帧多渲染一遍场景 ——
 *     在中端安卓上是直接的掉帧源。clearcoat 只加一层高光，
 *     代价是几个 ALU 指令，视觉上"像玻璃"已经够用。
 *  ② **柱阵用 `InstancedMesh`**，90 根柱子只占 **1 个 draw call**
 *     （逐根 mesh 就是 90 个，直接吃掉 §19.5 B3「draw call ≤120」的大半预算）。
 *     柱高差异走实例矩阵的 Y 缩放，颜色走 `instanceColor`。
 *  ③ **柱高按窗口内 min/max 归一化，但设最小跨度 `MIN_SPAN_KG`**：
 *     体重一个月内常常只波动几百克，纯 min/max 归一化会把这点噪声
 *     放大成"从地面到天花板"的参差，读起来像数据出错。
 *     跨度不足 1kg 时以均值为中心上下各撑 0.5kg，柱子就只剩"缓慢的坡"。
 *  ④ **没记录的那天画矮墩，不插值补齐**：与 S5「休息日是真的 0」同源 ——
 *     缺的那天就是缺的，补齐是在骗人。矮墩（而非消失）保证
 *     "柱阵缺了一块"这件事本身可见（规格 §16.1「缺失 ≠ 零」）。
 *
 * ⚠️ 纯函数：不 import three / React，只产出实例矩阵要用的位移与缩放。
 */

import { loadGradientColor } from './load-surface.ts';

/** 单日体重（驱动水晶柱阵）。数组按日期升序，尾部是最近一天 */
export interface WeightPoint {
  /** ISO 日期 `YYYY-MM-DD` */
  date: string;
  /** 体重（kg）；NaN / ≤0 视为"这天没称" */
  weightKg: number;
}

/** 柱阵最多 90 根（规格 §19.2 写的是 90 天） */
export const MAX_CRYSTAL_COLUMNS = 90;

/** 归一化时强制撑开的最小跨度（kg），见上面决定 ③ */
export const MIN_WEIGHT_SPAN_KG = 1;

/** 体重值清洗：NaN / Infinity / ≤0 → 0（0 = 这天没称） */
export function sanitizeWeight(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value;
}

/** 没记录那天的矮墩色（深灰，不是消失） */
export const CRYSTAL_MISSING_COLOR = '#334155';

export interface WeightSample {
  date: string;
  /** 清洗后的体重（0 = 没称） */
  weightKg: number;
  /** 归一化 0~1（窗口内最低为 0、最高为 1） */
  normalized: number;
  /** 柱高（世界单位，已含 minHeight 底座） */
  height: number;
  /** 这天没称 */
  missing: boolean;
  color: string;
}

export interface CrystalOptions {
  /** 最矮柱高（世界单位）：保证"缺数据的那天"也看得见，而不是消失 */
  minHeight?: number;
  /** 最高柱高（世界单位） */
  maxHeight?: number;
  /** 目标体重（kg），给了就按"相对目标的偏离"上色 */
  targetKg?: number | null;
}

/**
 * 取最近 N 天并归一化。
 *
 * 归一化窗口：`[lo, hi]` = 有效体重的最小/最大；跨度小于
 * `MIN_WEIGHT_SPAN_KG` 时以均值为中心撑开到 1kg，避免把噪声放大成假趋势。
 * 全部没称 → 归一化一律 0，不会除零。
 */
export function normalizeWeightSeries(
  points: ReadonlyArray<WeightPoint> | undefined | null,
  days = MAX_CRYSTAL_COLUMNS,
  options: CrystalOptions = {},
): WeightSample[] {
  if (!points || points.length === 0) return [];

  const { minHeight = 0.2, maxHeight = 1.7, targetKg = null } = options;
  // 窗口硬顶在 90 天：规格 §19.2 写死"90 天"，超过的部分不进画面
  // （这样 `instanceCount ≤ MAX_CRYSTAL_COLUMNS` 是**永远成立**的不变式，
  //   而不是"看宿主传多少"）
  const windowDays = Math.min(Math.max(Math.floor(days), 1), MAX_CRYSTAL_COLUMNS);
  const windowed = points.slice(Math.max(points.length - windowDays, 0));

  const recorded = windowed.map((point) => sanitizeWeight(point?.weightKg)).filter((value) => value > 0);

  const rawMin = recorded.length > 0 ? Math.min(...recorded) : 0;
  const rawMax = recorded.length > 0 ? Math.max(...recorded) : 0;
  let lo = rawMin;
  let hi = rawMax;

  if (recorded.length > 0 && hi - lo < MIN_WEIGHT_SPAN_KG) {
    const center = (lo + hi) / 2;
    lo = center - MIN_WEIGHT_SPAN_KG / 2;
    hi = center + MIN_WEIGHT_SPAN_KG / 2;
  }

  const span = hi - lo;

  return windowed.map((point) => {
    const weightKg = sanitizeWeight(point?.weightKg);
    const missing = weightKg === 0;
    const normalized = missing || span <= 0 ? 0 : Math.round(Math.min(Math.max((weightKg - lo) / span, 0), 1) * 1000) / 1000;
    const height = missing
      ? round(minHeight * 0.5, 4)
      : round(minHeight + normalized * (maxHeight - minHeight), 4);

    return {
      date: point?.date ?? '',
      weightKg,
      normalized,
      height,
      missing,
      color: missing ? CRYSTAL_MISSING_COLOR : weightColorOf(weightKg, targetKg, lo, hi),
    };
  });
}

/**
 * 单根柱子的颜色。
 *
 * 给了目标体重 → 按**偏离目标**上色（低于目标偏蓝、达标偏绿、高于目标偏红），
 * 因为体重这条线"接近目标"才是用户真正关心的；
 * 没给目标 → 退回"越高越红"的通用渐变，与 S5 负荷曲面同一套色标。
 */
export function weightColorOf(
  weightKg: number,
  targetKg: number | null,
  minWeightKg: number,
  maxWeightKg: number,
): string {
  const weight = sanitizeWeight(weightKg);
  if (weight === 0) return CRYSTAL_MISSING_COLOR;

  if (targetKg != null && Number.isFinite(targetKg) && targetKg > 0) {
    const deviation = weight - targetKg;
    if (deviation <= -2) return '#3B82F6';
    if (deviation <= -0.5) return '#22D3EE';
    if (deviation < 0.5) return '#A3E635';
    if (deviation < 2) return '#F59E0B';
    return '#F43F5E';
  }

  const span = maxWeightKg - minWeightKg;
  const t = span > 0 ? Math.min(Math.max((weight - minWeightKg) / span, 0), 1) : 0;
  return rgbToHex(loadGradientColor(t));
}

/* ------------------------------------------------------------------ */
/* 柱阵布局                                                            */
/* ------------------------------------------------------------------ */

export interface CrystalColumn extends WeightSample {
  /** 实例下标（= `InstancedMesh` 的 instanceId） */
  index: number;
  /** 网格列 / 行 */
  column: number;
  row: number;
  /** 世界坐标（柱底面中心） */
  x: number;
  z: number;
}

export interface CrystalField {
  columns: CrystalColumn[];
  /** 实例数 = 柱子数（InstancedMesh 的 count；1 个 draw call 画完） */
  instanceCount: number;
  columnsPerRow: number;
  rows: number;
  /** 柱心间距（世界单位） */
  spacing: number;
  minHeight: number;
  maxHeight: number;
  minWeightKg: number;
  maxWeightKg: number;
  targetKg: number | null;
  /** 最近一次体重与 90 天前的差值（kg，正 = 变重） */
  deltaKg: number | null;
  latestWeightKg: number | null;
  hasData: boolean;
  /** 三角面数上限（六棱柱 = 12 侧面 + 8 顶底），用于 §19.5 B3 验收 */
  triangleCount: number;
}

export interface CrystalLayoutOptions extends CrystalOptions {
  /** 柱心间距（世界单位） */
  spacing?: number;
  /** 每行几根（不给就按 √n 自动排成近似方阵） */
  columnsPerRow?: number;
  /** 每行最多几根（避免 90 根排成一长条） */
  maxColumnsPerRow?: number;
  /** 棱柱边数（6 = 六棱柱，水晶感；4 = 方柱，standard 档省面） */
  sides?: number;
}

/**
 * 生成柱阵。
 *
 * 三角面数 = 实例数 × (棱柱侧面 + 顶底)
 *          ≤ 90 × (6×2 + 4×2) = **1800**，远低于 300k 上限。
 */
export function buildCrystalColumns(
  points: ReadonlyArray<WeightPoint> | undefined | null,
  days = MAX_CRYSTAL_COLUMNS,
  options: CrystalLayoutOptions = {},
): CrystalField {
  const {
    minHeight = 0.2,
    maxHeight = 1.7,
    targetKg = null,
    spacing = 0.34,
    columnsPerRow,
    maxColumnsPerRow = 16,
    sides = 6,
  } = options;

  const samples = normalizeWeightSeries(points, days, { minHeight, maxHeight, targetKg });
  const recorded = samples.filter((sample) => !sample.missing);

  const minWeightKg = recorded.length > 0 ? Math.min(...recorded.map((sample) => sample.weightKg)) : 0;
  const maxWeightKg = recorded.length > 0 ? Math.max(...recorded.map((sample) => sample.weightKg)) : 0;

  const perRow = resolveColumnsPerRow(samples.length, columnsPerRow, maxColumnsPerRow);
  const rows = samples.length > 0 ? Math.ceil(samples.length / perRow) : 0;

  const columns: CrystalColumn[] = samples.map((sample, index) => {
    const column = index % perRow;
    const row = Math.floor(index / perRow);
    return {
      ...sample,
      index,
      column,
      row,
      // 居中排布：柱阵整体落在原点附近，相机不用为偏移改机位
      x: round((column - (perRow - 1) / 2) * spacing, 4),
      z: round((row - (rows - 1) / 2) * spacing, 4),
    };
  });

  const latest = [...recorded].pop() ?? null;
  const first = recorded[0] ?? null;

  return {
    columns,
    instanceCount: columns.length,
    columnsPerRow: perRow,
    rows,
    spacing,
    minHeight,
    maxHeight,
    minWeightKg: round(minWeightKg, 2),
    maxWeightKg: round(maxWeightKg, 2),
    targetKg: targetKg ?? null,
    deltaKg: latest && first ? round(latest.weightKg - first.weightKg, 2) : null,
    latestWeightKg: latest ? round(latest.weightKg, 2) : null,
    hasData: recorded.length > 0,
    // 棱柱：侧面 sides × 2 个三角形 + 上下两个 sides−2 三角形封盖
    triangleCount: columns.length * (sides * 2 + Math.max(sides - 2, 0) * 2),
  };
}

/** 每行几根：默认排成"宽扁的方阵"（宽:深 ≈ 1.6:1），长条阵在斜视角下读不出趋势 */
function resolveColumnsPerRow(count: number, columnsPerRow?: number, maxColumnsPerRow = 16): number {
  if (count <= 0) return 0;

  const cap = Math.max(Math.floor(maxColumnsPerRow), 1);
  if (columnsPerRow != null && Number.isFinite(columnsPerRow)) {
    return Math.min(Math.max(Math.floor(columnsPerRow), 1), Math.min(count, cap));
  }

  const auto = Math.max(Math.round(Math.sqrt(count * 1.6)), 1);
  return Math.min(auto, Math.min(count, cap));
}

/* ------------------------------------------------------------------ */
/* 文案                                                                */
/* ------------------------------------------------------------------ */

export function crystalFieldSummary(
  points: ReadonlyArray<WeightPoint> | undefined | null,
  days = MAX_CRYSTAL_COLUMNS,
  targetKg: number | null = null,
): {
  label: string;
  hasData: boolean;
  latestWeightKg: number | null;
  deltaKg: number | null;
  windowDays: number;
} {
  const samples = normalizeWeightSeries(points, days, { targetKg });
  const recorded = samples.filter((sample) => !sample.missing);

  if (recorded.length === 0) {
    return { label: `暂无近 ${days} 天的体重记录`, hasData: false, latestWeightKg: null, deltaKg: null, windowDays: 0 };
  }

  const latest = recorded[recorded.length - 1]!;
  const first = recorded[0]!;
  const deltaKg = round(latest.weightKg - first.weightKg, 2);
  const direction = deltaKg > 0 ? `较 ${first.date} 增加` : deltaKg < 0 ? `较 ${first.date} 减少` : '与起点持平';
  const absolute = Math.abs(deltaKg);

  return {
    label: `近 ${samples.length} 天体重：最新 ${latest.weightKg} 公斤（${latest.date}），${direction} ${absolute} 公斤`,
    hasData: true,
    latestWeightKg: latest.weightKg,
    deltaKg,
    windowDays: samples.length,
  };
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function rgbToHex([r, g, b]: readonly [number, number, number]): string {
  const channel = (value: number) =>
    Math.round(Math.min(Math.max(value, 0), 1) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(r)}${channel(g)}${channel(b)}`.toUpperCase();
}

function round(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
