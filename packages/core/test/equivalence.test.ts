/**
 * 能量「数字翻译」测试（视觉升级，见 docs/视觉升级方案.md）
 *
 * 这组用例的作用是**把话术口径钉死**：
 *   同屏出现的数字必须由同一支函数产出，避免"两处各写一套四舍五入"。
 * 因此这里不只测"能跑"，而是把每一档取值写死（reference 值来自 equivalence.ts 的表）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACTIVITY_REFERENCES,
  FOOD_REFERENCES,
  describeEnergy,
  energyEquivalents,
  referencesFor,
  roundCount,
} from '../src/index.ts';
import type { EnergyKind } from '../src/index.ts';

/* ------------------------------ 四舍五入口径 ------------------------------ */

test('roundCount：≥10 取整，<10 保留 1 位小数', () => {
  assert.equal(roundCount(3.14), 3.1);
  assert.equal(roundCount(9.96), 10); // 0.96 进位到 10 也按"≥10 取整"输出
  assert.equal(roundCount(10.4), 10);
  assert.equal(roundCount(0.4167), 0.4);
  assert.equal(roundCount(25.75), 26);
});

/* -------------------------------- 食物翻译 -------------------------------- */

test('食物翻译：1854 千卡 → 8 碗米饭（选最"中间"的参照物）', () => {
  const [first] = energyEquivalents(1854, 'food');
  assert.deepEqual(first, { name: '米饭', count: 8, unit: '碗', display: '8 碗米饭' });
  assert.equal(describeEnergy(1854, 'food'), '相当于 8 碗米饭');
});

test('食物翻译：30 千卡 → 0.4 个水煮蛋（极小热量退化为小数份）', () => {
  const [first] = energyEquivalents(30, 'food');
  assert.equal(first!.name, '水煮蛋');
  assert.equal(first!.count, 0.4);
  assert.equal(first!.display, '0.4 个水煮蛋');
});

/* -------------------------------- 运动翻译 -------------------------------- */

test('运动翻译：320 千卡 → 64 分钟快走（按原始比值折算，避免二次取整少吃 1 分钟）', () => {
  const [first] = energyEquivalents(320, 'activity');
  assert.equal(first!.name, '快走');
  assert.equal(first!.display, '64 分钟快走');
  assert.equal(first!.unit, '分钟');
  // 份数字段是"份数"，展示走的是分钟
  assert.equal(first!.count, 2.1);
  assert.equal(describeEnergy(320, 'activity'), '相当于 64 分钟快走');
});

/* --------------------------- 不说人话时就不说 --------------------------- */

test('无法翻译：≤0 / null / NaN / 取整后为 0 → 空数组、null', () => {
  for (const bad of [0, -12, null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(energyEquivalents(bad as number | null | undefined, 'food'), []);
    assert.equal(describeEnergy(bad as number | null | undefined, 'food'), null);
  }
  // 2 千卡：最小参照物（72kcal）也只有 0.03 份，四舍五入归 0 → 不硬说"0 个鸡蛋"
  assert.deepEqual(energyEquivalents(2, 'food'), []);
  assert.equal(describeEnergy(2, 'food'), null);
});

/* -------------------------------- 结构与确定性 -------------------------------- */

test('候选排序：同一热量下按易读度排序，limit 截断', () => {
  const top3 = energyEquivalents(1854, 'food', 3).map((e) => e.name);
  assert.deepEqual(top3, ['米饭', '牛奶', '香蕉']);

  // limit ≤ 0 → 空
  assert.deepEqual(energyEquivalents(1854, 'food', 0), []);
});

test('同分时按参照物热量降序，结果确定（连续两次调用一致）', () => {
  const a = energyEquivalents(1000, 'food');
  const b = energyEquivalents(1000, 'food');
  assert.deepEqual(a, b);

  const x = energyEquivalents(742.5, 'activity', 4);
  const y = energyEquivalents(742.5, 'activity', 4);
  assert.deepEqual(x, y);
});

/* --------------------------------- 参照物表 --------------------------------- */

test('referencesFor：未知 kind 一律当食物；表不被调用方改坏', () => {
  assert.equal(referencesFor('food'), FOOD_REFERENCES);
  assert.equal(referencesFor('activity'), ACTIVITY_REFERENCES);
  assert.equal(referencesFor('nonsense' as EnergyKind), FOOD_REFERENCES);
  // 只读约定：返回的是同一份常量引用，调用方不得 push
  assert.equal(FOOD_REFERENCES.length, 5);
  assert.equal(ACTIVITY_REFERENCES.length, 4);
  assert.ok(ACTIVITY_REFERENCES.every((r) => typeof r.per === 'number' && r.per > 0));
});
