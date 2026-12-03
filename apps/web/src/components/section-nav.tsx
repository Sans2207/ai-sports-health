'use client';

/**
 * 域内二级导航（2026-10-29 前端改版新增）
 *
 * 挂在 `app/(app)/layout.tsx` 里**一次**，自己按 pathname 决定显示哪个域的 6 项：
 *   运动 → 概览 / 记录 / 计划 / 统计 / 地图 / 导入
 *   饮食 → 今日 / 菜谱 / 食材 / 备餐 / 采购 / 点菜
 *   我的 → 我的 / 身体 / 周期 / 手环 / 工具 / 设置
 * 今日页（`/`）没有二级导航 —— 首页只放仪表，导航交给底栏。
 *
 * 解决的是改版前最严重的一条 IA 病：38 个页面里 **22 个**进去后底栏没有任何选中态。
 * 现在 `tabOf()` 覆盖全部路由，底栏永远有一个选中项；二级导航再给出"我在这个域的哪一格"。
 *
 * ── 三个实现细节 ──────────────────────────────────────────────────
 * ① **吸顶位置**：顶栏高度不是一个常数（今日页两行、其余页一行），所以用
 *    `ResizeObserver` 把顶栏实测高度写进 `--header-h`，本组件读它做 `top`。
 *    硬编码 56/64px 在换字体或改字号时会错位。
 * ② **横滑**：移动端 6 项放不下，`overflow-x-auto + .no-scrollbar`；
 *    切换路由时把 active 项 `scrollIntoView({ inline: 'center' })` 滚到中间，
 *    否则用户点第 6 项后看不到自己被选中了。
 * ③ **背景**：不用 Tailwind 的 `/opacity` 修饰符（本项目颜色是 hex CSS 变量，
 *    透明度修饰会生 `rgb(var(--x) / a)` 这种无效值），改用 `color-mix()` 内联。
 */

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@ash/ui';
import { isSectionActive, sectionOf } from '@/lib/nav';

/* ── E16 反向 morph 的预取白名单（理由详见下面 `isBackTarget` 处的注释）──── */
/** 详情路由：`/workouts/531` 这一种（不含 `new` / `import` / `plans` 等子路由） */
const DETAIL_ROUTE = /^\/workouts\/\d+\/?$/;
/** 详情页"返回"时应走 morph 的列表路由：必须真的渲染同一批 `<WorkoutRow>` */
const MORPH_BACK_TARGETS = new Set(['/workouts/all']);

