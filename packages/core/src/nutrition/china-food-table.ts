/**
 * 中国食物成分表查询平台（nlc.chinanutri.cn/fq/）行解析器
 *
 * 站点用 `POST FoodInfoQueryAction!queryFoodInfoList.do` 返回 JSON，
 * 每一行是**固定 36 列**的字符串数组（值带单位后缀，如 `95kJ` / `0.9g` / `20.0μg`）。
 * 本文件只做「一行 → 领域形状」的纯映射，HTTP 与写库在
 * packages/db/scripts/import-china-food-table.ts。
 *
 * 放 core 的原因：映射要用 nutrition/food-panel.ts 的字典，且这里全是纯函数，能直接单测——
 * 而这一层最容易「看起来对但其实错」，比如：
 *   · 能量列的单位是 **kJ**，必须换算成 kcal 才能进 `Food.kcal100g`
 *   · 脂肪酸列是「**占总脂肪酸的百分比**」，不是 g/100g
 *   · `Tr`（未检出）是 0，`—`/空/`un` 是 null（未检测），两者不能糊在一起
 *
 * 数据使用限制：来源声明「任何单位和个人不得用于商业目的」，
 * 本仓库仅作个人非商业用途，见 docs/DEVIATIONS.md #13。
 */

import {
  energyKjToKcal,
  fattyAcidPctToGrams,
  type FoodColumnKey,
  type FoodNutrientPanel,
  type FoodPanelKey,
  type FoodPanelValues,
} from './food-panel.ts';

/* ------------------------------------------------------------------ */
/* 列定义                                                              */
/* ------------------------------------------------------------------ */

/** 一行的字段数；少于这个数说明该行有问题，直接跳过 */
export const CHINA_FOOD_COLUMN_COUNT = 36;

/** `Food.nutrients.source` 与 `Food.sourceRef` 前缀用的来源标记 */
export const NLC_SOURCE = 'nlc_china_food_table';

/** 组装 `Food.sourceRef`：id `371` → `nlc:371` */
export function nlcSourceRef(sourceId: string): string {
  return `nlc:${sourceId}`;
}

/** 来源列索引（与站点表头一一对应） */
export const CHINA_FOOD_COLUMNS = {
  id: 0,
  image: 1,
  name: 2,
  alias: 3,
  nameEn: 4,
  edible: 5,
  water: 6,
  energy: 7,
  protein: 8,
  fat: 9,
  cholesterol: 10,
  ash: 11,
  carbs: 12,
  fiber: 13,
  carotene: 14,
  vitaminA: 15,
  alphaTe: 16,
  thiamin: 17,
  riboflavin: 18,
  niacin: 19,
  vitaminC: 20,
  calcium: 21,
  phosphorus: 22,
  potassium: 23,
  sodium: 24,
  magnesium: 25,
  iron: 26,
  zinc: 27,
  selenium: 28,
  copper: 29,
  manganese: 30,
  iodine: 31,
  saturatedPct: 32,
  monounPct: 33,
  polyunPct: 34,
  fattyTotalPct: 35,
} as const;

/**
 * 除 id / 图片 / 名称 / 别名 / 英文名 / 能量（特殊：要换算）之外，
 * 其余列「索引 → 面板键」的直映射。值带单位后缀，解析时只取数字。
 */
const PANEL_COLUMN_MAP: Array<readonly [number, FoodPanelKey]> = [
  [CHINA_FOOD_COLUMNS.edible, 'ediblePct'],
  [CHINA_FOOD_COLUMNS.water, 'waterG'],
  [CHINA_FOOD_COLUMNS.ash, 'ashG'],
  [CHINA_FOOD_COLUMNS.carotene, 'caroteneUg'],
  [CHINA_FOOD_COLUMNS.vitaminA, 'vitaminAUg'],
  [CHINA_FOOD_COLUMNS.alphaTe, 'alphaTeMg'],
  [CHINA_FOOD_COLUMNS.thiamin, 'thiaminMg'],
  [CHINA_FOOD_COLUMNS.riboflavin, 'riboflavinMg'],
  [CHINA_FOOD_COLUMNS.niacin, 'niacinMg'],
  [CHINA_FOOD_COLUMNS.vitaminC, 'vitaminCMg'],
  [CHINA_FOOD_COLUMNS.calcium, 'calciumMg'],
  [CHINA_FOOD_COLUMNS.phosphorus, 'phosphorusMg'],
  [CHINA_FOOD_COLUMNS.potassium, 'potassiumMg'],
  [CHINA_FOOD_COLUMNS.magnesium, 'magnesiumMg'],
  [CHINA_FOOD_COLUMNS.iron, 'ironMg'],
  [CHINA_FOOD_COLUMNS.zinc, 'zincMg'],
  [CHINA_FOOD_COLUMNS.selenium, 'seleniumUg'],
  [CHINA_FOOD_COLUMNS.copper, 'copperMg'],
  [CHINA_FOOD_COLUMNS.manganese, 'manganeseMg'],
  [CHINA_FOOD_COLUMNS.iodine, 'iodineUg'],
  [CHINA_FOOD_COLUMNS.saturatedPct, 'sfaPct'],
  [CHINA_FOOD_COLUMNS.monounPct, 'mufaPct'],
  [CHINA_FOOD_COLUMNS.polyunPct, 'pufaPct'],
  [CHINA_FOOD_COLUMNS.fattyTotalPct, 'faTotalPct'],
];

