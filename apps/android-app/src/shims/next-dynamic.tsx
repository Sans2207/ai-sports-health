/**
 * `next/dynamic` 的本地实现（shim）。
 *
 * 产品的重组件（人体肌群图、轨迹地图、AI 卡片、训练负荷图）都用
 * `dynamic(() => import(...), { ssr: false, loading })` 做懒加载 —— 目的是
 * 别把体积大的库放进首屏包。本地 App 一样需要这个效果，所以不能简单
 * 改成静态 import（那会把 gsap / 地图库全塞进主 chunk）。
 *
 * 用 `React.lazy` + `Suspense` 复刻，`loading` 组件作为 fallback。
 *
 * ⚠️ 与 Next 的差异：Next 的 `dynamic` 支持 `{ ssr:false }` 直接返回同步可用的
 * 组件（首屏会等它）；`React.lazy` 必须包 Suspense。所以这里**自带 Suspense**，
 * 调用方不需要改。
 */

import { Suspense, lazy } from 'react';
import type { ComponentType, ReactNode } from 'react';

export interface DynamicOptions {
  ssr?: boolean;
  loading?: ComponentType<{ error?: Error | null; isLoading?: boolean; pastDelay?: boolean }>;
}

type Loader<P> = () => Promise<{ default: ComponentType<P> } | ComponentType<P>>;

/**
 * 装载器返回的可能是 `{ default }` 也可能直接是组件（Next 两种都支持），
 * 这里统一成 `{ default }`。
 */
function normalize<P>(mod: { default: ComponentType<P> } | ComponentType<P>): {
  default: ComponentType<P>;
} {
  if (typeof mod === 'function') return { default: mod as ComponentType<P> };
  if (mod && typeof (mod as { default?: unknown }).default === 'function') {
    return mod as { default: ComponentType<P> };
  }
  // 某些模块只导出命名成员：包一个壳，避免整页崩
  const Fallback = () => null;
  return { default: Fallback as unknown as ComponentType<P> };
}

export default function dynamic<P extends object>(
  loader: Loader<P>,
  options?: DynamicOptions,
): ComponentType<P> {
  const Lazy = lazy(() => loader().then(normalize<P>));
  const Loading = options?.loading;

  const Wrapped = (props: P) => {
    const fallback: ReactNode = Loading ? <Loading isLoading pastDelay /> : null;
    return (
      <Suspense fallback={fallback}>
        <Lazy {...props} />
      </Suspense>
    );
  };
  Wrapped.displayName = 'NextDynamicShim';
  return Wrapped;
}