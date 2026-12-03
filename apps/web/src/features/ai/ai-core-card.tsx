'use client';

/**
 * S12 · AI 光核的宿主接线（规格 §19.3 S12、「AI /ai」行）
 *
 * 这一层只做四件事，**不含任何效果实现**（实现都在 `@ash/three`）：
 *  ① 定档：客户端探测能力 → full / standard / calm
 *  ② 生成语音包络：浏览器 TTS **不暴露实时音量**，用两个不同频率的正弦
 *     叠一个"语音包络"近似它（`useVoiceVolume`）
 *  ③ **门控加载（E48）**：进视口 + idle 之后才渲染三维版 → 才请求 three.js。
 *     光核在页面首屏最顶上，没有这层门控的话等于"打开 /ai 就拉 600 KB"。
 *  ④ **静态替身（E49）**：还没进视口 / 弱设备 / reduced-motion / 关掉 3D，
 *     四种时刻看到的都是同一张 `<AiCoreStill>`（同构图同配色的 SVG，见 `@ash/three/still/ai-core`）。
 *
 * 挂载点：`features/ai/ai-chat-panel.tsx` 顶部状态卡（该页唯一的主角效果）。
 *
 * ⚠️ 2026-10-30 修正（E48 收口）：
 *   原来这里 `import('@ash/three/client')`。那个入口**静态 import 了全部 14 个场景**
 *   （DumbbellProgress3D / PlateRack / PotPortal / RouteRibbon3D …），
 *   于是"只想画一个 72px 光核"会顺带下载整个 3D 场景库。
 *   现在改成深引 `@ash/three/scenes/ai-core`：只拉 AiCoreOrb + three 内核。
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import {
  aiCoreLabel,
  aiCorePulse,
  detectCapability,
  is3dEnabled,
  prefersReducedMotion,
  resolveAiCoreState,
  resolveRichness,
  type AiCoreState,
  type RichnessTier,
} from '@ash/three';
import { Lazy3D } from '@ash/three/lazy';
import { AiCoreStill } from '@ash/three/still/ai-core';

/**
 * 三维版光核：只有"门控放行 + 非 calm 档"才会被渲染 → 才会下载。
 * 没有 `loading`：加载中的那几十毫秒由 `<Lazy3D>` 的 `minHeight` 占着，
 * 不会塌陷、也不会闪一块空白骨架。
 */
const AiCoreOrb3D = dynamic(() => import('@ash/three/scenes/ai-core').then((mod) => mod.AiCoreOrb), {
  ssr: false,
});

/**
 * 标签那一行的高度：`mt-2`(8px) + `text-100` 的行高(≈18px)。
 * 三维版和静态替身都会渲染这行字，所以它必须被算进预留盒子里，
 * 否则"静态 → 三维"替换时下面内容会被顶一下（CLS）。
 */
const LABEL_BLOCK = 26;

export interface AiCoreCardProps {
  /** 对话状态：busy → thinking；tts.speaking → speaking；否则 idle */
  state?: AiCoreState | string;
  /** 是否正在语音播报（决定要不要生成语音包络） */
  speaking?: boolean;
  /** 光核边长（px） */
  size?: number;
  className?: string;
  /**
   * 是否在光核下方显示状态文字（默认 false）。
   *
   * ── 为什么默认关掉（2026-10-31 文案审查）──────────────────────────
   * `AiCoreStill` 把 `label`（`aiCoreLabel()` 的产物，如「AI 助手待机中」）
   * **同时**用作 SVG 的 aria-label 和下方可见那一行文字。
   * 而 `@ash/three` 是禁改区，无法让它"只在屏幕外读、不在屏幕上显示"。
   *
   * 于是 `/ai` 顶部那张卡上出现了三份同义信息：
   *   页面标题「AI 助手」+ 光核可见文字「AI 助手待机中」+ 右侧 Badge「就绪」。
   * 三者说的是同一件事（当前处于空闲态），纯属重复。
   *
   * 现在由调用方传 `false`：光核只留图（aria-label 仍在，读屏用户照旧能听到状态），
   * 状态由旁边那个 Badge 独家承担 —— **同一信息只有一个可见出口**。
   * 想恢复旧观感传 `true` 即可。
   */
  showLabel?: boolean;
}

