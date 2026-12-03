/**
 * 本地 App 的路由内核（hash 路由 + 嵌套路径 + 路由表）。
 *
 * ## 为什么是 hash
 *
 * APK 里 Capacitor 用 `https://localhost` 加载本地资产。history 模式下
 * 刷新或深链会变成"向本地资源要 `/workouts/all`"—— 那个文件不存在 → 白屏。
 * hash 不参与资源解析，纯客户端，打包进 APK 最稳。
 *
 * ## 为什么要支持嵌套路径（原来的版本只有 5 个固定页）
 *
 * 产品有 37 个页面（记录详情 `/workouts/531`、菜谱详情 `/recipes/xxx`、
 * 计算器 `/tools/bmi-calculator` …）。如果把 `#/workouts/531` 这种扁平化掉，
 * 就没法和产品端的 `href` 对上 —— 而我们要**复用产品里的组件**，
 * 它们内部 `<Link href="/workouts/531">`、`router.push('/recipes/x')` 都是真路径。
 *
 * 所以这里保留真实路径形状（`/recipes/:slug`），只把前面加一个 `#`。
 * 好处是：`next/link` 与 `next/navigation` 的 shim 可以做到**零改写**，
 * 产品组件搬进来 `href` 不用动一行。
 */

import { useEffect, useState } from 'react';
import { runTransition } from './view-transition';

/* ── 位置解析 ─────────────────────────────────────────────────────── */

export interface Location {
  /** 不含 query 的路径，永远以 `/` 开头，例如 `/workouts/all` */
  pathname: string;
  /** 已解析的查询参数（只有一层，够用） */
  query: URLSearchParams;
  /** 原始 hash 串，用于订阅时判重 */
  raw: string;
}

