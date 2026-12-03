/**
 * MetaRow —— 规格 §11.3 法则 #12
 *
 * 「元信息用 `·` 同行串联（`8分钟 · 28千卡`），不换行堆叠」。
 * 列表卡、运动卡片、菜谱行的第二行信息一律用它。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

export interface MetaRowProps {
  /** 元信息片段，null / false / undefined 会被自动跳过 */
  items: Array<React.ReactNode>;
  className?: string;
  /** 分隔符，默认 `·` */
  separator?: React.ReactNode;
}

export function MetaRow({ items, className, separator = '·' }: MetaRowProps) {
  const visible = items.filter((item) => item !== null && item !== undefined && item !== false && item !== '');
  if (visible.length === 0) return null;

  return (
    <p className={cn('flex flex-wrap items-center gap-x-1.5 text-100 text-ink-3', className)}>
      {visible.map((item, index) => (
        <React.Fragment key={index}>
          {index > 0 ? (
            <span aria-hidden className="text-ink-3/60">
              {separator}
            </span>
          ) : null}
          {/* 短标签（"70×19"这类）保持不换行，避免被拆成两行；
              长文案（能力检测说明这种整句）必须允许折行，否则会撑破窄屏
              （实测 /settings 移动端 overflow 到 494px，§18.6 判据 6）。 */}
          <span
            className={
              String(item).length <= 24 ? 'whitespace-nowrap' : 'min-w-0 break-words'
            }
          >
            {item}
          </span>
        </React.Fragment>
      ))}
    </p>
  );
}

/** 带彩色小圆点的图例项（§11.3 法则 #5：每个指标自带彩色小圆点图例） */
export function LegendDot({
  color,
  label,
  value,
  unit,
  className,
}: {
  color: string;
  label: React.ReactNode;
  value?: React.ReactNode;
  unit?: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={cn('flex items-center gap-1.5 text-100 text-ink-2', className)}>
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-pill" style={{ background: color }} />
      <span>{label}</span>
      {value != null ? (
        <span className="tnum font-semibold text-ink">
          {value}
          {unit ? <span className="ml-0.5 text-ink-3">{unit}</span> : null}
        </span>
      ) : null}
    </span>
  );
}