/** 「计算用」列 ← 来源列（不含能量与饱和脂肪，它们要换算，单独处理） */
const DIRECT_COLUMN_MAP: Array<readonly [number, FoodColumnKey]> = [
  [CHINA_FOOD_COLUMNS.protein, 'protein100g'],
  [CHINA_FOOD_COLUMNS.fat, 'fat100g'],
  [CHINA_FOOD_COLUMNS.cholesterol, 'cholesterol100g'],
  [CHINA_FOOD_COLUMNS.carbs, 'carbs100g'],
  [CHINA_FOOD_COLUMNS.fiber, 'fiber100g'],
  [CHINA_FOOD_COLUMNS.sodium, 'sodium100g'],
];

/* ------------------------------------------------------------------ */
/* 单元格解析                                                          */
/* ------------------------------------------------------------------ */

const MISSING_MARKERS = new Set(['', '-', '—', '–', '――', 'un', 'Un', 'UN', '无法计算', '未检测']);
const TRACE_MARKERS = new Set(['tr', 'Tr', 'TR', '痕量', '微量']);

export interface ParsedCell {
  /** null = 未检测 / 无法计算；0 = 未检出（Tr）或实测 0 */
  value: number | null;
  /** 文本里的单位后缀（`g` / `mg` / `μg` / `%` / `kJ` / `kcal`）；无后缀为 null */
  unit: string | null;
}

/** 解析一个单元格：`95kJ` → `{value:95, unit:'kJ'}`；`Tr` → 0；`—` → null */
export function parseSourceCell(raw: string | null | undefined): ParsedCell {
  const text = (raw ?? '').trim();
  if (MISSING_MARKERS.has(text)) return { value: null, unit: null };
  if (TRACE_MARKERS.has(text)) return { value: 0, unit: null };

  const m = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Zμµ%]*)$/.exec(text);
  if (!m) return { value: null, unit: null };

  const value = Number(m[1]);
  if (!Number.isFinite(value)) return { value: null, unit: null };
  return { value, unit: m[2] ? m[2] : null };
}

/* ------------------------------------------------------------------ */
/* 名称与别名                                                          */
/* ------------------------------------------------------------------ */

const BRACKET_RE = /[[(（]([^[\]()（）]*)[\])）]/g;

/** 拆括号别名：`白萝卜[莱菔](鲜)` → base `白萝卜`，拆出 `['莱菔','鲜']` */
export function splitBracketedName(name: string): { base: string; bracketed: string[] } {
  const bracketed: string[] = [];
  const base = name
    .replace(BRACKET_RE, (_all, inner: string) => {
      const t = inner.trim();
      if (t) bracketed.push(t);
      return '';
    })
    .trim();
  return { base, bracketed };
}

