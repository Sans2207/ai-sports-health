'use client';

/**
 * 热量缺口 ↔ 体重散点（2026-10-30 · 批次 B：recharts → 手绘 SVG 基座）
 *
 * 只画图，不套卡片 —— 宿主 `/body` 的「缺口 vs 体重」卡自己提供 CardHeader 与数字，
 * 避免"卡中卡"。拟合线仍由 packages/core 的 analyzeDeficitVsWeight 给出，前端不重算。
 *
 * 基线口径（`features/charts`）：
 *  · 散点 = `kind: 'scatter'`（每个有体重的日子一个点）；
 *  · 拟合线 = `kind: 'line' + dashed`（虚线、不做描线动画）——
 *    **回归线是"参考"不是"数据"**，让它比散点安静一档；
 *  · 横轴按日期顺序等距排列（只含有体重的日子），因此它是"体重随时间的散步"，
 *    不是"缺口-体重相关图"；真正的相关结论由卡上的 R² / 偏差给。
 */

import * as React from 'react';
import { CartesianChart, type ChartSeries, type ChartTable } from '@/features/charts';

export interface DeficitPoint {
  index: number;
  date: string;
  deficitKcal: number;
  weightKg: number;
}

const oneDecimal = (value: number) => value.toFixed(1);

export function DeficitScatter({
  points,
  fitLine,
  height = 200,
}: {
  points: DeficitPoint[];
  fitLine: [{ x: number; y: number }, { x: number; y: number }] | null;
  height?: number;
}) {
  const labels = React.useMemo(() => points.map((point) => point.date), [points]);

  const chartSeries = React.useMemo<ChartSeries[]>(() => {
    const list: ChartSeries[] = [
      {
        key: 'weightKg',
        label: '体重',
        kind: 'scatter',
        color: 'var(--c-ink)',
        unit: ' kg',
        format: oneDecimal,
        values: points.map((point) => point.weightKg),
      },
    ];

    if (fitLine && points.length >= 2) {
      // 回归线的两个端点落在"候选日"的下标空间里，映射到本图（只含有体重的日子）的下标
      const nearest = (target: number) => {
        let best = 0;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < points.length; i += 1) {
          const distance = Math.abs(points[i]!.index - target);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = i;
          }
        }
        return best;
      };
      const from = nearest(fitLine[0].x);
      const to = nearest(fitLine[1].x);
      if (from !== to) {
        const values: Array<number | null> = points.map(() => null);
        values[from] = fitLine[0].y;
        values[to] = fitLine[1].y;
        list.push({
          key: 'fit',
          label: '趋势线',
          kind: 'line',
          color: 'var(--c-ink-3)',
          unit: ' kg',
          format: oneDecimal,
          dashed: true,
          values,
        });
      }
    }

    return list;
  }, [fitLine, points]);

  const weights = points.map((point) => point.weightKg);
  const summary =
    points.length === 0
      ? '热量缺口与体重散点图，还没有可分析的日子'
      : `热量缺口与体重散点图，${points.length} 个有体重的日子，体重从 ${oneDecimal(Math.min(...weights))} 到 ${oneDecimal(Math.max(...weights))} 公斤`;

  const table = React.useMemo<ChartTable>(
    () => ({
      caption: '每日热量缺口与体重（只列出有体重记录的日子）',
      columns: ['日期', '缺口 (千卡)', '体重 (kg)'],
      rows: points.map((point) => [point.date, point.deficitKcal, oneDecimal(point.weightKg)]),
    }),
    [points],
  );

  return (
    <CartesianChart
      height={height}
      labels={labels}
      series={chartSeries}
      yInteger
      summary={summary}
      table={table}
      emptyLabel="还没有可分析的日子"
    />
  );
}