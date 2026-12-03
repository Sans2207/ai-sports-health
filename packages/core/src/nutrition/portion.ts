/**
 * 份量与分数换算（规格 4.9.6 `use-fraction.ts` / `use-scaled-amount.ts` 移植）
 *
 * 中式菜谱里「半碗」「1/4 勺」远多于「0.25 碗」，因此展示层需要分数化。
 * 内部一律存小数点数值，只在展示时转分数。
 */

import { round, safeDivide } from '../units/units.ts';

/** 常用分数分母（按精度需求排序，取第一个能整除的） */
const COMMON_DENOMINATORS = [2, 3, 4, 8, 6, 5, 10, 16] as const;

export interface FractionParts {
  /** 整数部分 */
  whole: number;
  /** 真分数分子（0 表示无分数部分） */
  numerator: number;
  /** 真分数分母 */
  denominator: number;
  /** 是否成功表示为分数（false 时表示回退为小数文本） */
  exact: boolean;
}

/**
 * 把正小数拆成带分数。
 * @param precision 容差，默认 0.01
 */
export function toFraction(value: number, precision = 0.01): FractionParts {
  if (!Number.isFinite(value) || value <= 0) {
    return { whole: 0, numerator: 0, denominator: 1, exact: false };
  }

  const whole = Math.floor(value + 1e-9);
  const frac = value - whole;

  if (frac < precision) {
    return { whole, numerator: 0, denominator: 1, exact: true };
  }
  if (1 - frac < precision) {
    return { whole: whole + 1, numerator: 0, denominator: 1, exact: true };
  }

  for (const denominator of COMMON_DENOMINATORS) {
    const numerator = Math.round(frac * denominator);
    if (numerator === 0 || numerator >= denominator) continue;
    if (Math.abs(frac - numerator / denominator) <= precision) {
      // 约分
      const g = gcd(numerator, denominator);
      return { whole, numerator: numerator / g, denominator: denominator / g, exact: true };
    }
  }

  return { whole, numerator: 0, denominator: 1, exact: false };
}

/** 最大公约数 */
export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * 数值 → 展示文案。
 * `1.5` → `"1 1/2"`；`0.5` → `"1/2"`；`0.333…` → `"1/3"`；无法分数化则回退小数。
 */
export function formatQuantity(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '';
  if (value === 0) return '0';

  const { whole, numerator, denominator, exact } = toFraction(value);

  if (!exact) {
    // 去掉多余的 0：2.50 → 2.5
    return String(round(value, 2));
  }

  if (numerator === 0) return String(whole);
  if (whole === 0) return `${numerator}/${denominator}`;
  return `${whole} ${numerator}/${denominator}`;
}

/**
 * 解析用户输入的份量文本：支持 `1.5` / `1/2` / `1 1/2` / `半`。
 * 返回 null 表示无法解析（保留原文即可，如「适量」）。
 */
export function parseQuantity(input: string): number | null {
  const raw = input.trim();
  if (raw === '') return null;

  const cnMap: Record<string, number> = {
    半: 0.5,
    一小: 1,
    一: 1,
    两: 2,
    二: 2,
    三: 3,
    四: 4,
    五: 5,
  };
  if (raw in cnMap) return cnMap[raw]!;

  // 带分数 1 1/2
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if (mixed) {
    const [, whole, num, den] = mixed;
    const d = Number(den);
    if (d === 0) return null;
    return Number(whole) + Number(num) / d;
  }

  // 纯分数 1/2
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(raw);
  if (frac) {
    const [, num, den] = frac;
    const d = Number(den);
    if (d === 0) return null;
    return Number(num) / d;
  }

  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * 用量的可读文本：数量 + 单位 + 食材名（规格 11.3 法则 #12 元信息同行串联）。
 * 数量缺失时返回 `"食材名 适量"`。
 */
export function formatIngredientLine(
  quantity: number | null | undefined,
  unitName: string | null | undefined,
  foodName: string | null | undefined,
  fallbackText?: string | null,
): string {
  const name = foodName?.trim() || fallbackText?.trim() || '未命名食材';
  if (quantity == null || !Number.isFinite(quantity)) return `${name} 适量`;
  const q = formatQuantity(quantity);
  return unitName ? `${q} ${unitName} ${name}` : `${q} ${name}`;
}

/** 按每份用量换算「一份需要多少克」；无法换算返回 null */
export function gramsPerServing(totalGrams: number, servings: number): number | null {
  return safeDivide(totalGrams, servings > 0 ? servings : 1);
}
