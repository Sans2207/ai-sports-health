/**
 * 食材营养面板（FoodNutrientPanel）
 *
 * 背景：`Food` 表的 10 个营养列只够「算热量 + 宏量 + 钠/胆固醇」用，
 * 而中国食物成分表每条有 36 项（含维生素、钙铁锌硒、脂肪酸占比等）。
 * 其余项目统一存进 `Food.nutrients`（JSONB），键名与单位字典就是本文件。
 *
 * 为什么放在 core：前端的「营养成分」表、AI 的工具输出、导入器三处
 * 必须共用同一份中英文名与单位，否则三处会各自漂移。
 *
 * 单位口径（**来源原样保留，不在存储层换算**）：
 *   · 能量来源给的是 kJ。转 kcal 由导入器做，写进 `Food.kcal100g`；
 *     面板里留 `energyKj` 原值备查，不做二次换算。
 *   · 脂肪酸三项来源给的是「**占总脂肪酸的百分比**」，不是 g/100g！
 *     （实测菜籽油 sfa 13.1% + mufa 58.8% + pufa 24.8% ≈ faTotal 99.8%）
 *     要 g/100g 得用 `fat100g × pct / 100`，见 `fattyAcidPctToGrams`。
 *   · `Tr`（未检出）按 0 处理；`—` / 空（未检测）、`un`（无法计算）按 null，
 *     界面显示为 `—`，与「0」区分开。
 */

import { kjToKcal, round } from '../units/units.ts';

/* ------------------------------------------------------------------ */
/* 键名与字典                                                          */
/* ------------------------------------------------------------------ */

export type FoodPanelUnit = 'g' | 'mg' | 'μg' | 'kJ' | 'kcal' | '%';

export type FoodPanelGroup = 'macro' | 'vitamin' | 'mineral' | 'fattyAcid';

export const FOOD_PANEL_GROUP_LABELS: Record<FoodPanelGroup, string> = {
  macro: '能量与相关成分',
  vitamin: '维生素',
  mineral: '矿物质',
  fattyAcid: '脂肪酸',
};

/** Food 表上「计算用」的营养列（权威值，参与热量/宏量计算） */
export type FoodColumnKey =
  | 'kcal100g'
  | 'protein100g'
  | 'fat100g'
  | 'saturatedFat100g'
  | 'carbs100g'
  | 'sugar100g'
  | 'fiber100g'
  | 'sodium100g'
  | 'cholesterol100g';

/** 只存在 `Food.nutrients` 里的项目（列上没有的） */
export type FoodPanelKey =
  | 'energyKj'
  | 'ediblePct'
  | 'waterG'
  | 'ashG'
  | 'caroteneUg'
  | 'vitaminAUg'
  | 'alphaTeMg'
  | 'thiaminMg'
  | 'riboflavinMg'
  | 'niacinMg'
  | 'vitaminCMg'
  | 'calciumMg'
  | 'phosphorusMg'
  | 'potassiumMg'
  | 'magnesiumMg'
  | 'ironMg'
  | 'zincMg'
  | 'seleniumUg'
  | 'copperMg'
  | 'manganeseMg'
  | 'iodineUg'
  | 'sfaPct'
  | 'mufaPct'
  | 'pufaPct'
  | 'faTotalPct';

export type FoodNutrientKey = FoodColumnKey | FoodPanelKey;

export interface FoodNutrientField {
  key: FoodNutrientKey;
  /** 中文名（与来源点位表一致） */
  label: string;
  /** 英文名 / 符号 */
  labelEn: string;
  group: FoodPanelGroup;
  unit: FoodPanelUnit;
  /** 值存在哪里：列 or 面板 JSON */
  store: 'column' | 'panel';
  /**
   * 是否进「营养成分」展示表。默认 true。
   * `energyKj` 例外：能量对外只用 kcal（`kcal100g`），kJ 原值只备查，
   * 否则同一件事会在表里出现两行。
   */
  shown?: boolean;
  /** 该行数值的说明（如脂肪酸是百分比） */
  note?: string;
}

