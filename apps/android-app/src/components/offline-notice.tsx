/**
 * 离线提示条。
 *
 * ## 为什么需要它
 *
 * `install-fetch-base.ts` 在连不上服务器时会**静默**用缓存顶替。
 * 如果界面不标出来，用户会以为看到的是最新数据 —— 那是最糟的情况：
 * 明明显示「今天 1,846 步」，实际上那是三天前的数字。
 *
 * 所以只要本轮取数是走缓存的，就必须在页面上明说「离线 · 数据停在 X 前」。
 *
 * ## 怎么判断"本轮用了缓存"
 *
 * 不靠全局状态（并发请求顺序不可控），而是看响应头：
 * 缓存回放的响应带 `x-ash-offline: 1` 和 `x-ash-cached-at`。
 * 取数方（`useApi` 的 fetcher）把这两个值传出来即可。
 *
 * 这个组件只负责渲染，判断逻辑在调用方。
 */

import * as React from 'react';

export interface OfflineNoticeProps {
  /** 缓存写入时刻（epoch ms）；null = 不是缓存数据，不渲染 */
  cachedAt: number | null;
}

/** 「3 分钟前」/「2 小时前」/「3 天前」 */
function agoLabel(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.round(h / 24);
  return `${d} 天前`;
}

export function OfflineNotice({ cachedAt }: OfflineNoticeProps): React.ReactElement | null {
  if (cachedAt == null) return null;

  return (
    <div className="ash-offline" role="status">
      <span className="dot" aria-hidden />
      <span className="t">离线 · 数据停在「{agoLabel(Date.now() - cachedAt)}」</span>
    </div>
  );
}
