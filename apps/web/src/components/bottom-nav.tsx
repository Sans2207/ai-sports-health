'use client';

/**
 * 底部导航（规格 §11.10：移动端 Tab）
 *
 * 今日 / 运动 / 饮食 / 我的
 * 图标一律 lucide + 文字标签成对，不允许纯图标入口（规格 §11.2 图标规则）
 * 触控目标 ≥ 44×44（§11.4）
 *
 * 注：原「助手」Tab 已按需求移出底部导航——AI 入口改到顶部 Header，
 * 与主题切换同排（见 `components/app-header.tsx`）。路由 `/ai` 不变。
 *
 * 注：原先独立的「菜谱」Tab 已按需求合并进「饮食」——
 * 菜谱库入口放在饮食页（`/nutrition`）的录入方式区，路由 `/recipes/*` 不变。
 *
 * ── 视觉沿革 ──────────────────────────────────────────────────────────
 * 2026-10-19：从"贴底实色条"→ 悬浮胶囊（留白 + 圆角 + float 阴影 + 玻璃模糊）。
 * 2026-10-22：`.glass-panel` → `.liquid-glass`，选中态从蓝紫渐变换成黑白灰胶囊。
 * 2026-10-29：`.liquid-glass` → **`.lg` 液态玻璃 v3** + **会滑动的液滴**。
 *
 * ── v3 具体动了五处 ───────────────────────────────────────────────────
 * ① 玻璃本体换成六层材料（`<GlassLayers />`，见 globals.css 末节）：
 *    主体采样 + **透镜环（边缘真的重新采样背后的像素）** + 镜面 + 指针光斑
 *    + 1px 渐变描边 + 颗粒。
 * ② 选中态从"每个 Tab 各自一块静态底"改成**一颗会滑动的液滴**（`.lg-drop`）：
 *    位置用独立的 `translate` 属性表达，切 Tab 时它**平滑滑过去**，
 *    并带一次挤压回弹（`--lg-i` 由组件写，`scale` 与 `translate` 互不干扰）。
 * ③ 液滴身后跟一枚**黏性拖尾**（`.lg-drop-echo`）：慢 80ms + 模糊 7px。
 *    一块刚体会瞬间到位，液体不会 —— 这是"液态"与"滑块"的分界线。
 * ④ 液滴自身是"深色玻璃"：顶部 1px 强高光、底部内缘的焦散、一圈极淡外投影。
 * ⑤ **删掉了底部那条 canvas 渐变遮罩**。
 *    ⚠️ 它是 2026-10-23 为修"数字透过玻璃变灰字影"加的，但那条 bug 的真因是
 *    tint 只有 0.55 且没有透镜环。遮罩盖住内容后，玻璃能采样的只剩页面底色 ——
 *    **等于把液态玻璃关掉了**（截图里它就是一条白条）。现在 tint 提到 0.62
 *    并加了透镜环，遮罩没有存在意义，删掉后玻璃才第一次真的"看见"页面内容。
 *    底部安全区那块由 `pb-[env(safe-area-inset-bottom)]` + 页面 `pb-28` 兜住。
 */

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@ash/ui';
import { TABS, tabOf, type NavItem } from '@/lib/nav';
import { glassVars } from './glass-lens';
import { GlassLayers, useGlassSheen } from './liquid-glass';

/**
 * 底栏 Tab（2026-10-29 改版）
 *
 * **唯一真源在 `src/lib/nav.ts`**：那里同时定义二级导航与「路由 → 域」归属规则。
 * 这里是 `TABS` 的别名，**不要再在这里写死一份列表**（旧版的两份列表就是这么漂开的）。
 *
 * ⚠️ 现状（2026-10-30 核实）：`BOTTOM_TABS` 的 8 处使用**全部在本文件内**
 * （`BottomNavigation` 与 `DesktopNav` 各一半）。早前注释写「`DesktopNav` 与
 * 既有引用都在用它」，容易让人以为它是对外 API —— 实际上文件外零消费。
 * 不改成非导出，是留给「底栏/桌面导航以外还要枚举 4 个 Tab」的场景；
 * 但新增外部消费前，先确认它不该直接从 `lib/nav.ts` 取。
 */
