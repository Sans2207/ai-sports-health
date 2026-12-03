/**
 * WearPacket（protobuf 子集）测试：字段号/线上字节布局 + 编解码往返 + 否定路径。
 *
 * 重点：
 *  - 字段号是互操作事实（改错了手环安静不回应），所以钉 tag 字节；
 *  - 原实现用 `Buffer.from(bytes)` 喂 protobufjs，WebView 里没有 Buffer，
 *    这里验证 `decode(Uint8Array)`（含带 byteOffset 的 subarray 视图）等价。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ACCOUNT_ID,
  DEVICE_TYPE,
  FITNESS_ID,
  PACKET_TYPE,
  buildAuthConfirm,
  buildAuthVerify,
  buildCompanionDevice,
  buildConfirmFitnessId,
  buildFitnessRequest,
  buildRequestFitnessId,
  decodeWearPacket,
  encodeAuthDeviceConfirm,
  encodeAuthDeviceVerify,
  encodeBasicDataReport,
  encodeSportStatus,
  encodeWearPacket,
  protoRoot,
} from '../src/wear.ts';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** 在字节流里找连续子序列（断言 protobuf tag + 值的位置） */
function contains(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

test('枚举常量就是线上事实（PACKET_TYPE / ACCOUNT_ID / FITNESS_ID / DEVICE_TYPE）', () => {
  assert.deepEqual({ ...PACKET_TYPE }, { account: 1, fitness: 8 });
  // 2026-10-18 新增本地绑定 v2 的四个编号（bind.ts 的状态机用），其余保持不变
  assert.deepEqual({ ...ACCOUNT_ID }, { authVerify: 26, authConfirm: 27, bindStartV2: 17, bindVerify: 18, bindConfirm: 19, bindResultV2: 25 });
  assert.deepEqual({ ...DEVICE_TYPE }, { android: 0, ios: 1, vela: 2, other: 15 });
  assert.equal(FITNESS_ID.getTodayFitnessIds, 1);
  assert.equal(FITNESS_ID.getHistoryFitnessIds, 2);
  assert.equal(FITNESS_ID.requestFitnessId, 4);
  assert.equal(FITNESS_ID.confirmFitnessId, 5);
  assert.equal(FITNESS_ID.getSportStatus, 29);
  assert.equal(FITNESS_ID.syncSleepResult, 41);
  assert.equal(FITNESS_ID.wearSportDataV2A, 50);
  assert.equal(FITNESS_ID.reportBasicData, 47);
});

test('WearPacket 顶层字段：type=1 / id=2 / fitness=10 的 tag 字节', () => {
  const bytes = buildFitnessRequest(FITNESS_ID.getTodayFitnessIds);
  // type(8) → 0x08 0x08；id(1) → 0x10 0x01
  assert.equal(hex(bytes), '08081001');
  assert.deepEqual(decodeWearPacket(bytes), { kind: 'other', type: PACKET_TYPE.fitness, id: 1 });
});

test('认证帧：AuthAppVerify / AuthDeviceVerify / AuthDeviceConfirm 往返', () => {
  const appRandom = Uint8Array.from({ length: 16 }, (_, i) => 0xa0 + i);
  const verify = buildAuthVerify(appRandom);
  // Account.auth_app_verify = 字段 30（wiretype 2）→ tag 0xf2 0x01
  assert.ok(contains(verify, [0xf2, 0x01]), `应在字节里出现 tag f2 01：${hex(verify)}`);
  // 注意：这是「app → 设备」方向的帧，本桥只会解码设备回包。
  //
  // 2026-10-18 修正：原实现用 `typeof account.error_code === 'number'` 判定，而 proto2 的
  // uint32 未出现时 protobufjs 也给默认值 0 ⇒ **任何 account 包都会被误判成 account-error**。
  // 现在改成查字段是否真的在线上出现过（hasOwnProperty），所以这条 app→设备 的帧会正确地
  // 落到 other；同时真正的 ErrorCode 回执（含 error_code=0 的成功回执）仍能被识别。
  // 见 bind.test.ts 里「真机成功回执必须识别成 account-error」那条。
  assert.deepEqual(decodeWearPacket(verify), { kind: 'other', type: PACKET_TYPE.account, id: ACCOUNT_ID.authVerify });

  const deviceRandom = new Uint8Array(16).fill(0x11);
  const deviceSign = new Uint8Array(32).fill(0x22);
  const deviceVerify = encodeAuthDeviceVerify(deviceRandom, deviceSign);
  const decodedVerify = decodeWearPacket(deviceVerify);
  assert.equal(decodedVerify.kind, 'auth-device-verify');
  if (decodedVerify.kind !== 'auth-device-verify') return;
  assert.deepEqual([...decodedVerify.deviceRandom], [...deviceRandom]);
  assert.deepEqual([...decodedVerify.deviceSign], [...deviceSign]);
  // 必须是 Uint8Array（不是 Buffer），否则 WebView 里会拿到 Node 对象
  assert.equal(decodedVerify.deviceRandom.constructor.name, 'Uint8Array');

  const ok = decodeWearPacket(encodeAuthDeviceConfirm(true));
  // device_capability 未编码，但 protobufjs 解出的嵌套消息给 optional 标量默认值 0
  assert.deepEqual(ok, { kind: 'auth-device-confirm', confirmResult: true, deviceCapability: 0 });
  const denied = decodeWearPacket(encodeAuthDeviceConfirm(false));
  assert.equal(denied.kind, 'auth-device-confirm');
  if (denied.kind !== 'auth-device-confirm') return;
  assert.equal(denied.confirmResult, false);

  const confirm = buildAuthConfirm(new Uint8Array(32).fill(1), new Uint8Array(20).fill(2));
  // AuthAppConfirm = 字段 32（wiretype 2）→ tag 258 → varint 0x82 0x02
  assert.ok(contains(confirm, [0x82, 0x02]), `应在字节里出现 tag 82 02：${hex(confirm)}`);
});

test('设备能力字段能被解出（AuthDeviceConfirm.device_capability）', () => {
  const bytes = encodeWearPacket({
    type: PACKET_TYPE.account,
    id: ACCOUNT_ID.authConfirm,
    account: { auth_device_confirm: { confirm_result: true, device_capability: 0x1234 } },
  });
  const decoded = decodeWearPacket(bytes);
  assert.equal(decoded.kind, 'auth-device-confirm');
  if (decoded.kind !== 'auth-device-confirm') return;
  assert.equal(decoded.confirmResult, true);
  assert.equal(decoded.deviceCapability, 0x1234);
});

test('CompanionDevice：device_type/device_name/app_capability 编码正确', () => {
  const bytes = buildCompanionDevice('Ash-Health');
  const cd = protoRoot.lookupType('CompanionDevice');
  const decoded = cd.decode(bytes) as unknown as { device_type: number; device_name: string; app_capability: number };
  assert.equal(decoded.device_type, DEVICE_TYPE.android);
  assert.equal(decoded.device_name, 'Ash-Health');
  assert.equal(decoded.app_capability, 0xffffffff);
});

test('BasicData：往返 + 未编码的可选字段解出默认 0', () => {
  const full = encodeBasicDataReport(FITNESS_ID.reportBasicData, {
    steps: 1234,
    calories: 567,
    distance: 888,
    heartRate: 72,
    intensity: 12,
    validStand: 5,
  });
  const decoded = decodeWearPacket(full);
  assert.equal(decoded.kind, 'basic-data');
  if (decoded.kind !== 'basic-data') return;
  assert.equal(decoded.id, FITNESS_ID.reportBasicData);
  assert.deepEqual(decoded.data, { steps: 1234, calories: 567, distance: 888, heartRate: 72, intensity: 12, validStand: 5 });

  const minimal = encodeBasicDataReport(FITNESS_ID.getBasicData, { steps: 0, calories: 0 });
  // 编码时 undefined 的可选字段不上线（只有 steps/calories：08 00 10 00）
  assert.equal(hex(minimal), '0808102c5207ba020408001000');
  const minimalDecoded = decodeWearPacket(minimal);
  assert.equal(minimalDecoded.kind, 'basic-data');
  if (minimalDecoded.kind !== 'basic-data') return;
  // protobufjs 解出的嵌套消息会给 optional 标量填默认值 0（与原 device-bridge 行为一致）：
  // 所以「设备没上报」与「上报了 0」在 BasicData 上不可区分。
  assert.deepEqual(minimalDecoded.data, { steps: 0, calories: 0, distance: 0, heartRate: 0, intensity: 0, validStand: 0 });
});

test('历史数据：ids 列表 / 单条 id 走 bytes 字段（tag 0x1a）', () => {
  const ids = encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id: FITNESS_ID.requestFitnessIds,
    fitness: { ids: Uint8Array.from([FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]) },
  });
  const decodedIds = decodeWearPacket(ids);
  assert.equal(decodedIds.kind, 'fitness-ids');
  if (decodedIds.kind !== 'fitness-ids') return;
  assert.equal(decodedIds.packetId, FITNESS_ID.requestFitnessIds);
  assert.deepEqual(decodedIds.ids, [41, 50]);

  const request = buildRequestFitnessId(FITNESS_ID.syncSleepResult);
  // Fitness.id = 字段 3、wire type 2 → tag 0x1a；值 41 = 0x29
  assert.ok(contains(request, [0x1a, 0x01, 41]), `字节里应有 0x1a 0x01 0x29，实际：${hex(request)}`);
  const decodedRequest = decodeWearPacket(request);
  assert.equal(decodedRequest.kind, 'fitness-id');
  if (decodedRequest.kind !== 'fitness-id') return;
  assert.equal(decodedRequest.packetId, FITNESS_ID.requestFitnessId);
  assert.deepEqual(decodedRequest.fitnessId, [41]);

  const confirm = decodeWearPacket(buildConfirmFitnessId(FITNESS_ID.wearSportDataV2A));
  assert.equal(confirm.kind, 'fitness-id');
  if (confirm.kind !== 'fitness-id') return;
  assert.equal(confirm.packetId, FITNESS_ID.confirmFitnessId);
  assert.deepEqual(confirm.fitnessId, [50]);
});