/**
 * 全量营养项目，**顺序即展示顺序**（与来源点位表一致）。
 *
 * 这是唯一事实来源：导入器按它写库，UI 按它渲染，AI 按它摘录。
 */
export const FOOD_NUTRIENT_FIELDS: FoodNutrientField[] = [
  // ---- 能量与相关成分 ----
  { key: 'ediblePct', label: '食部', labelEn: 'Edible', group: 'macro', unit: '%', store: 'panel' },
  { key: 'waterG', label: '水分', labelEn: 'Water', group: 'macro', unit: 'g', store: 'panel' },
  { key: 'kcal100g', label: '能量', labelEn: 'Energy', group: 'macro', unit: 'kcal', store: 'column' },
  { key: 'energyKj', label: '能量（来源原值）', labelEn: 'Energy', group: 'macro', unit: 'kJ', store: 'panel', shown: false },
  { key: 'protein100g', label: '蛋白质', labelEn: 'Protein', group: 'macro', unit: 'g', store: 'column' },
  { key: 'fat100g', label: '脂肪', labelEn: 'Fat', group: 'macro', unit: 'g', store: 'column' },
  { key: 'cholesterol100g', label: '胆固醇', labelEn: 'Cholesterol', group: 'macro', unit: 'mg', store: 'column' },
  { key: 'ashG', label: '灰分', labelEn: 'Ash', group: 'macro', unit: 'g', store: 'panel' },
  { key: 'carbs100g', label: '碳水化合物', labelEn: 'CHO', group: 'macro', unit: 'g', store: 'column' },
  { key: 'fiber100g', label: '总膳食纤维', labelEn: 'Dietary fiber', group: 'macro', unit: 'g', store: 'column' },

  // ---- 维生素 ----
  { key: 'caroteneUg', label: '胡萝卜素', labelEn: 'Carotene', group: 'vitamin', unit: 'μg', store: 'panel' },
  { key: 'vitaminAUg', label: '维生素A', labelEn: 'Vitamin A', group: 'vitamin', unit: 'μg', store: 'panel' },
  { key: 'alphaTeMg', label: 'α-TE', labelEn: 'α-TE', group: 'vitamin', unit: 'mg', store: 'panel' },
  { key: 'thiaminMg', label: '硫胺素', labelEn: 'Thiamin', group: 'vitamin', unit: 'mg', store: 'panel' },
  { key: 'riboflavinMg', label: '核黄素', labelEn: 'Riboflavin', group: 'vitamin', unit: 'mg', store: 'panel' },
  { key: 'niacinMg', label: '烟酸', labelEn: 'Niacin', group: 'vitamin', unit: 'mg', store: 'panel' },
  { key: 'vitaminCMg', label: '维生素C', labelEn: 'Vitamin C', group: 'vitamin', unit: 'mg', store: 'panel' },

  // ---- 矿物质 ----
  { key: 'calciumMg', label: '钙', labelEn: 'Ca', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'phosphorusMg', label: '磷', labelEn: 'P', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'potassiumMg', label: '钾', labelEn: 'K', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'sodium100g', label: '钠', labelEn: 'Na', group: 'mineral', unit: 'mg', store: 'column' },
  { key: 'magnesiumMg', label: '镁', labelEn: 'Mg', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'ironMg', label: '铁', labelEn: 'Fe', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'zincMg', label: '锌', labelEn: 'Zn', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'seleniumUg', label: '硒', labelEn: 'Se', group: 'mineral', unit: 'μg', store: 'panel' },
  { key: 'copperMg', label: '铜', labelEn: 'Cu', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'manganeseMg', label: '锰', labelEn: 'Mn', group: 'mineral', unit: 'mg', store: 'panel' },
  { key: 'iodineUg', label: '碘', labelEn: 'I', group: 'mineral', unit: 'μg', store: 'panel' },

  // ---- 脂肪酸（单位是「占总脂肪酸的百分比」）----
  { key: 'sfaPct', label: '饱和脂肪酸', labelEn: 'SFA', group: 'fattyAcid', unit: '%', store: 'panel', note: '占总脂肪酸的比例' },
  { key: 'mufaPct', label: '单不饱和脂肪酸', labelEn: 'MUFA', group: 'fattyAcid', unit: '%', store: 'panel', note: '占总脂肪酸的比例' },
  { key: 'pufaPct', label: '多不饱和脂肪酸', labelEn: 'PUFA', group: 'fattyAcid', unit: '%', store: 'panel', note: '占总脂肪酸的比例' },
  { key: 'faTotalPct', label: '脂肪酸合计', labelEn: 'Total', group: 'fattyAcid', unit: '%', store: 'panel', note: '占总脂肪酸的比例' },
];