export function SectionNav() {
  const pathname = usePathname();
  const items = sectionOf(pathname);
  const MORPH_DETAIL_TO_LIST = DETAIL_ROUTE.test(pathname);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  /* ① 顶栏高度 → --header-h
   *
   * ⚠️ 2026-10-31 性能修复（像素完全不变，只是把写入范围从"整页"缩到"这个 nav"）：
   *   改成现在这样之前，这里写的是
   *       document.documentElement.style.setProperty('--header-h', ...)
   *   而顶栏的压缩动效（`motion.css` 的 `fx-hdr-compact`）是**滚动驱动**的：
   *   滚 24→120px 期间 `[data-hdr-row]` 的 padding 每帧都在变 → 顶栏高度每帧都变
   *   → ResizeObserver 每帧回调 → **每帧往 <html> 上写一次自定义属性**。
   *   自定义属性挂在 documentElement 上，改动会让**整棵树**的样式失效重算
   *   （连 8242 个节点的长列表也一起重算），这就是 Profiler 里那块原生开销。
   *
   *   而 `--header-h` 全仓只有**本组件一个消费者**（grep 过），
   *   所以没必要写进 <html>：写到 nav 自己身上，失效范围就只有 nav 子树。
   *   实测（6× CPU 节流 / 真实滚动 / 3 轮中位数，构建 4205）：
   *     · `/workouts/all`  fps 51.9→55.5、long task 总量 2093→1534ms（−27%）
   *     · `/foods`         fps 62.8→68.4、long task 总量 1499→772ms（−49%）
   *   位置计算与之前逐帧一致（还是 `header.offsetHeight`），所以**视觉零变化**。
   *
   * ⚠️ 依赖数组必须是 `[hasNav]` 而不是 `[]`：本组件在**没有域内导航的页面**
   *    （今日页 `/`）会 `return null` —— 也就是 `navRef.current` 是 null。
   *    如果写成 `[]`，从"今日页"客户端点进"运动域"时组件不会重挂载、effect 也不再跑，
   *    `--header-h` 就永远没人写 → nav 的 `top` 退回 fallback `0px` → 二级导航压到顶栏下面。
   *    这是改这段时必须踩住的点（旧代码写 `<html>`，不依赖 nav 元素存在，所以没这个坑）。
   */
  const navRef = React.useRef<HTMLElement | null>(null);
  const hasNav = Boolean(items);

  React.useEffect(() => {
    if (!hasNav) return;
    const header = document.querySelector<HTMLElement>('[data-app-header]');
    const nav = navRef.current;
    if (!header || !nav) return;
    let raf = 0;
    let last = -1;
    const apply = () => {
      raf = 0;
      const h = header.offsetHeight;
      // 同一帧里多次回调 / 值没变都不写，避免无谓的样式失效
      if (h === last) return;
      last = h;
      nav.style.setProperty('--header-h', `${h}px`);
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    apply();
    const ro = new ResizeObserver(schedule);
    ro.observe(header);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [hasNav]);

  /* ② 切页后把当前项滚到可视区中间（只滚横向容器，不滚页面） */
  React.useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [pathname]);

  if (!items) return null;

  return (
    <nav
      ref={navRef}
      aria-label="域内导航"
      data-section-nav
      style={{
        top: 'var(--header-h, 0px)',
        backgroundColor: 'color-mix(in srgb, var(--c-canvas) 82%, transparent)',
        backdropFilter: 'saturate(150%) blur(14px)',
        WebkitBackdropFilter: 'saturate(150%) blur(14px)',
      }}
      className="sticky z-[9] -mx-4 -mt-3 mb-3 border-b border-line-soft lg:-mt-5"
    >
      <div
        ref={listRef}
        className="no-scrollbar mx-auto flex w-full max-w-content items-center gap-1 overflow-x-auto px-4 py-2"
      >
        {items.map((item) => {
          const active = isSectionActive(item, pathname);
          const Icon = item.icon;
          /* 反向共享元素（E16）需要 full prefetch —— 但**不能整条导航都开**：
           * 域内导航在每一页都可见，全部开 = 每次进页面都完整预渲染 5–6 个动态路由
           * （各跑一遍 RSC + DB 查询）。那是拿服务端成本换一个转场，不划算。
           *
           * 真正需要 full prefetch 的只有一种情况：**当前就在某个详情页，而这一个
           * 链接是它的上级列表**（用户按"返回"时才会走反向 morph）。
           *
           * ⚠️ 2026-10-30 production 复验：**前缀规则漏掉了"列表页"这一类**。
           * 在前缀规则下，站在 `/workouts/531` 上只有 `/workouts`（概览）匹配
           * `startsWith('/workouts/')`，而 morph 的**行在 `/workouts/all` 上** ——
           * 它既不等于 `/workouts` 也不是 `/workouts` 的子路径，于是「记录」这个
           * 真正要返回的链接拿不到 full prefetch，实测三种触发（点链接 / 后退 /
           * 键盘 Enter）全部配不上 `hero-*`。
           * 所以补一条**显式白名单**：详情页 → 它那一批行的列表路由。
           * 名单只放确实渲染同一批 `<WorkoutRow>`（即带 `<Morph id>`）的列表页；
           * 目前只有 `/workouts/all`（`/workouts` 概览也渲染 5 行，但它已被前缀
           * 规则覆盖，不需要重复列）。
           * 代价：仅"站在详情页"时多 1 个 full prefetch，其余页面 0 变化。 */
          const isBackTarget =
            (pathname !== item.href && pathname.startsWith(`${item.href}/`)) ||
            (MORPH_DETAIL_TO_LIST && MORPH_BACK_TARGETS.has(item.href));
          return (
            <Link
              key={item.href}
              href={item.href}
              prefetch={isBackTarget ? true : undefined}
              aria-current={active ? 'page' : undefined}
              data-active={active ? 'true' : 'false'}
              className={cn(
                'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-pill px-3 text-100 font-medium transition-colors duration-fast',
                active ? 'bg-ink text-canvas shadow-1' : 'text-ink-2 hover:bg-card-2 hover:text-ink',
              )}
            >
              {/*
                ⚠️ 图标只在 ≥lg 显示（2026-11-03 改版）。

                三个域的二级导航都是 6 项，而 394px 上带图标一定放不下 ——
                实测「地图」两个字被视口切掉一半，读作渲染错误（而不是"还能滑"）。
                给 6 个 4 字以内的中文项留够空间，需要每项 ≈57px：
                文字 26px + 左右 padding 24px = 50px，放得下；
                再加一个 16px 图标 + 6px 间距就变成 72px，6 项共 432px，溢出 38px。

                所以移动端**只留文字**（这也是 `_redesign/workouts-module.html`
                里验证过的形态），桌面端宽度充裕，图标照旧。
                横滑能力保留（`overflow-x-auto` 未动），极端窄屏仍然可用。
              */}
              <Icon className="hidden h-4 w-4 shrink-0 lg:block" strokeWidth={active ? 2 : 1.5} aria-hidden />
              {item.label}
            </Link>
          );
        })}
        {/* 右侧留白：让最后一项能滑到中间，不被视口边缘切一半 */}
        <span aria-hidden className="h-1 w-2 shrink-0" />
      </div>

      {/*
        右侧渐隐：6 项在 393px 下放不下，必须给出"还能滑"的视觉暗示。
        没有这一层时最后一个 Tab 会被视口边缘**切掉半个字**，读作渲染错误。
      */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 w-10"
        style={{ background: 'linear-gradient(to right, transparent, var(--c-canvas))' }}
      />
    </nav>
  );
}