test('SportStatus：device 上报的运动时长/暂停/类型', () => {
  const decoded = decodeWearPacket(encodeSportStatus(1, 22 * 60, false));
  assert.deepEqual(decoded, { kind: 'sport-status', durationSec: 1320, paused: false, sportType: 1 });
  const paused = decodeWearPacket(encodeSportStatus(2, 5, true));
  assert.equal(paused.kind, 'sport-status');
  if (paused.kind !== 'sport-status') return;
  assert.equal(paused.paused, true);
});

test('decodeWearPacket 接受带 byteOffset 的 Uint8Array 视图（去掉 Buffer 包装后的回归点）', () => {
  const report = encodeBasicDataReport(FITNESS_ID.reportBasicData, { steps: 7, calories: 8 });
  const padded = new Uint8Array(report.length + 10);
  padded.set(report, 5);
  const view = padded.subarray(5, 5 + report.length);
  assert.notEqual(view.byteOffset, 0);
  const decoded = decodeWearPacket(view);
  assert.equal(decoded.kind, 'basic-data');
  if (decoded.kind !== 'basic-data') return;
  assert.equal(decoded.data.steps, 7);

  // Buffer 也是 Uint8Array：传到真机路径时同样可用（Node 侧）
  const decodedFromBuffer = decodeWearPacket(Buffer.from(report));
  assert.equal(decodedFromBuffer.kind, 'basic-data');
});

test('未知 fitness id 不抛错，退化为 other（向前兼容）', () => {
  const decoded = decodeWearPacket(encodeWearPacket({ type: PACKET_TYPE.fitness, id: 250 }));
  assert.deepEqual(decoded, { kind: 'other', type: PACKET_TYPE.fitness, id: 250 });
});

test('否定路径：坏 protobuf 字节必须抛错，不能被当成合法帧', () => {
  // wire type 7 非法
  assert.throws(() => decodeWearPacket(Uint8Array.of(0xff)));
  // 声明了 bytes 字段长度但字节不足
  assert.throws(() => decodeWearPacket(Uint8Array.of(0x52, 0x05, 0x01)));
  // 顶层 tag 后没有值
  assert.throws(() => decodeWearPacket(Uint8Array.of(0x08)));
});
