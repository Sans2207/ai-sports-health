/**
 * 历史数据（FITNESS 通道）命令层的线格式测试。
 *
 * 这里断言的是**字节布局**，不是"函数没抛异常"：字段号一旦被改错，
 * 手环会安静地不回应（小程序常见的"看起来发了"），所以必须钉住 tag。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PACKET_TYPE,
  FITNESS_ID,
  buildFitnessRequest,
  buildRequestFitnessId,
  buildConfirmFitnessId,
  decodeWearPacket,
  encodeWearPacket,
} from '../protocol/wear.ts';

/** 在字节流里找连续子序列（用于断言 protobuf tag + 值的位置） */
function contains(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

test('命令号与 AstroBox FitnessID 对齐（枚举值本身就是线上事实）', () => {
  assert.equal(FITNESS_ID.getTodayFitnessIds, 1);
  assert.equal(FITNESS_ID.getHistoryFitnessIds, 2);
  assert.equal(FITNESS_ID.requestFitnessId, 4);
  assert.equal(FITNESS_ID.confirmFitnessId, 5);
  assert.equal(FITNESS_ID.syncSleepResult, 41);
  assert.equal(FITNESS_ID.wearSportDataV2A, 50);
});

test('GET_TODAY_FITNESS_IDS 是空 payload 的 fitness 包', () => {
  const bytes = buildFitnessRequest(FITNESS_ID.getTodayFitnessIds);
  const decoded = decodeWearPacket(bytes);
  assert.deepEqual(decoded, { kind: 'other', type: PACKET_TYPE.fitness, id: 1 });
});

test('设备回报的 ids 能被解成数字列表（bytes 字段）', () => {
  const bytes = encodeWearPacket({
    type: PACKET_TYPE.fitness,
    id: FITNESS_ID.requestFitnessIds,
    fitness: { ids: Uint8Array.from([FITNESS_ID.syncSleepResult, FITNESS_ID.wearSportDataV2A]) },
  });
  const decoded = decodeWearPacket(bytes);
  assert.equal(decoded.kind, 'fitness-ids');
  if (decoded.kind !== 'fitness-ids') return;
  assert.deepEqual(decoded.ids, [41, 50]);
  assert.equal(decoded.packetId, 3);
});

test('REQUEST_FITNESS_ID 的 id 走 bytes 字段（tag 0x1a + 长度 + 值）', () => {
  const bytes = buildRequestFitnessId(FITNESS_ID.syncSleepResult);
  // Fitness.id = 字段 3、wire type 2 → tag 0x1a；值 41 = 0x29
  assert.ok(contains(bytes, [0x1a, 0x01, 41]), `字节里应有 0x1a 0x01 0x29，实际：${Buffer.from(bytes).toString('hex')}`);

  const decoded = decodeWearPacket(bytes);
  assert.equal(decoded.kind, 'fitness-id');
  if (decoded.kind !== 'fitness-id') return;
  assert.equal(decoded.packetId, 4);
  assert.deepEqual(decoded.fitnessId, [41]);
  // 反例：请求绝不能被解成确认（两者 payload 形状相同，只靠包 id 区分）
  assert.notEqual(decoded.packetId, FITNESS_ID.confirmFitnessId);
});

test('CONFIRM_FITNESS_ID 用包 id=5 而不是 4', () => {
  const decoded = decodeWearPacket(buildConfirmFitnessId(FITNESS_ID.wearSportDataV2A));
  assert.equal(decoded.kind, 'fitness-id');
  if (decoded.kind !== 'fitness-id') return;
  assert.equal(decoded.packetId, 5);
  assert.deepEqual(decoded.fitnessId, [50]);
});

test('未知的 fitness id 不抛错，退化为 other（向前兼容）', () => {
  const decoded = decodeWearPacket(encodeWearPacket({ type: PACKET_TYPE.fitness, id: 250 }));
  assert.deepEqual(decoded, { kind: 'other', type: PACKET_TYPE.fitness, id: 250 });
});
