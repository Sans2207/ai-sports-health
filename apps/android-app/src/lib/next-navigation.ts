/**
 * `next/navigation` 的本地实现（shim）。
 *
 * ## 为什么需要它
 *
 * 产品里 15 个组件用 `useRouter()` / `usePathname()`，其中全是**真正的业务组件**：
 * 体重记录表单、周期追踪、冰箱看板、训练计划编排、训练记录向导、导入面板、
 * 以及顶栏/底栏/二级导航。要把这 37 个页面"百分百"搬进手机，
 * 靠重写这些组件是不可能的 —— 只能**原样复用**，所以得把 Next 的那几个
 * hook 换成本地实现，让源码一行都不用改。
 *
 * ## 语义对齐（重点是别被小差异坑到）
 *
 * - `usePathname()` 返回不带 query 的路径，与 Next 一致。
 * - `useRouter().push()` 在 Next 里是**异步导航**；这里同步设置 hash。
 *   对调用方没影响（它们都是"跳走了，后面的代码不该依赖导航结果"）。
 * - `useRouter().refresh()` 在 Next 里重跑服务端组件刷新数据；本地没有服务端组件，
 *   所以实现成"通知当前页面重挂载"。为此提供一个订阅通道 `subscribeRefresh`。
 * - `redirect()` 在 Next 里是抛异常中断渲染（只能在服务端用）。本地实现成
 *   "导航并返回"，调用点用不到返回值，行为等价。
 */

import { useCallback, useEffect, useState } from 'react';
import { navigate, readLocation, useLocation } from './router';

/* ── refresh 通道：`router.refresh()` 让当前页面重新取数 ───────────── */

const refreshListeners = new Set<() => void>();

/**
 * 页面可以订阅这个信号来做"重新拉数据"。
 *
 * 产品的表单组件普遍是「POST 成功 → `router.refresh()` → 页面重渲染出新数据」。
 * 本地页面没有服务端组件，所以把 refresh 翻译成这个信号，
 * 页面里用 `useRefreshSignal()` 拿到自增计数，写进 `useApi` 的 deps 即可。
 */
export function subscribeRefresh(fn: () => void): () => void {
  refreshListeners.add(fn);
  return () => refreshListeners.delete(fn);
}

/** 自增计数：每次 `router.refresh()` 都会 +1，可以安全地写进 useEffect 依赖 */
export function useRefreshSignal(): number {
  const [n, setN] = useState(0);
  useEffect(() => subscribeRefresh(() => setN((v) => v + 1)), []);
  return n;
}

/* ── hooks ───────────────────────────────────────────────────────── */

export function usePathname(): string {
  return useLocation().pathname;
}

export function useSearchParams(): URLSearchParams {
  return useLocation().query;
}

/**
 * Next 的 push/replace 支持第二个可选参数 `{ scroll?: boolean }`。
 * 本地是 hash 路由，"滚不滚"没有意义 —— 但**签名必须接受它**：
 * 复用 `apps/web` 的源码里已经出现了 `router.replace(url, { scroll: false })`，
 * 垫片少一个参数就会让 `pnpm --filter @ash/android-app typecheck` 多出一条 TS2554
 * （运行时其实无害，只是类型对不上）。这里补成可选参数，向后兼容。
 */
export interface AppRouter {
  push: (href: string, options?: { scroll?: boolean }) => void;
  replace: (href: string, options?: { scroll?: boolean }) => void;
  back: () => void;
  forward: () => void;
  refresh: () => void;
  prefetch: (href: string) => void;
}

export function useRouter(): AppRouter {
  const push = useCallback((href: string) => navigate(href), []);
  const replace = useCallback((href: string) => navigate(href, { replace: true }), []);
  const back = useCallback(() => window.history.back(), []);
  const forward = useCallback(() => window.history.forward(), []);
  const refresh = useCallback(() => {
    for (const l of refreshListeners) l();
  }, []);
  /* prefetch 在本地没有意义（代码已经打包在 APK 里），保留空实现避免报错 */
  const prefetch = useCallback(() => {}, []);
  return { push, replace, back, forward, refresh, prefetch };
}

/**
 * 服务端的 `redirect()`。
 *
 * 本地页面里如果有"没登录/没数据就跳走"的分支，调用它即可。
 * 注意它**不会**中断当前渲染（JS 做不到），所以调用后应当 `return`。
 */
export function redirect(href: string): never {
  navigate(href, { replace: true });
  // 抛一个可识别的错误，让调用栈停下来，行为最接近 Next
  throw new RedirectSignal(href);
}

export class RedirectSignal extends Error {
  constructor(readonly href: string) {
    super(`redirect:${href}`);
    this.name = 'RedirectSignal';
  }
}

/** `notFound()`：本地没有 404 页，跳回首页 */
export function notFound(): never {
  throw new RedirectSignal('/');
}

export { readLocation };