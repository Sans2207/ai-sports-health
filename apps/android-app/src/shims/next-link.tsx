/**
 * `next/link` 的本地实现（shim）。
 *
 * ## 从"占位"升级为"真路由"（2026-11-02）
 *
 * 之前本地 App 只有 5 个固定页，这个文件只是让 `next/link` 渲染成普通 `<a>`，
 * 点下去会整页跳转（在 APK 里等于白屏）。现在产品 37 个页面全部搬进来，
 * `<Link href="/workouts/all">` 遍布各个组件，**必须**走本地 hash 路由。
 *
 * 行为对齐 Next 的 Link：
 *  - 左键 / 无修饰键 → 拦截，走 `navigate()`
 *  - 带 `target="_blank"`、`download`、按住 ⌘/Ctrl/Shift/Alt、非左键 → 交给浏览器
 *
 * 拦截的判断做得保守一点：宁可漏拦截（退化成普通跳转）也不要误拦截，
 * 因为误拦截会让"在新标签打开"这种正常操作失效。
 */

import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';
import { navigate } from '../lib/router';

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string | { pathname?: string; query?: Record<string, string> };
  children?: ReactNode;
  /** Next 的 Link 支持这些属性；本地无实际作用，接受即可 */
  prefetch?: boolean;
  replace?: boolean;
  scroll?: boolean;
}

function hrefToString(href: LinkProps['href']): string {
  if (typeof href === 'string') return href;
  const path = href.pathname ?? '/';
  const q = href.query
    ? `?${new URLSearchParams(href.query as Record<string, string>).toString()}`
    : '';
  return `${path}${q}`;
}

export default function Link({
  href,
  children,
  prefetch: _prefetch,
  replace,
  scroll: _scroll,
  onClick,
  target,
  ...rest
}: LinkProps) {
  const to = hrefToString(href);

  const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    // 让浏览器自己处理的几种情况
    if (e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (target && target !== '_self') return;
    if (rest.download !== undefined) return;
    if (to.startsWith('http://') || to.startsWith('https://')) return;

    e.preventDefault();
    navigate(to, { replace });
  };

  /*
   * `href` 给成 `#/xxx`：即使拦截失败（比如某些 WebView 手势），
   * 浏览器也只会改 hash，不会去请求一个不存在的本地路径 → 不会白屏。
   */
  return (
    <a href={`#${to}`} onClick={handleClick} target={target} {...rest}>
      {children}
    </a>
  );
}