'use client';

/**
 * ⛔ 这一行 `'use client'` 不能删（2026-10-30 加，Lead 修的线上级回归）。
 *
 * E31「环从 12 点扫一圈」在 162/164 行引入了 `React.useState` + `React.useEffect`（双 rAF 驱动
 * `stroke-dashoffset`）。但本文件此前是**服务端可渲染**的纯 SVG 组件，没有 `'use client'`。
 * 于是它被 Server Component 引用时，React 在服务端 dispatcher 下拿到的是空钩子表 →
 * **运行时报 `av.useState is not a function`**，整页 SSR 抛错、落错误边界。
 *
 * 更阴的地方：**`tsc` 与 `next build` 都不会报错**（类型没问题、编译也通过），
 * 而且页面 HTTP 仍是 200 —— 只有看服务端日志或用浏览器打开才发现是错误页。
 * 同期它还让首屏 chunk 统计掉了 80 KB（错误页的客户端图更小），
 * 差点让我们把一个坏构建当成"预算大幅达标"发出去。
 *
 * 教训：往 `packages/ui` 里加 hook 的代价不只是一个 import，而是**整个模块变成客户端模块**。
 * 如果将来要让它回到服务端，正确做法是把动画拆成一个独立的 `<RingSweep>` 客户端组件，
 * 而不是删掉这一行。
 */

/**
 * 进度三件套（规格 §11.3 法则 #6）
 *
 * 环形（带起点圆点）/ 细条（2–4px 圆角）/ 折线（虚线网格 + 实心点 + 虚线预测）
 *
 * 环形与细条都用**纯 SVG stroke-dasharray** 实现，零依赖
 * （对应规格 §4.8.4：FitTrackee `DonutChart.vue` 几乎可逐行翻译，用于宏量占比）。
 * 折线图由 recharts 负责（见 apps/web 的统计图表组件）。
 *
 * 极端数值处理（规格 §11.4）：completion 超过 1 时环不溢出（超出的部分用危险色覆盖）。
 *
 * ── 2026-10-19 视觉重构 ────────────────────────────────────────────
 * ① Progress 支持**渐变填充**（`gradient` 渐变条）：一条纯色进度条是"能用"，
 *    一条带高光扫过的渐变条才是"设计过的"。渐变用 CSS 变量，深色主题自动跟随。
 * ② Progress 支持 `size`（细/中/粗），并加"超出阈值时进度条尾部转红"。
 * ③ ProgressRing 支持渐变描边（`gradient`）与**端点光点**（endCap）：
 *    端点光点 = 环的"读数指针"，比单纯的弧更值得看。
 * ④ ProgressRing 支持 `trackTone`：底环不再是死灰线，而是同色低透明度
 *    （Apple 活力环的做法：读作"未完成的部分也是这个指标的"）。
 * ⑤ 新增 `SegmentedBar`：分段条（心率区间、宏量构成这种"构成型"数据）。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

/* ================================================================== */
/* 细进度条                                                            */
/* ================================================================== */

const TONE_VAR: Record<string, string> = {
  accent: 'var(--c-accent-2)',
  intake: 'var(--c-intake)',
  burn: 'var(--c-burn)',
  kcal: 'var(--c-kcal)',
  key: 'var(--c-key)',
  danger: 'var(--c-danger)',
};

export function Progress({
  /** 0~1，可超过 1 */
  value,
  tone = 'accent',
  className,
  label,
  /** 渐变：从 tone 色到更亮的一端（品牌感）；关闭则纯色 */
  gradient = true,
  /** 粗细：细 4px / 中 6px / 粗 8px */
  size = 'thin',
  /** 顶部高光（让条看起来"有厚度"） */
  sheen = true,
  /**
   * 轨道底色。默认跟随浅色主题的 --c-line-soft；
   * **深色卡片里必须显式传**（例如 `rgba(255,255,255,0.12)`），
   * 否则浅色轨道会在深底上读成一条刺眼的白线 —— 这是首页主卡踩过的坑。
   * 传 `'currentColor'` 时由 CSS 的 color 决定，配合 opacity 用。
   */
  track = 'var(--c-line-soft)',
  /** 自定义填充（覆盖 tone/gradient，用于品牌渐变脊） */
  fill,
}: {
  value: number;
  tone?: 'accent' | 'intake' | 'burn' | 'kcal' | 'danger' | 'key';
  className?: string;
  label?: string;
  gradient?: boolean;
  size?: 'thin' | 'md' | 'thick';
  sheen?: boolean;
  track?: string;
  fill?: string;
}) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  const pct = Math.min(safe, 1) * 100;
  const over = safe > 1;

  const color = over ? TONE_VAR.danger : TONE_VAR[tone] ?? TONE_VAR.accent;
  const heightClass = size === 'thin' ? 'h-1' : size === 'md' ? 'h-1.5' : 'h-2';

  const background =
    fill ??
    (gradient
      ? `linear-gradient(90deg, color-mix(in srgb, ${color} 62%, transparent), ${color})`
      : color);

  return (
    <div
      className={cn('relative w-full overflow-hidden rounded-pill', heightClass, className)}
      style={{ background: track }}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      aria-label={label}
    >
      <div
        className="relative h-full rounded-pill transition-[width] duration-slow ease-cinema"
        style={{ width: `${pct}%`, background }}
      >
        {/* 顶部高光：一条 1px 的白色内线，让进度条"立"起来 */}
        {sheen ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-px rounded-pill bg-white/40"
          />
        ) : null}
      </div>
    </div>
  );
}

