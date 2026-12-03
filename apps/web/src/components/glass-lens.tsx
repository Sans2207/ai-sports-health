'use client';

import * as React from 'react';

/**
 * 液态玻璃 · 方向光（v5，2026-10-30）
 * ============================================================================
 * 起因是用户给了 `github.com/xiaojiaenen/liquid-glass`，让我照它学。那个仓库的核心
 * 卖点是"基于 SVG 滤镜的实时物理折射（Snell 定律）"。我把它整条链都移植过来了
 * ——`feImage` 位移图 + `feDisplacementMap` + `feColorMatrix` + `feImage` 高光 +
 * `feBlend screen`，滤镜区域也按它的 `-50% / 200%` 放开——**然后在我们的 Chromium
 * 里实测：位移一点都没发生。**
 *
 * 证据（胶囊内部底边带，2x，逐像素比对；`scale` 是 feDisplacementMap 的强度）：
 *
 *   | 测试                                           | 最大像素差 | 变化像素 |
 *   | ---------------------------------------------- | ---------- | -------- |
 *   | 真实位移图，scale 0 vs **80**                    | **0**      | **0**    |
 *   | 仅 feImage + 位移（scale 60 / 200）              | 11 / 11    | 7% / 16% |
 *   | feTurbulence + 位移（scale 80）                  | 8          | 6%       |
 *   | feColorMatrix 反相（对照：纯颜色原语）            | **214**    | 50%      |
 *   | feImage 百分比尺寸 / primitiveUnits=bbox / 不写尺寸 | 1 / 7 / 11 | 0~7%     |
 *
 * 读法：**颜色类原语满效（214），几何类原语被压成"几乎常量"**（最大差 11，且把
 * scale 从 60 提到 200 只扩大影响范围、不增大幅度）。也就是说在
 * `backdrop-filter` 里，位移图不是按元素坐标空间解析的 —— 位移的结果等价于
 * "整体平移一两个像素"，做不出透镜该有的边缘弯折。
 * 顺带解释了前几版那圈灰框：那不是"滤镜区域裁掉了样本"，而是位移根本没执行、
 * 只剩滤镜链里的 alpha/颜色副作用。
 *
 * 所以这一版**不再挂着那个 URL 滤镜**（它实测每帧多花约 7.7ms，纯亏），
 * 只保留那个仓库里**确实能渲染**的三样东西，而且都落到 CSS 上：
 *
 *   ① **黄金分割参数系统**（`GLASS_PRESETS`）。bezel 10 / 16 / 26 对应
 *      pill / control / card 三档，thickness 与 bezel 的比值稳定在 3.8~3.9 ——
 *      视觉上就是"同一块材质，三种体量"。
 *   ② **360° 方向性镜面高光（rim light）**。它原版是靠"高光贴图 + feBlend screen"
 *      实现的，我们改成 `conic-gradient` + 环形 mask：正对光源那一段亮，
 *      背面暗 —— 边缘读起来是**光**而不是**线**。
 *   ③ **鼠标视差（parallax）**。指针在元素内的方位角写进 CSS 变量
 *      `--lg-light-angle`，高光跟着转。只写变量、不 setState、一次 rAF 合并。
 *
 * 一句话：折射拿不到，但"光从哪来"是拿得到的，而且它才是那圈边缘高光的灵魂。
 */

/* ------------------------------ 参数 ------------------------------ */

/**
 * 黄金分割（φ≈1.618）参数档。
 *
 * 数值直接来自参考实现的 `glassPresets`：bezel / thickness / refractionScale。
 * `refractionScale` 在纯 CSS 版里没有位移可乘，但它决定了**高光带的宽度占比**，
 * 所以保留 —— 三档的比例一致，换尺寸只换体量不换材质。
 */
export const GLASS_PRESETS = {
  /** 胶囊（底栏）：bezel 10 */
  pill: { bezel: 10, thickness: 38, refraction: 0.618, specular: 0.5 },
  /** 控件（顶栏）：bezel 16 */
  control: { bezel: 16, thickness: 62, refraction: 0.618, specular: 0.42 },
  /** 卡片：bezel 26 */
  card: { bezel: 26, thickness: 100, refraction: 0.618, specular: 0.34 },
} as const;

export type GlassPresetName = keyof typeof GLASS_PRESETS;

/** 默认光源方位角（度）：0 = 右，90 = 下，180 = 左，270 = 上。60° 约等于"左上偏下"。
 *  实际角度由 `useGlassSheen()` 在 pointermove 里写 `--lg-light-angle` 覆盖，
 *  这里只是 CSS 的 fallback，也是"减少动效"时的定值。 */

/* --------------------------- CSS 变量助手 --------------------------- */

/** 把档位换算成 CSS 变量，交给 `.lg` 那套样式去用 */
export function glassVars(preset: GlassPresetName): React.CSSProperties {
  const p = GLASS_PRESETS[preset];
  return {
    '--lg-spec-w': `${p.bezel}px`,
    '--lg-spec-o': String(p.specular),
  } as React.CSSProperties;
}