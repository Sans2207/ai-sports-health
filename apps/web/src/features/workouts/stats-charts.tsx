'use client';

/**
 * 统计页图表（规格 §3.1 A4 力量曲线、§3.1 A5 容量 / ACWR）
 *
 *  - 力量曲线：某动作预估 1RM 随时间变化（buildStrengthCurve 的输出）
 *  - 容量柱状：按 ISO 周聚合的训练容量（weeklyVolume 的输出）
 *  - 周内分布：按星期几聚合的容量与训练次数
 *  - ACWR 趋势：逐日回算的急慢性负荷比，0.8–1.3 安全区间画成**目标带**（E36）
 *
 * ── 2026-10-30 批次 B（写手 D）────────────────────────────────────────
 * recharts 已删，四张图全部走 `@/features/charts` 的手绘基座。
 * 四图"像一个人画的"靠的是**共用同一套参数**，不是四份手写代码：
 *   · 同一套 Y 刻度（nice 步长 + `--fs-75` 等宽数字，刻度线 α .32 → E39）
 *   · 同一条描线（`pathLength="1"` + `.fx-draw`，`--d-slow` + `--ease-cinema` → E28）
 *   · 同一个数值胶囊（实色 + hairline，键盘/读屏同源 → E30）
 *   · 同一套留白（左留白按最长刻度文案撑开，右 8 / 上 12 / 下 22）
 * 颜色一律取设计令牌，深色主题自动适配；**彩色只用于语义**，数据序列本身用墨色系。
 *
 * ── 每张图一句副标（`CardHeader description`）─────────────────────────
 * 四张图共用同一套留白与墨色后，"看起来像同一张图"是必然的副产物。
 * 区分它们靠**一句话说明它回答什么问题**，不靠色相（那会违反全站配色法则）。
 *
 * ── E35 幽灵线（上一周期对比）───────────────────────────────────────
 * 上游（`stats-panel` ← `stats-aggregate`，RSC）会多传一份与当前序列**等长逐点对齐**
 * 的 `previous`。传了就画一条虚线 + 图例 + 数据表多一列；不传则行为与加这个 prop
 * 之前**完全一致**（每个分支都挂在 `previous` 上）。
 * 覆盖不足时上游给 `null`；本文件再兜一次判据 —— 宁可没有，也不画悬空残段：
 *   · 自动定域的图（容量 / 周内分布）：密度判据（≥半数点位且 ≥3 点）
 *   · 固定 Y 域的图（只有 ACWR，`[0,2]`）：密度判据 **+ 两道硬闸**（见 `alignPreviousBounded`）
 * 力量曲线不接幽灵线：它的横轴是"第几次训练"而非"第几天"，按下标对齐会失真。
 */

import * as React from 'react';
import { Card, CardHeader } from '@ash/ui';
import { CartesianChart, ChartLegend, type ChartSeries, type ChartTable } from '@/features/charts';

/**
 * 幽灵线对齐 + 密度判据（与 `/body` 的 `ghostValues` 同一条规则）。
 * 上游已对齐成同长；这里仍按"取尾巴、左侧补空"处理，长度不一致时也不会画歪。
 */
function alignPrevious(
  previous: Array<number | null> | null | undefined,
  length: number,
): Array<number | null> | null {
  if (!previous || previous.length === 0 || length === 0) return null;
  const aligned: Array<number | null> = new Array<number | null>(length).fill(null);
  const tail = previous.slice(-length);
  const offset = length - tail.length;
  tail.forEach((value, index) => {
    aligned[offset + index] = value ?? null;
  });
  const filled = aligned.filter((value) => value != null).length;
  if (filled < Math.max(3, Math.ceil(length * 0.5))) return null;
  return aligned;
}

/**
 * **固定 Y 域**的图（只有 ACWR，`yDomain=[0,2]`）在密度判据之外再加两道硬闸。
 *
 * 为什么密度判据不够：密度只回答"有没有一半的点"，会放"70% 在域内、从图中段起笔"
 * 这种**半截线**活下来。而横轴是连续时间体，"上一周期这条线从 9 月 10 日才开始"
 * 没有任何正当读法；`clipPath` 把越界段裁掉，视觉上就是"线从卡片上沿消失再回来"。
 * 两条读起来都像"渲染坏了"，正是本文件要防的东西。
 *
 * 闸 1：必须从 x 轴第一个位置**连续**起笔 —— 首点为 null 或中途断笔，整条不画。
 * 闸 2：每个点都必须落在 `domain` 内，任一点越界就整条不画（不是裁掉那一截）——
 *        ACWR > 2 是"负荷过高"的信号，属于**当前周期**该说的信息，
 *        不该挂在一条"上一周期参考"的虚线上。
 *
 * 结论可能是"ACWR 这张图永远没有幽灵线"—— 那就是正确答案，不为有而有。
 */
