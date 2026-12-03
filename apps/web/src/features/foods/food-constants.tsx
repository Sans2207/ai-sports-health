/**
 * 食材模块的共享常量与类型（规格 §3.4 D1）
 *
 * 单位与「食材 → 每 100g 营养」的字段名在这里统一收口，
 * 避免编辑表单、导入向导、菜谱编辑器各写一份。
 */

import type { FoodNutrientPanel } from '@ash/core/nutrition/index';

/* ------------------------------------------------------------------ */
/* 单位换算                                                            */
/* ------------------------------------------------------------------ */

export interface PresetUnit {
  id: number;
  name: string;
}

/**
 * 预设单位表。
 *
 * ⚠️ 说明：接口层目前**没有**「列出单位」的端点（`/api/units` 不存在），
 * 而 `POST /api/foods` 的 conversions 需要真实的 `unitId`。
 * 这里按 `packages/db/src/seed.ts` 里 UNITS 的写入顺序列出 id（自增），
 * 是当前唯一能拿到 unitId 的途径；若以后加了单位接口，改成拉取即可。
 */
export const PRESET_UNITS: PresetUnit[] = [
  { id: 1, name: '克' },
  { id: 2, name: '千克' },
  { id: 3, name: '毫升' },
  { id: 4, name: '碗' },
  { id: 5, name: '勺' },
  { id: 6, name: '茶匙' },
  { id: 7, name: '个' },
  { id: 8, name: '片' },
  { id: 9, name: '杯' },
  { id: 10, name: '份' },
  { id: 11, name: '把' },
  { id: 12, name: '块' },
  { id: 13, name: '盒' },
];

export function unitNameOf(unitId: number | null | undefined): string {
  if (unitId == null) return '';
  return PRESET_UNITS.find((u) => u.id === unitId)?.name ?? `单位 #${unitId}`;
}

/* ------------------------------------------------------------------ */
/* 食材数据形状（页面与接口统一用这一份）                                */
/* ------------------------------------------------------------------ */

export interface FoodNutrition {
  kcal100g: number | null;
  protein100g: number | null;
  fat100g: number | null;
  saturatedFat100g: number | null;
  carbs100g: number | null;
  fiber100g: number | null;
  sugar100g: number | null;
  sodium100g: number | null;
  cholesterol100g: number | null;
}

export interface FoodConversion {
  unitId: number;
  grams: number;
}

export interface FoodItem {
  id: number;
  name: string;
  category: string | null;
  brand: string | null;
  barcode: string | null;
  nutrition: FoodNutrition;
  /**
   * 完整营养面板（维生素 / 矿物质 / 脂肪酸占比等）。
   * 来源为中国食物成分表时才有；手工录入的食材为 null。
   */
  nutrients: FoodNutrientPanel | null;
  /** 外部数据源主键（如 `nlc:371`）；手工录入为 null */
  sourceRef: string | null;
  confidence: string;
  source: string;
  aliases: string[];
  conversions: FoodConversion[];
}

/** 新建食材时提交的表单 */
export interface FoodDraft {
  name: string;
  category: string;
  brand: string;
  barcode: string;
  kcal100g: number;
  protein100g: number;
  fat100g: number;
  carbs100g: number;
  fiber100g: number | null;
  sugar100g: number | null;
  sodium100g: number | null;
  aliases: string[];
  conversions: FoodConversion[];
}

export function emptyFoodNutrition(): FoodNutrition {
  return {
    kcal100g: 0,
    protein100g: 0,
    fat100g: 0,
    saturatedFat100g: null,
    carbs100g: 0,
    fiber100g: null,
    sugar100g: null,
    sodium100g: null,
    cholesterol100g: null,
  };
}

/** 「别名1、别名2」→ 数组 */
export function parseAliasText(text: string): string[] {
  return text
    .split(/[、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
