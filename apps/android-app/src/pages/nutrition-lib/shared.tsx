/**
 * 饮食 · 库与采购组（`/recipes*`、`/foods*`、`/pantry`、`/shopping`）共用的页面外壳。
 *
 * 这 10 个页面里绝大多数内容**直接复用产品组件**（`@/features/**`），本目录只负责
 * 「把服务端组件里那几次 `await` 换成 fetch」+「三态（加载 / 空 / 错误可重试）」。
 * 所以这里只放三样真正共用的东西：
 *
 *   1. `HashLinkScope` —— 拦住复用组件里残留的原生 `<a href="/x">`
 *   2. `DataGate`      —— 首屏取数的统一三态，避免每页抄一遍
 *   3. `StaleBanner`   —— 「有旧数据、但这次刷新失败」的行内提示
 *
 * ## 为什么需要 `HashLinkScope`（不拦会白屏）
 *
 * `next/link` 已经被 shim 成本地 hash 路由，但**不是所有链接都用 Link**：
 * `pantry-board.tsx:156` 的空态是 `<EmptyState actionHref="/foods">`，而
 * `<EmptyState>` 内部渲染的是**原生 `<a href>`**（`packages/ui/src/feedback.tsx:99`）。
 * 在 APK 里点它 = 让 WebView 真去请求 `https://localhost/foods` —— 那个路径在本地
 * 资产里不存在，结果是白屏（连"这个页面还没接进来"的兜底都看不到）。
 *
 * 所以：**只在本组页面的子树内**（onClickCapture，不动全局）把
 * 「同源、无 download、无 target、无修饰键」的 `<a href="/...">` 改写成 hash 导航。
 * 作用域刻意收窄 —— 别的组的页面不受影响，也就不会误伤
 * `/api/*` 这类真实下载链接（下面还额外排除了 `/api/`）。
 */

import type { MouseEvent, ReactNode } from 'react';
import { ErrorState, ListSkeleton } from '@ash/ui';
import type { AsyncState } from '../../lib/use-api';
import { navigate } from '../../lib/router';

/* ------------------------------------------------------------------ */
/* 1. 原生 <a> → hash 路由                                             */
/* ------------------------------------------------------------------ */

/**
 * 事件处理器版本（**加在页面根节点的 `onClickCapture` 上**，不新增 DOM 节点）。
 *
 * 像素级复刻要求"`return` 之后的 JSX 与产品页逐字一致"，所以不能再像上一版那样
 * 套一层 `<div>`（那会多一层节点）。改成把同一个处理器挂到产品页本来就有的根 div 上：
 * DOM 结构 100% 相同，行为不变。
 */
export function handleHashAnchorClick(event: MouseEvent<HTMLElement>) {
  if (event.defaultPrevented) return;
  /* 只处理"用户想在本窗口打开"的左键单击；带修饰键的让浏览器自己来 */
  if (event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const target = event.target as HTMLElement | null;
  const anchor = target?.closest?.('a');
  if (!anchor) return;

  const href = anchor.getAttribute('href');
  /* 只接管站内绝对路径；外链、锚点、协议相对 URL 一律不碰 */
  if (!href || !href.startsWith('/') || href.startsWith('//')) return;
  /* `/api/*` 是真实的下载 / 数据通路（导出、图表数据），必须交给浏览器 */
  if (href.startsWith('/api/')) return;
  if (anchor.hasAttribute('download')) return;
  const anchorTarget = anchor.getAttribute('target');
  if (anchorTarget && anchorTarget !== '_self') return;

  event.preventDefault();
  navigate(href);
}

/** 组件版（少数没有根 div 的页面用；会多一层 `div`，仅用于不在像素验收表里的页） */
export function HashLinkScope({ children }: { children: ReactNode }) {
  return <div onClickCapture={handleHashAnchorClick}>{children}</div>;
}

/* ------------------------------------------------------------------ */
/* 2. 首屏三态                                                         */
/* ------------------------------------------------------------------ */

/**
 * 把 `useApi` 的三态收敛成一处，页面只关心「数据到了以后渲染什么」。
 *
 * - 还没拿到过数据 + loading → 骨架（形状由调用方给，默认列表骨架）
 * - 一次都没拿到过 → 错误态 + 重试按钮（不是空白，也不是无限转圈）
 * - 拿到了 → 正常渲染（此时再失败由 `StaleBanner` 提示，不整页替换）
 */
export function DataGate<T>({
  state,
  what,
  skeleton,
  children,
}: {
  state: AsyncState<T>;
  /** 说清"哪一步失败"，别写技术细节 */
  what: string;
  /** 骨架形状；不传就用通用列表骨架 */
  skeleton?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (state.loading && !state.data) return <>{skeleton ?? <ListSkeleton rows={4} />}</>;
  if (!state.data) {
    return (
      <ErrorState what={what} detail={state.error ?? '服务端没有返回数据'} onRetry={state.reload} />
    );
  }
  return <>{children(state.data)}</>;
}

/* ------------------------------------------------------------------ */
/* 3. 刷新失败（有旧数据）                                             */
/* ------------------------------------------------------------------ */

/**
 * 页面已经有内容、但最近一次刷新失败时的行内提示。
 *
 * 刻意不整页替换成错误态：用户正在看的列表还是有效的，把它换成一张错误卡
 * 反而更糟（尤其在手机上，滚动位置会一起丢）。
 */
export function StaleBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-danger/10 px-3 py-2">
      <p className="min-w-0 flex-1 break-words text-100 text-ink-2">刷新失败：{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-pill border border-line px-2.5 py-1 text-100 font-medium text-ink-2"
      >
        重试
      </button>
    </div>
  );
}