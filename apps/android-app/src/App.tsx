/**
 * 本地界面 App —— **完整产品版**：今日 / 运动 / 饮食 / 我的（四 Tab）+ 全部 37 个页面。
 *
 * ## 这个文件的核心原则：**壳必须用产品自己的组件**
 *
 * 2026-11-02 修正（这是一次方法论纠错，值得留着）：
 * 之前这里是一套"照着截图手搓"的顶栏 / 二级导航 / 底栏。功能对、数据对，但实物不对：
 *
 *   · 产品顶栏是「11 月 2 日 周一」+「下午好」+ 三个圆形按钮（灵感/主题/通知），
 *     手搓的是「今日」+「未同步」；
 *   · 产品底栏是**悬浮胶囊**（圆角玻璃、按 Tab 滑动的高光），手搓的是通栏；
 *   · 产品的卡片是**液态玻璃**（`.glass-scope .ash-card`），手搓的没有那层材料；
 *   · 产品有极光背景层（`AmbientBackdrop`）与真折射镜头（`LiquidLensDefs`），手搓的都没有。
 *
 * 结果是"像素差 25%"，肉眼一看就不是同一个 App。
 *
 * 正确做法：`app/(app)/layout.tsx` 挂什么，这里就挂什么、**用同一批组件**。
 * 页面内容同理（见各页面文件头）。这样才可能像素级一致 —— 靠手抄永远抄不出
 * 玻璃的折射、胶囊的高光、标题的字重。
 *
 * ## 结构（与产品 layout 一一对应）
 *
 * ```
 * div.glass-scope[data-today]        ← 液态玻璃的作用域，缺了卡片就是死的
 *  ├─ AmbientBackdrop                ← 极光 + 颗粒背景
 *  ├─ LiquidLensDefs                 ← 运行时生成位移贴图，玻璃才有真折射
 *  ├─ AppHeader(greeting,date,isDemo)
 *  ├─ OfflineBanner
 *  ├─ main.max-w-content
 *  │   ├─ SectionNav                 ← 二级导航（今日页自动返回 null）
 *  │   └─ 路由页（包 .route-enter）
 *  ├─ BottomNavigation               ← 悬浮胶囊
 *  └─ SyncBadge                      ← 「未同步」浮在胶囊上方
 * ```
 *
 * ## 与服务端的唯一差别
 *
 * `layout.tsx` 里 `getCurrentUser()` / `currentDataSource()` 是服务端调用。
 * 这里：用户名留空（免登录模式下账号名就是「我」，拼成"下午好，我"反而怪，
 * 产品自己也做了同样的规避），演示数据源标记固定 false（APK 永远连真实库）。
 */

import { greeting, toIsoDate, weekdayLabel } from '@ash/core/format/index';
import { Toaster } from '@ash/ui';
import { AmbientBackdrop } from '@/components/ambient-backdrop';
import { AppHeader } from '@/components/app-header';
import { BottomNavigation } from '@/components/bottom-nav';
import { GestureShell } from '@/components/gesture-shell';
import { LiquidLensDefs } from '@/components/liquid-lens';
import { OfflineBanner } from '@/components/offline-banner';
import { SectionNav } from '@/components/section-nav';
import { SyncBadge } from '@/components/sync-badge';
import { navigate, useLocation } from './lib/router';
import { ROUTES, matchPath } from './routes';
import { AuthShell } from './shells/auth-shell';

/**
 * 走 `(auth)` 分组（另一套壳：无顶栏无底栏，居中卡片）的路径。
 *
 * 产品里这两页挂在 `app/(auth)/`，布局是 `LoginBackdrop` + 居中 `Card material="m2"`。
 * 如果它们也套 (app) 外壳，画面上会多出顶栏和悬浮底栏 —— 一眼就不对。
 */
const AUTH_PATHS = new Set(['/login', '/register']);

