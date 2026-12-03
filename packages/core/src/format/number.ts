/**
 * 数字与统计展示格式化
 *
 * 对齐规格 11.2 数字规则与 11.3 法则 #4：
 * 「单位与分母永远降一级字号」（大数字 + 小单位 + 更小更灰的 /分母），
 * 因此这里提供 `formatStatParts`，把一段数字拆成可直接渲染的三段结构。
 */

import { round } from '../units/units.ts';

/** 千分位 */
export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return '--';
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** 热量：`1854` */
export function formatKcal(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '--';
  return formatNumber(Math.round(value));
}

/** 体重：一位小数 */
export function formatWeightKg(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '--';
  return formatNumber(value, digits);
}

/** 百分比：输入 0.42 → `42%` */
export function formatPercent(ratio: number | null | undefined, digits = 0): string {
  if (ratio == null || !Number.isFinite(ratio)) return '--';
  return `${formatNumber(ratio * 100, digits)}%`;
}

/** 带符号的变化量（用于体重变化、缺口）：`+0.3` / `−0.35` */
export function formatDelta(value: number | null | undefined, digits = 2, unit = ''): string {
  if (value == null || !Number.isFinite(value)) return '--';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${formatNumber(Math.abs(value), digits)}${unit}`;
}

/**
 * 大数字三段式：值 / 单位 / 分母。
 * UI 侧渲染建议：
 *   <span class="text-[--fs-num] font-semibold tabular-nums">{value}</span>
 *   <span class="text-[--fs-200] text-[--c-ink-2]">{unit}</span>
 *   <span class="text-[--fs-100] text-[--c-ink-3]">/{target}</span>
 */
export interface StatParts {
  value: string;
  unit?: string;
  /** 分母（目标值），展示为 `/1654` */
  denominator?: string;
  /** 数值是否超标（UI 可切色） */
  over: boolean;
}

export interface StatPartsInput {
  value: number | null | undefined;
  unit?: string;
  target?: number | null;
  digits?: number;
}

/** 组装展示用三段式 */
export function formatStatParts(input: StatPartsInput): StatParts {
  const digits = input.digits ?? 0;
  const value = input.value;
  const parts: StatParts = {
    value: value == null || !Number.isFinite(value) ? '--' : formatNumber(Math.round(value * 10 ** digits) / 10 ** digits, digits),
    over: false,
  };
  if (input.unit) parts.unit = input.unit;
  if (input.target != null && Number.isFinite(input.target)) {
    parts.denominator = formatNumber(Math.round(input.target * 10 ** digits) / 10 ** digits, digits);
    parts.over = value != null && Number.isFinite(value) && value > input.target;
  }
  return parts;
}

/** 吨位/容量展示（训练容量）：保留 1 位小数 */
export function formatTons(kg: number | null | undefined): string {
  if (kg == null || !Number.isFinite(kg) || kg <= 0) return '0';
  return formatNumber(round(kg / 1000, 1), 1);
}

/** 截断长文本（仅在严禁换行的场景用；规格 11.4 要求优先减少信息项而非截断） */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** 视角友好的距离展示：`5.03 km` / `0 km` */
export function formatDistanceKm(km: number | null | undefined, digits = 2): string {
  if (km == null || !Number.isFinite(km) || km <= 0) return '--';
  return `${formatNumber(km, digits)}`;
}

/** 睡眠时长：`7 小时 32 分` */
export function formatSleep(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return '--';
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
}
