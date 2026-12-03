'use client';

/**
 * 全局 Provider
 *
 * - next-themes：主题切换（light / dark / system），变量在 globals.css 的
 *   [data-theme="dark"] 里整套覆盖（规格 §4.4 主题行）
 * - TanStack Query：客户端数据缓存（规格 §5.2 状态管理）
 * - Toast：**自绘**（`@ash/ui` 的 `Toaster`，方案 E42）。
 *   2026-10-30 替换掉 sonner：首屏 −10.5 KB gz，且胶囊材质与底栏统一。
 *   规格 §12.1 的 "v-snackbar → sonner" 一条随之作废。
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import * as React from 'react';
import { Toaster } from '@ash/ui';

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // 健康数据变化不频繁；弱网（3Mbps）下减少无谓请求
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <ThemeProvider attribute="data-theme" defaultTheme="light" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={queryClient}>
        {children}
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
