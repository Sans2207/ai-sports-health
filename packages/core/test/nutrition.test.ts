/**
 * 营养与菜谱计算测试（规格 C3 / 4.9.1 / 4.9.6）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addNutrition,
  computeRecipeNutrition,
  formatIngredientLine,
  formatQuantity,
  isMetricUnitName,
  nutritionForGrams,
  nutritionSanityCheck,
  parseQuantity,
  resolveIngredientGrams,
  scaleIngredientQuantity,
  servingFactor,
  toFraction,
  toPer100g,
} from '../src/index.ts';
import type { IngredientLine } from '../src/domain/types.ts';

/** 鸡蛋（每 100g） */
const EGG = { calories: 143, proteinContent: 12.6, fatContent: 9.5, carbohydrateContent: 0.7 };
/** 米饭（每 100g） */
const RICE = { calories: 116, proteinContent: 2.6, fatContent: 0.3, carbohydrateContent: 25.9 };

test('每 100g 营养按克数折算', () => {
  const n = nutritionForGrams(EGG, 100);
  assert.equal(n.calories, 143);
  assert.equal(n.proteinContent, 12.6);

  const half = nutritionForGrams(EGG, 50);
  assert.equal(half.calories, 71.5);
});

test('营养逐项相加', () => {
  const sum = addNutrition({ calories: 100, proteinContent: 10 }, { calories: 50, proteinContent: 5 });
  assert.equal(sum.calories, 150);
  assert.equal(sum.proteinContent, 15);
  assert.equal(sum.fatContent, 0); // 未提供的键补 0
});

test('营养数值合理性校验：三大营养素热量 vs 标注热量', () => {
  const ok = nutritionSanityCheck(EGG);
  assert.equal(ok.ok, true);

  // 标注 1000kcal 但三大营养素只推得出 ~150kcal → 不合理
  const bad = nutritionSanityCheck({ calories: 1000, proteinContent: 10, fatContent: 5, carbohydrateContent: 20 });
  assert.equal(bad.ok, false);
  assert.ok(bad.diffPct! > 50);
});

test('公制单位识别', () => {
  assert.equal(isMetricUnitName('g'), true);
  assert.equal(isMetricUnitName('克'), true);
  assert.equal(isMetricUnitName('ml'), true);
  assert.equal(isMetricUnitName('碗'), false);
});

test('食材用量 → 克数：优先显式 grams，其次公制单位，再查换算表', () => {
  assert.equal(resolveIngredientGrams({ grams: 120 }).grams, 120);
  assert.equal(resolveIngredientGrams({ quantity: 100, unitName: 'g' }).grams, 100);
  assert.equal(
    resolveIngredientGrams({
      quantity: 2,
      unitId: 1,
      unitName: '个',
      conversions: [{ unitId: 1, unitName: '个', grams: 50 }],
    }).grams,
    100,
  );
  // 有数量但无换算规则
  assert.deepEqual(resolveIngredientGrams({ quantity: 1, unitId: 2, unitName: '碗', conversions: [] }), {
    grams: null,
    reason: 'no_conversion',
  });
  // 没有数量
  assert.deepEqual(resolveIngredientGrams({ unitName: '碗' }), { grams: null, reason: 'no_quantity' });
});

test('菜谱营养：每份 = Σ(食材营养 × 用量) ÷ 份数（手算复核）', () => {
  const ingredients: IngredientLine[] = [
    {
      id: 1,
      foodId: 10,
      foodName: '鸡蛋',
      quantity: 2,
      unitId: 1,
      unitName: '个',
      conversions: [{ unitId: 1, unitName: '个', grams: 50 }],
      nutrition: EGG,
    },
    {
      id: 2,
      foodId: 20,
      foodName: '米饭',
      quantity: 1,
      unitId: 2,
      unitName: '碗',
      conversions: [{ unitId: 2, unitName: '碗', grams: 150 }],
      nutrition: RICE,
    },
  ];

  const result = computeRecipeNutrition({ ingredients, servings: 1 });

  // 手算：鸡蛋 143 + 米饭 116×1.5=174 → 317 kcal
  assert.equal(result.perServing.calories, 317);
  assert.ok(Math.abs(result.perServing.proteinContent - 16.5) < 0.1); // 12.6 + 2.6×1.5
  assert.ok(Math.abs(result.perServing.fatContent - 9.95) < 0.1); // 9.5 + 0.3×1.5
  assert.ok(Math.abs(result.perServing.carbohydrateContent - 39.55) < 0.1); // 0.7 + 25.9×1.5
  assert.equal(result.totalWeightG, 250);
  assert.equal(result.complete, true);

  // 每 100g 成品：317 ÷ 250 × 100 ≈ 127 kcal
  assert.equal(result.per100g!.calories, 127);
});

test('菜谱营养：份数折算与 per100g 双口径', () => {
  const ingredients: IngredientLine[] = [
    { id: 1, foodId: 10, foodName: '鸡蛋', grams: 100, nutrition: EGG },
  ];

  const two = computeRecipeNutrition({ ingredients, servings: 2 });
  assert.equal(two.total.calories, 143);
  assert.ok(Math.abs(two.perServing.calories - 71.5) < 1); // 143/2 = 71.5 → 四舍五入 72 或 71
  assert.equal(two.per100g!.calories, 143); // 100g 成品
});

