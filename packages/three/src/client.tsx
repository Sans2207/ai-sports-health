'use client';

/**
 * 增强层入口（客户端）
 *
 * 职责：把「开关 + 能力探测 + 懒加载」三件事收敛在一处，
 * 让业务页面只需要写 `<VisualProgressCard data={...} />`。
 *
 * ⚠️ 关键约束（规格 §5.4①）：three.js 本体约 600KB。
 * 因此调用方（apps/web）必须用 `next/dynamic(..., { ssr: false })` 懒加载
 * `DumbbellProgress3D`，**绝不允许它进首屏 bundle**；
 * CI 的 262KB 首屏断言就是这条的守门人（apps/web/scripts/check-bundle.mjs）。
 */

import * as React from 'react';
import { detectCapability, type GraphicsCapability } from './capability.ts';
import { is3dEnabled, shouldRender3d } from './flag.ts';
import { MuscleMap2D } from './MuscleMap2D.tsx';
import { plateSummary } from './plate-summary.ts';
import type { VisualDataSet } from './types.ts';

/**
 * 3D 组件由**宿主应用**负责懒加载（`next/dynamic(..., { ssr: false })`）。
 *
 * 本包刻意不依赖 Next：它是一个纯 UI 包，换框架（Capacitor 壳内的 WebView
 * 用的是同一份产物，但将来若有别的宿主）时不该被框架绑住。
 * 见 `apps/web/src/features/dashboard/dashboard-visual.tsx` 的实际用法。
 *
 * ⚠️ 本文件**不 import `next/dynamic`**：那会把本包绑死在一个框架上，
 * 也让"框架无关"这条约束名存实亡。懒加载的义务在 apps/web 那一侧。
 * 这里额外给出 `React.lazy` 包装（懒加载责任同样在调用方），
 * 供不需要 SSR 关闭的场景直接使用。
 */
import { DumbbellProgress3D } from './DumbbellProgress3D.tsx';
import { CameraRelay3D } from './scenes/CameraRelay3D.tsx';
import { FoodGap3D } from './scenes/FoodGap3D.tsx';
import { LoadSurface3D } from './scenes/LoadSurface3D.tsx';
import { MacroRing3D } from './scenes/MacroRing3D.tsx';

/* ------------------------------------------------------------------ */
/* 能力探测 hook                                                       */
/* ------------------------------------------------------------------ */

/** 客户端探测设备图形能力（服务端一律返回 none，避免水合不一致） */
export function useGraphicsCapability(): GraphicsCapability | null {
  const [capability, setCapability] = React.useState<GraphicsCapability | null>(null);

  React.useEffect(() => {
    // 放到 effect 里，保证只在浏览器执行；探测本身很快（一次 getContext）
    setCapability(detectCapability());
  }, []);

  return capability;
}

/** 开关是否打开（读取 localStorage 覆盖） */
export function use3dToggle(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = React.useState(false);

  React.useEffect(() => {
    setEnabled(is3dEnabled());
  }, []);

  return [
    enabled,
    React.useCallback((next: boolean) => {
      // 动态 import 避免把 flag 模块塞进首屏关键路径
      void import('./flag').then((mod) => {
        mod.set3dEnabled(next);
        setEnabled(next);
      });
    }, []),
  ];
}

/* ------------------------------------------------------------------ */
/* 组合组件                                                            */
/* ------------------------------------------------------------------ */

export interface VisualProgressCardProps {
  data: VisualDataSet;
  /** 画布高度（px） */
  height?: number;
  className?: string;
  /**
   * 强制走 2D（设置页预览、无障碍模式用）。
   * 注意：即使这里为 true，也不影响首屏——2D 版本本来就常驻。
   */
  force2d?: boolean;
}

/**
 * 进度可视化卡片：能用 3D 就用 3D，否则用 2D。
 *
 * 无论走哪条路径，**结论文案完全一致**（都用 `plateSummary` 生成），
 * 这样降级不会让用户觉得"少看了一个信息"。
 */