function alignPreviousBounded(
  previous: Array<number | null> | null | undefined,
  length: number,
  domain: readonly [number, number],
): Array<number | null> | null {
  const aligned = alignPrevious(previous, length);
  if (!aligned) return null;
  const [min, max] = domain;
  for (const value of aligned) {
    if (value == null) return null; // 闸 1：首点为 null / 中途断笔 → 不画
    if (!Number.isFinite(value)) return null;
    if (value < min || value > max) return null; // 闸 2：任一点越界 → 整条不画
  }
  return aligned;
}

export interface StrengthPointView {
  date: string;
  oneRm: number;
  weightKg: number;
  reps: number;
}

export interface WeeklyVolumeView {
  weekStart: string;
  volumeKg: number;
  sessions: number;
}

export interface WeekdayVolumeView {
  weekday: number;
  label: string;
  volumeKg: number;
  sessions: number;
}

export interface AcwrTrendView {
  date: string;
  ratio: number | null;
}

/** 重量类数字统一 1 位小数（轴、胶囊、表格、读屏同一口径） */
const oneDecimal = (value: number) => value.toFixed(1);
/** 容量类数字统一千分位整数 */
const wholeNumber = (value: number) => Math.round(value).toLocaleString('zh-CN');

/* ----------------------------- 力量曲线 ----------------------------- */

export function StrengthCurveChart({
  data,
  exerciseName,
  action,
}: {
  data: StrengthPointView[];
  exerciseName: string | null;
  /** 卡头右侧的操作槽（统计页放动作下拉） */
  action?: React.ReactNode;
}) {
  const first = data[0];
  const last = data[data.length - 1];
  const delta = first && last ? last.oneRm - first.oneRm : null;

  const series = React.useMemo<ChartSeries[]>(
    () => [
      {
        key: 'oneRm',
        label: '预估 1RM',
        kind: 'area',
        /**
         * 2026-10-31 视觉升级 · 第二轮（Lead 裁决）：**保持墨色**，质感交给渐变。
         *
         * 第一轮曾改成 `--c-burn`（蓝=运动，语义上说得通），但实测截图里
         * 蓝面积铺满整张卡，成了**整页最响的元素** —— 而这一屏的主角是上面那个
         * 44px 的「1,052」负荷数；再叠上下两张墨色柱状图，`/stats` 内部还会出现
         * 两套语言。所以颜色回墨，**只保留与颜色无关的质感**：渐变描边
         * （`gradientStroke`，靠 stopOpacity 的深浅变化表达方向感）+ 光标点亮
         * （`pointMode: 'active'`）。墨色一样有方向感，且不和这一屏的主角抢戏。
         */
        color: 'var(--c-ink)',
        unit: ' kg',
        format: oneDecimal,
        /** 平时不画点（66 组时点会连成一条毛边）；光标落到哪组才点亮哪组 */
        pointMode: 'active',
        values: data.map((row) => row.oneRm),
      },
    ],
    [data],
  );

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `${exerciseName ?? '力量曲线'}：每次训练记录的预估 1RM`,
      columns: ['日期', '预估 1RM (kg)', '负荷 (kg)', '次数'],
      rows: data.map((row) => [
        row.date,
        oneDecimal(row.oneRm),
        oneDecimal(row.weightKg),
        row.reps,
      ]),
    }),
    [data, exerciseName],
  );

  const summary =
    first && last && data.length >= 2
      ? `${exerciseName ?? '力量曲线'}，${data.length} 个记录点，预估 1RM 从 ${oneDecimal(first.oneRm)} 公斤到 ${oneDecimal(last.oneRm)} 公斤`
      : `${exerciseName ?? '力量曲线'}，${data.length} 个记录点`;

  return (
    <Card>
      <CardHeader
        title={exerciseName ? `${exerciseName} · 力量曲线` : '力量曲线'}
        description="同一个动作的力量在涨还是在掉（每次训练一个点）"
        action={action}
      />
      <CartesianChart
        height={240}
        labels={data.map((row) => row.date)}
        series={series}
        yPad={2}
        yTickCount={4}
        gradientStroke
        summary={summary}
        table={table}
        emptyLabel="暂无组数据"
      />
      {delta != null && data.length >= 2 ? (
        <p className="mt-2 text-100 text-ink-3">
          区间内 1RM {delta >= 0 ? '提升' : '下降'} {Math.abs(delta).toFixed(1)} kg（
          {oneDecimal(first!.oneRm)} → {oneDecimal(last!.oneRm)} kg）
        </p>
      ) : null}
    </Card>
  );
}

/* ----------------------------- 容量 ----------------------------- */