export const BOTTOM_TABS: NavItem[] = TABS;

/**
 * 是否选中 —— 不做 href 前缀匹配，而是问「这个路径归哪个 Tab」。
 *
 * 旧实现 `pathname.startsWith(href)` 只覆盖 4 个前缀，导致 38 个页面里
 * **22 个**（`/ai`、`/recipes`、`/foods`、`/body`、`/stats`、`/band`…）进去后
 * 底栏没有任何选中态，用户失去"我在哪"的锚点。`tabOf()` 对全部路由返回归属，
 * 所以底栏现在**永远**有且仅有一个 `aria-current="page"`。
 */
function isActive(pathname: string, href: string): boolean {
  return tabOf(pathname) === href;
}

export function BottomNavigation() {
  const pathname = usePathname();
  const activeIndex = Math.max(
    0,
    BOTTOM_TABS.findIndex((tab) => isActive(pathname, tab.href)),
  );

  const glassRef = useGlassSheen<HTMLDivElement>();

  /* 底栏是胶囊：v5（2026-10-30）用参考实现的黄金分割档 `pill`（bezel 10）。
     折射（SVG 位移）实测在本机 Chromium 画不出来，见 glass-lens.tsx；
     这里拿到的是**方向光** —— 指针的方位角由外层包装元素上的 `useGlassSheen()`
     写进 `--lg-light-angle`（一次监听同时管光斑和光源方向），下面只负责换算档位。 */

  /**
   * 2026-10-30：切 Tab 的「抖动」整套删掉了。
   *
   * 原来这里维护一个 470ms 的 `squash` 状态，驱动三件事：
   *   · `data-wobble` → 整块玻璃横向胀 1.5% / 纵向缩 2.5%（`lg-glass-wobble`）
   *   · `data-squash` → 液滴挤压（`lg-drop-squash`）
   *   · `data-moving` → 拖尾加亮
   * 用户的原话是「不要抖动」。而且 `scale` 会让整块带 `backdrop-filter` 的玻璃
   * 每帧重新栅格化+重采样 —— 在常驻悬浮元素上这是纯亏。
   *
   * 现在切 Tab 只有一件事发生：液滴用 `translate` 匀速滑到新位置（520ms）。
   * 位置变化是连续的，形状不参与表演 —— 这也更接近苹果 Liquid Glass 的做法。
   */

  /** 液滴的位置与宽度参数：`--lg-i` 当前下标 / `--lg-count` Tab 数 */
  const dropVars = {
    '--lg-i': activeIndex,
    '--lg-count': BOTTOM_TABS.length,
  } as React.CSSProperties;

  return (
    <nav
      aria-label="主导航"
      className="fixed inset-x-0 bottom-0 z-sticky lg:hidden pb-[max(env(safe-area-inset-bottom),0px)]"
    >
      {/*
        ⚠️ 玻璃必须和 `<ul>` 做**兄弟**，不能挂在一起（2026-10-29）：
        `<ul>` 带 `viewTransitionName`（路由切换时保持静止），而带
        view-transition-name 的元素会新建 backdrop root —— 它内部任何
        `backdrop-filter` 都只能采样到自身、背后一片空白，模糊静默失效。
        这就是之前"玻璃很平"的真正原因（CSS 写着、computed 里也有，但没渲染）。
        现在：包装 div 管定位 → 玻璃层 `.lg--layer` 只管画 → `<ul>` 只管内容。
      */}
      <div ref={glassRef} className="relative mx-auto mb-2.5 w-[min(100%-24px,28rem)]">
        <div
          style={glassVars('pill')}
          aria-hidden
          className="lg lg--pill lg--layer rounded-pill"
        >
          <GlassLayers />
        </div>

        <ul
          style={{ viewTransitionName: 'site-nav' }}
          className="relative flex items-stretch rounded-pill p-1.5"
        >
          {/*
            液滴 + 拖尾。两者都用 `<li role="presentation">` 而不是裸 `<div>`：
            `<ul>` 里只允许出现 `<li>`，塞 div 是无效 HTML（虽然能渲染，
            但会被某些读屏/爬虫当成结构错误）。`aria-hidden` 让它们不进无障碍树。
            ⚠️ 顺序 = 绘制顺序：拖尾在前（下），液滴在后（上）。
          */}
          <li
            role="presentation"
            aria-hidden
            className="lg-drop-echo"
            style={dropVars}
          />
          <li
            role="presentation"
            aria-hidden
            className="lg-drop"
            style={dropVars}
          />

          {BOTTOM_TABS.map((tab) => {
            const active = isActive(pathname, tab.href);
            const Icon = tab.icon;
            return (
              <li key={tab.href} className="relative flex-1">
                <Link
                  href={tab.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'relative z-[1] flex min-h-tap flex-col items-center justify-center gap-0.5 rounded-pill px-1 py-2 text-75',
                    'transition-colors duration-fast',
                    /* 选中态的文字是**墨色**而不是白色：2026-10-30 把液滴从"深炭黑药丸"
                       改成浅色磨砂玻璃珠之后，白字就压不住了（浅底白字 = 消失）。
                       反色之后反而更像苹果分段控件：浅珠浮在浅轨上，靠
                       "影子 + 描边 + 加粗"区分选中，而不是靠一块黑。 */
                    active
                      ? 'font-semibold text-ink'
                      : cn('text-ink-2 hover:text-ink', 'lg-ink'),
                  )}
                >
                  <Icon
                    className={cn(
                      'transition-transform duration-med ease-spring',
                      active ? 'h-5 w-5 scale-105' : 'h-5 w-5',
                    )}
                    strokeWidth={active ? 2 : 1.5}
                    aria-hidden
                  />
                  <span>{tab.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}

/** 桌面端顶部导航（PC 是主战场，规格 §3.8） */
export function DesktopNav() {
  const pathname = usePathname();

  // 当前激活项的下标：用来驱动"滑动指示器"的位置
  const activeIndex = BOTTOM_TABS.findIndex((tab) => isActive(pathname, tab.href));

  return (
    <nav aria-label="主导航" className="relative hidden items-center gap-1 lg:flex">
      {/*
        滑动指示器：一枚胶囊底，在切换 Tab 时**平滑滑过去**而不是原地淡入淡出。
        实现：绝对定位 + 等分宽度 + left 用 transform 位移（只动 transform，
        不触发布局）。`calc` 里的 1/4 对应四个 Tab 的等宽。
        这是 2026-10-22 的 2D 动效升级 —— 原先是每个 Tab 各自一条静态下划线，
        切换时"旧的消失、新的出现"，读不出"方向感"。
        ⚠️ 只在 desktop 出现（lg:flex），移动端用底部悬浮胶囊。
      */}
      {activeIndex >= 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 rounded-pill bg-accent-2/10 transition-transform duration-med ease-cinema"
          style={{
            width: `calc(100% / ${BOTTOM_TABS.length})`,
            transform: `translateX(${activeIndex * 100}%)`,
          }}
        />
      ) : null}

      {BOTTOM_TABS.map((tab) => {
        const active = isActive(pathname, tab.href);
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative inline-flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-pill px-3 text-100 transition-colors duration-fast',
              active ? 'font-semibold text-accent' : 'text-ink-2 hover:text-ink',
            )}
          >
            <Icon className="h-4 w-4" strokeWidth={active ? 2 : 1.5} aria-hidden />
            {tab.label}
            {/*
              选中态底部的小圆点：保留 —— 它是"当前页"的无障碍之外的第二重提示，
              与滑动胶囊叠加后读作"胶囊 + 光点"，比单用胶囊更明确。
            */}
            {active ? (
              <span
                aria-hidden
                className="absolute inset-x-3 -bottom-px h-0.5 rounded-pill bg-brand-1"
              />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}