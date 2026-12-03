'use client';

/**
 * 身体趋势图（2026-10-30 · 批次 B：recharts → 手绘 SVG 基座）
 *
 * 两张卡：
 *  - <WeightTrendCard>      体重 + 移动平均，7/30/90/365 天分段
 *  - <CompositionCard>      体脂率 / 围度 合成一张卡，分段切换（不再各占一张）
 *
 * ── 这一轮补的四件数据层效果 ───────────────────────────────────────
 *  · **E28 描线**：主线 `pathLength="1"` + `.fx-draw`，`--d-slow` 描出来；
 *  · **E29 面积晕染**：面积用 `mask-size 0%→100%` 从左洇到右（`.fx-area`）；
 *  · **E35 幽灵线**：**上一周期同期值**（同一天偏移，按天线性插值到当前窗口的
 *    每个采样点上），0.45α 虚线、不描线 —— 它"本来就在那儿"。
 *    数据不够一个完整周期时**不画**，绝不用"均值"之类的东西冒充；
 *  · **E30 数值胶囊**：鼠标与键盘共用同一颗胶囊（基座负责），容器内没有玻璃。
 *
 * 颜色一律取设计令牌（var(--c-*)），深色主题自动适配；卡片描述文案已按
 * 总纲 §5 全部删除 —— 图例与轴标签自解释。
 */

import * as React from 'react';
import { movingAverage } from '@ash/core/body/index';
import { Card, CardHeader } from '@ash/ui';
import { CartesianChart, ChartLegend, type ChartSeries, type ChartTable } from '@/features/charts';
import { SegmentedControl } from '@/features/workouts/charts';

export interface SeriesPoint {
  date: string;
  value: number;
}

export interface GirthSeries {
  key: string;
  label: string;
  points: SeriesPoint[];
}

const WINDOWS = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
  { value: 365, label: '365 天' },
];

const pad2 = (value: number) => String(value).padStart(2, '0');

/** YYYY-MM-DD 平移 n 天（纯字符串日期，避免时区把结果挪走一天） */
function isoShift(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 按天数截取尾部窗口（日期为 YYYY-MM-DD，用字符串即可比较） */
function tailWindow<T extends { date: string }>(points: T[], days: number): T[] {
  if (points.length === 0) return points;
  const last = points[points.length - 1]!;
  const cutoff = isoShift(last.date, -(days - 1));
  return points.filter((point) => point.date >= cutoff);
}

/**
 * 取「上一周期的同期值」：把目标日期往前挪一个窗口长度，再在那个日期上插值。
 *
 * 为什么不按下标对齐：体重的采样是**不规律**的（有时天天有、有时隔一周），
 * 按数组下标对齐会把"第 3 次记录"当成"同一时刻"，两个周期会整体错位。
 * 按**天偏移**对齐才是"上一周期的同一时刻"。
 */
function sampleAt(points: SeriesPoint[], target: string): number | null {
  const n = points.length;
  if (n === 0) return null;
  const first = points[0]!;
  const last = points[n - 1]!;
  if (target < first.date || target > last.date) return null;

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.date <= target) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  if (a.date === target) return a.value;
  if (b.date === target) return b.value;

  const ta = Date.parse(`${a.date}T00:00:00`);
  const tb = Date.parse(`${b.date}T00:00:00`);
  const tt = Date.parse(`${target}T00:00:00`);
  if (!(tb > ta)) return a.value;
  return a.value + ((b.value - a.value) * (tt - ta)) / (tb - ta);
}

/** 上一周期序列（窗口长度相同、紧邻当前窗口之前的那一段） */
function previousWindow(points: SeriesPoint[], visible: SeriesPoint[], days: number): SeriesPoint[] {
  const first = visible[0];
  if (!first) return [];
  const start = isoShift(first.date, -days);
  return points.filter((point) => point.date >= start && point.date < first.date);
}

/** 把上一周期插值到当前窗口每个采样点的"同期"位置；数据不足时返回 null */
function ghostValues(
  previous: SeriesPoint[],
  visible: SeriesPoint[],
  days: number,
): Array<number | null> | null {
  if (previous.length < 2 || visible.length < 2) return null;
  const values = visible.map((point) => sampleAt(previous, isoShift(point.date, -days)));
  const filled = values.filter((value) => value != null).length;
  /**
   * 覆盖不够就**不画**。
   *
   * 起因是实测出来的：演示数据只有约 90 天，选「90 天」窗口时"上一周期"几乎
   * 只剩末尾两三个点，于是图上出现一小截悬在半空、谁也不代表什么的虚线
   * （bbox 只有 36×0）。宁可没有，也不要一段看起来像噪点的"幽灵"。
   * 判据：至少一半的采样点有同期值，且不少于 3 个。
   */
  if (filled < Math.max(3, Math.ceil(visible.length * 0.5))) return null;
  return values;
}