const FIELD_BY_KEY = new Map<FoodNutrientKey, FoodNutrientField>(
  FOOD_NUTRIENT_FIELDS.map((f) => [f.key, f]),
);

export function findNutrientField(key: FoodNutrientKey): FoodNutrientField | undefined {
  return FIELD_BY_KEY.get(key);
}

/* ------------------------------------------------------------------ */
/* 面板数据                                                            */
/* ------------------------------------------------------------------ */

/** 面板值：`null` = 来源标注「未检测 / 无法计算」，键缺失 = 来源没有这一项 */
export type FoodPanelValues = Partial<Record<FoodPanelKey, number | null>>;

export interface FoodNutrientPanel {
  /** 来源标记，如 `nlc_china_food_table` / `label_ocr` / `ai` */
  source?: string;
  /** 来源里的英文名（中国食物成分表有） */
  nameEn?: string;
  /** 来源里的亚类（主类存在 `Food.category`） */
  categorySub?: string;
  values: FoodPanelValues;
}

/** 面板里存的所有键（导出去重后的机器名，供校验/遍历用） */
export const FOOD_PANEL_KEYS: FoodPanelKey[] = FOOD_NUTRIENT_FIELDS.filter(
  (f): f is FoodNutrientField & { key: FoodPanelKey } => f.store === 'panel',
).map((f) => f.key);

/** 进「营养成分」展示表的行（顺序与来源一致） */
export const FOOD_NUTRIENT_ROWS: FoodNutrientField[] = FOOD_NUTRIENT_FIELDS.filter((f) => f.shown !== false);