/** 按常见分隔符切分别名 */
export function splitAliasList(raw: string | null | undefined): string[] {
  return (raw ?? '')
    .split(/[、,，;；/／]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 汇总一个食物的别名，用于搜索命中。
 * 来源里的别名/俗名 + 名称括号内容 + 去掉括号的主名（`白萝卜[莱菔](鲜)` 也要能被「白萝卜」搜到）。
 */
export function collectAliases(name: string, aliasCell: string | null | undefined): string[] {
  const { base, bracketed } = splitBracketedName(name);
  const out = new Set<string>();
  for (const a of [base, ...bracketed, ...splitAliasList(aliasCell)]) {
    const t = a.trim();
    if (t && t !== name) out.add(t);
  }
  return [...out];
}

/* ------------------------------------------------------------------ */
/* 整行解析                                                            */
/* ------------------------------------------------------------------ */

export interface ChinaFoodRecord {
  /** 来源食物 id，写进 `Food.sourceRef` 时前缀 `nlc:` */
  sourceId: string;
  name: string;
  aliases: string[];
  nameEn: string | null;
  /** 写进 `Food` 表的「计算用」列（kcal 与饱和脂肪已换算） */
  columns: Partial<Record<FoodColumnKey, number | null>>;
  /** 完整营养面板（只放有值的项；缺项 = 未检测） */
  panel: FoodNutrientPanel;
  /** 解析时的异常提示（照实记录，不吞） */
  warnings: string[];
}

export interface ParseRowOptions {
  /** 亚类名（如「根菜类」），写进面板；主类名由导入器写进 `Food.category` */
  categorySub?: string | null;
}

/**
 * 解析一行。行长度不足或名称缺失时返回 `null`（调用方跳过并计数）。
 * `row` 里除 id 外都可能是 `''`。
 */
export function parseChinaFoodRow(row: unknown[], options: ParseRowOptions = {}): ChinaFoodRecord | null {
  if (!Array.isArray(row) || row.length < CHINA_FOOD_COLUMN_COUNT) return null;

  const cell = (i: number): string => {
    const v = row[i];
    return typeof v === 'string' ? v : v == null ? '' : String(v);
  };

  const name = cell(CHINA_FOOD_COLUMNS.name).trim();
  const sourceId = cell(CHINA_FOOD_COLUMNS.id).trim();
  if (!name || !sourceId) return null;

  const warnings: string[] = [];
  const values: FoodPanelValues = {};
  const columns: Partial<Record<FoodColumnKey, number | null>> = {};

  const putPanel = (key: FoodPanelKey, raw: string): ParsedCell => {
    const parsed = parseSourceCell(raw);
    // 只存有值的项：缺项 = 未检测，读取端统一显示「—」，JSON 也小
    if (parsed.value != null) values[key] = parsed.value;
    return parsed;
  };

  // ---- 直映射 ----
  for (const [index, key] of DIRECT_COLUMN_MAP) {
    const parsed = parseSourceCell(cell(index));
    columns[key] = parsed.value;
  }
  for (const [index, key] of PANEL_COLUMN_MAP) {
    putPanel(key, cell(index));
  }

  // ---- 能量：来源是 kJ，必须换算 ----
  const energy = parseSourceCell(cell(CHINA_FOOD_COLUMNS.energy));
  if (energy.value == null) {
    columns.kcal100g = null;
  } else if (energy.unit === 'kcal') {
    // 站点目前一律给 kJ；真遇到 kcal 就照用，并留痕（不猜系数）
    columns.kcal100g = energy.value;
    warnings.push(`能量单位是 kcal 而非 kJ：${cell(CHINA_FOOD_COLUMNS.energy)}`);
  } else {
    if (energy.unit && energy.unit !== 'kJ') {
      warnings.push(`能量单位异常（${energy.unit}）：${cell(CHINA_FOOD_COLUMNS.energy)}`);
    }
    values.energyKj = energy.value;
    columns.kcal100g = energyKjToKcal(energy.value);
  }

  // ---- 饱和脂肪：来源给的是「占总脂肪酸的百分比」，换算成 g/100g ----
  const sfaPct = values.sfaPct ?? null;
  const fat = columns.fat100g ?? null;
  const saturatedFat100g = fattyAcidPctToGrams(fat, sfaPct);
  columns.saturatedFat100g = saturatedFat100g;
  if (saturatedFat100g == null && sfaPct != null) {
    warnings.push(`有饱和脂肪酸占比（${sfaPct}%）但缺脂肪含量，无法换算 g/100g`);
  }

  const nameEn = cell(CHINA_FOOD_COLUMNS.nameEn).trim() || null;

  return {
    sourceId,
    name,
    aliases: collectAliases(name, cell(CHINA_FOOD_COLUMNS.alias)),
    nameEn,
    columns,
    panel: {
      source: NLC_SOURCE,
      nameEn: nameEn ?? undefined,
      categorySub: options.categorySub ?? undefined,
      values,
    },
    warnings,
  };
}
