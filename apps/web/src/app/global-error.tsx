'use client';

import './globals.css';

/**
 * 根级错误边界（2026-10-29 新增）
 *
 * `global-error.tsx` 会**替换根布局**，所以必须自带 `<html>` + `<body>`，
 * 而且不能依赖 `AppProviders`（主题/查询客户端可能正是崩溃原因之一），
 * 因此样式只靠 globals.css 里的令牌默认值 —— 这一页必须"在最小依赖下也能看"。
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="zh-CN">
      <body>
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-canvas px-6 text-center">
          <p className="text-400 font-semibold text-ink">应用启动失败</p>
          {error.digest ? <p className="text-100 tnum text-ink-3">错误编号 {error.digest}</p> : null}
          <button
            type="button"
            onClick={reset}
            className="mt-1 inline-flex min-h-tap items-center rounded-pill bg-ink px-5 text-200 font-medium text-canvas"
          >
            重新加载
          </button>
        </main>
      </body>
    </html>
  );
}