/** 只保留已知的 panel 键，防止来源新增字段时把脏数据写进 JSON */
export function sanitizePanelValues(input: Record<string, unknown> | null | undefined): FoodPanelValues {
  const out: FoodPanelValues = {};
  if (!input) return out;
  for (const key of FOOD_PANEL_KEYS) {
    const raw = input[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw;
    else if (raw === null) out[key] = null;
  }
  return out;
}

/** 形状校验：能安全当面板用的对象（Prisma 的 Json 列读出来是 unknown） */
export function isFoodNutrientPanel(input: unknown): input is FoodNutrientPanel {
  return typeof input === 'object' && input !== null && 'values' in input;
}

/* ------------------------------------------------------------------ */
/* 换算                                                                */
/* ------------------------------------------------------------------ */

/** 来源的能量单位是 kJ，这里转 kcal（`Food.kcal100g` 用的就是它） */
export function energyKjToKcal(kj: number | null | undefined): number | null {
  if (kj == null || !Number.isFinite(kj)) return null;
  return round(kjToKcal(kj), 1);
}

/**
 * 脂肪酸「占总脂肪百分比」→ g/100g。
 * 例：菜籽油 fat 99.9g、SFA 13.1% → 13.09 g/100g。
 * 缺 fat 或 pct 时返回 null（**不猜**：猪肉(肥瘦) 有 fat=37g 但 SFA 未检测）。
 */
export function fattyAcidPctToGrams(
  fatPer100g: number | null | undefined,
  pctOfFat: number | null | undefined,
): number | null {
  if (fatPer100g == null || pctOfFat == null) return null;
  if (!Number.isFinite(fatPer100g) || !Number.isFinite(pctOfFat)) return null;
  return round((fatPer100g * pctOfFat) / 100, 2);
}

/* ------------------------------------------------------------------ */
/* 读取与展示                                                          */
/* ------------------------------------------------------------------ */

/** 从「列 + 面板」两处取一个营养项目的值 */
export function readFoodNutrient(
  food: { nutrients?: unknown } & Partial<Record<FoodColumnKey, number | null>>,
  key: FoodNutrientKey,
): number | null {
  const field = FIELD_BY_KEY.get(key);
  if (!field) return null;
  if (field.store === 'column') {
    const v = (food as Partial<Record<FoodColumnKey, number | null>>)[key as FoodColumnKey];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  if (!isFoodNutrientPanel(food.nutrients)) return null;
  const v = food.nutrients.values?.[key as FoodPanelKey];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** 小数位数：大数不留小数，小量给 2 位，避免 `0.00 mg` 这种噪声；百分比保留 1 位（13.1% 与 13% 差得不多但没必要丢） */
function digitsFor(value: number, unit: FoodPanelUnit): number {
  if (unit === '%') return 1;
  if (Math.abs(value) >= 100) return 0;
  if (Math.abs(value) >= 10) return 1;
  return 2;
}

/** 单个项目 → `0.9 g` / `13.1 %`；null → `—`（与「0」区分） */
export function formatNutrientValue(value: number | null | undefined, unit: FoodPanelUnit): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const digits = digitsFor(value, unit);
  const n = round(value, digits).toFixed(digits);
  // 去掉多余的小数尾零：0.30 → 0.3，13.0 → 13
  const trimmed = n.includes('.') ? n.replace(/\.?0+$/, '') : n;
  return `${trimmed} ${unit}`;
}

export interface FoodNutrientRow {
  key: FoodNutrientKey;
  label: string;
  labelEn: string;
  group: FoodPanelGroup;
  unit: FoodPanelUnit;
  value: number | null;
  /** 已格式化，界面直接渲染 */
  display: string;
  /** 值存在「计算用」列还是 `nutrients` 面板里 */
  store: 'column' | 'panel';
  note?: string;
}

/** 全部展示行（含未检测项，`display` 为 `—`） */
export function foodNutrientRows(
  food: { nutrients?: unknown } & Partial<Record<FoodColumnKey, number | null>>,
): FoodNutrientRow[] {
  return FOOD_NUTRIENT_ROWS.map((f) => {
    const value = readFoodNutrient(food, f.key);
    return {
      key: f.key,
      label: f.label,
      labelEn: f.labelEn,
      group: f.group,
      unit: f.unit,
      value,
      display: formatNutrientValue(value, f.unit),
      store: f.store,
      note: f.note,
    };
  });
}

/** 按分组切开展示行（UI 用） */
export function groupNutrientRows(rows: FoodNutrientRow[]): Array<{ group: FoodPanelGroup; label: string; rows: FoodNutrientRow[] }> {
  const order: FoodPanelGroup[] = ['macro', 'vitamin', 'mineral', 'fattyAcid'];
  return order
    .map((group) => ({
      group,
      label: FOOD_PANEL_GROUP_LABELS[group],
      rows: rows.filter((r) => r.group === group),
    }))
    .filter((g) => g.rows.length > 0);
}

/**
 * 给 AI 用的一行摘要：只带"有值"的项目，避免把 20 多个「未检测」塞进上下文。
 * 例：`鸡胸肉（100g）：能量 165 kcal · 蛋白质 31 g · 脂肪 3.6 g · 钠 74 mg`
 */
export function summarizeFoodNutrients(
  food: { name?: string; nutrients?: unknown } & Partial<Record<FoodColumnKey, number | null>>,
  opts: { max?: number } = {},
): string {
  const max = opts.max ?? 8;
  const rows = foodNutrientRows(food).filter((r) => r.value != null);
  const picked = rows.slice(0, max);
  const head = food.name ? `${food.name}（每 100g）` : '每 100g';
  return `${head}：${picked.map((r) => `${r.label} ${r.display}`).join(' · ') || '暂无营养数据'}`;
}
