'use client';

/**
 * 手绘 SVG 迷你心率曲线：无第三方图表依赖，路径即插即用。
 *
 * ⚠️ 现状（2026-10-30 核实）：**当前没有任何页面渲染它**。
 * 唯一引用方是同目录的 `LiveHeartRate`（`live-heart-rate.tsx:183`），
 * 而 `LiveHeartRate` 本身也没有渲染点 —— `/` 与 `/band` 都只用了同文件的
 * `useServerHeartRate` hook 自己画心率。所以这是一个传递性死组件。
 *
 * 早前注释写「`/band` 页与首页手环卡都要画同一根线」是**已过期**的说法。
 * 保留它是因为它是「心率曲线」唯一一份零依赖实现，视觉升级时可直接复活；
 * 但在复活之前不要以为它在跑（会误判改动影响面）。
 */
import type { BandState } from '@/lib/band/store';

export function HrSparkline({
  points,
  width = 160,
  height = 40,
  className,
  label = '心率趋势',
}: {
  points: BandState['hrHistory'];
  width?: number;
  height?: number;
  className?: string;
  label?: string;
}) {
  if (points.length < 2) {
    return <div className={className ?? 'h-10 w-40 rounded bg-canvas'} aria-hidden />;
  }

  const values = points.map((p) => p.hr);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const d = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * width;
      const y = height - ((p.hr - min) / span) * (height - 4) - 2;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const last = values[values.length - 1] ?? 0;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      role="img"
      aria-label={`${label}，当前约 ${last} 次/分`}
    >
      <path d={d} fill="none" stroke="var(--c-accent, #4a7cff)" strokeWidth="1.5" />
    </svg>
  );
}
