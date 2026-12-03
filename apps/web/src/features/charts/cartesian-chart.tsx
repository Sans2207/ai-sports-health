'use client';

/**
 * 手绘 SVG 图表基座 · 笛卡尔图（折线 / 面积 / 柱 / 散点 / 幽灵线）
 *
 * ── 这个文件为什么存在（批次 B · R1：删 recharts）──────────────────────
 * recharts 在 `/stats` 与 `/body` 的首屏里约 103 KB gz。它换来的东西里，
 * 真正被用到的只有"画线 + 画柱 + 一个 tooltip"。而它带来的问题在这里更贵：
 *   · 每张图各配一套轴/tooltip，四张图**永远不像一个人画的**（方案 P1 的判据）；
 *   · tooltip 只在鼠标里出现 —— 键盘与读屏拿不到（方案 §9.10 明令要改）；
 *   · SSR 尺寸为 0 → 必须"挂载后再画"，于是首屏永远先闪一块骨架。
 *
 * 所以基座自己画。宣言式的调用方只描述 `labels + series`，四张图共用同一套
 * 几何（`./scale.ts`）、同一套刻度、同一套描线（dataviz.css 的 `.fx-draw`）。
 *
 * ── 三条硬约束（逐条对应方案）──────────────────────────────────────
 * ① **描线不调 `getTotalLength()`**：路径写 `pathLength="1"`，CSS 写
 *    `stroke-dasharray: 1`。那一次同步布局会让四张图同时描时卡顿。
 * ② **面积动 mask 的尺寸，不动渐变**：`.fx-area` 的 `mask-size` 从
 *    `0% 100%` → `100% 100%`（写死全不透明的渐变等于没动，方案 §4.3 E29）。
 * ③ **容器内不放玻璃**：`mask` / `filter` 会新建 backdrop root（方案 §2.2），
 *    所以数值胶囊是「实色 tint + hairline + `--sh-2`」，不是真 blur。
 *
 * ── 无障碍（方案 §9.10，硬要求）────────────────────────────────────
 * · 图 `role="img"` + `aria-label` 摘要；摘要由调用方按数据写成人话。
 * · **稀疏图（≤24 点）**：每个数据点是一个真 `<button tabindex="0">` 热区
 *   （28×28，`aria-label` = 该点的全部数值），键盘 Tab 到哪个点就显示哪个胶囊。
 * · **稠密图（>24 点）**：整块绘图区是一个可聚焦游标（`tabindex="0"`），
 *   左右方向键逐点移动，Home/End 跳首尾，变化通过唯一一条 `aria-live`
 *   播报 —— 一张 365 天的图绝不能有 365 个 Tab 停靠点。
 * · 两种模式都给「查看数据表」入口，展开是**真 `<table>`**（原生 `<details>`，
 *   零 JS、纯键盘可用）。
 */

import * as React from 'react';
import { cn } from '@ash/ui';
import { CHART, SERIES_COLORS } from './colors';
import {
  areaPath,
  barPath,
  defaultFormat,
  linear,
  monotonePath,
  niceScale,
  polylinePath,
  type Pt,
} from './scale';

export type ChartSeriesKind = 'line' | 'area' | 'bar' | 'scatter' | 'ghost';

export interface ChartSeries {
  key: string;
  label: string;
  /** 默认 'line' */
  kind?: ChartSeriesKind;
  /** 与 `labels` 同长，`null` = 该处没有数据 */
  values: ReadonlyArray<number | null>;
  /** 缺省按 SERIES_COLORS 顺序取 */
  color?: string;
  /** 数值单位（胶囊与读屏用；轴不重复印单位） */
  unit?: string;
  /** 虚线（当前周期内的辅助线，例如移动平均） */
  dashed?: boolean;
  /** 折线是否画数据点（点少时才开，点多会糊成一条） */
  dots?: boolean;
  /**
   * 数据点出现方式（默认 `'always'` = 老行为，开着 `dots` 就常显）。
   *
   * `'active'` = **平时不画，光标（悬停 / 拖动 / 键盘）落在哪个点才点亮哪个点**。
   * 这是 2026-10-31 视觉升级的取向：常显小圆点在一张 30 点的图上会读成"虚线颗粒"，
   * 而"点只在你问它的时候出现"既干净又明确了当前读数位置。
   */
  pointMode?: 'always' | 'active';
  /** 数值格式化；轴/胶囊/表格/读屏共用同一口径 */
  format?: (value: number) => string;
}

