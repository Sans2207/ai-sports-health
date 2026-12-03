import { greeting, toIsoDate, weekdayLabel } from '@ash/core/format/index';
import { getCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';
import { AppHeader } from '@/components/app-header';
import { BottomNavigation } from '@/components/bottom-nav';
import { GestureShell } from '@/components/gesture-shell';
import { SectionNav } from '@/components/section-nav';
import { OfflineBanner } from '@/components/offline-banner';
import { OfflineRegister } from '@/components/offline-register';
import { SyncBadge } from '@/components/sync-badge';
import { AmbientBackdrop } from '@/components/ambient-backdrop';
import { LiquidLensDefs } from '@/components/liquid-lens';

/**
 * 应用外壳（2026-10-29 前端改版）
 *
 * 结构：背景层 → 顶栏（sticky 玻璃）→ 离线条 → **域内二级导航（sticky）** → 内容 → 底栏 4 Tab。
 *
 * 改版要点：
 *  ① `SectionNav` 只在这里挂一次，由它自己按 pathname 决定显示哪个域的 6 项；
 *     今日页没有二级导航，所以它返回 null，`main` 的留白就回到 normal。
 *  ② 二级导航吸顶位置读 `--header-h`（`SectionNav` 用 ResizeObserver 把顶栏实测高度
 *     写进这个变量），因此顶栏是"两行（今日）"还是"一行（其余）"都不会错位。
 *  ③ 底部留白 `pb-28` 与 `SyncBadge` 的 `bottom-24` 仍按悬浮胶囊高度手工对齐，
 *     改底栏高度必须同时改这两处（见 bottom-nav 的注释）。
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const now = new Date();
  const dateLabel = `${now.getMonth() + 1} 月 ${now.getDate()} 日 周${weekdayLabel(now)}`;

  // 问候语用真实用户名；取不到就不加称呼（免登录模式下账号叫「我」，拼成"早上好，我"反而怪）
  const sessionUser = await getCurrentUser();
  const displayName = sessionUser?.name?.trim() ?? '';
  const greetingText = displayName ? `${greeting(now)}，${displayName}` : greeting(now);

  return (
    /*
      `glass-scope` 是「内容卡片使用液态玻璃」的**唯一开关**（2026-10-30）。

      为什么放在这里、而不是每张卡各传一个 prop：
        · 作用是「整个 App 分组的卡片都换材料」，不是某张卡的特殊待遇 ——
          逐步传 prop 的结果必然是遗漏（120 处 <Card>，谁记得住哪张传了）；
        · 只包 (app) 分组，(console) 后台那张密集表格页不受影响；
        · 玻璃的 CSS 选择器是 `.glass-scope .ash-card`，一个类就能整体回退
          （删掉这一个类 = 全站恢复不透明卡片），排查观感问题非常快。
    */
    <div className="glass-scope relative min-h-dvh bg-canvas" data-today={toIsoDate(now)}>
      {/* 背景层：极光 + 颗粒（fixed、z-index -1，不参与布局与滚动） */}
      <AmbientBackdrop />

      {/* 真折射镜头：位移贴图在运行时按尺寸生成（0 资源体积）。
          只有它挂上之后 `<html>` 才会带 `has-lens`，玻璃才会接 url(#lg-lens-*) ——
          见 liquid-lens.tsx 里"为什么用类来接线"的说明。 */}
      <LiquidLensDefs />

      <OfflineRegister />

      <AppHeader
        greetingText={greetingText}
        dateLabel={dateLabel}
        isDemo={currentDataSource() === 'demo'}
      />

      <div className="mx-auto w-full max-w-content px-4 pt-3 empty:hidden">
        <OfflineBanner />
      </div>

      {/*
        底部留白：从 pb-28(112px) 收到 60px + 安全区 —— **故意的**。
        原来 112px 让内容恰好在胶囊上方结束，于是底栏永远压在一片空底canvas上，
        "半透明"这件事在物理上无从观察（背景是纯色，透过去还是纯色）。
        现在让最后一屏内容有 ~20px 从胶囊底下穿过去：玻璃里有东西在动，
        透明才成立。这也是 iOS 悬浮 Tab 胶囊的既有做法。
        胶囊在 10 + 72 + 安全区 的高度上，60px 的留白 ≈ 压住内容底部 20px。
        改胶囊高度时必须同时改这里和 SyncBadge 的 bottom-24。
      */}
      <main className="mx-auto w-full max-w-content px-4 pb-[calc(48px+env(safe-area-inset-bottom,0px))] pt-3 lg:pb-14 lg:pt-5">
        <SectionNav />
        {/*
          `GestureShell`（2026-11-03 手势层）：页面级手势的唯一挂点 ——
          左右滑切同级页、下拉刷新、返回时恢复滚动位置。
          只包 `children`，**不包** `SectionNav` / `AppHeader` / `BottomNavigation`：
          二级导航自己是横滑区（会跟"左右滑切页"抢），而且吸顶元素被包进
          一个会位移的容器里会跟着动。
          手机端挂的是**同一个组件**（`apps/android-app/src/App.tsx`），
          所以两端手势不会漂移。
        */}
        <GestureShell>{children}</GestureShell>
      </main>

      <BottomNavigation />
      <SyncBadge className="fixed bottom-24 right-4 z-sticky lg:bottom-6 lg:right-6" />
    </div>
  );
}