const oneDecimal = (value: number) => value.toFixed(1);

/* ----------------------------- 体重 ----------------------------- */

export function WeightTrendCard({
  series,
  targetWeightKg,
}: {
  series: SeriesPoint[];
  /**
   * E36 目标体重（来自档案 `Profile.targetWeightKg`，没有就是 null）。
   *
   * 只传"有没有"这件事，不在这里编默认值：档案里没填目标体重，就不画目标带，
   * 也不假装"推荐目标 = 当前体重 − 5"。字段缺失时页面不会传这个值。
   */
  targetWeightKg?: number | null;
}) {
  const [window, setWindow] = React.useState<number>(90);

  const visible = React.useMemo(() => tailWindow(series, window), [series, window]);

  const data = React.useMemo(() => {
    const maWindow = window <= 30 ? 7 : 30;
    const average = movingAverage(
      visible.map((point) => point.value),
      maWindow,
    );
    return visible.map((point, index) => ({
      date: point.date,
      weight: point.value,
      ma: average[index] ?? null,
    }));
  }, [visible, window]);

  const ghost = React.useMemo(
    () => ghostValues(previousWindow(series, visible, window), visible, window),
    [series, visible, window],
  );

  const labels = React.useMemo(() => visible.map((point) => point.date), [visible]);

  const chartSeries = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'weight',
        label: '体重',
        kind: 'area',
        color: 'var(--c-ink)',
        unit: ' kg',
        format: oneDecimal,
        values: data.map((row) => row.weight),
      },
      {
        key: 'ma',
        label: `移动平均（${window <= 30 ? 7 : 30} 天）`,
        kind: 'line',
        color: 'var(--c-ink-3)',
        unit: ' kg',
        format: oneDecimal,
        dashed: true,
        values: data.map((row) => row.ma),
      },
    ];
    if (ghost) {
      list.push({
        key: 'ghost',
        label: '上一周期',
        kind: 'ghost',
        unit: ' kg',
        format: oneDecimal,
        values: ghost,
      });
    }
    return list;
  }, [data, ghost, window]);

  const latest = visible[visible.length - 1];
  const oldest = visible[0];
  const summary =
    latest && oldest && visible.length >= 2
      ? `体重趋势，近 ${window} 天 ${visible.length} 条记录，从 ${oneDecimal(oldest.value)} 公斤到 ${oneDecimal(latest.value)} 公斤`
      : `体重趋势，近 ${window} 天 ${visible.length} 条记录`;

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `近 ${window} 天的体重、移动平均与上一周期同期值`,
      columns: ['日期', '体重 (kg)', '移动平均 (kg)', '上一周期 (kg)'],
      rows: data.map((row, index) => [
        row.date,
        oneDecimal(row.weight),
        row.ma == null ? '--' : oneDecimal(row.ma),
        ghost?.[index] == null ? '--' : oneDecimal(ghost[index] as number),
      ]),
    }),
    [data, ghost, window],
  );

  return (
    <Card>
      <CardHeader title="体重" />
      {/* 为什么时间窗不在 CardHeader 的 action 槽：320px 宽时"7天/30天/90天/365天"
          四段大约 260px，会把标题挤成竖排一个字（实测标题宽度只剩 16px）。
          所以四段控件独占一行 —— 与同一页的「体脂 / 围度」卡保持同一种排法。 */}
      <div className="mb-2 overflow-x-auto">
        <SegmentedControl options={WINDOWS} value={window} onChange={setWindow} ariaLabel="体重时间范围" />
      </div>
      {/* 目标带只在"窗口看图有意义"时才有用：目标落在当前可见日期范围内才画 */}
      <CartesianChart
        height={220}
        labels={labels}
        series={chartSeries}
        yInteger
        targetValue={
          targetWeightKg != null && Number.isFinite(targetWeightKg)
            ? { value: targetWeightKg, label: '目标' }
            : undefined
        }
        summary={summary}
        table={table}
        emptyLabel="还没有体重记录"
      />
      {/* 图例不能省：体重与均线靠"实线 / 虚线"区分（不是靠色相），
          没有图例时两条墨色线的区别只存在于代码里 */}
      <ChartLegend series={chartSeries} />
      {targetWeightKg != null ? (
        <p className="mt-2 text-100 text-ink-3">
          目标 {oneDecimal(targetWeightKg)} kg
          {latest ? (
            <>
              <span className="text-ink-3"> · </span>
              当前 {oneDecimal(latest.value)} kg
              <span className="text-ink-3"> · </span>
              {latest.value > targetWeightKg
                ? `还差 ${oneDecimal(latest.value - targetWeightKg)} kg`
                : latest.value < targetWeightKg
                  ? `已超出 ${oneDecimal(targetWeightKg - latest.value)} kg`
                  : '已达成'}
            </>
          ) : null}
        </p>
      ) : null}
    </Card>
  );
}

