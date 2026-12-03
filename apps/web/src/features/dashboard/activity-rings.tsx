'use client';

/**
 * ActivityRings —— 首页热量三环的「高级版」。
 *
 * 学 AstroBox 的动效纪律来做：
 *  - 入场：进度弧从 0 扫到目标（只动 stroke-dashoffset，错峰 120ms 一层，读起来像"逐环点亮"）
 *  - 渐变描边 + 同色低透明度轨道（Apple 活力环质感，替代原来的灰色底环）
 *  - 弧端光点：终点一个光晕 + 白芯（入场完成后淡入，不逐帧追位置 → 零动画成本）
 *  - 数字 count-up：rAF 900ms，reduced-motion 直接给终值
 *  - 小元素常驻动画一律不加（这里全部是"一次性"动效，无循环合成层）
 */
import { useEffect, useId, useRef, useState } from 'react';

import { AnimatedNumber } from '@/components/animated-number';

export interface ActivityRingSpec {
  label: string;
  /** 0~1（超过 1 会按满环显示，语义由调用方处理） */
  value: number;
  /** 渐变起点色（CSS 颜色值） */
  from: string;
  /** 渐变终点色 */
  to: string;
}

/** 环扫扫时长。
 *  ⚠️ 1100 → 720（2026-10-31）：原值既不在"六档时长纪律"（120/180/240/320/400/720）里，
 *  也和方案 §5.2 写的 720ms 不符 —— 属于"当年为了对齐数字滚动随手填的数"。
 *  现在开场数字滚动已改由 CSS 负责（见 `animated-number.tsx`），环不再需要等它，
 *  720ms 既合规又更利落。 */
const ENTER_MS = 720;
const STAGGER_MS = 120;

export function ActivityRings({
  rings,
  size = 140,
  stroke = 11,
  gap = 5,
  children,
}: {
  rings: ActivityRingSpec[];
  size?: number;
  stroke?: number;
  gap?: number;
  children?: React.ReactNode;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [entered, setEntered] = useState(false);
  const centerRef = useRef<number | null>(null);

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setEntered(true);
      return;
    }
    // 双 rAF：先渲染「空环」初始帧，下一帧再设目标值，让 transition 有起点
    centerRef.current = requestAnimationFrame(() =>
      requestAnimationFrame(() => setEntered(true)),
    );
    return () => {
      if (centerRef.current != null) cancelAnimationFrame(centerRef.current);
    };
  }, []);

  const outerRadius = (size - stroke) / 2;
  const center = size / 2;

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <defs>
          {rings.map((ring, i) => (
            <linearGradient key={ring.label} id={`agr-${uid}-${i}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={ring.from} />
              <stop offset="100%" stopColor={ring.to} />
            </linearGradient>
          ))}
        </defs>
        {rings.map((ring, i) => {
          const radius = outerRadius - i * (stroke + gap);
          if (radius <= 0) return null;
          const circumference = 2 * Math.PI * radius;
          const filled = Math.min(Math.max(ring.value, 0), 1);
          const offset = entered ? circumference * (1 - filled) : circumference;
          // 弧端点坐标（在旋转 -90° 的坐标系里，0° 就是 12 点方向）
          const angle = 2 * Math.PI * filled;
          const capX = center + radius * Math.cos(angle);
          const capY = center + radius * Math.sin(angle);
          const showCap = entered && filled > 0.02 && filled < 0.995;
          return (
            <g key={ring.label}>
              {/* 轨道：同色低透明度（比灰线高级，也是活力环的做法） */}
              <circle cx={center} cy={center} r={radius} fill="none" stroke={ring.from} strokeOpacity={0.16} strokeWidth={stroke} />
              <circle
                cx={center}
                cy={center}
                r={radius}
                fill="none"
                stroke={`url(#agr-${uid}-${i})`}
                strokeWidth={stroke}
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={offset}
                style={{
                  transition: `stroke-dashoffset ${ENTER_MS}ms cubic-bezier(0.22, 1, 0.36, 1) ${i * STAGGER_MS}ms`,
                }}
              />
              {/* 弧端光点：入场结束后淡入，静态零成本 */}
              <g style={{ opacity: showCap ? 1 : 0, transition: `opacity 400ms ease ${ENTER_MS + i * STAGGER_MS}ms` }}>
                <circle cx={capX} cy={capY} r={stroke * 0.82} fill={ring.to} opacity={0.22} />
                <circle cx={capX} cy={capY} r={stroke * 0.24} fill="#fff" opacity={0.92} />
              </g>
            </g>
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

/**
 * 数字滚动（配合 ActivityRings 使用）。
 *
 * ── 2026-10-22 改造：手写 rAF → GSAP ────────────────────────────────
 * 原实现有两个真实问题（详见 `components/animated-number.tsx` 文件头）：
 *   ① 每帧 `setDisplay()` → 每帧一次 React 重渲染（60fps × 1.1s ≈ 66 次）；
 *   ② `from` 写死为 0 → 记一餐后热量从 1589 变 1200 时，会先归零再往上滚。
 * 现在换成 `AnimatedNumber`：GSAP 直接写 textContent（不过 React 调和），
 * 并从**上一次的终值**继续滚。
 *
 * 保留 `CountUp` 这个导出名与签名，是为了不动调用点（首页 `(app)/page.tsx`
 * 里有两处）。唯一的行为差异是 `duration` 的单位：调用处传毫秒（1100 / 900），
 * 这里换算成秒传下去，语义不变。
 *
 * ── 2026-10-31 新增 `group` ─────────────────────────────────────────
 * 热量结余是四位数（例如 2032），必须与静态渲染的 `formatKcal()` 同口径，
 * 否则滚动结束后会停在 `2032` 而页面别处写 `2,032`。
 * `AnimatedNumber` 的 `group` 与 `lib/utils.ts` 的 `groupDigits()`
 * 用**同一条正则**，所以「滚动终帧」与「静态值」保证一字不差。
 */
export function CountUp({
  value,
  duration = 900,
  suffix = '',
  group = false,
}: {
  value: number;
  duration?: number;
  suffix?: string;
  /** 千分位分组（热量这类四位数传 true） */
  group?: boolean;
}) {
  return <AnimatedNumber value={value} duration={duration / 1000} suffix={suffix} group={group} />;
}