export function WeeklyVolumeChart({
  data,
  previous,
}: {
  data: WeeklyVolumeView[];
  /** E35：上一周期同窗口的周容量（与 data 等长逐点对齐）；不给则不画 */
  previous?: Array<number | null> | null;
}) {
  const total = data.reduce((sum, row) => sum + row.volumeKg, 0);
  const ghost = React.useMemo(() => alignPrevious(previous, data.length), [previous, data.length]);

  const series = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'volumeKg',
        label: '容量',
        kind: 'bar',
        color: 'var(--c-ink-3)',
        unit: ' kg',
        format: wholeNumber,
        values: data.map((row) => row.volumeKg),
      },
    ];
    if (ghost) {
      list.push({
        key: 'previous',
        label: '上一周期',
        kind: 'ghost',
        unit: ' kg',
        format: wholeNumber,
        values: ghost,
      });
    }
    return list;
  }, [data, ghost]);

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `按 ISO 周聚合的训练容量与训练次数${ghost ? '，含上一周期同期容量' : ''}`,
      columns: ghost
        ? ['周起始', '容量 (kg)', '训练次数', '上一周期 (kg)']
        : ['周起始', '容量 (kg)', '训练次数'],
      rows: data.map((row, index) => {
        const base: Array<string | number> = [
          row.weekStart,
          wholeNumber(row.volumeKg),
          row.sessions,
        ];
        if (ghost) base.push(ghost[index] == null ? '--' : wholeNumber(ghost[index] as number));
        return base;
      }),
    }),
    [data, ghost],
  );

  return (
    <Card>
      <CardHeader title="训练容量" description="每周练了多少 —— 比上周多还是少" />
      <CartesianChart
        height={220}
        labels={data.map((row) => row.weekStart)}
        series={series}
        yInteger
        summary={`训练容量柱状图，共 ${data.length} 周，累计 ${wholeNumber(total)} 公斤${ghost ? '，虚线为上一周期同期' : ''}`}
        table={table}
        emptyLabel="暂无容量数据"
      />
      {ghost ? <ChartLegend series={series} /> : null}
      {data.length > 0 ? (
        <p className="mt-2 text-100 text-ink-3">
          共 {data.length} 周，累计容量 {wholeNumber(total)} kg
        </p>
      ) : null}
    </Card>
  );
}

/* ----------------------------- 周内分布 ----------------------------- */

export function WeekdayDistributionChart({
  data,
  previous,
}: {
  data: WeekdayVolumeView[];
  /** E35：上一周期同一星期几的容量（7 天天然一一对应）；不给则不画 */
  previous?: Array<number | null> | null;
}) {
  const peak = data.reduce(
    (best, row) => (row.volumeKg > (best?.volumeKg ?? -1) ? row : best),
    data[0],
  );
  const ghost = React.useMemo(() => alignPrevious(previous, data.length), [previous, data.length]);

  const series = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'volumeKg',
        label: '容量',
        kind: 'bar',
        color: 'var(--c-ink-3)',
        unit: ' kg',
        format: wholeNumber,
        values: data.map((row) => row.volumeKg),
      },
    ];
    if (ghost) {
      list.push({
        key: 'previous',
        label: '上一周期',
        kind: 'ghost',
        unit: ' kg',
        format: wholeNumber,
        values: ghost,
      });
    }
    return list;
  }, [data, ghost]);

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `按星期几聚合的训练容量与训练次数${ghost ? '，含上一周期同期容量' : ''}`,
      columns: ghost
        ? ['星期', '容量 (kg)', '训练次数', '上一周期 (kg)']
        : ['星期', '容量 (kg)', '训练次数'],
      rows: data.map((row, index) => {
        const base: Array<string | number> = [
          `周${row.label}`,
          wholeNumber(row.volumeKg),
          row.sessions,
        ];
        if (ghost) base.push(ghost[index] == null ? '--' : wholeNumber(ghost[index] as number));
        return base;
      }),
    }),
    [data, ghost],
  );

  return (
    <Card>
      <CardHeader title="周内分布" description="你更常在周几练，哪天的量最大" />
      <CartesianChart
        height={220}
        labels={data.map((row) => row.label)}
        xFormat={(label) => `周${label}`}
        xTickCount={7}
        series={series}
        yInteger
        summary={
          peak && peak.volumeKg > 0
            ? `周内分布柱状图，容量最高是周${peak.label}，${wholeNumber(peak.volumeKg)} 公斤${ghost ? '，虚线为上一周期同期' : ''}`
            : '周内分布柱状图，本周还没有训练记录'
        }
        table={table}
        emptyLabel="还没有训练记录"
      />
      {ghost ? <ChartLegend series={series} /> : null}
      {peak && peak.volumeKg > 0 ? (
        <p className="mt-2 text-100 text-ink-3">
          容量最高的是周{peak.label}（{wholeNumber(peak.volumeKg)} kg · {peak.sessions} 次）
        </p>
      ) : null}
    </Card>
  );
}