/* ------------------------ 体脂率 / 围度（合卡） ------------------------ */

/**
 * 一张卡装体脂率与 5 个围度，用一级分段切换指标。
 *
 * 为什么不是"5 条围度画在一张图里"：胸围 95 / 腰围 75 / 臂围 30 差一个量级，
 * 同轴多序列会把所有线压成一条平线（旧版就是这个效果）。一次只画一条，
 * Y 轴按当前指标自适应，读数才有意义；代价是切换一次才能看下一个指标。
 */
export function CompositionCard({ bodyFat, girths }: { bodyFat: SeriesPoint[]; girths: GirthSeries[] }) {
  const options = React.useMemo(
    () => [
      { value: 'fat', label: '体脂率' },
      ...girths
        .filter((item) => item.points.length > 0)
        .map((item) => ({ value: item.key, label: item.label })),
    ],
    [girths],
  );

  const [tab, setTab] = React.useState<string>('fat');

  const active = tab === 'fat' ? bodyFat : (girths.find((item) => item.key === tab)?.points ?? []);
  const unit = tab === 'fat' ? '%' : ' cm';
  const name = options.find((option) => option.value === tab)?.label ?? '';

  /** 围度图固定看最近一个窗口（围度记录本来就稀疏，太长会糊成一串点） */
  const WINDOW_DAYS = 180;
  const visible = React.useMemo(() => tailWindow(active, WINDOW_DAYS), [active]);
  const ghost = React.useMemo(
    () => ghostValues(previousWindow(active, visible, WINDOW_DAYS), visible, WINDOW_DAYS),
    [active, visible],
  );

  const labels = React.useMemo(() => visible.map((point) => point.date), [visible]);
  const values = React.useMemo(() => visible.map((point) => point.value), [visible]);

  const chartSeries = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'value',
        label: name || '数值',
        kind: 'area',
        /**
         * 体脂率与围度都是"测量值"，没有语义 —— 按全站法则一律用墨色。
         * （改前是体脂=橙 `--c-kcal`、围度=蓝 `--c-burn`：橙色在这里读作"热量"、
         * 蓝色读作"运动"，两个都是错的语义；而一次只显示一条线，也不需要靠色相区分。）
         */
        color: 'var(--c-ink)',
        unit,
        format: oneDecimal,
        values,
      },
    ];
    if (ghost) {
      list.push({ key: 'ghost', label: '上一周期', kind: 'ghost', unit, format: oneDecimal, values: ghost });
    }
    return list;
  }, [ghost, name, tab, unit, values]);

  const latest = visible[visible.length - 1];
  const oldest = visible[0];
  const summary =
    latest && oldest && visible.length >= 2
      ? `${name || '数值'}趋势，近 ${WINDOW_DAYS} 天 ${visible.length} 条记录，从 ${oneDecimal(oldest.value)}${unit} 到 ${oneDecimal(latest.value)}${unit}`
      : `${name || '数值'}趋势，${visible.length} 条记录`;

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `${name || '数值'}：近 ${WINDOW_DAYS} 天的记录与上一周期同期值`,
      columns: ['日期', `${name || '数值'}${unit ? ` (${unit.trim()})` : ''}`, '上一周期'],
      rows: visible.map((point, index) => [
        point.date,
        oneDecimal(point.value),
        ghost?.[index] == null ? '--' : oneDecimal(ghost[index] as number),
      ]),
    }),
    [ghost, name, unit, visible],
  );

  return (
    <Card>
      <CardHeader title="体脂 / 围度" />
      {/* 指标最多 6 段（体脂率 + 5 个围度），320px 下放不下 → 允许横向滚动，
          而不是把卡片撑宽（1.4.10 不得出现横向滚动的**页面**） */}
      <div className="mb-3 overflow-x-auto">
        <SegmentedControl options={options} value={tab} onChange={setTab} ariaLabel="指标切换" />
      </div>
      <CartesianChart
        height={200}
        labels={labels}
        series={chartSeries}
        yInteger
        summary={summary}
        table={table}
        emptyLabel="还没有记录"
      />
      <ChartLegend series={chartSeries} />
    </Card>
  );
}