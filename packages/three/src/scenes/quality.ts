/**
 * B3 · 效果档位（规格 §19.1「两档华丽」、§19.4 降级阶梯、§16.4④ 能力分级）
 *
 * 为什么单独一个文件：
 *  规格第 19 章给每个新效果都加了一档"华丽度"（calm / standard / full），
 *  而本包原本只有 `GraphicsTier`（high/medium/low/none）这套**能力**档。
 *  两者不是一回事：能力档回答"这台机器扛不扛得住"，效果档回答"这次画多华丽"。
 *  映射关系只写一份，四个 B3 场景共用，避免每个组件各写一遍 switch。
 *
 * 纯函数、不 import three / React（只从 capability.ts 取一个类型），
 * 于是能被 `node --test` 直接覆盖。
 */

import type { GraphicsTier } from '../capability.ts';

/** 华丽档：calm = 静态构图（不建 canvas），standard = 材质可信，full = 追加光效 */
export type EffectQuality = 'full' | 'standard' | 'calm';

/**
 * 能力档 → 效果档。
 *
 * - high（WebGL2 + 内存/核心充足）→ full
 * - medium（WebGL1）→ standard：材质与构图照给，但不要常驻帧的动效
 * - low / none（省电模式、低端机、软件渲染、无 WebGL）→ calm：**不建 canvas**
 */
export function qualityFromTier(tier: GraphicsTier): EffectQuality {
  switch (tier) {
    case 'high':
      return 'full';
    case 'medium':
      return 'standard';
    default:
      return 'calm';
  }
}

/**
 * 该档位是否允许"停不下来的动画"（相机环绕、扫描线这种每帧都在动的）。
 *
 * 规格 §16.4③：静止场景不烧电。所以只有 full 档能申请常驻帧；
 * standard 档的动效必须是**有限时长**的（跑完自己停 invalidate）。
 */
export function allowsContinuousFrames(quality: EffectQuality): boolean {
  return quality === 'full';
}

/** 是否允许建 WebGL 画布（calm 档一律走 2D 静态替身） */
export function allowsCanvas(quality: EffectQuality): boolean {
  return quality !== 'calm';
}