/* ================================================================== */
/* 环形进度                                                            */
/* ================================================================== */

export interface ProgressRingProps {
  /** 0~1，可超过 1（超出时用危险色画出超额部分） */
  value: number;
  /** 尺寸（px） */
  size?: number;
  /** 线宽（px） */
  stroke?: number;
  /** 环颜色，默认重点紫 */
  color?: string;
  /** 显示在环中央的内容（一般传 <NumberStat /> 或纯数字） */
  children?: React.ReactNode;
  /** 起点圆点（§11.3 法则 #6：环形带起点圆点） */
  showStartDot?: boolean;
  /** 终点光点（环的"读数指针"） */
  showEndCap?: boolean;
  /** 渐变：描边从 color 到更亮的一端 */
  gradient?: boolean;
  /** 底环用同色低透明度（Apple 活力环），false 则用灰线 */
  trackTone?: boolean;
  className?: string;
  /** 无障碍标签 */
  label?: string;
  /** 内圈再套一层极细的装饰环（让环看起来"有做工"） */
  innerRing?: boolean;
  /**
   * E31：挂载时从 12 点顺时针扫到目标值（默认开）。
   *
   * 实现是**一次性的 stroke-dashoffset 过渡**（`--d-cinema` 720ms），
   * 不是每帧 JS，也没有 `getTotalLength()` —— 弧长本来就知道（2πr），
   * 首帧把偏移设成整圈周长、下一帧再放回目标值，浏览器自己补中间帧。
   *
   * 传 `false` 就是改版前的行为（直接出现在目标角度）。
   * `prefers-reduced-motion: reduce` 下自动按 `false` 处理。
   */
  animate?: boolean;
}

/**
 * 环的扫入状态：`false` 表示"还没开始扫"。
 *
 * 为什么需要两帧：React 把首帧提交到 DOM 之后，如果同一个 tick 里就把偏移改成
 * 目标值，浏览器看到的只是"最终样式"，过渡不会发生。`requestAnimationFrame`
 * 嵌套一次可以保证"整圈偏移"这一帧真的上屏了，第二帧再改才是过渡。
 *
 * 首帧与 SSR 输出都是"未扫"状态（偏移 = 整圈），因此不会出现 hydration 不一致；
 * 客户端渲染（`animate=false`）或用户要求减少动效时一句 `setSwept(true)` 直接给终态。
 */
function useRingSweep(animate: boolean): boolean {
  const [swept, setSwept] = React.useState(!animate);

  React.useEffect(() => {
    if (!animate) {
      setSwept(true);
      return;
    }
    const reduce =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      setSwept(true);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setSwept(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      if (inner) window.cancelAnimationFrame(inner);
    };
  }, [animate]);

  return swept;
}