export interface ChartTargetBand {
  from: number;
  to: number;
  label: string;
}

export interface ChartTable {
  caption: string;
  columns: string[];
  rows: Array<Array<string | number>>;
}

export interface CartesianChartProps {
  /** X 轴原始标签（日期 / 组号 / 星期几） */
  labels: readonly string[];
  series: readonly ChartSeries[];
  /** 图高（含坐标轴与标签），默认 220 */
  height?: number;
  /** `role="img"` 的摘要。写人话，例如 "体重趋势，… 从 74.2 降到 72.8 公斤" */
  summary: string;
  /** 固定 Y 域（不给则按数据自动取整） */
  yDomain?: readonly [number, number];
  /** 自动 Y 域时上下各留多少（例如力量曲线留 2 kg） */
  yPad?: number;
  /** 只许整数刻度（体重 / 次数） */
  yInteger?: boolean;
  yTickCount?: number;
  yFormat?: (value: number) => string;
  /** X 轴标签格式化（默认把 ISO 日期缩写为 MM-DD） */
  xFormat?: (label: string, index: number) => string;
  xTickCount?: number;
  /** E36 目标带（显式区间） */
  targetBand?: ChartTargetBand;
  /**
   * E36 目标带（单点目标，例如目标体重）。
   * 带 = 目标值 ± 半个 Y 刻度 —— 刻度由本图自己算，所以"带有多宽"这件事
   * 有据可依（正好一格），不是随手写一个 ±0.5 的魔法数。
   */
  targetValue?: { value: number; label: string };
  /** 折线是否平滑（默认 true = 单调三次样条，不过冲） */
  smooth?: boolean;
  maxBarWidth?: number;
  /** 圈选高亮区间（组数据面板） */
  highlightRange?: readonly [number, number];
  /**
   * 渐变描边（2026-10-31 视觉升级）：折线从左端"淡起"到右端"浓收"，
   * 面积填充也同步加强（0.26 → 0.02）。
   *
   * 为什么用渐变而不是换颜色：一条实色线无论什么色都读作"一条线"，
   * 而渐变让线自己带上**方向感**（时间在往右流），这是 recharts 默认给不了的那点"贵气"。
   * 色相仍由每个 series 的 `color` 决定，本选项只控制"怎么涂"，不引入新色值。
   */
  gradientStroke?: boolean;
  table?: ChartTable;
  emptyLabel?: string;
  className?: string;
}

const PAD_TOP = 12;
const PAD_BOTTOM = 22;
const PAD_RIGHT = 8;
/** 稀疏图热区边长（≥ 相邻间距才不重叠；点少时它就是 44 触控区的等效物） */
const HOT_SIZE = 28;
/** 超过这个点数就改用"单一游标 + 方向键"，否则 Tab 停靠点会爆炸 */
const MAX_POINT_STOPS = 24;

function isoShort(label: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(label) ? label.slice(5) : label;
}

/** 均匀挑出 X 轴要印的标签下标（必含首尾） */
function pickTicks(count: number, want: number): number[] {
  if (count <= 0) return [];
  if (count <= want) return Array.from({ length: count }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < want; i += 1) out.push(Math.round((i * (count - 1)) / (want - 1)));
  return [...new Set(out)];
}

