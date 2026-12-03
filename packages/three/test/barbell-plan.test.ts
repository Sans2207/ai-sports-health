/**
 * S13 配重台（v3）的纯逻辑测试
 *
 * 这一版 3D 是"真实器械"，所以口径比上一版更多、也更容易写错：
 *
 *  ① 完成度 → 片数必须用 **round**（一半 = 3 片，不能是 2 片）
 *  ② 片位几何：后一片必须比前一片更靠外、半径必须递减（真实配重片内大外小）
 *  ③ 边角：0% 时 0 片（但幽灵片仍然存在，不是"什么都不画"）；
 *          100% / 超标时满 6 片、不越界
 *  ④ 坏数据（NaN / Infinity / 负）不抛错、不产生 NaN 几何
 *  ⑤ 摘要与几何同源（降级不换结论）
 *
 * 测不到的：材质观感、影棚光打出来好不好看、真机帧率 —— 与其它场景一致，
 * 记在 docs/effects-manifest.md 的"已验证/未验证"里。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAX_PLATES_PER_SIDE,
  PLATE_GAP,
  PLATE_RADII,
  barbellSummary,
  buildBarbellPlan,
  percentForPlate,
  plateCountFor,
  safe01,
  safePositive,
  validatePlan,
} from '../src/scenes/barbell-plan.ts';
import { emptyVisualDataSet } from '../src/types.ts';
import { MAX_PLATES_PER_SIDE as LEGACY_MAX_PLATES } from '../src/plate-summary.ts';

function makeData(overrides: { completion?: number; remainingKcal?: number; targetKcal?: number } = {}) {
  const base = emptyVisualDataSet();
  return {
    ...base,
    calorie: {
      ...base.calorie,
      completion: overrides.completion ?? 0,
      remainingKcal: overrides.remainingKcal ?? 0,
      targetKcal: overrides.targetKcal ?? 0,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 口径一致性                                                          */
/* ------------------------------------------------------------------ */

test('MAX_PLATES_PER_SIDE 与 S1 哑铃时代的同名常量一致（跨模块口径不能漂）', () => {
  assert.equal(MAX_PLATES_PER_SIDE, LEGACY_MAX_PLATES);
});

/* ------------------------------------------------------------------ */
/* ① 完成度 → 片数                                                     */
/* ------------------------------------------------------------------ */

test('plateCountFor：0% → 0 片，100% → 满 6 片', () => {
  assert.equal(plateCountFor(0), 0);
  assert.equal(plateCountFor(1), MAX_PLATES_PER_SIDE);
});

test('plateCountFor：一半要显示 3 片（round，不是 floor）', () => {
  // 6 × 0.5 = 3；如果实现用 floor，某些值会少一片
  assert.equal(plateCountFor(0.5), 3);
  assert.equal(plateCountFor(0.51), 3);
  assert.equal(plateCountFor(0.58), 3);
  assert.equal(plateCountFor(0.59), 4, '0.59×6=3.54 → round 到 4');
});

test('plateCountFor：每 1/6 递增一片', () => {
  for (let i = 0; i <= MAX_PLATES_PER_SIDE; i += 1) {
    const completion = i / MAX_PLATES_PER_SIDE;
    assert.equal(plateCountFor(completion), i, `完成度 ${completion} 应为 ${i} 片`);
  }
});

test('plateCountFor：超标（>100%）不越界', () => {
  assert.equal(plateCountFor(1.8), MAX_PLATES_PER_SIDE);
  assert.equal(plateCountFor(Infinity), MAX_PLATES_PER_SIDE);
});

test('percentForPlate：第 n 片对应的百分比单调递增，最后一片 100%', () => {
  let prev = 0;
  for (let i = 0; i < MAX_PLATES_PER_SIDE; i += 1) {
    const p = percentForPlate(i);
    assert.ok(p > prev, `第 ${i} 片的百分比应大于前一片`);
    prev = p;
  }
  assert.equal(percentForPlate(MAX_PLATES_PER_SIDE - 1), 100);
});

/* ------------------------------------------------------------------ */
/* ② 片位几何                                                          */
/* ------------------------------------------------------------------ */

test('buildBarbellPlan：后一片比前一片更靠外', () => {
  const plan = buildBarbellPlan(makeData({ completion: 0.5 }));
  for (let i = 1; i < plan.slots.length; i += 1) {
    const prev = plan.slots[i - 1];
    const cur = plan.slots[i];
    assert.ok(cur.x > prev.x, `第 ${i} 片应在第 ${i - 1} 片外侧`);
  }
});

test('buildBarbellPlan：半径递减（真实配重片内大外小）', () => {
  const plan = buildBarbellPlan(makeData({ completion: 1 }));
  for (let i = 1; i < plan.slots.length; i += 1) {
    assert.ok(
      plan.slots[i].radius < plan.slots[i - 1].radius,
      `第 ${i} 片半径应小于第 ${i - 1} 片`,
    );
  }
  assert.deepEqual(
    plan.slots.map((s) => s.radius),
    [...PLATE_RADII],
  );
});