export function ProgressRing({
  value,
  size = 132,
  stroke = 10,
  color = 'var(--c-key)',
  children,
  showStartDot = true,
  showEndCap = false,
  gradient = false,
  trackTone = false,
  className,
  label,
  innerRing = false,
  animate = true,
}: ProgressRingProps) {
  const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const filled = Math.min(safe, 1);
  const overshoot = Math.max(0, safe - 1);
  const swept = useRingSweep(animate);

  const center = size / 2;
  // 起点在 12 点方向：-90°
  const startX = center;
  const startY = center - radius;

  // 终点坐标（用于光点）：角度从 -90° 顺时针
  const angle = -Math.PI / 2 + 2 * Math.PI * filled;
  const endX = center + radius * Math.cos(angle);
  const endY = center + radius * Math.sin(angle);

  const gradientId = React.useId().replace(/[^a-zA-Z0-9]/g, '');
  const strokeColor = gradient ? `url(#ring-grad-${gradientId})` : color;

  return (
    <div
      className={cn('relative inline-flex items-center justify-center', className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={label}
    >
      <svg width={size} height={size} className="-rotate-90">
        {gradient ? (
          <defs>
            <linearGradient id={`ring-grad-${gradientId}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.55" />
              <stop offset="100%" stopColor={color} />
            </linearGradient>
          </defs>
        ) : null}

        {/* 底环 */}
        <circle
          className="fx-ring__track"
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={trackTone ? color : 'var(--c-line)'}
          strokeOpacity={trackTone ? 0.14 : 1}
          strokeWidth={stroke}
        />
        {/* 进度弧：未扫入时偏移 = 整圈（看不见），扫入后过渡到目标值 */}
        <circle
          className={cn(
            'fx-ring__arc transition-[stroke-dashoffset] ease-cinema',
            animate ? 'duration-cinema' : 'duration-slow',
          )}
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={swept ? circumference * (1 - filled) : circumference}
        />
        {/* 超额部分（>100%）用危险色覆盖，直观看到"超了"；同样等扫完再出现 */}
        {overshoot > 0 && swept ? (
          <circle
            className="fx-ring__over"
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="var(--c-danger)"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - Math.min(overshoot, 1))}
          />
        ) : null}

        {/* 内圈装饰极细环 */}
        {innerRing ? (
          <circle
            cx={center}
            cy={center}
            r={Math.max(radius - stroke * 1.15, 2)}
            fill="none"
            stroke="var(--c-line)"
            strokeOpacity={0.55}
            strokeWidth={1}
          />
        ) : null}
      </svg>

      {/* 起点圆点 */}
      {showStartDot ? (
        <span
          aria-hidden
          className="absolute rounded-pill"
          style={{
            width: stroke * 0.7,
            height: stroke * 0.7,
            left: startX - (stroke * 0.7) / 2,
            top: startY - (stroke * 0.7) / 2,
            background: color,
          }}
        />
      ) : null}

      {/* 终点光点：光晕 + 白芯（环的"读数指针"）。扫入期间不出现，扫到位再淡入 */}
      {showEndCap && filled > 0.02 && swept ? (
        <span
          aria-hidden
          className="absolute"
          style={{ left: endX, top: endY, transform: 'translate(-50%, -50%)' }}
        >
          <span
            className="absolute rounded-pill"
            style={{
              width: stroke * 1.9,
              height: stroke * 1.9,
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              background: `radial-gradient(closest-side, ${color}, transparent)`,
              opacity: 0.55,
              filter: 'blur(0.5px)',
            }}
          />
          <span
            className="relative block rounded-pill bg-white"
            style={{ width: stroke * 0.42, height: stroke * 0.42 }}
          />
        </span>
      ) : null}

      {/* 中央内容（不参与旋转） */}
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

/* ================================================================== */
/* 分段条（构成型数据）                                                  */
/* ================================================================== */

export interface Segment {
  /** 占比 0~1（调用方负责归一化） */
  ratio: number;
  color: string;
  label: string;
}

/**
 * 分段条：把"构成"画成一条连续色带。
 *
 * 与 Progress 的区别：Progress 回答"完成了多少"，SegmentedBar 回答"由什么构成"。
 * 用于心率区间分布、宏量供能比这类数据。
 */
export function SegmentedBar({
  segments,
  className,
  size = 'md',
  /** 段与段之间留 2px 空隙（读作"离散的段"） */
  separated = true,
  label,
  /** 轨道底色；深色卡片里必须显式传浅色半透明 */
  track = 'var(--c-line-soft)',
}: {
  segments: Segment[];
  className?: string;
  size?: 'thin' | 'md' | 'thick';
  separated?: boolean;
  label?: string;
  track?: string;
}) {
  const total = segments.reduce((sum, segment) => sum + (Number.isFinite(segment.ratio) ? Math.max(0, segment.ratio) : 0), 0);
  const heightClass = size === 'thin' ? 'h-1.5' : size === 'md' ? 'h-2.5' : 'h-4';

  if (total <= 0) {
    return (
      <div
        className={cn('w-full rounded-pill', heightClass, className)}
        style={{ background: track }}
        role="img"
        aria-label={label ?? '暂无数据'}
      />
    );
  }

  return (
    <div
      className={cn('flex w-full overflow-hidden rounded-pill', heightClass, className)}
      style={{ gap: separated ? 2 : 0 }}
      role="img"
      aria-label={label}
    >
      {segments.map((segment) => {
        const ratio = Math.max(0, Number.isFinite(segment.ratio) ? segment.ratio : 0) / total;
        if (ratio <= 0) return null;
        return (
          <span
            key={segment.label}
            className="h-full first:rounded-l-pill last:rounded-r-pill"
            style={{
              flexGrow: ratio,
              flexBasis: 0,
              background: `linear-gradient(180deg, color-mix(in srgb, ${segment.color} 82%, white 18%), ${segment.color})`,
            }}
            title={`${segment.label} ${Math.round(ratio * 100)}%`}
          />
        );
      })}
    </div>
  );
}

