/**
 * 中国食物成分表行解析器测试。
 *
 * 用的是**真实抓取样本**（白萝卜 / 菜籽油 / 猪肉(后臀尖)），
 * 因为这一层最容易「看着对其实错」：能量是 kJ、脂肪酸是百分比、Tr 与 — 语义不同。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  collectAliases,
  nlcSourceRef,
  parseChinaFoodRow,
  parseSourceCell,
  splitBracketedName,
} from '../src/index.ts';

/** 真实一行（白萝卜，来源 id 371），36 列 */
const RADISH = [
  '371', '', '白萝卜[莱菔](鲜)', '', '', '95%', '93.4g', '95kJ', '0.9g', '0.1g', '', '0.6g', '5.0g',
  '', '20.0μg', '', '—', '0.02mg', '0.03mg', '0.30mg', '21.0mg', '36mg', '26mg', '173mg',
  '61.8mg', '16mg', '0.5mg', '0.30mg', '0.60μg', '0.04mg', '0.09mg', '', '—', '—', '—', '—',
];

/** 真实一行（菜籽油，来源 id 1495）：脂肪酸占比齐全；来源把 id 给成数字、蛋白质为空串 */
const RAPESEED_OIL = [
  '1495', '', '油（菜籽油)[青油]', '', '', '100%', '0.1g', '3696kJ', '', '99.9g', '', '', '0.0g',
  '', '', '', '—', '', '', '', '', '9mg', '9mg', '2mg', '7.0mg', '3mg', '3.7mg', '0.54mg',
  '', '0.18mg', '0.11mg', '', '13.1%', '58.8%', '24.8%', '99.8%',
];

test('单元格：数字吃单位，Tr 是 0，—/空/un 是 null', () => {
  assert.deepEqual(parseSourceCell('95kJ'), { value: 95, unit: 'kJ' });
  assert.deepEqual(parseSourceCell('93.4g'), { value: 93.4, unit: 'g' });
  assert.deepEqual(parseSourceCell('20.0μg'), { value: 20, unit: 'μg' });
  assert.deepEqual(parseSourceCell('0.0g'), { value: 0, unit: 'g' });
  assert.deepEqual(parseSourceCell('95%'), { value: 95, unit: '%' });

  assert.deepEqual(parseSourceCell('Tr'), { value: 0, unit: null });
  assert.deepEqual(parseSourceCell(''), { value: null, unit: null });
  assert.deepEqual(parseSourceCell('—'), { value: null, unit: null });
  assert.deepEqual(parseSourceCell('un'), { value: null, unit: null });
  assert.deepEqual(parseSourceCell(null), { value: null, unit: null });
  assert.deepEqual(parseSourceCell('乱七八糟'), { value: null, unit: null });
});

test('名称拆括号：白萝卜[莱菔](鲜) → 主名 白萝卜，括号内容 莱菔/鲜', () => {
  assert.deepEqual(splitBracketedName('白萝卜[莱菔](鲜)'), { base: '白萝卜', bracketed: ['莱菔', '鲜'] });
  assert.deepEqual(splitBracketedName('豆油'), { base: '豆油', bracketed: [] });
  // 全角括号 + 半角收尾混用（站点真实写法）
  assert.deepEqual(splitBracketedName('油（菜籽油)[青油]'), { base: '油', bracketed: ['菜籽油', '青油'] });
});

test('别名：能被「白萝卜」搜到，也带出俗名「莱菔」', () => {
  const aliases = collectAliases('白萝卜[莱菔](鲜)', '萝卜、菜头');
  assert.equal(aliases.includes('白萝卜'), true);
  assert.equal(aliases.includes('莱菔'), true);
  assert.equal(aliases.includes('萝卜'), true);
  assert.equal(aliases.includes('菜头'), true);
  // 主名与全名相同的不重复塞
  assert.equal(collectAliases('豆油', '').includes('豆油'), false);
});

