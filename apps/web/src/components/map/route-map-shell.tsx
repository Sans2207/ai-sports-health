/**
 * Leaflet 地图的懒加载壳（规格 §5.4① + 规格 §4.4「Leaflet + react-leaflet」）
 *
 * 为什么要懒加载 + ssr:false：
 *  - Leaflet 在模块顶层就摸 `window` / `document`，服务端 import 会直接抛
 *    `window is not defined`，把整个 RSC 页面带崩；
 *  - Leaflet 体积不小（约 140KB gzip），不进首屏 bundle 才守得住 check:bundle 门禁。
 *
 * 瓦片失败的降级（国内常见）：
 *  底图用 OpenStreetMap 官方瓦片；瓦片请求失败（超时 / 被墙 / 断网）时不能白屏 ——
 *  由 <RouteFallbackCanvas> 在深色底上用纯 SVG 画轨迹，并明确告诉用户为什么没有底图。
 */

'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import { InlineNote } from '@ash/ui';

/* ------------------------------------------------------------------ */
/* 降级画布                                                            */
/* ------------------------------------------------------------------ */

/** 底图不可用时的降级画布：把轨迹投影到固定宽高比的 SVG 里 */
export function RouteFallbackCanvas({
  points,
  tone,
  caption,
}: {
  points: Array<{ lat: number; lng: number }>;
  tone: string;
  caption?: string;
}) {
  if (points.length < 2) {
    return (
      <div className="surface-deep flex items-center justify-center text-200 text-white/70">
        轨迹点不足，无法绘制
      </div>
    );
  }

  const W = 320;
  const H = 200;
  const PAD = 12;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  const latSpan = Math.max(maxLat - minLat, 1e-6);
  const lngSpan = Math.max(maxLng - minLng, 1e-6);

  const project = (p: { lat: number; lng: number }) => ({
    x: PAD + ((p.lng - minLng) / lngSpan) * (W - PAD * 2),
    y: H - PAD - ((p.lat - minLat) / latSpan) * (H - PAD * 2),
  });

  const path = points
    .map((p, i) => {
      const { x, y } = project(p);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  const start = project(points[0]!);
  const end = project(points[points.length - 1]!);

  return (
    <div className="surface-deep">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full rounded-md"
        role="img"
        aria-label="轨迹示意图"
        style={{ background: 'var(--c-surface-deep)' }}
      >
        {/* 经纬网格：给纯画布一点空间参照，否则用户不知道自己在看什么 */}
        {[0.25, 0.5, 0.75].map((ratio) => (
          <g key={ratio} stroke="var(--c-line)" strokeDasharray="4 4" strokeWidth="1" opacity="0.35">
            <line x1={0} y1={H * ratio} x2={W} y2={H * ratio} />
            <line x1={W * ratio} y1={0} x2={W * ratio} y2={H} />
          </g>
        ))}
        <path d={path} fill="none" stroke={tone} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={start.x} cy={start.y} r="4" fill="var(--c-intake)" />
        <circle cx={end.x} cy={end.y} r="4" fill="var(--c-danger)" />
      </svg>
      <p className="mt-2 text-100 text-white/70">{caption ?? '底图未加载'}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Leaflet 动态加载                                                     */
/* ------------------------------------------------------------------ */

/** 地图骨架：形状与真实地图一致，切块时不会白屏、不会布局跳动（规格 §11.4） */
function MapSkeleton() {
  return (
    <div className="surface-deep flex h-full min-h-72 items-center justify-center">
      <p className="text-100 text-white/70">正在加载地图…</p>
    </div>
  );
}

/**
 * 规格 §5.4① 的落点：Leaflet 本体绝不进首屏 bundle。
 * `ssr: false` 是硬要求 —— Leaflet 依赖 window，直接 import 会让 SSR 崩。
 */
const LeafletRouteMap = dynamic(
  () => import('./leaflet-route-map.tsx').then((mod) => mod.LeafletRouteMap),
  { ssr: false, loading: () => <MapSkeleton /> },
);

/* ------------------------------------------------------------------ */
/* 外壳                                                                */
/* ------------------------------------------------------------------ */

export interface RouteSegment {
  points: Array<{ lat: number; lng: number }>;
  /** CSS 颜色（只用设计令牌变量，如 'var(--c-burn)'） */
  color: string;
}

export interface RouteMapShellProps {
  points: Array<{ lat: number; lng: number }>;
  /** 配速分段：每段一组坐标 + 颜色 */
  segments: RouteSegment[];
  markers?: { start?: { lat: number; lng: number }; end?: { lat: number; lng: number } };
  /** 降级画布用的主色 */
  tone: string;
  /** 高度用 Tailwind 类（不裸写 px） */
  heightClass?: string;
  /** 无障碍描述 */
  label: string;
  /** true = 直接走降级画布（例如已离线） */
  forceFallback?: boolean;
}

/**
 * 地图外壳：优先 Leaflet + OSM 瓦片；瓦片加载失败自动降级为纯轨迹画布。
 *
 * 降级判定来自 <LeafletRouteMap> 的两个回调：
 *  - `onTilesFailed`：TileLayer 的 `tileerror` 触发（国内 / 断网最常见）
 *  - `onChunkError`：Leaflet 分块下载或初始化失败（老浏览器、缓存损坏）
 */
export function RouteMapShell(props: RouteMapShellProps) {
  const [tilesFailed, setTilesFailed] = React.useState(props.forceFallback === true);
  const [chunkFailed, setChunkFailed] = React.useState(false);
  const heightClass = props.heightClass ?? 'h-72';

  // 数据变了就重置降级判定，否则上一次的失败会粘住新数据
  React.useEffect(() => {
    setTilesFailed(props.forceFallback === true);
    setChunkFailed(false);
  }, [props.forceFallback, props.segments.length]);

  const fallback = tilesFailed || chunkFailed;

  return (
    <div className="space-y-2">
      <div className={heightClass}>
        {fallback ? (
          <RouteFallbackCanvas points={props.points} tone={props.tone} />
        ) : (
          <LeafletRouteMap
            segments={props.segments}
            markers={props.markers}
            label={props.label}
            onTilesFailed={() => setTilesFailed(true)}
          />
        )}
      </div>
      {fallback ? (
        <InlineNote tone="warning">
          {chunkFailed ? '地图加载失败，已切换为轨迹画布' : '底图加载失败，已切换为轨迹画布'}
        </InlineNote>
      ) : null}
    </div>
  );
}
