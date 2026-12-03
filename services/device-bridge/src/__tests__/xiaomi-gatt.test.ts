/**
 * 私有 GATT 挑选逻辑：没有硬件也要能证明"挑得中"与"挑不中会大声报错"。
 * UUID 形状照 16 位 UUID 的 128 位写法（0000xxxx-0000-1000-8000-00805f9b34fb）。
 *
 * 覆盖两套家族：fee0（交接 §14.1，APK 逆向给出，手机 App 实际使用）
 * 与 fe95（AstroBox 对齐，旧实现）。默认 fee0 优先、fe95 兜底、显式参数最高优先。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { pickXiaomiGatt, XIAOMI_BLE_KEY, XIAOMI_FEE0_KEY } from '../transports/xiaomi-gatt.ts';

// --- fe95 家族（AstroBox） ---
const SVC = '0000fe95-0000-1000-8000-00805f9b34fb';
const WRITE = '0000005f-0000-1000-8000-00805f9b34fb';
const NOTIFY = '0000005e-0000-1000-8000-00805f9b34fb';
const OTHER = '00000050-0000-1000-8000-00805f9b34fb';

// --- fee0 家族（交接 §14.1：小米运动健康 / 手环 11） ---
const FEE0_SVC = '0000fee0-0000-1000-8000-00805f9b34fb';
const FF01 = '0000ff01-0000-1000-8000-00805f9b34fb';
const FF0C = '0000ff0c-0000-1000-8000-00805f9b34fb';

const ok = [
  { service: SVC, uuid: OTHER, writable: true, notifiable: false },
  { service: SVC, uuid: WRITE, writable: true, notifiable: false },
  { service: SVC, uuid: NOTIFY, writable: false, notifiable: true },
  { service: '0000180d-0000-1000-8000-00805f9b34fb', uuid: '00002a37-0000-1000-8000-00805f9b34fb', writable: false, notifiable: true },
];

const fee0 = [
  { service: FEE0_SVC, uuid: OTHER, writable: true, notifiable: false },
  { service: FEE0_SVC, uuid: FF01, writable: true, notifiable: false },
  { service: FEE0_SVC, uuid: FF0C, writable: false, notifiable: true },
  { service: '0000180d-0000-1000-8000-00805f9b34fb', uuid: '00002a37-0000-1000-8000-00805f9b34fb', writable: false, notifiable: true },
];

test('关键字口径：fe95 / 005f / 005e 与 fee0 / ff01 / ff0c', () => {
  assert.equal(XIAOMI_BLE_KEY.service, 'fe95');
  assert.equal(XIAOMI_BLE_KEY.write, '005f');
  assert.equal(XIAOMI_BLE_KEY.notify, '005e');
  assert.equal(XIAOMI_FEE0_KEY.service, 'fee0');
  assert.equal(XIAOMI_FEE0_KEY.write, 'ff01');
  assert.equal(XIAOMI_FEE0_KEY.notify, 'ff0c');
});

test('能从混合服务里挑出小米的写/通知特征（fe95 兜底家族）', () => {
  const p = pickXiaomiGatt(ok);
  assert.equal(p.family, 'fe95');
  assert.equal(p.service, SVC);
  assert.equal(p.write, WRITE);
  assert.equal(p.notify, NOTIFY);
});

test('没有 fee0/fe95 服务时直接报错（不猜"第一个可写的"）', () => {
  const onlyHrs = ok.filter((c) => c.service !== SVC);
  assert.throws(() => pickXiaomiGatt(onlyHrs), /fe95/);
});

test('服务在但缺 005e 通知特征时报错', () => {
  assert.throws(() => pickXiaomiGatt(ok.filter((c) => c.uuid !== NOTIFY)), /通知特征/);
});

test('服务在但缺 005f 写特征时报错', () => {
  assert.throws(() => pickXiaomiGatt(ok.filter((c) => c.uuid !== WRITE)), /可写特征/);
});

test('显式 UUID 覆盖优先（固件差异时的逃生口）', () => {
  const p = pickXiaomiGatt(ok, {
    serviceUuid: 'fe95',
    writeCharUuid: OTHER,
    notifyCharUuid: NOTIFY,
  });
  assert.equal(p.family, 'fe95');
  assert.equal(p.write, OTHER);
  assert.equal(p.notify, NOTIFY);
});

// ===== 新增：fee0 家族（交接 §14.1） =====

test('fee0 家族：命中 ff01 写 / ff0c 通知', () => {
  const p = pickXiaomiGatt(fee0);
  assert.equal(p.family, 'fee0');
  assert.equal(p.service, FEE0_SVC);
  assert.equal(p.write, FF01);
  assert.equal(p.notify, FF0C);
});

test('fee0 找不到关键字时退化为该服务里任意可写/可通知（§14.1 原文）', () => {
  const fallbackWrite = '0000abc1-0000-1000-8000-00805f9b34fb';
  const fallbackNotify = '0000abc2-0000-1000-8000-00805f9b34fb';
  const p = pickXiaomiGatt([
    { service: FEE0_SVC, uuid: fallbackWrite, writable: true, notifiable: false },
    { service: FEE0_SVC, uuid: fallbackNotify, writable: false, notifiable: true },
  ]);
  assert.equal(p.family, 'fee0');
  assert.equal(p.write, fallbackWrite);
  assert.equal(p.notify, fallbackNotify);
});

test('fee0 退化时不会把同一个特征同时当写和通知（真机：手环 7 的 00002a2b）', () => {
  // 手环 7 的 fee0 里没有 ff01/ff0c，第一个可写特征恰好也可通知，
  // 旧逻辑会把同一个特征同时选成写+通知 —— 那样写出去的帧不可能被正确接收。
  const bothRoles = '00002a2b-0000-1000-8000-00805f9b34fb';
  const pureNotify = '00000002-0000-3512-2118-0009af100700';
  const p = pickXiaomiGatt([
    { service: FEE0_SVC, uuid: bothRoles, writable: true, notifiable: true },
    { service: FEE0_SVC, uuid: pureNotify, writable: false, notifiable: true },
  ]);
  assert.equal(p.family, 'fee0');
  assert.equal(p.write, bothRoles);
  assert.notEqual(p.notify, p.write);
  assert.equal(p.notify, pureNotify);
});

test('fee0 优先于 fe95（两族同时存在时选 fee0）', () => {
  const p = pickXiaomiGatt([...fee0, ...ok]);
  assert.equal(p.family, 'fee0');
  assert.equal(p.service, FEE0_SVC);
  assert.equal(p.write, FF01);
  assert.equal(p.notify, FF0C);
});

test('显式 serviceUuid 仍压过 fee0 优先级（可强制走 fe95）', () => {
  const p = pickXiaomiGatt([...fee0, ...ok], { serviceUuid: 'fe95' });
  assert.equal(p.family, 'fe95');
  assert.equal(p.service, SVC);
  assert.equal(p.write, WRITE);
  assert.equal(p.notify, NOTIFY);
});

test('fee0 与 fe95 都没有时报错，同时提到两者并提示显式指定 serviceUuid', () => {
  const onlyHrs = ok.filter((c) => c.service !== SVC);
  assert.throws(
    () => pickXiaomiGatt(onlyHrs),
    (err: unknown) =>
      err instanceof Error && /fee0/.test(err.message) && /fe95/.test(err.message) && /serviceUuid/.test(err.message),
  );
});