export function readLocation(): Location {
  const raw = typeof window === 'undefined' ? '' : window.location.hash.replace(/^#/, '');
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
  const searchPart = qIndex >= 0 ? raw.slice(qIndex + 1) : '';
  const pathname = pathPart === '' ? '/' : pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  return { pathname, query: new URLSearchParams(searchPart), raw };
}

/* ── 导航 ─────────────────────────────────────────────────────────── */

/**
 * 跳到某个路径。
 *
 * `replace` 时不新增历史记录 —— 表单提交成功后的跳转应该用它，
 * 否则用户按返回键会退回到已经提交过的表单，容易重复提交。
 *
 * ## 为什么要包在视图过渡里
 *
 * 产品的共享元素动画（列表行 → 详情页的图标瓦片"飞过去"）要靠
 * `document.startViewTransition()` 把旧页面快照住、再和新页面插值。
 * 网页端由 Next 16 在路由切换时自动调用；这个 hash 路由壳里必须我们自己调，
 * 否则 `<Morph>` 会"静默不播"（不报错、只是没动画）。
 *
 * 细节：
 * · `history.pushState/replaceState` **不会**触发 `hashchange`，所以改完要手动 `emit()`；
 * · 用 `pushState` 而不是 `location.hash = ...`：后者的事件是异步的，
 *   而 `startViewTransition` 要求回调返回时 DOM 已经更新完；
 * · `emit()` 会在 `flushSync` 里跑（见 `runTransition`），保证新旧快照对得上。
 */
export function navigate(to: string, opts?: { replace?: boolean }): void {
  const [pathAndQuery] = to.split('#');
  const target = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;

  const commit = () => {
    const nextHash = `#${target}`;
    if (window.location.hash !== nextHash) {
      if (opts?.replace) window.history.replaceState(null, '', nextHash);
      else window.history.pushState(null, '', nextHash);
    }
    /* pushState 不派发 hashchange，这里补一次（hashchange 若也来，readLocation 是幂等的） */
    emit();
  };

  runTransition(commit);
}

export function goBack(fallback = '/'): void {
  if (window.history.length > 1) window.history.back();
  else navigate(fallback);
}

/* ── 订阅 ─────────────────────────────────────────────────────────── */

const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', emit);
  /*
   * `navigate()` 改用 `pushState`（为了能在视图过渡里同步提交），
   * 而 pushState 条目的前进/后退只会派发 `popstate`。
   * 两个事件都监听；`readLocation()` 幂等，重复 emit 无副作用。
   */
  window.addEventListener('popstate', emit);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let snapshot = typeof window === 'undefined' ? '/': readLocation().raw;

function getSnapshot(): string {
  /* useSyncExternalStore 要求快照是原始值且稳定，所以只暴露 raw 串 */
  return readLocation().raw;
}

/** 当前路径 + 查询（随导航重渲染） */
export function useLocation(): Location {
  const [loc, setLoc] = useState<Location>(() =>
    typeof window === 'undefined'
      ? { pathname: '/', query: new URLSearchParams(), raw: '' }
      : readLocation(),
  );

  useEffect(() => {
    const onChange = () => {
      const next = readLocation();
      setLoc((prev) => (prev.raw === next.raw ? prev : next));
      window.scrollTo({ top: 0, behavior: 'auto' });
    };
    onChange();

    /*
     * 三条订阅**必须全都要**（2026-11-02 修的一个 P0：全 App 链接点不动）。
     *
     * 起因：`navigate()` 为了能在 `startViewTransition` 里**同步**提交，
     * 用的是 `history.pushState` + 手动 `emit()`，而 `pushState` **不派发
     * `hashchange`**。如果这里只监听 `hashchange`：
     *
     *   · `<a href="#/x">` 原生跳转 → 有 hashchange → 能切页 ✅
     *   · `next/link`（shim 内部调 `navigate()`）→ 只有 pushState + emit
     *     → **没人收到通知** → URL 变了、React 不重渲染 → 「点了没反应」❌
     *
     * 表现极具欺骗性：地址栏/hash 确实变了、控制台一条错都没有，
     * 只是界面停在原页。底栏 4 个 Tab、二级导航、页面内所有 `next/link`
     * 全部中招。所以这里既订阅模块内的 `subscribe`（覆盖 `navigate()`），
     * 也保留两个原生事件（覆盖浏览器前进/后退与外部 `location.hash=` 赋值）。
     * `readLocation()` 幂等 + `setLoc` 按 `raw` 判重，重复通知不会多渲染一次。
     */
    const unsubscribe = subscribe(onChange);
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);

    return () => {
      unsubscribe();
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);

  return loc;
}

/* ── 路径匹配（`/recipes/:slug` 这类） ───────────────────────────── */

export interface MatchResult {
  params: Record<string, string>;
}

/**
 * 把 `pattern` 与 `pathname` 对齐。
 *
 * 规则刻意保持最小：
 *  - `:name`      匹配单段
 *  - `*`          匹配剩余全部（没用上，留着给以后）
 *  - 大小写敏感（路径就是这样）
 * 末尾斜杠会被忽略（`/me/` 与 `/me` 视为同一个）。
 */
export function matchPath(pattern: string, pathname: string): MatchResult | null {
  const norm = (s: string) => (s.length > 1 ? s.replace(/\/+$/, '') : s);
  const p = norm(pattern);
  const a = norm(pathname);
  if (p === a) return { params: {} };

  const pSeg = p.split('/').filter(Boolean);
  const aSeg = a.split('/').filter(Boolean);

  const params: Record<string, string> = {};
  for (let i = 0; i < pSeg.length; i++) {
    const seg = pSeg[i];
    if (seg === '*') return { params };
    if (seg.startsWith(':')) {
      const v = aSeg[i];
      if (v === undefined) return null;
      params[seg.slice(1)] = decodeURIComponent(v);
      continue;
    }
    if (seg !== aSeg[i]) return null;
  }
  return pSeg.length === aSeg.length ? { params } : null;
}

/** 某个路径是否属于某个前缀（用于二级导航高亮） */
export function isUnder(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/* ── 兼容旧接口（早期只有 5 个固定页时写的） ─────────────────────── */

export type Route = '/' | '/workouts' | '/nutrition' | '/me' | '/band';

/** @deprecated 用 `useLocation()`；这里保留是为了不动旧调用点 */
export function useRoute(): string {
  return useLocation().pathname;
}

export { snapshot, getSnapshot, subscribe };