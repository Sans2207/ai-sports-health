'use client';

/**
 * 热力图的懒加载壳（规格 §5.4①，同 route-map-shell 的理由）
 *
 * 额外职责：**超过 3000 个轨迹点时先弹确认再渲染**
 * （规格 §3.1 A6 第 3 条 / §11「WorkoutsMap：超 3000 点先确认」，阈值在
 * features/map/route-geo.tsx 的 HEATMAP_CONFIRM_THRESHOLD 里，注明了来源）。
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@ash/ui';
import {
  HEATMAP_CONFIRM_THRESHOLD,
  type HeatmapPoint,
} from '@/features/map/route-geo';

function HeatmapSkeleton() {
  return (
    <div className="surface-deep flex h-full min-h-80 items-center justify-center">
      <p className="text-100 text-white/70">正在加载…</p>
    </div>
  );
}

const LeafletHeatmap = dynamic(
  () => import('./leaflet-heatmap.tsx').then((mod) => mod.LeafletHeatmap),
  { ssr: false, loading: () => <HeatmapSkeleton /> },
);

export interface HeatmapShellProps {
  points: HeatmapPoint[];
  /** 抽稀前的真实点数，用于确认文案 */
  rawCount: number;
}

export function HeatmapShell({ points, rawCount }: HeatmapShellProps) {
  const needsConfirm = rawCount > HEATMAP_CONFIRM_THRESHOLD;
  const [confirmed, setConfirmed] = React.useState(false);
  const [tilesFailed, setTilesFailed] = React.useState(false);

  // 点集变了（换筛选条件）就重新要求确认
  React.useEffect(() => {
    setConfirmed(false);
    setTilesFailed(false);
  }, [rawCount]);

  const showMap = !needsConfirm || confirmed;

  return (
    <div className="space-y-3">
      {needsConfirm && !confirmed ? (
        <div className="surface space-y-3">
          <p className="text-300 font-semibold text-ink">轨迹点较多</p>
          <p className="text-200 text-ink-2">
            要叠加 <b className="tnum">{rawCount.toLocaleString('zh-CN')}</b> 个轨迹点（上限{' '}
            <b className="tnum">{HEATMAP_CONFIRM_THRESHOLD.toLocaleString('zh-CN')}</b> 点）
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setConfirmed(true)}>确认渲染</Button>
            <Button variant="outline" onClick={() => setConfirmed(false)} disabled>
              先不渲染
            </Button>
          </div>
        </div>
      ) : null}

      {showMap ? (
        <div className="h-96">
          {tilesFailed ? (
            <div className="surface-deep flex h-full flex-col items-center justify-center gap-2 text-center">
              <p className="text-300 font-semibold text-white">底图加载失败</p>
              <p className="text-200 text-white/70">访问不到瓦片服务</p>
            </div>
          ) : (
            <LeafletHeatmap points={points} onTilesFailed={() => setTilesFailed(true)} />
          )}
        </div>
      ) : null}
    </div>
  );
}
