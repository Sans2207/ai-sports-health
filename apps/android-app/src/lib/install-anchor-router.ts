/**
 * 全局把「裸 `<a href="/...">`」接进本地 hash 路由。
 *
 * ## 为什么需要（WRITE 前必读：别以为 shim 已经覆盖了）
 *
 * 我们给 `next/link` 写了 shim，所以产品里用 `<Link>` 的地方都能正确导航。
 * 但产品里**还有一种链接不是 `Link`** —— 典型是 `@ash/ui` 的 `EmptyState`：
 *
 *   packages/ui/src/feedback.tsx:99
 *     <Button asChild><a href={actionHref}>{actionLabel}</a></Button>
 *
 * 这是个**裸 `<a>`**。在浏览器里它只是普通跳转；在 APK 里 `href="/workouts/new"`
 * 会被解析成 `https://localhost/workouts/new` —— Capacitor 的本地资产里没有这个
 * 路径，于是**整页变成白屏（404）**，而且没有任何 JS 错误可看。
 *
 * 实测就踩到了：`/workouts/all` 的空态按钮「记录」点下去白屏。
 *
 * ## 做法
 *
 * 在 document 上挂一个捕获阶段…不，用**冒泡**阶段监听 click（React 的合成事件
 * 挂在 #root，会先执行；`next/link` shim 已经在它那里 `preventDefault` 并导航了，
 * 所以这里先判 `defaultPrevented` 直接放行，绝不会重复导航）。
 *
 * 只接管同时满足以下条件的点击：
 *   · 左键、无修饰键（⌘/Ctrl/Shift/Alt 保留浏览器"新开"语义）
 *   · `<a>` 的 href 以 `/` 开头，且不是 `//`（协议相对）也不是 `#...`（hash）
 *   · 没有 `target`（或 target 是 `_self`）、没有 `download`
 *
 * 其余一律不碰：外链、下载、新窗口、纯锚点都保持原生行为。
 */

import { navigate } from './router';

const FLAG = '__ashAnchorRouterInstalled';

interface PatchedGlobal {
  [FLAG]?: boolean;
}

export function installAnchorRouter(): void {
  const g = globalThis as unknown as PatchedGlobal;
  if (g[FLAG]) return;

  document.addEventListener(
    'click',
    (event: MouseEvent) => {
      /* 已经被 React/next-link shim 处理过 —— 让给它，避免导航两次 */
      if (event.defaultPrevented) return;
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const target = event.target;
      if (!(target instanceof Element)) return;

      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;

      const href = anchor.getAttribute('href');
      if (!href || !href.startsWith('/') || href.startsWith('//')) return;

      const targetAttr = anchor.getAttribute('target');
      if (targetAttr && targetAttr !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      event.preventDefault();
      navigate(href);
    },
    /* 冒泡阶段：确保 React 的处理先跑 */
    false,
  );

  g[FLAG] = true;
}