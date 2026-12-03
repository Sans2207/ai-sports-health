/**
 * 单位换算测试（规格 4.8.1）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cmToIn,
  convertDistance,
  convertEnergy,
  convertPaceUnit,
  convertSpeedUnit,
  convertWeight,
  estimateMaxHr,
  formatPace,
  getPace,
  getSpeed,
  kgToLb,
  kmToMi,
  paceToSpeed,
  parsePace,
  speedToPace,
} from '../src/units/index.ts';

test('距离：km ↔ mi（1 mi = 1.609344 km）', () => {
  assert.ok(Math.abs(kmToMi(1.609344) - 1) < 1e-9);
  assert.ok(Math.abs(convertDistance(10, 'km', 'mi') - 6.2137) < 0.001);
  assert.equal(convertDistance(5, 'km', 'km'), 5);
});

test('重量：kg ↔ lb（1 lb = 0.45359237 kg）', () => {
  assert.ok(Math.abs(kgToLb(1) - 2.20462) < 0.0001);
  assert.ok(Math.abs(convertWeight(100, 'kg', 'lb') - 220.462) < 0.001);
});

test('长度与能量换算', () => {
  assert.ok(Math.abs(cmToIn(2.54) - 1) < 1e-9);
  assert.ok(Math.abs(convertEnergy(100, 'kcal', 'kJ') - 418.4) < 1e-9);
  assert.ok(Math.abs(convertEnergy(1000, 'kJ', 'kcal') - 239.01) < 0.01);
});

test('配速解析：支持 mm:ss、hh:mm:ss、带引号写法、纯数字按分钟', () => {
  assert.equal(parsePace('5:30'), 330);
  assert.equal(parsePace('1:05:30'), 3930);
  assert.equal(parsePace('5\'30"'), 330);
  assert.equal(parsePace('5.5'), 330);
  assert.equal(parsePace('abc'), null);
});

test('配速格式化：M:SS / H:MM:SS，非法值返回 --', () => {
  assert.equal(formatPace(330), '5:30');
  assert.equal(formatPace(3930), '1:05:30');
  assert.equal(formatPace(305, { padMinutes: true }), '05:05');
  assert.equal(formatPace(null), '--');
  assert.equal(formatPace(0), '--');
});

test('配速与速度计算', () => {
  // 5km / 27:30 → 330 s/km
  assert.equal(getPace(5, 1650), 330);
  assert.equal(getPace(0, 1650), null);
  // 10km / 30min → 20 km/h
  assert.equal(getSpeed(10, 1800), 20);
});

test('配速 ↔ 速度互转', () => {
  assert.equal(paceToSpeed(300), 12); // 5:00/km = 12km/h
  assert.equal(speedToPace(12), 300);
  assert.equal(paceToSpeed(0), null);
});

test('配速与速度的单位换算', () => {
  assert.ok(Math.abs(convertPaceUnit(300, 'km', 'mi') - 300 * 1.609344) < 1e-6);
  assert.ok(Math.abs(convertSpeedUnit(10, 'km', 'mi') - 6.2137) < 0.001);
});

test('最大心率估算（Tanaka）', () => {
  assert.equal(estimateMaxHr(30), 187); // 208 − 21
});
