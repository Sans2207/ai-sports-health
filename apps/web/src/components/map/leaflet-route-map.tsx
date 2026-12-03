'use client';

/**
 * Leaflet 轨迹图本体（规格 §3.1 A6「导入 GPX 后 Leaflet 绘制轨迹：配速分段配色」）
 *
 * ⚠️ 本文件**只能**被 `route-map-shell.tsx` 通过 `next/dynamic({ ssr:false })` 加载。
 * 直接 import 会让 SSR 崩（Leaflet 模块顶层读 window）。
 *
 * 底图：OpenStreetMap 官方瓦片（规格 §4.4 只要求 Leaflet，未指定瓦片源）。
 * 瓦片 `tileerror` 一旦出现即回调外壳降级为纯轨迹画布。
 */

import * as React from 'react';
import { CircleMarker, MapContainer, Polyline, TileLayer, useMap } from 'react-leaflet';
import type { RouteSegment } from './route-map-shell.tsx';
import { routeBounds } from '@/features/map/route-geo';

/* Leaflet 的样式表只能在客户端 import；App Router 允许在客户端组件里引全局 CSS */
import 'leaflet/dist/leaflet.css';

/** OSM 瓦片：必须保留署名（OSM 使用条款） */
const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap 贡献者';

/** 一次轨迹图的固定配色 —— 全部走设计令牌变量，切换主题自动跟随 */
const START_COLOR = 'var(--c-intake)';
const END_COLOR = 'var(--c-danger)';

export interface LeafletRouteMapProps {
  segments: RouteSegment[];
  markers?: { start?: { lat: number; lng: number }; end?: { lat: number; lng: number } };
  label: string;
  /** 底图瓦片加载失败 → 外壳降级 */
  onTilesFailed: () => void;
}

/** 把 fitBounds 收敛到地图挂载后（容器尺寸此时才确定） */
function FitBounds({ points }: { points: Array<{ lat: number; lng: number }> }) {
  const map = useMap();
  React.useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView([points[0]!.lat, points[0]!.lng], 14);
      return;
    }
    const bounds = routeBounds(points.map((p) => ({ ...p, ele: null, timeMs: null })));
    if (!bounds) return;
    map.fitBounds(
      [
        [bounds.minLat, bounds.minLng],
        [bounds.maxLat, bounds.maxLng],
      ],
      { padding: [24, 24] },
    );
  }, [map, points]);
  return null;
}

/** 瓦片错误探针：连续失败达到阈值就上报降级（偶发单张 404 不至于让整张图退化） */
function TileErrorProbe({ onTilesFailed }: { onTilesFailed: () => void }) {
  const map = useMap();
  const errors = React.useRef(0);
  const reported = React.useRef(false);

  React.useEffect(() => {
    const handler = () => {
      errors.current += 1;
      // 阈值 4：国内网络下首屏会连着失败好几张瓦片；偶发失败一张不影响读图
      if (errors.current >= 4 && !reported.current) {
        reported.current = true;
        onTilesFailed();
      }
    };
    map.on('tileerror', handler);
    return () => {
      map.off('tileerror', handler);
    };
  }, [map, onTilesFailed]);

  return null;
}

export function LeafletRouteMap({ segments, markers, label, onTilesFailed }: LeafletRouteMapProps) {
  const all = React.useMemo(
    () => segments.flatMap((segment) => segment.points),
    [segments],
  );

  const center = React.useMemo<[number, number]>(() => {
    const first = all[0];
    return first ? [first.lat, first.lng] : [39.9042, 116.4074];
  }, [all]);

  if (all.length === 0) {
    return (
      <div className="surface-deep flex h-full items-center justify-center text-200 text-white/70">
        没有可绘制的轨迹点
      </div>
    );
  }

  return (
    <MapContainer
      center={center}
      zoom={13}
      scrollWheelZoom={false}
      className="h-full w-full rounded-lg"
      style={{ background: 'var(--c-surface-deep)' }}
    >
      <TileLayer url={OSM_URL} attribution={OSM_ATTRIBUTION} />
      <TileErrorProbe onTilesFailed={onTilesFailed} />
      <FitBounds points={all} />

      {/* 配速分段：一段一条 Polyline，颜色由服务端算好（只用令牌变量） */}
      {segments.map((segment, index) =>
        segment.points.length < 2 ? null : (
          <Polyline
            key={`seg-${index}`}
            positions={segment.points.map((p) => [p.lat, p.lng] as [number, number])}
            pathOptions={{ color: segment.color, weight: 5, opacity: 0.9, lineCap: 'round' }}
          />
        ),
      )}

      {markers?.start ? (
        <CircleMarker
          center={[markers.start.lat, markers.start.lng]}
          radius={7}
          pathOptions={{ color: START_COLOR, fillColor: START_COLOR, fillOpacity: 0.9, weight: 2 }}
        />
      ) : null}
      {markers?.end ? (
        <CircleMarker
          center={[markers.end.lat, markers.end.lng]}
          radius={7}
          pathOptions={{ color: END_COLOR, fillColor: END_COLOR, fillOpacity: 0.9, weight: 2 }}
        />
      ) : null}

      {/* 无障碍：屏幕阅读器读一句摘要，替代视觉信息 */}
      <div className="sr-only" role="img" aria-label={`${label}，共 ${all.length} 个轨迹点`} />
    </MapContainer>
  );
}

export default LeafletRouteMap;
