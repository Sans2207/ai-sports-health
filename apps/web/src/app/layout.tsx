import type { Metadata, Viewport } from 'next';
// CSS 层叠顺序即契约，见 docs/css-ownership.md §3：
// ① globals.css 含 @tailwind 与全部 .lg* 玻璃（必须第一）
// ②–⑤ 新效果分层文件按"材质 → 控件 → 图表 → 运动"排列
// ⚠️ 不要用 @import 引入这些文件：@import 必须置顶，会让它们跑到 utilities 之前，
//    .lg 与工具类的层叠会翻面（方案 v3.4 §13.2 / CSS 契约 §3.1）。
import './globals.css';
import '@/styles/material.css';
import '@/styles/controls.css';
import '@/styles/dataviz.css';
import '@/styles/motion.css';
// ⑥ Toast 胶囊（E42）：独立文件，避免与 controls.css 的 owner 冲突
import '@/styles/toast.css';
// ⑦ 手势层（2026-11-03）：长按 / 滑动行 / 下拉刷新 / 拖拽排序 / 横滑提示。
//    放在最后是因为它要能覆盖上面四层里同名元素的 transform 与 touch-action；
//    它自己的选择器全部带 .fx-* 或 [data-*] 前缀，不会反向污染材质与控制件。
import '@/styles/gestures.css';
// ⑧ 运动模块 2026-11 改版的表面层（wk-* 前缀，物理不与上面任何一层重名）。
//    放最后是因为它要覆盖 Card 的 shadow-1 / rounded-lg 默认面貌；
//    它只认 `.wk-` 开头的类名，所以不会反向影响其他页面的 .card / .hero。
import '@/styles/workouts.css';
import { AppProviders } from '@/components/app-providers';

export const metadata: Metadata = {
  title: '运动健康 · AI Sports Health',
  description: 'AI 原生的私人健康管家：运动、身体、饮食、菜谱、食材与经期，一个库打通。',
  applicationName: '运动健康',
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: '运动健康' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // 规格 §3.8：Capacitor 壳内全屏；viewport-fit 让安全区变量生效
  viewportFit: 'cover',
  // ⚠️ 2026-10-30 修（视觉特效方案 §2.12）：这里必须**等于** --c-canvas 的实际值，
  //    否则 PWA 启动到首帧之间会闪一帧白 —— 正好对着方案 §5.1「不出现白色闪烁」打脸。
  //    亮色 --c-canvas = #f2f2f0，暗色 --c-canvas = #08090a。
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f2f2f0' },
    { media: '(prefers-color-scheme: dark)', color: '#08090a' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body>
        {/*
          无 JS / JS 被禁时的兜底（2026-10-31 加）。

          【为什么必须有】
          实测：关掉 JavaScript 打开任意一页，可见文本只有 33~37 字，全是
          「晚上好 | 加载中 | 今日 | 运动 | 饮食 | 我的」—— 页面永久停在骨架屏。
          原因不是"没做 SSR"（服务端 HTML 里其实有 315 字真实内容），而是
          `(app)/loading.tsx` 是**路由级 Suspense 边界**：流式 SSR 先吐骨架，
          真内容靠后续的脚本把骨架换掉。没有 JS，这个替换永远不发生。
          对一个存健康数据的应用来说，用户会读成"这站坏了"。

          【为什么是 noscript 而不是"做无 JS 可用"】
          整套交互（记一餐、记运动、AI、图表）都依赖客户端状态与 fetch，
          真要无 JS 可用等于重写成表单 POST 的多页应用 —— 那是另一个产品。
          企业级的正确做法是**诚实地告诉用户为什么看不了、怎么办**，
          而不是让他对着骨架屏猜。这段只在 no-JS 时显示，有 JS 时零成本。

          【样式内联的原因】
          `noscript` 里的内容要在**没有任何请求**的情况下就能读，
          所以不依赖外部 CSS（极端情况下 CSS 也可能没到）。
        */}
        <noscript>
          {/*
            ⚠️ 这段 `<style>` 是必须的，不是可有可无的润色。
            没有它，页面会同时显示「需要开启 JavaScript」和底下那套骨架屏，
            读起来自相矛盾。`noscript` 里的样式表只在 JS 关闭时生效，
            所以有 JS 时它是一条零成本的规则。
          */}
          <style>{`
            [data-app-shell] { display: none !important; }
            [data-nojs] { display: block !important; }
          `}</style>
          <div
            data-nojs
            style={{
              display: 'none',
              margin: '24vh auto 0',
              maxWidth: '22rem',
              padding: '0 1.5rem',
              fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
              color: '#3e4148',
              textAlign: 'center',
              lineHeight: 1.7,
            }}
          >
            <p style={{ fontSize: '1.0625rem', fontWeight: 600, margin: 0 }}>需要开启 JavaScript</p>
            <p style={{ fontSize: '0.875rem', color: '#7a7d85', margin: '0.5rem 0 0' }}>
              这个应用的数据记录与图表都在浏览器里运行，关掉 JavaScript 后只能看到加载占位。
            </p>
            <p style={{ fontSize: '0.8125rem', color: '#9a9da5', margin: '0.75rem 0 0' }}>
              在浏览器设置里启用 JavaScript 后刷新即可。
            </p>
          </div>
        </noscript>
        <div data-app-shell>
          <AppProviders>{children}</AppProviders>
        </div>
      </body>
    </html>
  );
}
