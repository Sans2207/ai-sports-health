'use client';

import * as React from 'react';

/**
 * 应用头部（规格 §4.7.1 #5：移动优先卡片式布局 + 布局三件套）
 *
 * 首页显示问候语 + 日期；其余页面显示页面标题。
 * 右侧固定为「AI 助手 / 主题切换 / 通知」入口（都带可访问名，不做纯图标入口）。
 *
 * ── 视觉沿革 ──────────────────────────────────────────────────────────
 * 2026-10-19：从"实色 + 底部细线" → **玻璃条**（滚动时内容从下面透上来）。
 * 2026-10-23：`.glass-bar`（只有 backdrop blur 的磨砂条）→ `.liquid-glass`
 *             （加了内缘高光 / 色散 / 双层投影），和底栏统一。
 * 2026-10-29：`.liquid-glass` → **`.lg` 液态玻璃 v3**（见 globals.css 末节）。
 *             这一版的差别不是"再加几层光"，而是**边缘那一圈像素真的重新采样
 *             了背后的内容**：压在橙色热量条上边缘泛橙、压在炭黑主卡上边缘转暗。
 *
 * ── 这一次（v3）具体动了四处 ──────────────────────────────────────────
 * ① 玻璃本体从"画上去的颜料"换成"六层材料"（`<GlassLayers />`）：
 *    主体采样 + 透镜环 + 镜面高光 + 指针光斑 + 1px 描边 + 颗粒。
 * ② 日期前那颗小圆点从"品牌色实心点"变成**一枚玻璃珠**（`.lg-bead`）：
 *    7px 里塞进镜面高光、中段灰、右下暗边 —— 这是整屏第一个"实物"。
 * ③ 右侧三枚图标从"透明 hover 底色"升级为**嵌在玻璃里的果冻按钮**（`.lg-chip`）：
 *    更亮的填充 + 顶亮底暗的 1px 边 + 一枚让它们浮起 1px 的投影。
 *    ⚠️ 刻意**不给 chip 挂 backdrop-filter**：它们坐在一块已经采样过的玻璃上，
 *    再采一次等于对同一片背景算两遍，手机上纯属浪费。
 * ④ 标题文字加了一道 `lg-ink`（1px 白/黑下影），读作"印在玻璃里"而不是"浮在上面"。
 *
 * ── 两个必须保留的旧结论 ──────────────────────────────────────────────
 * · 顶栏底部那条暗线**只在滚动过 8px 之后**出现（顶部时完全消失，
 *   读作"内容从页首开始"）。现在它挂在 `.lg--bar.is-scrolled::after` 上，
 *   连"厚度切面"（下暗 + 上亮两条 1px）一起出现。
 * · 顶部滚动进度条：纯 CSS scroll-driven animation，不支持的浏览器这一条
 *   永远宽 0（不可见），不是"坏了"。
 */

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Bell, Moon, Sparkles, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button, cn } from '@ash/ui';
import { titleOf } from '@/lib/nav';
import { glassVars } from './glass-lens';
import { GlassLayers, useGlassSheen } from './liquid-glass';
import { useAdaptiveBackdrop } from './use-adaptive-backdrop';
import { DesktopNav } from './bottom-nav';

