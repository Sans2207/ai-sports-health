'use client';

/**
 * Leaflet 全局热力图本体（规格 §3.1 A6「全局热力图：所有跑步轨迹叠加」）
 *
 * ⚠️ 只能被 `heatmap-shell.tsx` 通过 `next/dynamic({ ssr:false })` 加载（同轨迹图，理由见那里）。
 *
 * leaflet.heat 没有官方类型声明，也不导出 TS 类型，所以这里：
 *  1. 用 `import 'leaflet.heat'` 做副作用导入（它把 `L.heatLayer` 挂到 window.L 上）；
 *  2. 通过一个本文件内的最小类型断言拿到 heatLayer 工厂。
 */

import * as React from 'react';
import { MapContainer, TileLayer, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.heat';

import { routeBounds } from '@/features/map/route-geo';
import type { HeatmapPoint } from '@/features/map/route-geo';

const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap 贡献者';

/** leaflet.heat 的最小契约：heatLayer(latlngs, options) → 有 addTo 方法的图层 */
type HeatLayerFactory = (
  latlngs: Array<[number, number, number]>,
  options?: { radius?: number; blur?: number; maxZoom?: number; minOpacity?: number; gradient?: Record<number, string> },
) => { addTo: (map: unknown) => void; setLatLngs: (latlngs: Array<[number, number, number]>) => void };

/** leaflet.heat 是副作用插件，挂在全局 L 上；这里安全地取一下 */
function getHeatLayer(): HeatLayerFactory | null {
  const leaflet = (globalThis as { L?: Record<string, unknown> }).L;
  const factory = leaflet?.heatLayer;
  return typeof factory === 'function' ? (factory as HeatLayerFactory) : null;
}

export interface LeafletHeatmapProps {
  points: HeatmapPoint[];
  onTilesFailed: () => void;
}

/** 缩放到所有点的外包框 */
function FitAll({ points }: { points: HeatmapPoint[] }) {
  const map = useMap();
  React.useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView([points[0]!.lat, points[0]!.lng], 12);
      return;
    }
    const bounds = routeBounds(points.map((p) => ({ lat: p.lat, lng: p.lng, ele: null, timeMs: null })));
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

/** 瓦片错误探针（与轨迹图同一套降级阈值） */
function TileErrorProbe({ onTilesFailed }: { onTilesFailed: () => void }) {
  const map = useMap();
  const errors = React.useRef(0);
  const reported = React.useRef(false);
  React.useEffect(() => {
    const handler = () => {
      errors.current += 1;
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

/** 把热力层挂到地图上；点集变化时重建图层 */
function HeatLayer({ points }: { points: HeatmapPoint[] }) {
  const map = useMap();
  React.useEffect(() => {
    const factory = getHeatLayer();
    if (!factory || points.length === 0) return;

    const latlngs: Array<[number, number, number]> = points.map((p) => [p.lat, p.lng, p.intensity]);
    // 半径随点数收缩：点少时需要更大半径才看得出热度，点多时大半径会糊成一片
    const radius = points.length > 1500 ? 8 : points.length > 500 ? 12 : 18;

    const layer = factory(latlngs, { radius, blur: 20, maxZoom: 17, minOpacity: 0.25 });
    layer.addTo(map);

    return () => {
      // leaflet.heat 的图层没有 removeAllLayers，这里用 map 移除图层引用
      const anyMap = map as unknown as { removeLayer?: (l: unknown) => void };
      anyMap.removeLayer?.(layer);
    };
  }, [map, points]);

  return null;
}

export function LeafletHeatmap({ points, onTilesFailed }: LeafletHeatmapProps) {
  const center = React.useMemo<[number, number]>(() => {
    const first = points[0];
    return first ? [first.lat, first.lng] : [39.9042, 116.4074];
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="surface-deep flex h-full items-center justify-center text-200 text-white/70">
        没有轨迹点
      </div>
    );
  }

  return (
    <MapContainer
      center={center}
      zoom={11}
      scrollWheelZoom={false}
      className="h-full w-full rounded-lg"
      style={{ background: 'var(--c-surface-deep)' }}
    >
      <TileLayer url={OSM_URL} attribution={OSM_ATTRIBUTION} opacity={0.7} />
      <TileErrorProbe onTilesFailed={onTilesFailed} />
      <FitAll points={points} />
      <HeatLayer points={points} />
      <div className="sr-only" role="img" aria-label={`全局运动热力图，共 ${points.length} 个轨迹点`} />
    </MapContainer>
  );
}

export default LeafletHeatmap;
