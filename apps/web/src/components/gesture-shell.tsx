'use client';

/**
 * 手势外壳 —— 手机与网页共用的页面级手势
 *
 * ## 为什么是"一个外壳"而不是"每页各接一遍"
 *
 * 页面级手势（左右滑切页、下拉刷新、滚动位置记忆）是**整个 App 的属性**，
 * 不是某一页的功能。如果每页各接一遍，必然出现"这一页能下拉、那一页不能"
 * 的碎片化 —— 而在手势这件事上，不一致就等于不可预测。
 *
 * 所以挂点只有两处，且两处挂的是**同一个组件**：
 *   · `apps/web/src/app/(app)/layout.tsx`   → 网页端
 *   · `apps/android-app/src/App.tsx`        → 手机 App（Capacitor 壳）
 *
 * ## 三个手势各自的判据
 *
 * ① **左右滑切同级页**（E76）：走 `useSwipeNav`，它是"加速器"，
 *    正式通路是二级导航那 6 个 `<Link>`（键盘、读屏、鼠标都能用）。
 * ② **下拉刷新**（E64）：走 `PullToRefresh`，`onRefresh` 会调
 *    `router.refresh()`。两端语义一致：网页端重跑服务端组件，
 *    手机端触发 `useRefreshSignal` 的订阅者重新取数
 *    （`apps/android-app/src/lib/next-navigation.ts:37` 的订阅通道）。
 * ③ **滚动位置记忆**（E82）：走 `useScrollMemory`，从详情页返回时
 *    回到刚才那一张卡上。这条对手势尤其重要 —— 手势操作天然发生在列表深处。
 *
 * ## 三个"不做"，每个都有理由
 *
 * · **不做内容跟手位移**（左右滑时页面不跟着手指走）：`<main>` 里面有
 *   `.glass-scope` 的液态玻璃卡，给祖先加 transform 有让玻璃采样跳变的
 *   风险（方案 §2.2）。切页本来就要整页重绘，为 30px 的位移去冒这个险不值。
 *   方向感改由边缘箭头承担。
 * · **不做边缘返回**（左缘 20px 起手）：Android 系统手势本来就占着左缘，
 *   WebView 里拿不到那段触摸，做出来会和系统打架（有时退两次）。
 *   换成"左右滑切同级页"更实用，也正是用户点名要的那个交互。
 * · **不在登录页/控制台挂它**：那两个走各自的分组布局，不该有 App 内导航手势。
 */

import * as React from 'react';
import { LongPressable, PullToRefresh, useScrollMemory, useSwipeNav } from '@ash/ui';
import { usePathname, useRouter } from 'next/navigation';
import { SECTIONS, TABS, sectionOf } from '@/lib/nav';

export interface GestureShellProps {
  children: React.ReactNode;
  /** 关掉下拉刷新（例如错误态页） */
  disableRefresh?: boolean;
  /**
   * 下拉刷新做什么。默认 `router.refresh()`。
   * 手机端由 `App.tsx` 传自己的实现（本地 App 的 refresh 是同一条通道）。
   */
  onRefresh?: () => void | Promise<void>;
  /** 关掉左右滑切页（例如一次性向导页） */
  disableSwipeNav?: boolean;
}

export function GestureShell({
  children,
  disableRefresh = false,
  onRefresh,
  disableSwipeNav = false,
}: GestureShellProps) {
  const pathname = usePathname() ?? '/';
  const router = useRouter();

  /* E82：离开这一页时记下位置，回来时恢复（恢复瞬间关掉平滑滚动） */
  useScrollMemory(pathname, true);

  /**
   * 左右滑切的目标列表：
   *   · 在某个域的二级页里 → 该域那 6 项（顺序与二级导航完全一致）
   *   · 今日页 / AI 页 → 底栏那 4 个 Tab（今日没有二级导航）
   */
  const navItems = React.useMemo(() => {
    const section = sectionOf(pathname);
    const source = section ?? TABS;
    return source.map((item) => ({ href: item.href, label: item.label }));
  }, [pathname]);

  const go = React.useCallback((href: string) => router.push(href), [router]);

  const { ref, prev, next } = useSwipeNav({
    items: navItems,
    currentPath: pathname,
    navigate: go,
    enabled: !disableSwipeNav,
  });

  const refresh = React.useCallback(async () => {
    if (onRefresh) {
      await onRefresh();
      return;
    }
    router.refresh();
    // 给刷新一个可见的"正在做"的时长：RSC 刷新往往 50ms 就回来了，
    // 指示器一闪而过反而像没生效。160ms 是"能感知到"的下限。
    await new Promise((resolve) => setTimeout(resolve, 160));
  }, [onRefresh, router]);

  return (
    <PullToRefresh onRefresh={refresh} disabled={disableRefresh}>
      <div ref={ref} data-gesture-shell="" className="min-h-[1px]">
        {children}
      </div>
      {/*
        读屏用：告诉用户左右滑可以切页，以及当前两边是什么。
        这既是无障碍要求（§9.3 手势要有文字替代），也是唯一能让
        用户"发现"这个手势的方式 —— 纯视觉上没有任何提示。
      */}
      <p className="sr-only" aria-live="polite">
        {prev ? `左侧是${prev.label}` : '已在最左'}；{next ? `右侧是${next.label}` : '已在最右'}
      </p>
    </PullToRefresh>
  );
}

/** 仅用于文档/测试的可读快照：当前有哪些域可横滑 */
export const GESTURE_SHELL_SECTIONS = Object.keys(SECTIONS);