/* ----------------------------- ACWR 趋势 ----------------------------- */

/** 急慢性负荷比的安全区间（方案 E36 目标带；区间本身是运动科学里的通用口径） */
const SAFE_BAND = { from: 0.8, to: 1.3, label: '安全区间 0.8–1.3' } as const;

/** ACWR 的 Y 域**默认**是 [0,2]（方案 E36 口径）：幽灵线要过 `alignPreviousBounded` 的硬闸 */
const ACWR_DOMAIN = [0, 2] as const;

export function AcwrTrendChart({
  data,
  previous,
}: {
  data: AcwrTrendView[];
  /** E35：上一周期逐日负荷比（按下标 = 按"窗口内第 N 天"对齐）；不给则不画 */
  previous?: Array<number | null> | null;
}) {
  const withRatio = data.filter((row) => row.ratio != null);
  const latest = withRatio[withRatio.length - 1] ?? null;

  /**
   * 上界会"按需长高"（2026-10-31 · 写手 D）。
   *
   * 固定 [0,2] 有个真实代价：慢性负荷很少的那几周，急性/慢性比本来就是 2~3
   * （低负荷放大比值，这是 ACWR 自身的性质，不是算错）。硬固定上界时，
   * 曲线会从卡片上沿**直上直下地穿出去**再回来 —— 肉眼读作"渲染坏了"，
   * 而它其实是一条有效读数。
   *
   * 所以：**只有数据确实超过 2 时**才把上界抬到能装下它的整数，刻度步长固定 0.5
   * （2 → 5 格，3 → 7 格）。数据不超过 2 的用户看到的仍是原来的 [0,2]。
   */
  const domainMax = React.useMemo(() => {
    let max: number = ACWR_DOMAIN[1];
    for (const value of data) {
      if (value.ratio == null || !Number.isFinite(value.ratio)) continue;
      if (value.ratio > max) max = value.ratio;
    }
    return Math.ceil(max);
  }, [data]);
  const domain = React.useMemo(() => [0, domainMax] as const, [domainMax]);
  /** [0,2] 用 0.5 步长（0/0.5/1/1.5/2，和改造前一致）；抬高后改 1 的步长，别印一排刻度 */
  const tickCount = domainMax <= 2 ? 5 : domainMax + 1;

  const ghost = React.useMemo(
    () => alignPreviousBounded(previous, data.length, domain),
    [previous, data.length, domain],
  );

  const series = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'ratio',
        label: '负荷比',
        kind: 'line',
        color: 'var(--c-ink-3)',
        format: (value) => value.toFixed(2),
        values: data.map((row) => row.ratio),
      },
    ];
    if (ghost) {
      list.push({
        key: 'previous',
        label: '上一周期',
        kind: 'ghost',
        format: (value) => value.toFixed(2),
        values: ghost,
      });
    }
    return list;
  }, [data, ghost]);

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: `逐日急慢性负荷比（ACWR）${ghost ? '，含上一周期同日' : ''}`,
      columns: ghost ? ['日期', '负荷比', '上一周期'] : ['日期', '负荷比'],
      rows: withRatio.map((row) => {
        const index = data.indexOf(row);
        const base: Array<string | number> = [row.date, (row.ratio as number).toFixed(2)];
        if (ghost) {
          const previousRatio = ghost[index];
          base.push(previousRatio == null ? '--' : previousRatio.toFixed(2));
        }
        return base;
      }),
    }),
    [data, withRatio, ghost],
  );

  return (
    <Card>
      <CardHeader title="ACWR 趋势" description="这周负荷比前 4 周平均高多少，0.8–1.3 是安全区间" />
      <CartesianChart
        height={220}
        labels={data.map((row) => row.date)}
        series={series}
        yDomain={domain}
        yTickCount={tickCount}
        targetBand={SAFE_BAND}
        summary={
          latest
            ? `负荷比趋势折线图，最新负荷比 ${(latest.ratio as number).toFixed(2)}（${latest.date}），安全区间 0.8 到 1.3${ghost ? '，虚线为上一周期同期' : ''}`
            : '负荷比趋势折线图，负荷数据不足'
        }
        table={table}
        emptyLabel="负荷数据不足"
      />
      {ghost ? <ChartLegend series={series} /> : null}
      {latest ? (
        <p className="mt-2 text-100 text-ink-3">
          最新负荷比 {(latest.ratio as number).toFixed(2)}（{latest.date}）
        </p>
      ) : null}
    </Card>
  );
}