export function AppHeader({
  greetingText,
  dateLabel,
  isDemo = false,
}: {
  greetingText: string;
  dateLabel: string;
  /** 演示数据源标记：只在顶栏放一个极小徽标，不再在页面里铺提示条（总纲 §3） */
  isDemo?: boolean;
}) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  /**
   * ⚠️ 主题相关的渲染必须"挂载后再决定"。
   * next-themes 在服务端拿不到 resolvedTheme（返回 undefined），客户端水合后才有值；
   * 直接拿它渲染图标和 aria-label 会造成**每页都报**的 hydration mismatch。
   * 这是第 18 章 §18.6 判据 5（全部路由 0 console error）的主要元凶。
   */
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const isDark = mounted && resolvedTheme === 'dark';

  /**
   * 滚动过一点点才显示底部发丝线。
   * 用 passive 监听 + 只在"跨越阈值"时 setState（不是每次滚动都渲染），
   * 所以长页面滚动的重渲染次数是 O(1) 而不是 O(n)。
   */
  const [scrolled, setScrolled] = React.useState(false);
  React.useEffect(() => {
    let last = false;
    const onScroll = () => {
      const next = window.scrollY > 8;
      if (next !== last) {
        last = next;
        setScrolled(next);
      }
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // 鼠标光斑（仅 hover + 精细指针设备；手机上这个 hook 直接返回，不挂监听）
  /*
   * 泛型必须是 `HTMLDivElement` 而不是 `HTMLElement`：
   * 这个 ref 挂在下面那个 `<div>` 上，`RefObject<HTMLElement>` 不能赋给
   * `Ref<HTMLDivElement>`（`HTMLElement` 缺少 `align` 等 `HTMLDivElement` 成员）。
   */
  const glassRef = useGlassSheen<HTMLDivElement>();

  /*
    自适应明暗（2026-10-30）：玻璃压着深色内容时切成深色玻璃 + 白字。
    判据与实测依据见 `use-adaptive-backdrop.ts` 的文件头 —— 简单说：
    "浅色半透明 + 深色背景 = 中等灰"是算术，靠调 alpha 永远调不出好看的，
    只能让材质跟着背景换。同一个 ref 复用（`glassRef` 就是那个 sticky 外层）。
  */
  useAdaptiveBackdrop(glassRef);

  /*
    方向光（v5，2026-10-30）：顶栏用参考实现的 `control` 档（bezel 16）。
    折射那条路（SVG 位移）实测在本机 Chromium 不生效 —— 详见 glass-lens.tsx
    文件头那张逐像素对照表；这里拿到的是**可控方向**的边缘高光，
    光源方位角由上面 `useGlassSheen()` 挂在包装元素上驱动（一次监听两用）。
  */

  const title = titleOf(pathname);
  const isHome = pathname === '/';

  return (
    /*
      ⚠️ 三层结构，顺序不能动（2026-10-29，`backdrop-filter` 的 backdrop root 约束）：
        ① 外层：负责 sticky 定位，**不能带 view-transition-name / filter / opacity**
        ② 玻璃层 `.lg--layer`：absolute inset-0，独立兄弟节点，只负责画玻璃
        ③ 内容层 `<header>`：带 view-transition-name（路由切换时保持静止），
           只放文字与按钮，**绝不能承载玻璃**
      原因见 globals.css「.lg--bar」注释：带 view-transition-name 的元素会新建
      backdrop root，玻璃挂在它内部就采样不到背后的内容 —— 模糊会静默失效。
    */
    <div ref={glassRef} data-app-header className="sticky top-0 z-sticky">
      <div
        style={glassVars('control')}
        aria-hidden
        className={cn('lg lg--bar lg--layer', scrolled && 'is-scrolled')}
      >
        <GlassLayers />
      </div>

      <header
        style={{ viewTransitionName: 'site-header' }}
        className="relative"
      >
        {/*
          滚动进度条：scroll-driven animation，不支持的浏览器这一条永远宽 0（不可见）。
          2026-10-22：从蓝紫渐变（`brand-fill-3`）换成**中性墨色渐变**——
          顶栏和底栏的蓝紫被一起换掉了，因为这两处都是"结构性"元素，
          带品牌色会显得像装饰条；重音色留给真正需要强调的数据。
        */}
        <div aria-hidden className="absolute inset-x-0 top-0 z-[2] h-[2px] overflow-hidden">
          <div
            className="scroll-progress-bar h-full origin-left"
            style={{ animation: 'scroll-progress linear both', animationTimeline: 'scroll(root)' }}
          />
        </div>

        <div
          data-hdr-row
          className="relative z-[1] mx-auto flex w-full max-w-content items-center justify-between gap-3 px-4 py-3"
        >
          <div className="min-w-0">
            {isHome ? (
              /**
               * ⚠️ 这里不能写 `aria-label="回到今日概览"`：
               *    链接内已经有可见文字（日期 + 问候语），aria-label 会**覆盖**它，
               *     屏幕阅读器听到的与屏幕上显示的对不上（axe 的
               *     label-content-name-mismatch）。可见文字本身就是最好的可访问名。
               */
              <Link href="/" className="block min-w-0">
                <p className="flex items-center gap-2 text-100 font-medium text-ink-2">
                  <span aria-hidden className="lg-bead" />
                  <span className="lg-ink">{dateLabel}</span>
                  {isDemo ? (
                    <span className="rounded-pill bg-card-2 px-1.5 py-0.5 text-nano font-medium text-ink-3">
                      演示
                    </span>
                  ) : null}
                </p>
                {/*
                 * 首页与内页的 h1 **必须是同一档字号**。
                 *
                 * 原来这里是 `clamp(1.5rem,3.2vw,2rem)` + `tracking-hero`，
                 * 内页是 `clamp(1.4rem,2.8vw,1.75rem)` + `tracking-title` ——
                 * 两套字号、两套字距。表现是"从首页点进运动页，标题会缩一下"，
                 * 而且首页看起来比其它页"高一档"，其实它俩是平级的页面标题。
                 *
                 * 统一到内页那一档：`1.4rem→1.75rem` 在 394px 宽的手机上是
                 * 22.4px，配 `tracking-title` 的收紧字距，中文标题最稳。
                 * 首页的"问候语"较长（下午好），更大的字号反而容易折行。
                 */}
                <h1
                  data-hdr-title
                  className="lg-ink truncate text-[clamp(1.4rem,2.8vw,1.75rem)] font-semibold leading-tight tracking-title text-ink"
                >
                  {greetingText}
                </h1>
              </Link>
            ) : (
              <h1
                data-hdr-title
                className="lg-ink truncate text-[clamp(1.4rem,2.8vw,1.75rem)] font-semibold leading-tight tracking-title text-ink"
              >
                {title}
              </h1>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <DesktopNav />

            {/* AI 助手入口：带呼吸光晕的主入口（全站唯一"活"的图标） */}
            <Link
              href="/ai"
              aria-label="AI 助手"
              className="lg-chip group relative inline-flex h-11 w-11 items-center justify-center rounded-pill text-accent"
            >
              <span aria-hidden className="breathe absolute inset-1.5 rounded-pill bg-brand-1/25 blur-md" />
              <Sparkles className="relative h-5 w-5" strokeWidth={1.6} aria-hidden />
            </Link>

            <Button
              variant="ghost"
              size="icon"
              className="lg-chip rounded-pill"
              aria-label={mounted ? (isDark ? '切换到浅色主题' : '切换到深色主题') : '切换主题'}
              onClick={() => setTheme(isDark ? 'light' : 'dark')}
            >
              {/* 未挂载时渲染固定图标，保证服务端与首次客户端输出一致 */}
              {mounted && isDark ? (
                <Sun className="h-5 w-5" strokeWidth={1.5} />
              ) : (
                <Moon className="h-5 w-5" strokeWidth={1.5} />
              )}
            </Button>
            <Link
              href="/me/notifications"
              aria-label="通知"
              className="lg-chip inline-flex h-11 w-11 items-center justify-center rounded-pill text-ink-2"
            >
              <Bell className="h-5 w-5" strokeWidth={1.5} aria-hidden />
            </Link>
          </div>
        </div>
      </header>
    </div>
  );
}

/** 页面标题：唯一真源在 `src/lib/nav.ts` 的 `titleOf()`（2026-10-29 改版） */