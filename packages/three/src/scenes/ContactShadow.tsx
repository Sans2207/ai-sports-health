'use client';

/**
 * B1 · 接地柔影组件（`contact-shadow.ts` 的 React 外壳）
 *
 * 为什么分两个文件：`contact-shadow.ts` 里的计算要能被 `node --test` 直跑，
 * 而 **node 的类型擦除解析不了 JSX** —— 所以凡是有标签的都必须待在 `.tsx`。
 * 这也正好符合本包 README 的「分层原则」：不算坐标系的 → 进 .tsx。
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：`<Canvas>` 内、紧贴主体正下方（S1 哑铃、S3 营养环、S5 曲面都可用）
 *  数据语义：不含业务数据；`radius` 来自主体的接地半径（世界单位）
 *  代价    ：1 个 draw call + 一张 32~512² 的贴图（一次性，挂载时生成一次）
 *  降级替身：拿不到画布（SSR / 无 DOM / 2D 上下文被禁用）→ **返回 null**。
 *            结果是"少了接地影"，画面照样成立，**绝不糊一块黑板**
 */

import * as React from 'react';
import { contactShadowPlan, createContactShadowTexture, type ContactShadowOptions } from '../contact-shadow.ts';
import type { MaterialQuality } from '../richness.ts';

export interface ContactShadowProps extends ContactShadowOptions {
  /** 影面中心（默认贴地：y 由 plan 决定） */
  position?: [number, number, number];
  quality?: MaterialQuality;
  /** 是否渲染（false 时返回 null —— 宿主在低端机上可以自己关掉） */
  enabled?: boolean;
}

export function ContactShadow({ position, enabled = true, ...options }: ContactShadowProps) {
  const planKey = `${options.radius ?? 1}|${options.padding ?? 1.35}|${options.opacity ?? 0.55}|${options.quality ?? 'medium'}|${options.maxTextureSize ?? 512}`;

  // 贴图只生成一次：这是一张静态渐变图，跟着 radius/quality 变就够了
  const texture = React.useMemo(() => (enabled ? createContactShadowTexture(options) : null), [enabled, planKey]);

  // 卸载时释放显存：本包所有资源都是一次性生成的，泄漏会被反复挂载放大
  React.useEffect(() => {
    return () => texture?.dispose();
  }, [texture]);

  const plan = React.useMemo(() => contactShadowPlan(options), [planKey]);

  // 降级替身：没有贴图就什么都不画（不是画一个黑方块）
  if (!enabled || !texture) return null;

  const [x, y, z] = position ?? [0, 0, 0];

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[x, y + plan.y, z]} renderOrder={-1}>
      <planeGeometry args={[plan.planeSize, plan.planeSize]} />
      <meshBasicMaterial
        map={texture}
        // 贴图自带 alpha；这里再乘一道总体不透明度，交给调用方按环境调深浅
        transparent
        opacity={plan.opacity}
        // 影子不写深度也不投影，否则会参与后续遮挡计算，反而多一份开销
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}

export default ContactShadow;
