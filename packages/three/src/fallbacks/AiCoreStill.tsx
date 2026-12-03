'use client';

/**
 * AI 光核的**静态 SVG 替身**（E49）
 * ============================================================================
 * 方案第 940 行：每个 3D 场景必须有静态替身，"同构图、同配色"。
 * 这里把原来只有"降级档才用到"的 DOM 光点提升成一份**独立、可复用的 SVG**，
 * 于是三种时刻看到的是同一张图：
 *   ① 还没进视口 / 还没 idle（E48 门控中） → 这张
 *   ② 弱设备 / 无 WebGL / reduced-motion    → 这张
 *   ③ 关闭 3D 开关                          → 这张
 *
 * 配色不写死：直接调 `aiCorePulse(state, volume, 0)`（**纯函数，零 three 依赖**），
 * 时间传 0 定格在相位 0 —— 与画布版"不常驻出帧"时的画面一致，不会出现"静态一套色、三维一套色"。
 *
 * 为什么用 SVG 而不是 CSS 径向渐变：
 *   · 替身要能被截图比对（E49 的验收方式是"同构图"），SVG 是确定性矢量；
 *   · 渐变中心/半径都是显式数值，改 3D 的观感时能一一对上；
 *   · 不依赖 `border-radius`/`background` 的合成路径，暗色主题下不会因为父级 `overflow`
 *     或 `isolation` 变化而漏底色。
 *
 * ⚠️ 本文件**不许** import three。它会在首屏就渲染（门控的占位），
 * 一旦带进 three.js，E48 省的体积当场还回去。
 */

import * as React from 'react';
import { aiCorePulse, resolveAiCoreState, type AiCoreState } from '../scenes/ai-core.ts';

export interface AiCoreStillProps {
  state?: AiCoreState | string;
  /** 语音包络 0~1（与三维版同一个输入，仅影响亮度/半径） */
  volume?: number;
  /** 光核边长（px）。**必须与三维版一致**，否则替换时会把下面内容顶走 */
  size?: number;
  label: string;
  className?: string;
}

export function AiCoreStill({ state = 'idle', volume = 0, size = 72, label, className }: AiCoreStillProps) {
  // 相位 0：与三维版非连续出帧时的形态对齐
  const pulse = aiCorePulse(resolveAiCoreState(state), volume, 0);
  // 同页可能有多个替身（例如对话里两条状态卡），渐变 id 必须唯一，否则只认第一个的颜色
  const gradientId = React.useId().replace(/:/g, '');

  /*
    空字符串的 label 必须当作"没有 label"处理，不能原样传给 aria-label。

    【为什么】（2026-10-31，axe 实测抓到的 serious 违规）
    `/ai` 页面的调用方为了让光核"只留图、不留可见文字"，
    传了 `label=""`（见 `features/ai/ai-core-card.tsx` 的 `showLabel=false`）。
    但 `aria-label=""` 在无障碍树里**不等于没有标签** —— 它等于
    "这个 role=img 的元素有一个空的可访问名字"，axe 的 `svg-img-alt`
    规则会直接判 serious（读屏念出来是"图像，图像"，毫无信息）。

    正确做法二选一：
      · 有非空 label → 用它当 aria-label，同时渲染下面那行可见文字
      · 否则 → 整个 aria-label 属性都不出现，并给 `aria-hidden`
        让这个纯装饰图形退出无障碍树（旁边有真实标题，读屏不漏信息）

    下面那行 `<p>` 也要跟着不渲染：空 `<p>` 会占掉 `mt-2` 的高度，
    三维替身替换时会造成 CLS 抖动。
  */
  const hasLabel = typeof label === 'string' && label.trim().length > 0;

  return (
    <div className={className}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        role={hasLabel ? 'img' : 'presentation'}
        aria-label={hasLabel ? label : undefined}
        aria-hidden={hasLabel ? undefined : true}
        style={{ display: 'block' }}
      >
        <defs>
          {/* 与画布版同构图：中心 (50,45)，核心亮、边缘退成透明 */}
          <radialGradient id={gradientId} cx="50%" cy="45%" r="50%" fx="50%" fy="45%">
            <stop offset="0%" stopColor={pulse.color} stopOpacity="1" />
            <stop offset="45%" stopColor={pulse.color} stopOpacity="0.55" />
            <stop offset="72%" stopColor={pulse.color} stopOpacity="0" />
            <stop offset="100%" stopColor={pulse.color} stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* 外发光：整块盒子，对应 CSS 版 radial-gradient(...72%) 的范围 */}
        <circle cx="50" cy="45" r="50" fill={`url(#${gradientId})`} opacity={0.45 + 0.45 * pulse.glow} />
        {/* 内核：半径跟随脉冲 scale（三维版是 mesh.scale = radius * pulse.scale） */}
        <circle cx="50" cy="45" r={22 * pulse.scale} fill={pulse.color} opacity={0.22 + 0.3 * pulse.glow} />
      </svg>
      {/* 与三维版同一行标签：保证"静态替身 → 三维"替换时高度不变（CLS=0）。
          没有 label 时整行不渲染 —— 空 <p> 仍会占掉 mt-2 的高度。 */}
      {hasLabel ? <p className="mt-2 text-100 text-ink-3">{label}</p> : null}
    </div>
  );
}

export default AiCoreStill;