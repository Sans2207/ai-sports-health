/**
 * NumberStat —— 规格 §11.2「数字规则」与 §11.3 法则 #4 的落地组件
 *
 * 规则（不可妥协）：
 *  - 大字号 + 600/700 字重 + tabular-nums
 *  - **单位与分母永远降一级字号**：`1854` 大 + `千卡` 小 + `/1654` 更小更灰
 *  - 列表内右对齐
 *
 * 所有涉及数字的界面都必须用它，避免出现"数字非等宽、单位与数值同字号"
 * 这类练手特征（§11.8 禁令 #8）。
 *
 * ── 2026-10-19 视觉重构 ────────────────────────────────────────────
 * 数字是这类产品的"主角"，这一轮把它当成排版问题认真做：
 *  ① 新增 `size="lg"` / `size="xl"`：hero 之上再给两档，
 *     用于"一个数字撑起一整张卡"的场合（首页主数、统计页头数）。
 *  ② 数字与单位改为**基线对齐 + 固定间距**（之前靠 gap 凑，不同字号下会飘）。
 *  ③ 新增 `trend`（涨跌）与 `ghost`（描边数字，用于"未达成"的对照）。
 *  ④ 分母支持 `denominatorLabel`，可以写 `/1654 千卡` 而不是一串数字。
 *  ⑤ `animate` 开启时做一个**只跑一次**的进场（CSS，非 rAF）。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export interface NumberStatProps {
  /** 主数值（已格式化的字符串，如 "1854"） */
  value: React.ReactNode;
  /** 单位，降一级字号（如 "千卡"） */
  unit?: React.ReactNode;
  /** 分母/目标，更小更灰（如 "1654"），展示为 `/1654` */
  denominator?: React.ReactNode;
  /** 分母后面跟的单位（如 "千卡"），比分母再浅一级 */
  denominatorLabel?: React.ReactNode;
  /** 数值是否超标（超标时改用危险色，规格 §11.4 极端数值） */
  over?: boolean;
  /**
   * 字号档位：
   *  - xl    --fs-display（舞台级，一屏最多一次）
   *  - hero  --fs-hero（叙事表面主数）
   *  - lg    32–48px（卡片主数）
   *  - num   --fs-num（28–44px，默认）
   *  - sm    24px（列表/次级）
   */
  size?: 'xl' | 'hero' | 'lg' | 'num' | 'sm';
  /** 语义色（摄入绿 / 运动蓝 / 重点紫 / 热量橙） */
  tone?: 'ink' | 'intake' | 'burn' | 'key' | 'kcal' | 'danger';
  /** 指标前的彩色小圆点图例（§11.3 法则 #5） */
  dot?: string;
  /** 上方标签 */
  label?: React.ReactNode;
  /** 标签右侧的补充（如"近 7 天"） */
  labelHint?: React.ReactNode;
  /** 数值旁的涨跌标记（正数向上，负数向下，0 不显示） */
  trend?: number | null;
  /** 涨跌单位（如 "kg"），跟在箭头后面 */
  trendUnit?: string;
  /** 描边数字（不填充），用于"未达成目标"的对照展示 */
  ghost?: boolean;
  /** 进场动画（只跑一次；reduced-motion 下由全局闸门关掉） */
  animate?: boolean;
  className?: string;
  align?: 'left' | 'right';
  /** 数值下方的一行说明（极小字，如"基础代谢 + 运动 − 已吃"） */
  caption?: React.ReactNode;
}

const TONE_CLASS: Record<NonNullable<NumberStatProps['tone']>, string> = {
  ink: 'text-ink',
  intake: 'text-intake',
  burn: 'text-burn',
  key: 'text-key',
  kcal: 'text-kcal',
  danger: 'text-danger',
};

const SIZE_CLASS: Record<NonNullable<NumberStatProps['size']>, string> = {
  xl: 'text-display',
  hero: 'text-hero',
  lg: 'text-[clamp(2rem,5vw,3rem)]',
  num: 'text-num',
  sm: 'text-500',
};

const TRACKING: Record<NonNullable<NumberStatProps['size']>, string> = {
  xl: 'tracking-display',
  hero: 'tracking-hero',
  lg: 'tracking-hero',
  num: 'tracking-tight',
  sm: 'tracking-tight',
};

export function NumberStat({
  value,
  unit,
  denominator,
  denominatorLabel,
  over = false,
  size = 'num',
  tone = 'ink',
  dot,
  label,
  labelHint,
  trend,
  trendUnit,
  ghost = false,
  animate = false,
  className,
  align = 'left',
  caption,
}: NumberStatProps) {
  const trendValue = typeof trend === 'number' && Number.isFinite(trend) ? trend : null;

  return (
    <div className={cn('flex min-w-0 flex-col gap-1', align === 'right' && 'items-end text-right', className)}>
      {label ? (
        <span className="flex items-center gap-1.5 text-100 font-medium text-ink-2">
          {dot ? (
            <span
              aria-hidden
              className="inline-block h-2 w-2 shrink-0 rounded-pill"
              style={{ background: dot }}
            />
          ) : null}
          {label}
          {labelHint ? <span className="font-normal text-ink-3">{labelHint}</span> : null}
        </span>
      ) : null}

      {/* 基线上对齐：数字、单位、分母、涨跌全部 bottom 对齐才是"排过的" */}
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span
          className={cn(
            'tnum font-semibold leading-none',
            SIZE_CLASS[size],
            TRACKING[size],
            ghost ? 'num-ghost' : over ? 'text-danger' : TONE_CLASS[tone],
            animate && 'animate-[enter-scale_var(--d-med)_var(--ease-spring)_both]',
          )}
        >
          {value}
        </span>

        {unit ? (
          <span
            className={cn(
              'font-medium text-ink-2',
              size === 'sm' ? 'text-100' : size === 'num' || size === 'lg' ? 'text-200' : 'text-300',
            )}
          >
            {unit}
          </span>
        ) : null}

        {trendValue != null && trendValue !== 0 ? (
          <span
            className={cn(
              'tnum inline-flex items-baseline gap-0.5 text-100 font-medium',
              trendValue > 0 ? 'text-danger' : 'text-intake',
            )}
            title={trendValue > 0 ? '较上一期上升' : '较上一期下降'}
          >
            <span aria-hidden>{trendValue > 0 ? '↑' : '↓'}</span>
            <span className="sr-only">{trendValue > 0 ? '上升' : '下降'}</span>
            {Math.abs(trendValue).toFixed(1)}
            {trendUnit ? <span className="font-normal text-ink-3">{trendUnit}</span> : null}
          </span>
        ) : null}

        {denominator != null ? (
          <span className="tnum flex items-baseline gap-0.5 text-100 text-ink-3">
            <span aria-hidden>/</span>
            <span>{denominator}</span>
            {denominatorLabel ? <span className="text-ink-3">{denominatorLabel}</span> : null}
          </span>
        ) : null}
      </span>

      {caption ? <span className="text-75 leading-snug text-ink-3">{caption}</span> : null}
    </div>
  );
}
