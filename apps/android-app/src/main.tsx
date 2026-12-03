import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AppProviders } from '@/components/app-providers';
import App from './App';
import { installFetchBase } from './lib/install-fetch-base';
import { installAnchorRouter } from './lib/install-anchor-router';
import { installExportDownload } from './lib/install-export-download';
import { installMorphArming } from './lib/view-transition';
import './styles.css';

/*
 * 必须**在渲染之前**装好。
 *
 * 原因：产品里复用的组件会在自己的 useEffect 里立刻发 `/api/...` 相对请求。
 * 如果等到 App 挂载后再装补丁，第一轮请求已经打到 `https://localhost`（404）了，
 * 界面会先闪一下空态再自己好 —— 看起来像"数据时有时无"。
 */
installFetchBase();
/*
 * 裸 <a href="/..."> 也要接进 hash 路由。
 * 产品里 @ash/ui 的 EmptyState 用的是裸 <a>，不拦就会跳出 APK 资产目录变白屏。
 * 详见 lib/install-anchor-router.ts。
 */
installAnchorRouter();
/*
 * 「导出全部数据 / 导出常用表」在 APK 里原本是死按钮（裸 `<a href="/api/export…" download>`；
 * WebView 没有 DownloadListener，点了既不请求也不落盘）。见该文件头的完整归因。
 * 必须排在 installAnchorRouter 之后、且在捕获阶段拦，才能先于路由拦截拿到点击。
 */
installExportDownload();
/*
 * 点链接时给该链接内的共享元素（<Morph>）命名，供视图过渡配对。
 * 必须在捕获阶段、且早于 React 的 onClick —— 详见 lib/view-transition.ts。
 */
installMorphArming();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('找不到 #root：index.html 被改坏了');
}

createRoot(rootElement).render(
  <StrictMode>
    {/*
      直接复用产品的 Provider 栈（`apps/web` 的 `components/app-providers`）：
        · `next-themes` —— 设置页的「主题：浅色/深色/跟随」靠它生效，
          **不挂它，那个开关点了没反应**（而且 `AppHeader` 的日/月按钮会一直显示错的）；
        · `@tanstack/react-query` —— 产品里部分客户端组件用 `useQuery` 取数，
          没有 Provider 会直接抛 "No QueryClient set"（整块白）；
        · `<Toaster />` —— 也在这里，所以 App.tsx 里不再挂第二份（否则一次操作弹两条）。
      也就是说：这个 App 与网页端共用同一套 Provider，行为才可能一致。
    */}
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
);