export function CartesianChart({
  labels,
  series,
  height = 220,
  summary,
  yDomain,
  yPad = 0,
  yInteger = false,
  yTickCount = 4,
  yFormat,
  xFormat = isoShort,
  xTickCount,
  targetBand,
  targetValue,
  smooth = true,
  maxBarWidth = 44,
  highlightRange,
  gradientStroke = false,
  table,
  emptyLabel = '暂无数据',
  className,
}: CartesianChartProps) {
  const [width, setWidth] = React.useState(0);
  const [active, setActive] = React.useState<number | null>(null);
  /** 是否正按住拖动（scrub）。用 ref 给事件回调读，state 只驱动样式 */
  const [scrubbing, setScrubbing] = React.useState(false);
  const scrubbingRef = React.useRef(false);
  const plotRef = React.useRef<HTMLDivElement | null>(null);
  const uid = React.useId().replace(/[^a-zA-Z0-9]/g, '');

  React.useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const measure = () => setWidth(Math.round(element.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = labels.length;
  const hasData = count > 0 && series.some((item) => item.values.some((value) => value != null));

  const ySource = React.useMemo(() => {
    const out: number[] = [];
    for (const item of series) {
      for (const value of item.values) if (value != null && Number.isFinite(value)) out.push(value);
    }
    /**
     * 单点目标（例如目标体重）要进 Y 域。
     * 不把它算进去的话，目标落在数据范围外时整条目标带会被裁掉 —— 用户就看不到
     * "离目标还有多远"这个他最想看的距离。代价是目标很远时趋势会被压平，
     * 这是有意的取向：目标带是这张图的主角之一，不是装饰。
     */
    if (targetValue && Number.isFinite(targetValue.value)) out.push(targetValue.value);
    return out;
  }, [series, targetValue]);

  const scale = React.useMemo(
    () => niceScale(ySource, { pad: yPad, ticks: yTickCount, integer: yInteger, domain: yDomain }),
    [ySource, yPad, yTickCount, yInteger, yDomain],
  );

  const formatY = yFormat ?? defaultFormat;
  const yLabels = React.useMemo(() => scale.ticks.map((tick) => formatY(tick)), [scale.ticks, formatY]);

  /** 目标带：显式区间优先；只给单点目标时按"半个 Y 刻度"展成一条带 */
  const resolvedBand = React.useMemo<ChartTargetBand | null>(() => {
    if (targetBand) return targetBand;
    if (!targetValue) return null;
    const step =
      scale.ticks.length > 1
        ? Math.abs(scale.ticks[1]! - scale.ticks[0]!)
        : Math.max((scale.max - scale.min) / 4, 1);
    const half = step / 2 || 0.5;
    const from = targetValue.value - half;
    const to = targetValue.value + half;
    return { from, to, label: `${targetValue.label} ${formatY(from)}–${formatY(to)}` };
  }, [targetBand, targetValue, scale.ticks, scale.min, scale.max, formatY]);

  /** 左留白按最长刻度文案撑开（11px 等宽数字 ≈ 6.2px/字） */
  const leftPad = React.useMemo(() => {
    const longest = yLabels.reduce((best, label) => Math.max(best, label.length), 0);
    return Math.min(Math.max(longest * 6.2 + 10, 30), 56);
  }, [yLabels]);

  const plotWidth = Math.max(width - leftPad - PAD_RIGHT, 0);
  const plotHeight = Math.max(height - PAD_TOP - PAD_BOTTOM, 0);
  const band = count > 0 ? plotWidth / count : 0;
  const baseline = PAD_TOP + plotHeight;

  const toX = React.useCallback(
    (index: number) => leftPad + band * (index + 0.5),
    [leftPad, band],
  );
  const toY = React.useMemo(() => linear(scale.min, scale.max, baseline, PAD_TOP), [scale.min, scale.max, baseline]);

  const labelOf = React.useCallback((index: number) => xFormat(labels[index] ?? '', index), [xFormat, labels]);

  const labelFor = React.useCallback(
    (index: number) => {
      const parts: string[] = [labels[index] ?? ''];
      for (const item of series) {
        const value = item.values[index];
        if (value == null) continue;
        parts.push(`${item.label} ${(item.format ?? defaultFormat)(value)}${item.unit ?? ''}`);
      }
      return parts.join('，');
    },
    [labels, series],
  );

  const hotspot = count > 0 && count <= MAX_POINT_STOPS;

  const activeY = React.useMemo(() => {
    if (active == null) return null;
    let top: number | null = null;
    for (const item of series) {
      const value = item.values[active];
      if (value == null) continue;
      const y = toY(value);
      top = top == null ? y : Math.min(top, y);
    }
    return top;
  }, [active, series, toY]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const current = active ?? count - 1;
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = Math.max(0, current - 1);
    else if (event.key === 'ArrowRight') next = Math.min(count - 1, current + 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else if (event.key === 'Escape') next = null;
    if (next == null && event.key !== 'Escape') return;
    event.preventDefault();
    setActive(next);
  };

  /**
   * 把一个 clientX 换算成数据下标。
   * 用绘图区的 rect 算，而不是"命中了哪个热区"：指针落在两个热区之间时，
   * 仍然应该读到离得近的那个点，否则拖着拖着会卡在空隙里没有读数。
   */
  const indexFromClientX = React.useCallback(
    (clientX: number): number | null => {
      const element = plotRef.current;
      if (!element || band <= 0 || count === 0) return null;
      const rect = element.getBoundingClientRect();
      const offset = clientX - rect.left - leftPad;
      return Math.min(count - 1, Math.max(0, Math.floor(offset / band)));
    },
    [band, count, leftPad],
  );

  /**
   * 拖动 scrub（2026-10-31 视觉升级）：
   *   pointerdown → setPointerCapture → pointermove 一路跟随 → pointerup / cancel 结束
   *
   * 关键在 **setPointerCapture**。原来的实现只挂了 `onPointerMove`，
   * 指针一旦离开绘图区（哪怕只是拖到卡片边缘的留白上），`pointermove`
   * 就不再派发到这张图，读数停在中途 —— 这就是"按住拖动没有反馈"的真正原因，
   * 不是缺 hover，是缺捕获。捕获之后 `pointerleave` 也不再等于"离开"，
   * 所以它只在**没有按住**时才清空读数。
   */
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const element = plotRef.current;
    if (!element) return;
    scrubbingRef.current = true;
    setScrubbing(true);
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      /* 合成事件或老浏览器没有指针捕获：退化成"区内跟随" */
    }
    const index = indexFromClientX(event.clientX);
    if (index != null) setActive(index);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    // 触摸只有按住时才算 scrub；鼠标移动（不按键）就是悬停
    if (event.pointerType === 'touch' && !scrubbingRef.current) return;
    const index = indexFromClientX(event.clientX);
    if (index != null) setActive(index);
  };

  const endScrub = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    setScrubbing(false);
    const element = plotRef.current;
    if (!element) return;
    try {
      if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    } catch {
      /* 已经释放过了 */
    }
  };

  /* ── 空态：与旧 ChartFrame 同形状（高度固定，不跳动）──────────────── */
  if (!hasData) {
    return (
      <div
        className={cn(
          'flex items-center justify-center rounded-md bg-card-2 text-100 text-ink-3',
          className,
        )}
        style={{ height }}
      >
        {emptyLabel}
      </div>
    );
  }

  const xTickIndices = pickTicks(count, Math.max(2, Math.min(xTickCount ?? 5, Math.floor(plotWidth / 56))));

  return (
    <div className={cn('fx-chart', className)}>
      <div
        className={cn('fx-chart__plot', scrubbing && 'is-scrubbing')}
        ref={plotRef}
        style={{ height, userSelect: scrubbing ? 'none' : undefined }}
        tabIndex={hotspot ? undefined : 0}
        role={hotspot ? undefined : 'group'}
        aria-label={hotspot ? undefined : `${summary}。可用左右方向键逐点查看。`}
        onKeyDown={hotspot ? undefined : handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onPointerLeave={() => {
          // 按住拖动时离开不算"离开"：读数要跟着指针走到卡片外也是对的
          if (!scrubbingRef.current) setActive(null);
        }}
      >
        {width > 0 ? (
          <svg
            className="fx-chart__svg"
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={summary}
          >
            <defs>
              {/* 绘图区裁剪：数据线越界时只被切掉，不会溢出卡片 */}
              <clipPath id={`${uid}-clip`}>
                <rect x={leftPad} y={PAD_TOP} width={plotWidth} height={plotHeight} />
              </clipPath>
              {series
                .filter((item) => item.kind === 'area')
                .map((item, index) => {
                  const color = item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]!;
                  return (
                    <linearGradient key={item.key} id={`${uid}-fill-${item.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={color} stopOpacity={gradientStroke ? 0.26 : 0.2} />
                      <stop offset="55%" stopColor={color} stopOpacity={gradientStroke ? 0.1 : 0.06} />
                      <stop offset="100%" stopColor={color} stopOpacity={0.01} />
                    </linearGradient>
                  );
                })}
              {/* 渐变描边：沿时间轴左淡右浓 —— 线的方向感由它自己表达。
                  色相仍来自 series.color，这里只改"怎么涂"，不引入任何新色值。 */}
              {gradientStroke
                ? series.map((item, index) => {
                    const color = item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]!;
                    return (
                      <linearGradient
                        key={`stroke-${item.key}`}
                        id={`${uid}-stroke-${item.key}`}
                        x1="0"
                        y1="0"
                        x2="1"
                        y2="0"
                      >
                        <stop offset="0%" stopColor={color} stopOpacity={0.42} />
                        <stop offset="55%" stopColor={color} stopOpacity={0.9} />
                        <stop offset="100%" stopColor={color} stopOpacity={1} />
                      </linearGradient>
                    );
                  })
                : null}
            </defs>

            {/* E36 目标带：4% α 横带 + 上下 hairline，不用边框 */}
            {resolvedBand ? (
              <g>
                <rect
                  className="fx-target-band"
                  x={leftPad}
                  y={toY(resolvedBand.to)}
                  width={plotWidth}
                  height={Math.max(toY(resolvedBand.from) - toY(resolvedBand.to), 0)}
                />
                <line
                  className="fx-target-edge"
                  x1={leftPad}
                  y1={toY(resolvedBand.to)}
                  x2={leftPad + plotWidth}
                  y2={toY(resolvedBand.to)}
                />
                <line
                  className="fx-target-edge"
                  x1={leftPad}
                  y1={toY(resolvedBand.from)}
                  x2={leftPad + plotWidth}
                  y2={toY(resolvedBand.from)}
                />
                <text className="fx-axis" x={leftPad + 4} y={toY(resolvedBand.to) - 4}>
                  {resolvedBand.label}
                </text>
              </g>
            ) : null}

            {/* E39 刻度：水平网格 + 左侧刻度数字；刻度线 α ≥ .30（原设计 α .10 不可读） */}
            {scale.ticks.map((tick) => (
              <g key={`y-${tick}`}>
                <line
                  className="fx-grid"
                  x1={leftPad}
                  y1={toY(tick)}
                  x2={leftPad + plotWidth}
                  y2={toY(tick)}
                />
                <text className="fx-axis" x={leftPad - 7} y={toY(tick) + 4} textAnchor="end">
                  {formatY(tick)}
                </text>
              </g>
            ))}

            {/* 圈选高亮（组数据面板）：一整列低对比底色，不靠颜色单独表达 */}
            {highlightRange ? (
              <rect
                className="fx-highlight"
                x={leftPad + band * highlightRange[0]}
                y={PAD_TOP}
                width={band * (highlightRange[1] - highlightRange[0] + 1)}
                height={plotHeight}
              />
            ) : null}

            {/* 坐标轴强调（2026-10-31）：X 轴基线比网格线重一档。
                改前只有横向网格、没有"底"，图看着像漂在卡片里 —— 这是"占位图感"
                的一部分来源，成本只有一条 line。 */}
            <line
              className="fx-axis-line"
              x1={leftPad}
              y1={baseline}
              x2={leftPad + plotWidth}
              y2={baseline}
            />

            {/* 正在 scrub 的那一列：极淡一竖，明确"现在读的是这一列" */}
            {scrubbing && active != null ? (
              <rect
                className="fx-scrub-band"
                x={leftPad + band * active}
                y={PAD_TOP}
                width={Math.max(band, 2)}
                height={plotHeight}
              />
            ) : null}

            {/* 数据层整体裁到绘图区内 —— 值越过 Y 域时（例如 ACWR 突发冲到 2 以上）
                线**不能画到卡片外面**：那是"图在说谎"，也是旧版最明显的视觉事故。 */}
            <g clipPath={`url(#${uid}-clip)`}>
              {series.map((item, index) => {
              const color = item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]!;
              const kind = item.kind ?? 'line';
              const points: Pt[] = [];
              for (let i = 0; i < count; i += 1) {
                const value = item.values[i];
                if (value == null) continue;
                points.push({ x: toX(i), y: toY(value) });
              }
              if (points.length === 0) return null;

              if (kind === 'bar') {
                const barWidth = Math.max(Math.min(band * 0.62, maxBarWidth), 2);
                return (
                  <g key={item.key}>
                    {Array.from({ length: count }, (_, i) => {
                      const value = item.values[i];
                      if (value == null) return null;
                      return (
                        <path
                          key={i}
                          className="fx-bar"
                          style={{ '--fx-i': i } as React.CSSProperties}
                          d={barPath(toX(i) - barWidth / 2, barWidth, toY(value), baseline, 5)}
                          fill={`url(#${uid}-bar-${item.key})`}
                          stroke={color}
                          strokeOpacity={0.28}
                          strokeWidth={1}
                        />
                      );
                    })}
                    <defs>
                      <linearGradient id={`${uid}-bar-${item.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={color} stopOpacity={0.92} />
                        <stop offset="100%" stopColor={color} stopOpacity={0.34} />
                      </linearGradient>
                    </defs>
                  </g>
                );
              }

              if (kind === 'scatter') {
                return (
                  <g key={item.key}>
                    {points.map((point, pointIndex) => (
                      <circle
                        key={pointIndex}
                        cx={point.x}
                        cy={point.y}
                        r={3.4}
                        fill={color}
                        fillOpacity={0.82}
                        stroke="var(--c-card)"
                        strokeWidth={1}
                      />
                    ))}
                  </g>
                );
              }

              const d = smooth ? monotonePath(points) : polylinePath(points);
              const ghost = kind === 'ghost';

              return (
                <g key={item.key}>
                  {kind === 'area' ? (
                    <path
                      className="fx-area"
                      style={{ '--fx-i': index } as React.CSSProperties}
                      d={areaPath(points, baseline, smooth)}
                      fill={`url(#${uid}-fill-${item.key})`}
                    />
                  ) : null}

                  {/* 湿印（E29）：线下方一层同色模糊，读作"墨还没干" */}
                  {kind === 'area' || kind === 'line' ? (
                    <path
                      className="fx-wet-ink"
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={2.4}
                      strokeLinecap="round"
                    />
                  ) : null}

                  <path
                    className={ghost ? 'fx-ghost' : item.dashed ? 'fx-dashed' : 'fx-draw'}
                    style={
                      ghost || item.dashed ? undefined : ({ '--fx-i': index } as React.CSSProperties)
                    }
                    d={d}
                    fill="none"
                    stroke={ghost ? undefined : gradientStroke ? `url(#${uid}-stroke-${item.key})` : color}
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  {/* 常显点只在 pointMode='always' 时画；'active' 的点由下方"点亮"层负责 */}
                  {item.dots && (item.pointMode ?? 'always') === 'always' && !ghost
                    ? points.map((point, pointIndex) => (
                        <circle
                          key={pointIndex}
                          cx={point.x}
                          cy={point.y}
                          r={3}
                          fill="var(--c-card)"
                          stroke={color}
                          strokeWidth={2}
                        />
                      ))
                    : null}
                </g>
              );
            })}
            </g>

            {/* X 轴标签：只印挑出来的几个，首尾必在 */}
            {xTickIndices.map((index) => (
              <text
                key={`x-${index}`}
                className="fx-axis"
                x={toX(index)}
                y={height - 6}
                textAnchor={index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle'}
              >
                {labelOf(index)}
              </text>
            ))}

            {/* 十字游标：鼠标悬停 / 键盘游标共用的同一个"读数位置" */}
            {active != null ? (
              <g pointerEvents="none">
                <line
                  className="fx-crosshair"
                  x1={toX(active)}
                  y1={PAD_TOP}
                  x2={toX(active)}
                  y2={baseline}
                />
                {series.map((item, index) => {
                  const value = item.values[active];
                  if (value == null) return null;
                  const color = item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]!;
                  const cx = toX(active);
                  const cy = toY(value);
                  return (
                    // 点亮层（2026-10-31）：光晕 + 实心点 + 细环
                    // 三层是有分工的 —— 光晕负责"被看见"，实心点负责"是哪一个值"，
                    // 细环把点从渐变线上"抠"出来（背景是渐变填充，单靠实心点会糊）。
                    <g key={item.key} className="fx-point-set" style={{ color } as React.CSSProperties}>
                      <circle className="fx-point-halo" cx={cx} cy={cy} r={11} />
                      <circle className="fx-point" cx={cx} cy={cy} r={5} fill={color} />
                      <circle className="fx-point-ring" cx={cx} cy={cy} r={8.5} />
                    </g>
                  );
                })}
              </g>
            ) : null}
          </svg>
        ) : null}

        {/* E30 数值胶囊：实色 tint + hairline（不是真 blur —— 容器里有 mask，见文件头 ③） */}
        {active != null && activeY != null ? (
          <div
            aria-hidden
            className={cn('fx-chip', activeY < 56 && 'is-below')}
            style={{
              left: `clamp(4.5rem, ${toX(active)}px, calc(100% - 4.5rem))`,
              top: activeY,
            }}
          >
            <span className="fx-chip__head">{labels[active] ?? ''}</span>
            {series.map((item, index) => {
              const value = item.values[active];
              if (value == null) return null;
              return (
                <span key={item.key} className="fx-chip__row">
                  <i
                    className="fx-chip__dot"
                    style={{ background: item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]! }}
                  />
                  <span className="fx-chip__name">{item.label}</span>
                  <span className="fx-chip__value tnum">
                    {(item.format ?? defaultFormat)(value)}
                    {item.unit ? <em>{item.unit}</em> : null}
                  </span>
                </span>
              );
            })}
          </div>
        ) : null}

        {/* 稀疏图：每个点一个真 <button>（keyboard / 读屏都拿得到）；pointer-events:none 以免抢走悬停 */}
        {hotspot && width > 0
          ? Array.from({ length: count }, (_, index) => {
              const value = series.find((item) => item.values[index] != null)?.values[index] ?? null;
              const y = value == null ? baseline : toY(value);
              return (
                <button
                  key={index}
                  type="button"
                  tabIndex={0}
                  aria-label={labelFor(index)}
                  onFocus={() => setActive(index)}
                  onBlur={() => setActive(null)}
                  className="fx-hot"
                  style={{
                    left: toX(index) - HOT_SIZE / 2,
                    top: Math.min(Math.max(y - HOT_SIZE / 2, PAD_TOP), baseline - HOT_SIZE),
                    width: HOT_SIZE,
                    height: HOT_SIZE,
                  }}
                />
              );
            })
          : null}
      </div>

      {/* 键盘游标模式的读屏播报：唯一一条 live，且只有聚焦的这张图会更新它 */}
      {!hotspot ? (
        <span className="sr-only" aria-live="polite">
          {active != null ? labelFor(active) : ''}
        </span>
      ) : null}

      {table ? <ChartDataTable table={table} /> : null}
    </div>
  );
}

/**
 * 「查看数据表」：原生 `<details>`，零 JS、纯键盘可用。
 * 内容按需挂载 —— 365 行的表不该在首屏就进 DOM。
 */
function ChartDataTable({ table }: { table: ChartTable }) {
  const [open, setOpen] = React.useState(false);
  return (
    <details
      className="fx-chart__table"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="fx-chart__summary">查看数据表</summary>
      {open ? (
        <div className="fx-chart__scroll">
          <table>
            <caption className="sr-only">{table.caption}</caption>
            <thead>
              <tr>
                {table.columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) =>
                    cellIndex === 0 ? (
                      <th key={cellIndex} scope="row">
                        {cell}
                      </th>
                    ) : (
                      <td key={cellIndex} className="tnum">
                        {cell}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </details>
  );
}

/** 图例（少数字段需要说明线型；颜色之外还写了文字，满足"不能只靠颜色"） */
export function ChartLegend({ series }: { series: ReadonlyArray<ChartSeries> }) {
  if (series.length < 2) return null;
  return (
    <ul className="fx-legend">
      {series.map((item, index) => (
        <li key={item.key}>
          <i
            className={cn('fx-legend__mark', (item.dashed || item.kind === 'ghost') && 'is-dashed')}
            style={{ borderColor: item.color ?? SERIES_COLORS[index % SERIES_COLORS.length]! }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

export { CHART };