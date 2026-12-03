/**
 * 食材营养面板测试。
 *
 * 钉死三件容易悄悄错的事（都会让"营养数据看起来对但其实错"）：
 *  1. 来源的能量单位是 **kJ**，`Food.kcal100g` 必须换算；
 *  2. 来源的脂肪酸是「**占总脂肪酸的百分比**」，不是 g/100g；
 *  3. `null`（未检测）必须与 `0`（检出但为零）区分开。
 *
 * 期望值取自真实抓取样本（菜籽油 / 白萝卜 / 猪肉(后臀尖)）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FOOD_NUTRIENT_FIELDS,
  FOOD_NUTRIENT_ROWS,
  FOOD_PANEL_KEYS,
  energyKjToKcal,
  fattyAcidPctToGrams,
  foodNutrientRows,
  formatNutrientValue,
  readFoodNutrient,
  sanitizePanelValues,
  summarizeFoodNutrients,
  type FoodNutrientPanel,
} from '../src/index.ts';

test('能量：来源是 kJ，转 kcal（菜籽油 3696kJ → 883.4kcal；白萝卜 95kJ → 22.7kcal）', () => {
  assert.equal(energyKjToKcal(3696), 883.4);
  assert.equal(energyKjToKcal(95), 22.7);
  assert.equal(energyKjToKcal(null), null);
});

test('脂肪酸：百分比 × 脂肪含量 = g/100g（菜籽油 99.9g × 13.1% = 13.09g）', () => {
  assert.equal(fattyAcidPctToGrams(99.9, 13.1), 13.09);
  assert.equal(fattyAcidPctToGrams(99.9, 58.8), 58.74);
});

test('脂肪酸：缺脂肪或百分比时返回 null，不猜（猪肉(肥瘦) 有 fat 但 SFA 未检测）', () => {
  assert.equal(fattyAcidPctToGrams(37.0, null), null);
  assert.equal(fattyAcidPctToGrams(null, 13.1), null);
  assert.equal(fattyAcidPctToGrams(undefined, undefined), null);
});

test('展示格式：null 是「—」（未检测），0 是「0 g」（检出为零），两者不能糊在一起', () => {
  assert.equal(formatNutrientValue(null, 'g'), '—');
  assert.equal(formatNutrientValue(undefined, 'mg'), '—');
  assert.equal(formatNutrientValue(0, 'g'), '0 g');
  assert.equal(formatNutrientValue(0.3, 'mg'), '0.3 mg');
  assert.equal(formatNutrientValue(93.4, 'g'), '93.4 g');
  assert.equal(formatNutrientValue(61.8, 'mg'), '61.8 mg');
  assert.equal(formatNutrientValue(36, 'mg'), '36 mg');
  assert.equal(formatNutrientValue(13.1, '%'), '13.1 %');
});

test('字典自身一致：键唯一、展示行不重复能量、面板键都标了 store=panel', () => {
  const keys = FOOD_NUTRIENT_FIELDS.map((f) => f.key);
  assert.equal(new Set(keys).size, keys.length, '字典里有重复键名');

  // 能量对外只用 kcal 一行；kJ 原值只在 JSON 里备查
  const energyRows = FOOD_NUTRIENT_ROWS.filter((f) => f.label === '能量');
  assert.equal(energyRows.length, 1);
  assert.equal(energyRows[0]?.unit, 'kcal');

  // kJ 原值不在展示行里，但必须在面板键里（要存下来）
  assert.equal(FOOD_NUTRIENT_ROWS.some((f) => f.key === 'energyKj'), false);
  assert.equal(FOOD_PANEL_KEYS.includes('energyKj'), true);

  // 列上的键绝不能出现在面板键里（否则同一件事存两份）
  for (const key of FOOD_PANEL_KEYS) {
    const field = FOOD_NUTRIENT_FIELDS.find((f) => f.key === key);
    assert.equal(field?.store, 'panel', `${key} 应存在面板里`);
  }
});

test('读值：列上的走列，面板里的走 JSON', () => {
  const panel: FoodNutrientPanel = {
    source: 'nlc_china_food_table',
    values: { waterG: 93.4, calciumMg: 36, sfaPct: null },
  };
  const food = {
    nutrients: panel,
    kcal100g: 22.7,
    protein100g: 0.9,
    calciumMg: 999,
  };

  assert.equal(readFoodNutrient(food, 'kcal100g'), 22.7);
  assert.equal(readFoodNutrient(food, 'protein100g'), 0.9);
  // 面板值不与列冲突：钙只在面板里读，不会误取 food.calciumMg
  assert.equal(readFoodNutrient(food, 'calciumMg'), 36);
  assert.equal(readFoodNutrient(food, 'sfaPct'), null);
  assert.equal(readFoodNutrient(food, 'iodineUg'), null, '面板里没有的键返回 null');
});

test('面板没有 nutrients 时读面板键返回 null，不抛错', () => {
  assert.equal(readFoodNutrient({ kcal100g: 100 }, 'waterG'), null);
  assert.equal(readFoodNutrient({ nutrients: null }, 'waterG'), null);
  assert.equal(readFoodNutrient({ nutrients: 'garbage' }, 'waterG'), null);
});

test('sanitizePanelValues 丢掉未知键与非数值，保留已知键与 null', () => {
  const cleaned = sanitizePanelValues({
    waterG: 93.4,
    calciumMg: null,
    unknownKey: 5,
    potassiumMg: '173mg',
    sodium100g: 61.8, // 钠属于列，不该留在面板里
    iodineUg: Number.NaN,
  });
  assert.deepEqual(cleaned, { waterG: 93.4, calciumMg: null });
});

test('展示行覆盖 36 项来源数据（含列上 9 项），未检测项也占一行', () => {
  const rows = foodNutrientRows({
    nutrients: { values: { waterG: 93.4, calciumMg: 36 } },
    kcal100g: 22.7,
    protein100g: 0.9,
    fat100g: 0.1,
    carbs100g: 5.0,
    fiber100g: null,
    sodium100g: 61.8,
  });
  assert.equal(rows.length, FOOD_NUTRIENT_ROWS.length);
  assert.equal(rows.find((r) => r.key === 'calciumMg')?.display, '36 mg');
  assert.equal(rows.find((r) => r.key === 'fiber100g')?.display, '—');
  assert.equal(rows.find((r) => r.key === 'kcal100g')?.display, '22.7 kcal');
});

test('AI 摘要只列有值的项目，不把一堆「未检测」塞进上下文', () => {
  const summary = summarizeFoodNutrients(
    {
      name: '鸡胸肉',
      nutrients: { values: { waterG: 65.5, calciumMg: 5 } },
      kcal100g: 165,
      protein100g: 31,
      fat100g: 3.6,
      sodium100g: 74,
    },
    { max: 4 },
  );
  assert.equal(summary, '鸡胸肉（每 100g）：水分 65.5 g · 能量 165 kcal · 蛋白质 31 g · 脂肪 3.6 g');
  assert.equal(summary.includes('—'), false);
});
