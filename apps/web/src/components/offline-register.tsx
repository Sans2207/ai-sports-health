'use client';

/**
 * Service Worker 注册器（规格 §3.8 离线 / §11.12③ 容错）
 *
 * 只在以下条件注册，避免开发时缓存干扰热更新：
 *  - 生产构建（process.env.NODE_ENV === 'production'），或
 *  - 显式开启：NEXT_PUBLIC_ENABLE_SW=1（本地想验证离线能力时用）
 *
 * 另外要求「安全上下文」：https 或 localhost 才注册（浏览器硬性限制）。
 * 组件不渲染任何东西。
 */

import * as React from 'react';

const SW_PATH = '/sw.js';

/** 是否应该注册 SW */
function shouldRegister(): boolean {
  if (typeof window === 'undefined') return false;
  if (!('serviceWorker' in navigator)) return false;
  // 浏览器只在安全上下文暴露 SW（http 下的局域网 IP 会没有）
  if (!window.isSecureContext) return false;
  return process.env.NODE_ENV === 'production' || process.env.NEXT_PUBLIC_ENABLE_SW === '1';
}

export function OfflineRegister() {
  React.useEffect(() => {
    if (!shouldRegister()) return;

    let cancelled = false;
    void (async () => {
      try {
        const registration = await navigator.serviceWorker.register(SW_PATH, { scope: '/' });
        if (cancelled) return;
        // 有更新时（SW_VERSION 变了）让新版本立刻接管
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              console.info('[sw] 新版本已就绪，将在下次进入时生效');
            }
          });
        });
      } catch (error) {
        // 注册失败不影响主流程（离线能力降级，但页面照常用）
        console.warn('[sw] 注册失败：', error instanceof Error ? error.message : error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}
