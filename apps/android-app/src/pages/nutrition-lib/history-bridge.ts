/**
 * `history.pushState / replaceState` 的 hash 保护（只做这一件事）。
 *
 * ## 为什么需要（这是**产品组件的既有代码**在 hash 路由里踩的坑）
 *
 * `@/features/foods/food-library.tsx:124-132` 的 `syncUrl()` 用原生 History API
 * 把检索条件写回地址栏（可分享、可后退，产品里是刻意这么做的）：
 *
 *   const url = `${window.location.pathname}${search ? `?${search}` : ''}`;
 *   window.history.replaceState({...}, '', url);
 *
 * 在 Next.js 的 **history 路由**里这没问题 —— url 就是整条地址。
 * 但本地 App 的路由住在 **hash** 里（`#/foods`），而上面算出来的 url **不带 hash**。
 * 按 HTML 规范，pushState 传入没有 fragment 的 URL 会把当前 fragment 置空，于是：
 *
 *   `https://localhost/#/foods`  ──打字搜索──▶  `https://localhost/?q=鸡蛋`
 *
 * 当场看着没事（路由状态还在内存里，界面照常），但哈希已经没了 ——
 * 之后**任何一次 hashchange 或 WebView 重载**都会掉回今日页：
 * 按安卓返回键（popstate 不触发 hashchange）、切 Tab、系统回收后恢复，全都中招。
 * 这类"当时没事、过一会儿跑到别的页面"的 bug 最难复盘，所以必须在这里堵掉。
 *
 * ## 做法（只补 hash，不改 query 语义）
 *
 * 目标 url **不含 `#`** 而当前有 hash 时，把当前 hash 续到末尾：
 *   `/?q=鸡蛋`  →  `/?q=鸡蛋#/foods`
 * 于是：
 *   · 组件自己的 `popstate` 监听读 `window.location.search` → 拿到 `?q=鸡蛋`（行为不变）；
 *   · 路由 hash 原封不动 → 页面不会莫名跳走。
 *
 * `lib/router.ts` 的 `navigate(..., { replace: true })` 传的是 `'#/x'`（本身带 `#`），
 * 所以不受影响；本 App 其它地方（含别的组的页面）也不会被这条规则改坏 ——
 * 只有"往 hash 路由应用里推一条不带 hash 的 url"这一种情况会被修正。
 *
 * ## 为什么只由 `/foods` 页调用
 *
 * 全仓只有 `food-library.tsx` 直接动 History API（`/foods` 与 `/pantry` 共用的分段控件
 * 不涉及）。这个防护在 `/foods` 页模块加载时装一次即可（幂等），
 * 不塞进全局启动流程 —— 谁需要谁装，影响面最小。
 */

const GUARD_FLAG = '__ashHistoryHashGuard';

/** 把「当前 hash」续到不含 hash 的目标 url 上 */
function withHashPreserved(url: string | URL | null | undefined): string | URL | null | undefined {
  if (typeof url !== 'string' || url === '') return url;
  if (url.includes('#')) return url;
  const hash = window.location.hash;
  if (!hash) return url;
  return `${url}${hash}`;
}

/** 安装（幂等）。重复调用只会在 `history` 上打一个标记，不会叠两层包装。 */
export function installHistoryHashGuard(): void {
  if (typeof window === 'undefined') return;
  const flagged = window as Window & { [GUARD_FLAG]?: boolean };
  if (flagged[GUARD_FLAG]) return;
  flagged[GUARD_FLAG] = true;

  const proto = History.prototype;
  const originalPush = proto.pushState;
  const originalReplace = proto.replaceState;

  proto.pushState = function patchedPush(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    originalPush.call(this, data, unused, withHashPreserved(url));
  };

  proto.replaceState = function patchedReplace(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    originalReplace.call(this, data, unused, withHashPreserved(url));
  };
}