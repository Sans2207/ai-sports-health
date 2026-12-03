'use client';

/**
 * 本周肌肉图的**懒加载外壳**
 * ============================================================================
 * 为什么要多这一层（2026-10-30，实测数据）：
 *
 * 人体图那个 chunk（解剖路径 JSON + SVG 组件）gzip 后 80.5 KB。
 * 直接静态 import 进页面，首屏一次性多付 80.5 KB ——
 * 实测 `/` 的真实首屏传输从 222 KB 涨到 **302 KB**，越过 262 KB 预算。
 *
 * ⚠️ 顺带发现：`scripts/check-bundle.mjs` 一直在**少算**。
 * 它靠 `.next/app-build-manifest.json` 找路由 chunk，而 Next 16 已经不再生成这个文件，
 * 于是 `pages` 取到空对象 → 只统计了 polyfill + rootMainFiles，
 * 报出来的 167.1 KB 里**不含任何页面自己的 chunk**。
 * 这里不改那个脚本（它属于另一件事），但体积结论以 `performance` 实测为准。
 *
 * 做法：`next/dynamic({ ssr: false })` + IntersectionObserver。
 *   · 卡片在今日页是最后一屏、在运动页是第三张卡，都在首屏之外，
 *     所以"滚到附近才加载"对用户几乎无感；
 *   · 骨架屏预留固定高度（人体图 460px + 详情面板 76px），不会引起布局跳动；
 *   · 不放在 `ssr:false` 里做数据请求 —— 数据仍由服务端页面取好、作为 props 传进来，
 *     这里只懒加载**渲染代码**。
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import { Card } from '@ash/ui';
import type { RawMuscleLoad } from './muscle-map-card';

/**
 * `ssr: false` 是必须的：组件自带 `useState`（正/背面、钉住的肌肉），
 * 且解剖路径有 154 段，服务端渲染它只是把 HTML 变大，用户首屏根本看不到。
 */
const MuscleMapCard = dynamic(() => import('./muscle-map-card').then((m) => m.MuscleMapCard), {
  ssr: false,
  loading: () => <MuscleCardSkeleton />,
});

/**
 * 骨架：高度与真卡一致（标题 28 + 人体图 460 + 详情 76 + 内边距），
 * 加载完成后不产生位移。灰块用 `bg-card-2`，暗色主题下自动跟着变。
 */
function MuscleCardSkeleton() {
  return (
    <Card className="p-4 lg:p-5" aria-hidden>
      <div className="flex items-center justify-between">
        <span className="h-[18px] w-28 rounded-sm bg-card-2" />
        <span className="h-[34px] w-[104px] rounded-pill bg-card-2" />
      </div>
      <div className="mx-auto mt-3 h-[460px] w-[230px] max-w-full rounded-md bg-card-2" />
      <div className="mt-3 h-[76px] rounded-md bg-card-2" />
    </Card>
  );
}

export function MuscleMapCardLazy(props: {
  loads: RawMuscleLoad[];
  title?: string;
  moreHref?: string;
}) {
  const hostRef = React.useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = React.useState(false);

  React.useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    /* 不支持 IntersectionObserver（很老的浏览器）：直接加载，功能优先于体积 */
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      /* rootMargin 240px：离视口还有 240px 就开始加载，滚到跟前时已经画好了，
         不会出现"滚到卡片才看到骨架"的滞后感 */
      { rootMargin: '240px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return <div ref={hostRef}>{visible ? <MuscleMapCard {...props} /> : <MuscleCardSkeleton />}</div>;
}