test('白萝卜整行：能量 kJ → kcal，钠/纤维走列，维生素走面板', () => {
  const rec = parseChinaFoodRow(RADISH, { categorySub: '根菜类' });
  assert.ok(rec);
  assert.equal(rec.sourceId, '371');
  assert.equal(rec.name, '白萝卜[莱菔](鲜)');
  assert.equal(nlcSourceRef(rec.sourceId), 'nlc:371');

  assert.equal(rec.columns.kcal100g, 22.7); // 95kJ ÷ 4.184
  assert.equal(rec.columns.protein100g, 0.9);
  assert.equal(rec.columns.fat100g, 0.1);
  assert.equal(rec.columns.carbs100g, 5.0);
  assert.equal(rec.columns.sodium100g, 61.8);
  assert.equal(rec.columns.fiber100g, null); // 来源空 = 未检测
  assert.equal(rec.columns.cholesterol100g, null);

  assert.equal(rec.panel.values.waterG, 93.4);
  assert.equal(rec.panel.values.ediblePct, 95);
  assert.equal(rec.panel.values.vitaminCMg, 21);
  assert.equal(rec.panel.values.calciumMg, 36);
  assert.equal(rec.panel.values.energyKj, 95);
  assert.equal(rec.panel.categorySub, '根菜类');

  // 未检测的项不该塞进 JSON（缺项即未检测）
  assert.equal('ironMg' in rec.panel.values, true);
  assert.equal('iodineUg' in rec.panel.values, false);
  assert.equal(rec.warnings.length, 0);
});

test('菜籽油整行：脂肪酸百分比换算成 g/100g，营养面板不留空值', () => {
  const rec = parseChinaFoodRow(RAPESEED_OIL);
  assert.ok(rec);
  assert.equal(rec.columns.kcal100g, 883.4);
  assert.equal(rec.columns.fat100g, 99.9);
  assert.equal(rec.columns.saturatedFat100g, 13.09); // 99.9 × 13.1%
  assert.equal(rec.panel.values.sfaPct, 13.1);
  assert.equal(rec.panel.values.mufaPct, 58.8);
  assert.equal(rec.panel.values.faTotalPct, 99.8);
  // 来源没给蛋白质（空串）→ 列上是 null，面板里也没有
  assert.equal(rec.columns.protein100g, null);
  assert.equal('protein100g' in rec.panel.values, false);
  // 有值 0 与「没值」要分开：菜籽油碳水是 0.0g（实测 0），不是未检测
  assert.equal(rec.columns.carbs100g, 0);
});

test('来源把 id 给成数字（不是字符串）时也能解析', () => {
  const row = [...RADISH];
  row[0] = 371 as unknown as string;
  const rec = parseChinaFoodRow(row);
  assert.ok(rec);
  assert.equal(rec.sourceId, '371');
  assert.equal(nlcSourceRef(rec.sourceId), 'nlc:371');
});

test('畸形行：长度不足 / 缺名称 / 缺 id 一律返回 null', () => {
  assert.equal(parseChinaFoodRow(['1', '2', '3']), null);
  assert.equal(parseChinaFoodRow(RADISH.slice(0, 35)), null);
  assert.equal(parseChinaFoodRow(RADISH.map((v, i) => (i === 2 ? '' : v))), null);
  assert.equal(parseChinaFoodRow(RADISH.map((v, i) => (i === 0 ? '' : v))), null);
  assert.equal(parseChinaFoodRow([] as unknown[]), null);
});

test('能量单位成了 kcal 时不猜系数，照用并留痕', () => {
  const row = [...RADISH];
  row[7] = '22.7kcal';
  const rec = parseChinaFoodRow(row);
  assert.ok(rec);
  assert.equal(rec.columns.kcal100g, 22.7);
  assert.equal(rec.warnings.some((w) => w.includes('kcal')), true);
});

test('有脂肪酸占比但缺脂肪含量时不硬算，返回 null 并留痕', () => {
  const row = [...RADISH];
  row[9] = '—'; // 脂肪未检测
  row[32] = '13.1%';
  const rec = parseChinaFoodRow(row);
  assert.ok(rec);
  assert.equal(rec.columns.saturatedFat100g, null);
  assert.equal(rec.warnings.some((w) => w.includes('无法换算')), true);
});