export function VisualProgressCard({ data, height = 240, className, force2d = false }: VisualProgressCardProps) {
  const capability = useGraphicsCapability();
  const [flagOn] = use3dToggle();
  const summary = plateSummary(data.calorie.completion);

  const use3d = !force2d && capability != null && shouldRender3d(flagOn, capability);

  return (
    <div className={className}>
      {use3d ? (
        <DumbbellProgress3D data={data} height={height} className="overflow-hidden rounded-lg" />
      ) : (
        <FallbackProgress data={data} height={height} reason={force2d ? '当前处于简化呈现模式' : capability?.reason} />
      )}

      {/* 无障碍文案 + 降级说明：两条路径共用 */}
      <p className="mt-2 text-100 text-ink-3">
        {summary.label}
        {use3d ? '' : <span className="ml-1">（已使用简化呈现：{force2d ? '手动指定' : '设备能力或开关限制'}）</span>}
      </p>
      <span className="sr-only">{summary.label}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 2D 降级视图（不引 three，永远可用）                                   */
/* ------------------------------------------------------------------ */

function FallbackProgress({ data, height, reason }: { data: VisualDataSet; height: number; reason?: string }) {
  const completion = Math.min(Math.max(data.calorie.completion, 0), 1);
  const achieved = Math.round(completion * 6);

  return (
    <div
      // relative + overflow-hidden：背景层用 absolute inset-0 铺满**这个卡片**，
      // 必须有定位祖先，否则会相对首屏定位并盖住整页（曾导致深色主题下首页"黑屏"）
      className="relative flex flex-col justify-center gap-3 overflow-hidden rounded-lg px-5 py-4"
      style={{ height }}
      role="img"
      aria-label={plateSummary(data.calorie.completion).label}
    >
      <div
        style={{ background: 'linear-gradient(135deg, var(--c-surface-deep), var(--c-surface-deep-2))' }}
        className="absolute inset-0"
        aria-hidden
      />

      {/* 用横排"配重片"代替三维模型：同样表达"练了几片" */}
      <div className="relative flex items-end justify-center gap-1.5">
        {/* 杠身 */}
        <span className="mr-1 h-1.5 w-8 rounded-pill bg-white/25" aria-hidden />
        {Array.from({ length: 6 }, (_, index) => {
          const done = index < achieved;
          return (
            <span
              key={index}
              aria-hidden
              className="w-4 rounded-sm transition-[height,opacity] duration-med ease-out"
              style={{
                height: 52 - index * 4,
                background: done ? 'var(--c-burn)' : 'rgba(255,255,255,0.14)',
                opacity: done ? 1 : 0.6,
              }}
            />
          );
        })}
        <span className="ml-1 h-1.5 w-8 rounded-pill bg-white/25" aria-hidden />
      </div>

      <div className="relative text-center">
        <p className="tnum text-500 font-semibold text-white">{achieved} / 6 片</p>
        <p className="mt-0.5 text-100 text-white/60">
          剩余 {Math.max(data.calorie.remainingKcal, 0)} 千卡可摄入
        </p>
      </div>

      {reason ? <p className="relative text-center text-75 text-white/45">{reason}</p> : null}
    </div>
  );
}

export { MuscleMap2D } from './MuscleMap2D.tsx';
export { DumbbellProgress3D } from './DumbbellProgress3D.tsx';

/* ------------------------------------------------------------------ */
/* S2 / S3 / S5 / S6 场景（规格 §16.2）                                 */
/* ------------------------------------------------------------------ */

/**
 * S13 配重台（首页招牌 3D 舞台 · 2026-10-19 v3 重做）
 *
 * 上一版的「发光能量球」已删除：纯装饰几何 + 零交互，
 * 是"AI 感"最重的一处。v3 换成**真实的杠铃与配重片**：
 *   · 铸铁片（哑光/粗糙/几乎不反射）+ 不锈钢杆（唯一高光）+ 接地柔影
 *   · 片数 = 今日热量完成度（0~6 片/侧），未装载的是半透明幽灵片
 *   · 可拖拽旋转、滚轮缩放、点片高亮
 * 纯几何/口径在 `scenes/barbell-plan.ts`（18 条单测），本组件只负责渲染。
 */
export { PlateRack, type PlateRackProps } from './scenes/PlateRack.tsx';

export { FoodGap3D } from './scenes/FoodGap3D.tsx';
export { MacroRing3D } from './scenes/MacroRing3D.tsx';
export { LoadSurface3D } from './scenes/LoadSurface3D.tsx';
export { CameraRelay3D, type RelayScene } from './scenes/CameraRelay3D.tsx';

/* ------------------------------------------------------------------ */
/* B1–B4 场景（规格第 19 章）                                           */
/*                                                                    */
/* 全部沿用同一套约束：单 Canvas / frameloop="demand" / 能力降级 /       */
/* 结论文案与 2D 版一致。页面按需引，别一次性全挂上。                     */
/* ------------------------------------------------------------------ */

/** B1 接地柔影（替代 AccumulativeShadows，1 个 draw call） */
export { ContactShadow, type ContactShadowProps } from './scenes/ContactShadow.tsx';

/** B2 S7 汇聚开场（首访一次，1100ms 后自停；localStorage 标记） */
export { GatheringRings, useGatheringIntro, type GatheringRingsProps } from './scenes/GatheringRings.tsx';

/** B1 Sparkles 粒子（自实现 three Points + 程序化 ShaderMaterial） */
export { Sparkles, type SparklesProps } from './scenes/Sparkles.tsx';

/** B2 S8 PR 庆祝（Canvas 内摇摆 + Canvas 外数字滚动，共用一帧回调） */
export {
  PrCelebrationOverlay,
  PrCelebrationSwing,
  usePrCelebration,
  type PrCelebrationOverlayProps,
} from './scenes/PrCelebration.tsx';

/** B2 残影轨迹（历史环形缓冲） */
export { Trail, type TrailProps } from './scenes/Trail.tsx';

/** B3 心率山脊（21 顶点 / 1 draw call） */
export { HeartRidge3D, type HeartRidge3DProps } from './scenes/HeartRidge3D.tsx';

/** B3 轨迹飘带（TubeGeometry 发光丝带 + 顶点色 = 配速） */
export { RouteRibbon3D, type RouteRibbon3DProps } from './scenes/RouteRibbon3D.tsx';

/** B3 水晶柱阵（InstancedMesh；transmission 恒 0，仅 clearcoat 假玻璃） */
export { CrystalColumns3D, type CrystalColumns3DProps } from './scenes/CrystalColumns3D.tsx';

/** B4 S12 AI 光核（自写 GLSL；calm 档自动降级为 DOM 光点） */
export {
  AiCoreOrb,
  AiCoreOrbView,
  CoreSphere,
  applyCorePulse,
  createCoreMaterial,
  type AiCoreOrbProps,
  type CoreSphereProps,
} from './scenes/AiCoreOrb.tsx';

/**
 * B4 S10 锅下世界门户视口。
 *
 * ⚠️ 与 `PotPortalView` 的区别：`PotPortal` 自带 `<Canvas>`（独立页面用），
 * `PotPortalView` 挂在宿主已有的 Canvas 内（**不新开 WebGL 上下文**）。
 * 同一 Canvas 内只能挂一个 PortalView（两个渲染器会互相清屏）。
 */
export { PotPortal, PotPortalView, type PotPortalProps, type PotPortalViewProps } from './scenes/PotPortal.tsx';

/**
 * 懒加载包装（规格 §5.4①：3D 独立分包，绝不进首屏 bundle）。
 *
 * 为什么在本包里就有：`@ash/three/client` 本身要靠 `next/dynamic` 才能
 * 与首屏隔离，而把每个场景再各自切成 `React.lazy` 后，宿主可以只对
 * **当前路由真正要用的那个场景**发起 chunk 请求 —— 首页挂 S1 时
 * 不会顺带把 S5 的 heightfield 代码一起下载。
 *
 * ⚠️ 首选仍然是宿主侧的 `next/dynamic(() => import('@ash/three/client'), { ssr: false })`；
 * 这几个 `Lazy*` 是给"已经进了客户端 chunk、但还想再细分场景"时用的。
 */
export const LazyFoodGap3D = React.lazy(async () => ({ default: FoodGap3D }));
export const LazyMacroRing3D = React.lazy(async () => ({ default: MacroRing3D }));
export const LazyLoadSurface3D = React.lazy(async () => ({ default: LoadSurface3D }));
export const LazyCameraRelay3D = React.lazy(async () => ({ default: CameraRelay3D }));

export type { MuscleId, MuscleLoad, VisualDataSet } from './types.ts';
