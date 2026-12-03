/**
 * 共享包里的 GATT 挑选逻辑（从 device-bridge 搬运而来）。
 *
 * 这里只覆盖「搬运无损」的最小证据面：fee0 命中 ff01/ff0c、fe95 兜底、
 * 两族都没有时同时提到两族。细粒度行为（显式参数覆盖、缺特征报错、
 * fee0 关键字对不上时退化）由 device-bridge 的 src/__tests__/xiaomi-gatt.test.ts
 * 通过薄壳继续钉着，不在这里重复。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { pickXiaomiGatt, XIAOMI_BLE_KEY, XIAOMI_FEE0_KEY } from '../src/gatt.ts';
import * as entry from '../src/index.ts';

const FE95_SVC = '0000fe95-0000-1000-8000-00805f9b34fb';
const FE95_WRITE = '0000005f-0000-1000-8000-00805f9b34fb';
const FE95_NOTIFY = '0000005e-0000-1000-8000-00805f9b34fb';

const FEE0_SVC = '0000fee0-0000-1000-8000-00805f9b34fb';
const FF01 = '0000ff01-0000-1000-8000-00805f9b34fb';
const FF0C = '0000ff0c-0000-1000-8000-00805f9b34fb';

const fe95 = [
  { service: FE95_SVC, uuid: FE95_WRITE, writable: true, notifiable: false },
  { service: FE95_SVC, uuid: FE95_NOTIFY, writable: false, notifiable: true },
  { service: '0000180d-0000-1000-8000-00805f9b34fb', uuid: '00002a37-0000-1000-8000-00805f9b34fb', writable: false, notifiable: true },
];

const fee0 = [
  { service: FEE0_SVC, uuid: FF01, writable: true, notifiable: false },
  { service: FEE0_SVC, uuid: FF0C, writable: false, notifiable: true },
];

test('关键字常量与搬运前一致', () => {
  assert.deepEqual({ ...XIAOMI_BLE_KEY }, { service: 'fe95', write: '005f', notify: '005e' });
  assert.deepEqual({ ...XIAOMI_FEE0_KEY }, { service: 'fee0', write: 'ff01', notify: 'ff0c' });
});

test('fee0 家族命中 ff01 写 / ff0c 通知', () => {
  const pick = pickXiaomiGatt(fee0);
  assert.equal(pick.family, 'fee0');
  assert.equal(pick.service, FEE0_SVC);
  assert.equal(pick.write, FF01);
  assert.equal(pick.notify, FF0C);
});

test('只有 fe95 时兜底命中 005f / 005e', () => {
  const pick = pickXiaomiGatt(fe95);
  assert.equal(pick.family, 'fe95');
  assert.equal(pick.service, FE95_SVC);
  assert.equal(pick.write, FE95_WRITE);
  assert.equal(pick.notify, FE95_NOTIFY);
});

test('两族都没有时报错，消息同时提到 fee0 与 fe95', () => {
  assert.throws(
    () => pickXiaomiGatt([fe95[2]!]),
    (err: unknown) => err instanceof Error && /fee0/.test(err.message) && /fe95/.test(err.message),
  );
});

test('包入口 re-export 了 GATT 选择 API（apps/web 从 @ash/band-protocol 导入）', () => {
  assert.equal(typeof entry.pickXiaomiGatt, 'function');
  assert.equal(entry.XIAOMI_BLE_KEY.service, 'fe95');
  assert.equal(entry.XIAOMI_FEE0_KEY.service, 'fee0');
});