/**
 * 把「AI 助手待机中」压成「待机中」。
 *
 * 为什么不在 `@ash/three` 里改：那是禁改区，且 `aiCoreLabel()` 的文案
 * 被 `packages/three/test/b4.test.ts:237-243` 用 `assert.equal` 逐字锁死
 * （它服务的是**读屏语境**，带上主语「AI 助手」在屏幕阅读器里是必要的）。
 * 页面上的可见文字不需要主语——上下文已经说明这是 AI 页面。
 * 所以在宿主层去掉前缀，两边各取所需。
 */
function visibleStateLabel(label: string): string {
  return label.replace(/^AI\s*助手\s*/u, '').trim() || label;
}

export function AiCoreCard({
  state,
  speaking = false,
  size = 72,
  className,
  showLabel = false,
}: AiCoreCardProps) {
  const resolved = resolveAiCoreState(state);
  const volume = useVoiceVolume(speaking);
  const label = aiCoreLabel(resolved, volume);

  // 定档：客户端探测一次（SSR 一律 standard，避免水合不一致）
  const [tier, setTier] = React.useState<RichnessTier>('standard');
  React.useEffect(() => {
    const capability = detectCapability();
    setTier(
      resolveRichness({
        flagOn: is3dEnabled(),
        tier: capability.tier,
        reducedMotion: prefersReducedMotion(),
      }),
    );
  }, []);

  // 静态替身：calm 档（弱设备 / 无 WebGL / reduced-motion / 关了 3D）**不加载 three.js**
  //
  // showLabel=false 时把 label 传成空串：`AiCoreStill` 会把空串渲染成一个空 <p>，
  // 因此外层的 height 也要跟着减掉那一行（LABEL_BLOCK），否则光核下面会留一段空白。
  const visible = showLabel ? visibleStateLabel(label) : '';
  const still = <AiCoreStill state={resolved} volume={volume} size={size} label={visible} />;

  if (tier === 'calm') return <div className={className}>{still}</div>;

  return (
    <Lazy3D
      className={className}
      width={size}
      height={size + (showLabel ? LABEL_BLOCK : 0)}
      /* E49：加载前的替身与三维版同构同色，且已被上面的 minHeight 占了位 */
      placeholder={still}
    >
      <AiCoreOrb3D state={resolved} volume={volume} quality={tier} size={size} label={visible} />
    </Lazy3D>
  );
}

/**
 * 语音包络（近似值，不是真实测量）。
 *
 * 为什么近似：`SpeechSynthesisUtterance` 在主流浏览器里**没有**实时音量接口，
 * 而规格 §19.3 S12 要的是"语音播放时随音量起伏"。取两个互质频率的正弦取绝对值
 * 叠加，听起来像"有音节在响"，比恒定幅度更像在说话。
 * 90ms 一拍 ≈ 11fps：光核的脉动在着色器里算，CPU 只需要喂音量。
 */
function useVoiceVolume(active: boolean): number {
  const [volume, setVolume] = React.useState(0);

  React.useEffect(() => {
    if (!active) {
      setVolume(0);
      return;
    }
    const started = performance.now();
    const timer = window.setInterval(() => {
      const t = (performance.now() - started) / 1000;
      const envelope = Math.abs(Math.sin(t * 5.2)) * 0.65 + Math.abs(Math.sin(t * 11.7 + 1.3)) * 0.35;
      setVolume(Math.min(1, Math.max(0, envelope)));
    }, 90);
    return () => window.clearInterval(timer);
  }, [active]);

  return volume;
}

export default AiCoreCard;