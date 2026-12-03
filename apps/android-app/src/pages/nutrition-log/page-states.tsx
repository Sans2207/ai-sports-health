/**
 * 四个页面共用的三态零件：**加载中 / 出错可重试 / 有旧数据但刷新失败**。
 *
 * 为什么单独拆一个文件：这 4 个页面的取数套路完全一样
 * （`useApi` → 骨架屏 → 错误页 → 渲染产品组件），把三态各写四遍，
 * 迟早出现"点菜页能重试、备餐页不能重试"这种不一致。
 *
 * 文案口径（与 `pages/nutrition.tsx` 已定的写法保持一致）：
 *   · 首屏没数据 → `ErrorState`（说明哪一步失败 + 重试按钮）
 *   · 已有数据但刷新失败 → 顶部一条窄横幅 + 重试，**不整页替换**
 *     （用户刚记的一餐还在屏幕上，别因为一次网络抖动把整页打成错误页）
 */

import { Button, CardSkeleton, ErrorState } from '@ash/ui';

/** 首屏骨架：形状与真实内容一致，避免白屏 + 布局跳动 */
export function PageLoading({ rows = 3, label }: { rows?: number; label: string }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }).map((_, i) => (
        <CardSkeleton key={i} lines={i === 0 ? 3 : 2} />
      ))}
    </div>
  );
}

/** 一次都没取到：错误态 + 重试 */
export function PageError({
  what,
  detail,
  onRetry,
}: {
  what: string;
  detail?: string | null;
  onRetry: () => void;
}) {
  return <ErrorState what={what} detail={detail ?? '服务端没有返回数据'} onRetry={onRetry} />;
}

/** 有旧数据、这次刷新失败：窄横幅 + 重试（不打断阅读） */
export function RefreshBanner({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  if (!error) return null;
  return (
    <div className="flex items-center gap-2 rounded-md bg-danger/10 px-3 py-2">
      <p className="min-w-0 flex-1 break-words text-100 text-ink-2">刷新失败：{error}</p>
      <Button variant="ghost" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}