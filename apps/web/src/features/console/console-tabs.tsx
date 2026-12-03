'use client';

/**
 * 控制台左侧的两个视图切换：「数据浏览」/「概览」
 * ============================================================================
 * 为什么用一个客户端小组件而不是 URL 参数：
 * 概览那一侧是 49 次 count 查询算出来的，切个 Tab 就整页重跑一遍太浪费；
 * 而且这里没有分享链接的需求（控制台只给自己看）。
 *
 * 两个视图都**由服务端渲染好再传进来**，本组件只负责选中态与显隐 ——
 * 所以数据浏览器那套客户端状态在切走再切回来时会重置，这是刻意的：
 * 控制台的定位是"看一眼就走"，不需要保留上一步的滚动位置。
 */

import * as React from 'react';
import { cn } from '@ash/ui';

export function ConsoleTabs({
  browse,
  overview,
  browseLabel = '数据浏览',
  overviewLabel = '概览',
}: {
  browse: React.ReactNode;
  overview: React.ReactNode;
  browseLabel?: string;
  overviewLabel?: string;
}) {
  const [tab, setTab] = React.useState<'browse' | 'overview'>('browse');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="控制台视图" className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-1.5">
        {(
          [
            ['browse', browseLabel],
            ['overview', overviewLabel],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            role="tab"
            type="button"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={cn(
              'min-h-[28px] rounded-pill px-3 text-100 transition-colors duration-fast',
              tab === value
                ? 'bg-ink font-medium text-canvas'
                : 'text-ink-3 hover:bg-ink/[0.05] hover:text-ink',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'browse' ? (
        <div role="tabpanel" className="min-h-0 flex-1 overflow-hidden">
          {browse}
        </div>
      ) : (
        <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {overview}
        </div>
      )}
    </div>
  );
}