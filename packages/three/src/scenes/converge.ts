/**
 * 收敛插值（规格 §16.4③「所有自跑动画挂 useFrame，静止场景不烧电」）
 *
 * 为什么要单独抽出来：
 *  本包所有场景都跑在 `frameloop="demand"` 上 —— 每一帧都必须自己判断
 *  「到目标值了吗」，到了就停 `invalidate()`。这个判断逻辑四个场景都要用，
 *  写成一份纯函数才能被 `node --test` 覆盖（3D 组件本身测不了）。
 *
 * 数学上就是 S1 里那行 `v + (target - v) * Math.min(delta * k, 1)`：
 * 帧率无关（一帧 60ms 或 16ms 收敛速度一致），且 `Math.min` 保证不会过冲。
 */

/**
 * 向目标值推进一步。
 *
 * @param delta  本帧时间步（秒，来自 R3F useFrame 的第二个参数）
 * @param rate   收敛速率，越大越快（6 ≈ 0.2 秒内到位）
 * @param epsilon 判定"已收敛"的容差
 */
export function converge(current: number, target: number, delta: number, rate: number, epsilon = 0.002): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) return target;
  const step = Math.min(Math.max(delta * rate, 0), 1);
  return current + (target - current) * step;
}

/** 是否已经收敛到容差内（收敛后就可以停 invalidate） */
export function isConverged(current: number, target: number, epsilon = 0.002): boolean {
  if (!Number.isFinite(current)) return true;
  return Math.abs(target - current) <= epsilon;
}

/** 线性插值（相机位姿这类需要精确取值的场合） */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}