export default function App() {
  const loc = useLocation();

  /* 与 layout.tsx 完全同款：日期行 + 问候语（客户端算，口径一致） */
  const now = new Date();
  const dateLabel = `${now.getMonth() + 1} 月 ${now.getDate()} 日 周${weekdayLabel(now)}`;
  const greetingText = greeting(now);

  const matched = ROUTES.map((entry) => ({ entry, m: matchPath(entry.pattern, loc.pathname) })).find(
    (x) => x.m !== null,
  );
  const Page = matched?.entry.Page;

  /* 认证页：换成 (auth) 的壳。页面内容仍是照抄产品的那两行。 */
  if (AUTH_PATHS.has(loc.pathname)) {
    return <AuthShell>{Page ? <Page params={matched?.m?.params ?? {}} /> : null}</AuthShell>;
  }

  return (
    <div className="glass-scope relative min-h-dvh bg-canvas" data-today={toIsoDate(now)}>
      <AmbientBackdrop />
      <LiquidLensDefs />

      <AppHeader greetingText={greetingText} dateLabel={dateLabel} isDemo={false} />

      <div className="mx-auto w-full max-w-content px-4 pt-3 empty:hidden">
        <OfflineBanner />
      </div>

      {/*
        底部留白的 48px 是**故意的**（与产品一致）：让最后一屏内容有约 20px
        从悬浮胶囊底下穿过去 —— 玻璃里有东西在动，透明才成立。
        改胶囊高度必须同时改这里和 `SyncBadge` 的 `bottom-24`。
      */}
      <main className="mx-auto w-full max-w-content px-4 pb-[calc(48px+env(safe-area-inset-bottom,0px))] pt-3 lg:pb-14 lg:pt-5">
        <SectionNav />
        {/*
          手势外壳（2026-11-03）：与产品 `(app)/layout.tsx` 挂的是**同一个组件**，
          所以"左右滑切同级页 / 下拉刷新 / 返回恢复滚动位置"两端行为一致。

          为什么包在 `route-enter` 那一层外面而不是里面：
          进页动画（淡入 + 上移 8px）与下拉刷新的位移都动 transform，
          同一个元素上两套 transform 会互相覆盖 —— 外层手势、内层动画，各管一层。
          下拉刷新的 `onRefresh` 走 `router.refresh()`，在本地实现里就是
          通知 `useRefreshSignal` 的订阅者重拉数据（见 lib/next-navigation.ts:37）。
        */}
        <GestureShell>
          <div key={loc.pathname} className="route-enter">
            {Page ? <Page params={matched?.m?.params ?? {}} /> : <NotFound pathname={loc.pathname} />}
          </div>
        </GestureShell>
      </main>

      <BottomNavigation />

      {/*
        Toast 容器（2026-11-03 加）。
        产品端由 `AppProviders` 挂 `<Toaster />`，但本地 App 没有那层 Provider ——
        结果是共享组件里的 `toast.success(...)`（例如左滑删除运动记录）在手机上
        一个像素都不显示。挂在这里就补齐了：组件是同一份，容器也必须是同一份。
        `<Toaster />` 自己 `position: fixed`，放在树尾是为了压在最上面。
      */}
      <Toaster />

      <SyncBadge className="fixed bottom-24 right-4 z-sticky lg:bottom-6 lg:right-6" />
    </div>
  );
}

/**
 * 没匹配到页面时的兜底。
 *
 * 刻意把路径打出来：如果哪天加了路由但忘了注册，用户截图一看就知道是哪个路径，
 * 比只显示"页面不存在"有用得多。
 */
function NotFound({ pathname }: { pathname: string }) {
  return (
    <div className="rounded-lg border border-line bg-card p-6 text-center">
      <p className="text-200 font-medium text-ink">这个页面还没接进来</p>
      <p className="mt-1 text-75 text-ink-3">路径：{pathname}</p>
      <button
        type="button"
        onClick={() => navigate('/')}
        className="mt-4 min-h-11 rounded-pill bg-ink px-4 text-100 font-medium text-canvas"
      >
        回今日
      </button>
    </div>
  );
}