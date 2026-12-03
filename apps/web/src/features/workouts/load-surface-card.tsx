'use client';

/**
 * B3 · 训练负荷曲面卡（规格 §19.2「统计 /stats」行、§16.2 S5 + 第 19 章扫描线）
 *
 * 规格原话：「统计页：**3D 训练负荷曲面**（近 30 天 × 时间）」，
 * 第 19 章给它加了一条**时间扫描线**（自定义 ShaderMaterial 的 uniform 动画）。
 * 宿主只负责：把近 30 天每日负荷交给组件、定档、懒加载。
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import {
  emptyVisualDataSet,
  detectCapability,
  is3dEnabled,
  prefersReducedMotion,
  resolveRichness,
} from '@ash/three';

const LoadSurface3D = dynamic(() => import('@ash/three/client').then((mod) => mod.LoadSurface3D), {
  ssr: false,
  loading: () => (
    <div className="flex h-[240px] items-center justify-center rounded-lg bg-deep text-100 text-white/60">
      正在准备负荷曲面…
    </div>
  ),
});

export interface LoadSurfaceCardProps {
  /** 近 30 天每日训练负荷（按日期升序；休息日不要补 0，缺的那天本来就没有） */
  series: ReadonlyArray<{ date: string; load: number }>;
  className?: string;
}

function useRichness(): 'full' | 'standard' | 'calm' {
  const [tier, setTier] = React.useState<'full' | 'standard' | 'calm'>('standard');
  React.useEffect(() => {
    const capability = detectCapability();
    setTier(
      resolveRichness({
        flagOn: is3dEnabled(),
        tier: capability.tier,
        reducedMotion: prefersReducedMotion(),
      }),
    );
  }, []);
  return tier;
}

export function LoadSurfaceCard({ series, className }: LoadSurfaceCardProps) {
  const tier = useRichness();
  /**
   * 条件渲染：3D 关闭、设备能力不足（calm）、或这段时间没有负荷数据时整块不出现。
   * 用 state 而不是直接读环境变量，是因为 is3dEnabled() 依赖客户端设置，
   * 服务端首帧必须与客户端一致（否则 hydration 不一致）。
   */
  const [enabled, setEnabled] = React.useState(false);
  React.useEffect(() => {
    setEnabled(is3dEnabled() && tier !== 'calm' && series.length > 0);
  }, [tier, series.length]);

  // S5 只消费 loadSurface 一个字段：用兜底数据集打底，避免为了一个字段
  // 去凑齐热量/肌群等一整份 VisualDataSet（那些数据统计页本来就不取）
  const data = React.useMemo(
    () => ({
      ...emptyVisualDataSet(),
      loadSurface: series.map((point) => ({ date: point.date, load: point.load })),
    }),
    [series],
  );

  if (!enabled) return null;

  return (
    <div className={className}>
      <LoadSurface3D data={data} days={30} quality={tier} height={240} scan />
    </div>
  );
}

export default LoadSurfaceCard;
