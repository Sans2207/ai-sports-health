/**
 * MiFitness 适配器 · 距离单位测试
 *
 * ## 为什么单独为「距离」写一组
 * 单位错了**不会报错**，只是一个安静的错误数字 —— 而且很容易被当成真数据。
 * 这次就是：`distance` 字段单位是米，改动前被当公里写库，
 * 结果「全部记录」里户外跑累计显示 5372 km（15 次跑步跑出五千公里）。
 *
 * 用例里的数值全部取自**线上真实数据**（2026-10-25 库里的 5 条 mifitness 记录），
 * 不是随手编的小数字：1179 / 1202 / 1210 / 2595 / 2689 米。
 * 只有用真实量级，才能在"米 vs 公里"差 1000 倍时真正区分出对错。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseSportRecord } from '../src/mifitness/adapters.ts';

/** 造一行最小可解析的 sport_record（时间戳用真实量级毫秒） */
function row(value: Record<string, unknown>): Record<string, string> {
  return {
    Key: 'outdoor_running',
    Value: JSON.stringify({
      // 2024-12-02T08:00:00+08:00
      start_time: 1733097600000,
      timezone: 32,
      duration: 616,
      ...value,
    }),
  };
}

test('distance 按**米**读：真实线上值 1210 → 1.21 km', () => {
  const parsed = parseSportRecord(row({ distance: 1210 }));
  assert.ok(parsed);
  // 关键断言：不是 1210，而是 1.21
  assert.equal(parsed!.distanceKm, 1.21);
});

test('distance 米→公里：线上 5 条真实值逐条校验', () => {
  const cases: Array<[number, number]> = [
    [1179, 1.18],
    [1202, 1.2],
    [1210, 1.21],
    [2595, 2.6],
    [2689, 2.69],
  ];
  for (const [meters, expectedKm] of cases) {
    const parsed = parseSportRecord(row({ distance: meters }));
    assert.equal(parsed!.distanceKm, expectedKm, `${meters} 米应为 ${expectedKm} km`);
  }
});

test('distance_km 字段已按公里读，不再二次换算', () => {
  const parsed = parseSportRecord(row({ distance_km: 8.6 }));
  // 若被误当米 ÷1000，会得到 0.01 —— 那才是 bug
  assert.equal(parsed!.distanceKm, 8.6);
});

test('totalDistance 字段同样按公里读', () => {
  const parsed = parseSportRecord(row({ totalDistance: 42.5 }));
  assert.equal(parsed!.distanceKm, 42.5);
});

test('百公里骑行不被误除：120 km 给成 distance_km 时保持 120', () => {
  // 这条是用来钉住"不要按数值大小猜单位"的决定：
  // 若实现改成"值 > 100 就当米"，这条会变成 0.12，直接把真实骑行数据毁掉
  const parsed = parseSportRecord(row({ distance_km: 120 }));
  assert.equal(parsed!.distanceKm, 120);
});

test('没有距离字段时为 null，不编造 0', () => {
  const parsed = parseSportRecord(row({}));
  assert.equal(parsed!.distanceKm, null);
});