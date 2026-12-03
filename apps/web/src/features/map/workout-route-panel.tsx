'use client';

/**
 * 运动轨迹卡（规格 §3.1 A6「Leaflet 绘制轨迹：配速分段配色」+ §11.3 法则 #5 图例）
 *
 * 数据形状由服务端算好后传入（Server Component 取数，交互只留地图壳）：
 *  - `points`   归一化后的轨迹点（features/map/route-geo.tsx 的 normalizeRoute）
 *  - `segments` 配速分段（paceSegments），每段带档位
 *  - `stats`    距离 / 爬升 / 极值
 *
 * 无轨迹时给出明确空态（规格 §11.4），不白屏。
 */

import * as React from 'react';
import { formatDistanceKm } from '@ash/core/format/index';
import { formatPace, getPace } from '@ash/core/units/index';
import { Card, CardHeader, EmptyState, InlineNote, LegendDot, MetaRow, NumberStat } from '@ash/ui';
import { RouteMapShell, type RouteSegment } from '@/components/map/route-map-shell';
import {
  PACE_BANDS,
  type PaceSegment,
  type RoutePoint,
  type RouteStats,
} from '@/features/map/route-geo';

/**
 * 配速档位 → 设计令牌。规格 §11.2 禁止裸写颜色，所以这里只映射到 CSS 变量；
 * 深浅色主题切换时地图线条自动跟随。
 */
const BAND_TOKEN: Record<string, string> = {
  sprint: 'var(--c-danger)',
  interval: 'var(--c-kcal)',
  tempo: 'var(--c-key)',
  steady: 'var(--c-burn)',
  easy: 'var(--c-intake)',
};

/** 默认线色（整条轨迹不切段时的单色） */
const DEFAULT_TONE = 'var(--c-burn)';

export interface WorkoutRoutePanelProps {
  points: RoutePoint[];
  stats: RouteStats;
  /** 配速分段；为空表示没有可用配速（无时长 / 无时间戳） */
  segments: PaceSegment[];
  /** 会话总时长（秒）与总距离（km），无配速时按里程均摊做估算 */
  durationS: number | null;
  distanceKm: number | null;
  /** 是否有真实时间戳（决定文案里说"实测"还是"估算"） */
  hasTimestamps: boolean;
  sportColor?: string;
}

export function WorkoutRoutePanel({
  points,
  stats,
  segments,
  durationS,
  distanceKm,
  sportColor,
}: WorkoutRoutePanelProps) {
  if (points.length < 2) {
    return (
      <Card>
        <CardHeader title="轨迹" />
        <EmptyState
          icon={<span className="text-300">⌖</span>}
          title="没有轨迹数据"
          description="这条记录少于两个定位点，画不出路线；室内训练通常没有 GPS。"
        />
      </Card>
    );
  }

  // 把配速分段映射成地图要画的坐标段
  const mapSegments: RouteSegment[] = React.useMemo(
    () =>
      segments
        .map((segment) => ({
          points: points.slice(segment.fromIndex, segment.toIndex + 1).map((p) => ({ lat: p.lat, lng: p.lng })),
          color: BAND_TOKEN[segment.bandId] ?? DEFAULT_TONE,
        }))
        .filter((segment) => segment.points.length >= 2),
    [points, segments],
  );

  // 没有配速分段（例如缺时长）时，用单色画整条轨迹，避免出现空白地图
  const drawSegments =
    mapSegments.length > 0
      ? mapSegments
      : [
          {
            points: points.map((p) => ({ lat: p.lat, lng: p.lng })),
            color: sportColor ?? DEFAULT_TONE,
          },
        ];

  const flatPoints = points.map((p) => ({ lat: p.lat, lng: p.lng }));
  const usedBandIds = new Set(segments.map((s) => s.bandId));

  return (
    <Card>
      <CardHeader title="轨迹" />

      <RouteMapShell
        points={flatPoints}
        segments={drawSegments}
        markers={{ start: flatPoints[0], end: flatPoints[flatPoints.length - 1] }}
        tone={sportColor ?? DEFAULT_TONE}
        label="运动轨迹"
      />

      {/* ---------- 配速图例：只列这次真正出现过的档 ---------- */}
      <div className="mt-4 space-y-2">
        <p className="card-section-title">配速分段图例</p>
        {mapSegments.length > 0 ? (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {PACE_BANDS.filter((band) => usedBandIds.has(band.id)).map((band) => (
                <LegendDot
                  key={band.id}
                  color={BAND_TOKEN[band.id] ?? DEFAULT_TONE}
                  label={`${band.label} ${band.desc}`}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-100 text-ink-3">
              <LegendDot color="var(--c-intake)" label="起点" />
              <LegendDot color="var(--c-danger)" label="终点" />
            </div>
          </>
        ) : (
          <p className="text-100 text-ink-3">无配速数据</p>
        )}
      </div>

      {/* ---------- 轨迹统计 ---------- */}
      <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <NumberStat label="轨迹距离" value={formatDistanceKm(stats.distanceKm, 2)} unit="km" size="sm" tone="burn" />
        <NumberStat
          label="平均配速"
          value={(() => {
            const pace = getPace(stats.distanceKm, durationS ?? 0);
            return pace ? formatPace(pace) : '--';
          })()}
          unit="/km"
          size="sm"
          tone="burn"
        />
        <NumberStat label="累计爬升" value={stats.hasElevation ? stats.elevationGainM : '--'} unit="m" size="sm" tone="kcal" />
        <NumberStat label="轨迹点数" value={stats.pointCount} size="sm" />
      </div>

      <MetaRow
        className="mt-3"
        items={[
          distanceKm != null ? `记录距离 ${formatDistanceKm(distanceKm)} km` : null,
          stats.hasElevation && stats.maxEleM != null ? `最高 ${stats.maxEleM} m` : null,
          stats.hasElevation && stats.minEleM != null ? `最低 ${stats.minEleM} m` : null,
          segments.length > 0 ? `${segments.length} 个配速分段` : null,
        ]}
      />
    </Card>
  );
}
