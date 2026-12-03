'use client';

/**
 * 全局热力图面板（规格 §3.1 A6「全局热力图：所有跑步轨迹叠加」）
 *
 * 交互部分只有两件事，所以做成客户端组件：
 *  1. 超阈值确认（由 <HeatmapShell> 承担）；
 *  2. 离线检测 —— Service Worker 不缓存 API，断网时地图数据取不到，
 *     这里明确提示而不是白屏（规格 §3.8 离线优先）。
 */

import * as React from 'react';
import { Card, CardHeader, InlineNote, MetaRow } from '@ash/ui';
import { HeatmapShell } from '@/components/map/heatmap-shell';
import { type HeatmapPoint } from '@/features/map/route-geo';

export interface HeatmapPanelProps {
  points: HeatmapPoint[];
  /** 抽稀前的真实轨迹点数 */
  rawCount: number;
  /** 参与叠加的会话数 */
  sessionCount: number;
  /** 轨迹总里程（km） */
  totalDistanceKm: number;
  /** 数据来源：离线时服务端可能取不到 */
  offline?: boolean;
}

export function HeatmapPanel({
  points,
  rawCount,
  sessionCount,
  totalDistanceKm,
  offline = false,
}: HeatmapPanelProps) {
  const [isOffline, setIsOffline] = React.useState(offline);

  // 浏览器事件比 SSR 更准：断网时立刻提示，而不是等下一次导航
  React.useEffect(() => {
    const sync = () => setIsOffline(!navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  if (points.length === 0) {
    return (
      <Card>
        <CardHeader title="全局热力图" />
        <p className="text-100 text-ink-3">还没有带 GPS 轨迹的运动记录</p>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader title="全局热力图" />

      {isOffline ? (
        <InlineNote tone="warning">当前离线</InlineNote>
      ) : (
        <HeatmapShell points={points} rawCount={rawCount} />
      )}

      <MetaRow
        className="mt-3"
        items={[
          `${sessionCount} 次运动`,
          `轨迹总里程 ${totalDistanceKm.toFixed(1)} km`,
          `${points.length.toLocaleString('zh-CN')} / ${rawCount.toLocaleString('zh-CN')} 点`,
        ]}
      />
    </Card>
  );
}