test('菜谱营养：未匹配食材进入 missing 并标黄提示', () => {
  const ingredients: IngredientLine[] = [
    { id: 1, foodId: 10, foodName: '鸡蛋', grams: 100, nutrition: EGG },
    { id: 2, foodId: null, foodName: '神秘酱料', grams: 50 },
  ];

  const result = computeRecipeNutrition({ ingredients, servings: 1 });
  assert.equal(result.complete, false);
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0]!.name, '神秘酱料');
  assert.equal(result.missing[0]!.reason, 'food_not_matched');
  // 未匹配食材的重量仍计入总重，避免 per100g 分母失真
  assert.equal(result.totalWeightG, 150);
});

test('菜谱营养：缺少换算规则进入 unconvertible', () => {
  const result = computeRecipeNutrition({
    ingredients: [
      { id: 1, foodId: 10, foodName: '鸡蛋', quantity: 1, unitId: 9, unitName: '把', nutrition: EGG },
    ],
    servings: 1,
  });
  assert.equal(result.unconvertible.length, 1);
  assert.equal(result.unconvertible[0]!.reason, 'no_conversion');
});

test('菜谱营养：子菜谱按整份折算', () => {
  const result = computeRecipeNutrition({
    ingredients: [
      {
        id: 1,
        isSubRecipe: true,
        subRecipe: {
          recipeId: 99,
          totalWeightG: 400,
          totalNutrition: { calories: 200 }, // 每 100g 200kcal → 整份 800kcal
          servings: 1,
        },
      },
    ],
    servings: 2,
  });
  assert.equal(result.total.calories, 800);
  assert.equal(result.perServing.calories, 400);
  assert.equal(result.totalWeightG, 400);
});

test('份量缩放', () => {
  assert.equal(scaleIngredientQuantity(2, 2, 4), 4);
  assert.equal(scaleIngredientQuantity(1.5, 2, 1), 0.75);
  assert.equal(scaleIngredientQuantity(null, 2, 4), null);
  assert.equal(servingFactor(2, 4), 2);
});

/* ---------------------- 「比例」列（烘焙比例法） ---------------------- */

test('比例列：基准食材 = 100%，其余按它的克数取百分比', () => {
  const result = computeRecipeNutrition({
    ingredients: [
      { id: 1, foodName: '胡萝卜', grams: 500, isRatioBase: true },
      { id: 2, foodName: '黄油', grams: 80 },
      { id: 3, foodName: '食盐', grams: 75 },
    ],
    servings: 1,
  });

  assert.deepEqual(
    result.perIngredient.map((row) => [row.id, row.grams, row.ratioPercent, row.isBase]),
    [
      [1, 500, 100, true],
      [2, 80, 16, false],
      [3, 75, 15, false],
    ],
  );
});

test('比例列：没勾基准时，第一条能换算的食材兜底为 100%', () => {
  const result = computeRecipeNutrition({
    ingredients: [
      // 第一条换算不出克数（单位没换算规则）→ 不能当基准
      { id: 1, foodName: '水', quantity: 100, unitName: '碗', nutrition: EGG },
      { id: 2, foodName: '胡萝卜', grams: 500 },
      { id: 3, foodName: '黄油', grams: 250 },
    ],
    servings: 1,
  });

  assert.equal(result.perIngredient[0]!.ratioPercent, null); // 换算不出克数 → 比例留空
  assert.equal(result.perIngredient[1]!.isBase, true);
  assert.equal(result.perIngredient[1]!.ratioPercent, 100);
  assert.equal(result.perIngredient[2]!.ratioPercent, 50);
});

test('比例列：没有克数的行（如「依需要」）不参与比例', () => {
  const result = computeRecipeNutrition({
    ingredients: [
      { id: 1, foodName: '胡萝卜', grams: 500, isRatioBase: true },
      { id: 2, foodName: '水' }, // 没有数量与单位 → 既算不出克数，也没有比例
    ],
    servings: 1,
  });

  assert.equal(result.perIngredient[1]!.grams, null);
  assert.equal(result.perIngredient[1]!.ratioPercent, null);
});

/* --------------------------- 分数与份量 --------------------------- */

test('小数 → 分数', () => {
  assert.deepEqual(toFraction(1.5), { whole: 1, numerator: 1, denominator: 2, exact: true });
  assert.deepEqual(toFraction(0.25), { whole: 0, numerator: 1, denominator: 4, exact: true });
  assert.equal(formatQuantity(1.5), '1 1/2');
  assert.equal(formatQuantity(0.5), '1/2');
  assert.equal(formatQuantity(2), '2');
  // 能约到常用分数就约（0.17 ≈ 1/6）
  assert.equal(formatQuantity(0.17), '1/6');
  // 无法分数化时回退小数
  assert.equal(formatQuantity(0.05), '0.05');
});

test('份量文本解析', () => {
  assert.equal(parseQuantity('1 1/2'), 1.5);
  assert.equal(parseQuantity('1/2'), 0.5);
  assert.equal(parseQuantity('半'), 0.5);
  assert.equal(parseQuantity('2.5'), 2.5);
  assert.equal(parseQuantity('适量'), null);
});

test('食材行文案：缺数量时展示「适量」', () => {
  assert.equal(formatIngredientLine(2, '个', '鸡蛋'), '2 个 鸡蛋');
  assert.equal(formatIngredientLine(0.5, '碗', '米饭'), '1/2 碗 米饭');
  assert.equal(formatIngredientLine(null, null, '盐'), '盐 适量');
});

test('整份营养归一化为每 100g（子菜谱作为食材用）', () => {
  const per100 = toPer100g({ calories: 800, proteinContent: 40 }, 400);
  assert.equal(per100!.calories, 200);
  assert.equal(per100!.proteinContent, 10);
  assert.equal(toPer100g({ calories: 800 }, 0), null);
});
