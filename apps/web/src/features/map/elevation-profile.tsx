/**
 * 海拔剖面图（规格 §3.1 A6「海拔剖面图」）
 *
 * ⚠️ **纯 SVG 实现，不引图表库**：规格 §4.4 的图表栈是 recharts / react-chartjs-2，
 * 但这个图任务明确要求手写 SVG（省一个包，也省一份首屏体积）。
 *
 * 没有海拔数据时**整块返回 null**（宁可不出现，也不要一张空图）。
 *
 * 这块是纯展示，可以留在 Server Component 里 —— 没有状态、没有 effect。
 */

import { formatDistanceKm } from '@ash/core/format/index';
import { Card, CardHeader, MetaRow, NumberStat } from '@ash/ui';
import {
  averageGrade,
  elevationProfile,
  type ElevationSample,
  type RoutePoint,
} from '@/features/map/route-geo';

export interface ElevationProfileProps {
  points: RoutePoint[];
}

/** 图表几何（SVG 用户坐标，与 CSS px 无关；样式仍走 Tailwind 类） */
const W = 640;
const H = 220;
const PAD_X = 40;
const PAD_TOP = 20;
const PAD_BOTTOM = 28;

/** 峰值点在 SVG 里的坐标 */
function peakAnchor(samples: ElevationSample[], minEle: number, maxEle: number, maxKm: number) {
  const peak = samples.reduce((best, s) => (s.ele > best.ele ? s : best), samples[0]!);
  const x = PAD_X + (maxKm > 0 ? (peak.distanceKm / maxKm) * (W - PAD_X * 2) : 0);
  const span = Math.max(maxEle - minEle, 1);
  const y = H - PAD_BOTTOM - ((peak.ele - minEle) / span) * (H - PAD_TOP - PAD_BOTTOM);
  return { x, y, ele: peak.ele };
}

export function ElevationProfile({ points }: ElevationProfileProps) {
  // 海拔与累计距离的口径统一走 route-geo，页面别处算出来的结果要一致
  const { samples, gainM, lossM } = elevationProfile(points);

  // 少于两个带海拔的点画不出起伏 → 整块不渲染
  if (samples.length < 2) return null;

  let minEle = Infinity;
  let maxEle = -Infinity;
  for (const sample of samples) {
    if (sample.ele < minEle) minEle = sample.ele;
    if (sample.ele > maxEle) maxEle = sample.ele;
  }

  const maxKm = samples[samples.length - 1]!.distanceKm;
  const span = Math.max(maxEle - minEle, 1);
  const toX = (km: number) => PAD_X + (maxKm > 0 ? (km / maxKm) * (W - PAD_X * 2) : 0);
  const toY = (ele: number) => H - PAD_BOTTOM - ((ele - minEle) / span) * (H - PAD_TOP - PAD_BOTTOM);

  const linePath = samples
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${toX(s.distanceKm).toFixed(1)} ${toY(s.ele).toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L${toX(maxKm).toFixed(1)} ${H - PAD_BOTTOM} L${PAD_X} ${H - PAD_BOTTOM} Z`;

  const peak = peakAnchor(samples, minEle, maxEle, maxKm);
  const grade = averageGrade(gainM, maxKm);
  const midEle = (minEle + maxEle) / 2;

  return (
    <Card>
      <CardHeader title="海拔剖面" />
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label={`海拔剖面图，海拔从 ${Math.round(minEle)} 米到 ${Math.round(maxEle)} 米，累计爬升 ${gainM} 米`}
      >
        <defs>
          <linearGradient id="ash-ele-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--c-burn)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--c-burn)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* 横向网格 + Y 轴刻度：最高 / 中间 / 最低三条，够读数就行 */}
        {[maxEle, midEle, minEle].map((tick, index) => {
          const y = toY(tick);
          return (
            <g key={index}>
              <line
                x1={PAD_X}
                y1={y}
                x2={W - PAD_X / 2}
                y2={y}
                stroke="var(--c-line)"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text x={PAD_X - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--c-ink-3)">
                {Math.round(tick)}
              </text>
            </g>
          );
        })}

        {/* 面积 + 折线 */}
        <path d={areaPath} fill="url(#ash-ele-fill)" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--c-burn)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* X 轴两端距离 */}
        <text x={PAD_X} y={H - 8} fontSize="11" fill="var(--c-ink-3)">
          0 km
        </text>
        <text x={W - PAD_X / 2} y={H - 8} textAnchor="end" fontSize="11" fill="var(--c-ink-3)">
          {formatDistanceKm(maxKm)} km
        </text>

        {/* 最高点标注 */}
        <circle cx={peak.x} cy={peak.y} r="4" fill="var(--c-kcal)" />
        <text x={peak.x} y={PAD_TOP - 6} textAnchor="middle" fontSize="11" fill="var(--c-ink-2)">
          最高 {Math.round(peak.ele)} m
        </text>
      </svg>

      <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <NumberStat label="累计爬升" value={gainM} unit="m" size="sm" tone="kcal" />
        <NumberStat label="累计下降" value={lossM} unit="m" size="sm" tone="burn" />
        <NumberStat label="最高海拔" value={Math.round(maxEle)} unit="m" size="sm" />
        <NumberStat label="最低海拔" value={Math.round(minEle)} unit="m" size="sm" />
      </div>

      <MetaRow
        className="mt-3"
        items={[
          `水平距离 ${formatDistanceKm(maxKm)} km`,
          grade != null ? `平均坡度 ${grade}%` : null,
          `${samples.length} 个海拔采样点`,
        ]}
      />
    </Card>
  );
}
