/**
 * 轨迹地图的展示层 —— 桌面页与手机页**共用这一份**。
 *
 * ## 为什么抽出来
 *
 * 用户要求「电脑里的项目和装在手机里的 APP 都要同步修改」。
 * `apps/android-app/src/pages/workout-plans/map.tsx` 是把 `app/(app)/map/page.tsx`
 * 的 JSX 照抄一份。改版时如果只改 web，手机端就停在旧版面（历史上发生过多次，
 * 那份 246 行的 android map 页现在还在渲染 `Card` + `CardHeader` 的旧外壳）。
 *
 * 所以把「不含数据获取」的三块搬到这里：
 *  · `MapShell`  —— 页面骨架（画布 → 总览 → 导入 → 列表）
 *  · `EmptyCanvas` —— 点阵空画布（纯 CSS，零 JS）
 *  · `ImportCard`  —— 「导入轨迹文件」入口
 *
 * 手机页只负责取数 → 把 `canvas` / `summary` / `list` 三个槽填上 → 复用同一个骨架。
 *
 * ## 这个文件为什么没有 `'use client'`
 *
 * 三块都是**纯展示**，没有 hook、没有事件处理（唯一的交互是 `<Link>` 跳转，
 * 由 `next/link` 的 shim 在手机端接管）。不带 `'use client'` 意味着服务端组件
 * 也能直接渲染它们 —— 桌面页正是这么用的，不需要为了复用它们而把整页变成客户端。
 */

import Link from 'next/link';
import { ChevronRight, FileUp, MapPinned } from 'lucide-react';

export function MapShell({
  canvas,
  summary,
  footer,
  list,
  maxSessions,
}: {
  /** 画布：有轨迹时是热力图，没有时是 `EmptyCanvas` */
  canvas: React.ReactNode;
  /** 轨迹总览（无数据时不传） */
  summary?: React.ReactNode;
  /** 导入入口（通常就是 `<ImportCard />`） */
  footer: React.ReactNode;
  /** 轨迹列表（无数据时不传） */
  list?: React.ReactNode;
  /** 右上的「近 N 次」标注 */
  maxSessions: number;
}) {
  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ① 地图画布：永远在，空的时候也是"一张地图" */}
      <section aria-labelledby="map-canvas-heading">
        <div className="wk-sechead">
          <h3 id="map-canvas-heading">轨迹热力</h3>
          <span className="wk-sechead-tail">近 {maxSessions} 次</span>
        </div>
        {canvas}
      </section>

      {summary}

      {/* ② 导入：这是这一页的动作 */}
      {footer}

      {/* ③ 列表 */}
      {list}
    </div>
  );
}

/**
 * 空画布。
 *
 * 点阵用 `radial-gradient` 平铺，零图片、零 JS。
 * 颜色取 `--c-line`，暗色主题下自动跟着变 —— 不写死十六进制。
 *
 * ## 为什么不直接用 `EmptyState`
 *
 * `EmptyState`（`packages/ui/src/feedback.tsx`）自带
 * `rounded-lg bg-card px-6 py-12 shadow-1`，把它放进 `wk-card` 里就是
 * 卡里套卡（双层圆角 + 双层阴影），而且 `py-12` 在 394px 上会撑到近 300px 高。
 * 地图页需要的恰恰相反：一块**看起来像地图**的面，而不是一张便条。
 */
export function EmptyCanvas({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="wk-card relative overflow-hidden">
      <div
        aria-hidden
        className="absolute inset-0 opacity-70"
        style={{
          backgroundImage: 'radial-gradient(circle at 1px 1px, var(--c-line) 1.2px, transparent 0)',
          backgroundSize: '18px 18px',
        }}
      />
      <div className="relative grid min-h-[280px] place-content-center gap-2 px-6 py-10 text-center">
        <span
          aria-hidden
          className="mx-auto grid h-11 w-11 place-items-center rounded-pill"
          style={{ background: 'color-mix(in srgb, var(--c-key) 10%, transparent)' }}
        >
          <MapPinned className="h-5 w-5 text-key" strokeWidth={1.8} aria-hidden />
        </span>
        <p className="text-200 font-semibold text-ink">{title}</p>
        <p className="mx-auto max-w-[30ch] text-100 leading-relaxed text-ink-3">{hint}</p>
      </div>
    </div>
  );
}

/** 「导入轨迹文件」入口（原来单独一页 `/workouts/import`，2026-11 改版后从地图页进入） */
export function ImportCard() {
  return (
    <section aria-labelledby="map-import-heading">
      <div className="wk-sechead">
        <h3 id="map-import-heading">导入</h3>
        <span className="wk-sechead-tail">.gpx .tcx .kml .kmz .fit .csv</span>
      </div>
      <Link href="/workouts/import" className="wk-card flex min-h-tap items-center gap-3 px-4 py-3.5">
        <span
          aria-hidden
          className="grid h-9 w-9 shrink-0 place-items-center rounded-md"
          style={{ background: 'color-mix(in srgb, var(--c-key) 10%, transparent)' }}
        >
          <FileUp className="h-4 w-4 text-key" strokeWidth={1.9} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <b className="block text-200 font-semibold text-ink">导入轨迹文件</b>
          <span className="mt-0.5 block text-75 text-ink-3">从手表或其它 App 导出的文件</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
      </Link>
    </section>
  );
}
