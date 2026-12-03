/**
 * 0x2A37 报文解码自测（`pnpm --filter @ash/web test` 会自动带上这个文件）
 *
 * 为什么值得单测：手机中继这条链路在这台机器上**出不了 APK、也扫不到真手环**
 * （缺 Android SDK 的 platforms/），所以"心率解对没有"是唯一能在本机证明的协议事实。
 * 构造帧按 Bluetooth SIG Heart Rate Profile 6.2.63 的 Flags 位定义逐位摆出来，
 * 覆盖 uint8/uint16、Energy Expended 造成的偏移、RR 列表、脏帧。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HR_MEASUREMENT_UUID,
  HR_SERVICE_UUID,
  parseHeartRateMeasurement,
} from '../hr-measurement.ts';

/** 字节数组 → 插件回调里的那种 DataView */
function frame(bytes: number[]): DataView {
  const buffer = new Uint8Array(bytes);
  return new DataView(buffer.buffer);
}

test('SIG 标准 UUID 用插件要求的 128 位小写形式', () => {
  assert.equal(HR_SERVICE_UUID, '0000180d-0000-1000-8000-00805f9b34fb');
  assert.equal(HR_MEASUREMENT_UUID, '00002a37-0000-1000-8000-00805f9b34fb');
});

test('flags=0x00：uint8 心率', () => {
  const parsed = parseHeartRateMeasurement(frame([0x00, 72]));
  assert.ok(parsed);
  assert.equal(parsed.heartRate, 72);
  assert.equal(parsed.sensorContact, null); // 没声明支持接触检测 → 不猜
  assert.equal(parsed.rrIntervalCount, 0);
});

test('flags=0x01：uint16 小端心率（150 = 0x96 0x00）', () => {
  const parsed = parseHeartRateMeasurement(frame([0x01, 0x96, 0x00]));
  assert.ok(parsed);
  assert.equal(parsed.heartRate, 150);
});

test('flags=0x06：支持接触检测且已接触', () => {
  const contact = parseHeartRateMeasurement(frame([0x06, 65]));
  assert.ok(contact);
  assert.equal(contact.heartRate, 65);
  assert.equal(contact.sensorContact, true);
  // bit1 支持、bit2 未置位 → 明确"没接触"
  const apart = parseHeartRateMeasurement(frame([0x02, 65]));
  assert.equal(apart?.sensorContact, false);
});

test('flags=0x08：uint8 + Energy Expended（2 字节要跳掉，别把能量读成心率）', () => {
  const parsed = parseHeartRateMeasurement(frame([0x08, 72, 0xe8, 0x03])); // 1000 kJ
  assert.ok(parsed);
  assert.equal(parsed.heartRate, 72);
  assert.equal(parsed.hasEnergyExpended, true);
  assert.equal(parsed.rrIntervalCount, 0);
});

test('flags=0x10：uint8 + RR 列表（RR 不入库，但要数对个数）', () => {
  const parsed = parseHeartRateMeasurement(frame([0x10, 72, 0x00, 0x04, 0x10, 0x04]));
  assert.ok(parsed);
  assert.equal(parsed.heartRate, 72);
  assert.equal(parsed.rrIntervalCount, 2);
});

test('flags=0x19：uint16 + Energy + RR —— 偏移最容易错的一种组合', () => {
  // flags: bit0=1(16位) bit3=1(能量) bit4=1(RR) → 0x19
  const bytes = [0x19, 0x48, 0x00, 0xe8, 0x03, 0x00, 0x04]; // HR=72, energy=1000, RR×1
  const parsed = parseHeartRateMeasurement(frame(bytes));
  assert.ok(parsed);
  assert.equal(parsed.heartRate, 72);
  assert.equal(parsed.hasEnergyExpended, true);
  assert.equal(parsed.rrIntervalCount, 1);
});

test('脏帧一律拒绝：太短 / 心率为 0 / 生理不可能', () => {
  assert.equal(parseHeartRateMeasurement(frame([])), null);
  assert.equal(parseHeartRateMeasurement(frame([0x00])), null); // 只有 flags
  assert.equal(parseHeartRateMeasurement(frame([0x01, 0x48])), null); // 声明 16 位却只有 1 字节
  assert.equal(parseHeartRateMeasurement(frame([0x08, 0x10])), null); // 声明能量但长度不够
  assert.equal(parseHeartRateMeasurement(frame([0x00, 0x00])), null); // HR=0
  assert.equal(parseHeartRateMeasurement(frame([0x01, 0x2c, 0x01])), null); // 300 → 不可能
});