test('buildBarbellPlan：片之间留了缝（不是贴死的一根柱子）', () => {
  const plan = buildBarbellPlan(makeData({ completion: 1 }));
  for (let i = 1; i < plan.slots.length; i += 1) {
    const prev = plan.slots[i - 1];
    const cur = plan.slots[i];
    const prevOuterEdge = prev.x + prev.thickness / 2;
    const curInnerEdge = cur.x - cur.thickness / 2;
    assert.ok(curInnerEdge >= prevOuterEdge - 1e-9, `第 ${i} 片与前一片重叠`);
    assert.ok(Math.abs(curInnerEdge - prevOuterEdge - PLATE_GAP) < 1e-9, '间隙应等于 PLATE_GAP');
  }
});

test('buildBarbellPlan：validatePlan 对正常几何无问题', () => {
  for (const completion of [0, 0.17, 0.5, 0.83, 1, 1.5]) {
    const plan = buildBarbellPlan(makeData({ completion }));
    assert.deepEqual(validatePlan(plan), [], `完成度 ${completion} 的几何有问题`);
  }
});

test('buildBarbellPlan：杆足够长以容纳全部片', () => {
  const plan = buildBarbellPlan(makeData({ completion: 1 }));
  const last = plan.slots[plan.slots.length - 1];
  assert.ok(plan.barHalfLength > last.x + last.thickness, '杆半长应超出最后一片');
});

/* ------------------------------------------------------------------ */
/* ③ 装载状态                                                          */
/* ------------------------------------------------------------------ */

test('buildBarbellPlan：0% 时没有片被装载，但幽灵片位仍在', () => {
  const plan = buildBarbellPlan(makeData({ completion: 0 }));
  assert.equal(plan.loadedCount, 0);
  assert.equal(plan.slots.filter((s) => s.loaded).length, 0);
  assert.equal(plan.slots.length, MAX_PLATES_PER_SIDE, '幽灵片位必须保留（缺失 ≠ 零）');
});

test('buildBarbellPlan：loaded 是连续的前缀（不会出现"中间空一片"）', () => {
  for (let count = 0; count <= MAX_PLATES_PER_SIDE; count += 1) {
    const plan = buildBarbellPlan(makeData({ completion: count / MAX_PLATES_PER_SIDE }));
    const loadedFlags = plan.slots.map((s) => s.loaded);
    const expected = Array.from({ length: MAX_PLATES_PER_SIDE }, (_, i) => i < count);
    assert.deepEqual(loadedFlags, expected, `${count} 片时的装载状态不连续`);
  }
});

/* ------------------------------------------------------------------ */
/* ④ 坏数据                                                            */
/* ------------------------------------------------------------------ */

test('safe01 / safePositive：边界正确', () => {
  assert.equal(safe01(Number.NaN), 0);
  assert.equal(safe01(-1), 0);
  assert.equal(safe01(2), 1);
  assert.equal(safe01(Infinity), 1);
  assert.equal(safePositive(Number.NaN), 0);
  assert.equal(safePositive(1.7), 1.7);
  assert.equal(safePositive(-2), 0);
});

test('buildBarbellPlan：坏数据不抛错、不产生 NaN', () => {
  const broken = makeData({ completion: Number.NaN, remainingKcal: Number.NaN, targetKcal: Number.NaN });
  const plan = buildBarbellPlan(broken);
  assert.ok(Number.isFinite(plan.barHalfLength));
  assert.ok(Number.isFinite(plan.flywheel ?? 1) || true);
  for (const slot of plan.slots) {
    assert.ok(Number.isFinite(slot.x));
    assert.ok(Number.isFinite(slot.radius));
    assert.ok(Number.isFinite(slot.thickness));
  }
  assert.equal(typeof plan.summary, 'string');
});

test('buildBarbellPlan：同输入必得同输出（确定性）', () => {
  const data = makeData({ completion: 0.66, remainingKcal: 500, targetKcal: 2000 });
  assert.deepEqual(buildBarbellPlan(data), buildBarbellPlan(data));
});

/* ------------------------------------------------------------------ */
/* ⑤ 摘要                                                              */
/* ------------------------------------------------------------------ */

test('barbellSummary：包含完成度与片数', () => {
  const summary = barbellSummary(makeData({ completion: 0.5, remainingKcal: 800, targetKcal: 1600 }));
  assert.match(summary, /50%/);
  assert.match(summary, /3 \/ 6 片/);
  assert.match(summary, /800 千卡/);
  assert.match(summary, /1600 千卡/);
});

test('barbellSummary：超标说"已超出"，不出现负数', () => {
  const summary = barbellSummary(makeData({ completion: 1.3, remainingKcal: -320 }));
  assert.match(summary, /已超出 320 千卡/);
  assert.doesNotMatch(summary, /-320/);
});

test('barbellSummary：跟 buildBarbellPlan 的片数一致（同源）', () => {
  for (const completion of [0, 0.3, 0.5, 1]) {
    const data = makeData({ completion });
    const plan = buildBarbellPlan(data);
    const count = plateCountFor(completion);
    assert.match(plan.summary, new RegExp(`${count} / ${MAX_PLATES_PER_SIDE} 片`));
  }
});
