/**
 * ZeppOS 私有服务测试（实时步数 / 实时心率 / 电量）
 *
 * 重点覆盖真机上最容易翻车的点：
 *   - 步数两种响应（0x04 查询 / 0x07 推送）的**偏移差 1 字节**
 *   - 心率必须是 2 字节且首字节为 0
 *   - 心率 CONTINUE 续期命令的格式
 *   - 电量百分比范围
 *   - chunked 帧往返一致
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATTERY_CMD,
  buildBatteryRequest,
  buildRealtimeHrCommand,
  buildRealtimeStepsCommand,
  buildStepsQueryCommand,
  decodeEndpointFrame,
  encodeEndpointFrames,
  HR_CMD,
  HR_REALTIME_MODE,
  parseBatteryPayload,
  parseRealtimeHeartRate,
  parseStepsPayload,
  STEPS_CMD,
  ZEPP_OS_ENDPOINT,
} from '../src/huami-zeppos-services.ts';

/* ------------------------------------------------------------------ */
/* 端点号                                                              */
/* ------------------------------------------------------------------ */

test('端点号与 Gadgetbridge 一致', () => {
  assert.equal(ZEPP_OS_ENDPOINT.STEPS, 0x0016);
  assert.equal(ZEPP_OS_ENDPOINT.HEART_RATE, 0x001d);
  assert.equal(ZEPP_OS_ENDPOINT.BATTERY, 0x0029);
  assert.equal(ZEPP_OS_ENDPOINT.AUTH, 0x0082);
});

/* ------------------------------------------------------------------ */
/* 步数                                                                */
/* ------------------------------------------------------------------ */

test('步数命令：开启实时推送是 [0x05, 0x01]', () => {
  assert.deepEqual(Array.from(buildRealtimeStepsCommand(true)), [0x05, 0x01]);
});

test('步数命令：关闭实时推送是 [0x05, 0x00]', () => {
  assert.deepEqual(Array.from(buildRealtimeStepsCommand(false)), [0x05, 0x00]);
});

test('步数命令：查询是单字节 [0x03]', () => {
  assert.deepEqual(Array.from(buildStepsQueryCommand()), [0x03]);
});

/** 造 13 字节步数数据（[0] 保留位，[1..2] 步数） */
function stepsData(steps: number): number[] {
  const d = new Array(13).fill(0);
  d[1] = steps & 0xff;
  d[2] = (steps >> 8) & 0xff;
  return d;
}

test('parseStepsPayload：查询响应 0x04（带 status 字节）', () => {
  // 04 | status=01 | 13 字节数据 → 总长 15
  const payload = new Uint8Array([STEPS_CMD.REPLY, 0x01, ...stepsData(12345)]);
  assert.equal(payload.length, 15);
  assert.equal(parseStepsPayload(payload), 12345);
});

test('parseStepsPayload：实时推送 0x07（不带 status 字节）', () => {
  // 07 | 13 字节数据 → 总长 14
  const payload = new Uint8Array([STEPS_CMD.REALTIME_NOTIFICATION, ...stepsData(6789)]);
  assert.equal(payload.length, 14);
  assert.equal(parseStepsPayload(payload), 6789);
});

test('parseStepsPayload：0x04 与 0x07 的偏移差 1 字节，不能搞混', () => {
  // 同样的 13 字节数据，两种封装的解析结果必须相同
  const data = stepsData(4321);
  const asReply = new Uint8Array([STEPS_CMD.REPLY, 0x01, ...data]);
  const asNotify = new Uint8Array([STEPS_CMD.REALTIME_NOTIFICATION, ...data]);
  assert.equal(parseStepsPayload(asReply), 4321);
  assert.equal(parseStepsPayload(asNotify), 4321);
});

test('parseStepsPayload：查询响应 status 非成功时返回 null', () => {
  const payload = new Uint8Array([STEPS_CMD.REPLY, 0x00, ...stepsData(100)]);
  assert.equal(parseStepsPayload(payload), null);
});

test('parseStepsPayload：长度不对返回 null（防止误解出错误步数）', () => {
  // 0x04 必须是 15 字节
  assert.equal(parseStepsPayload(new Uint8Array([0x04, 0x01, 0, 0])), null);
  // 0x07 必须是 14 字节
  assert.equal(parseStepsPayload(new Uint8Array([0x07, 0, 0])), null);
});

test('parseStepsPayload：未知命令返回 null', () => {
  assert.equal(parseStepsPayload(new Uint8Array([0x99, ...stepsData(5)])), null);
});

test('parseStepsPayload：步数取 uint16 小端（大于 255 也正确）', () => {
  const payload = new Uint8Array([STEPS_CMD.REALTIME_NOTIFICATION, ...stepsData(30000)]);
  assert.equal(parseStepsPayload(payload), 30000);
});

/* ------------------------------------------------------------------ */
/* 实时心率                                                            */
/* ------------------------------------------------------------------ */

test('心率命令：START / STOP / CONTINUE 的字节值', () => {
  assert.deepEqual(Array.from(buildRealtimeHrCommand(HR_REALTIME_MODE.START)), [0x04, 0x01]);
  assert.deepEqual(Array.from(buildRealtimeHrCommand(HR_REALTIME_MODE.STOP)), [0x04, 0x00]);
  assert.deepEqual(Array.from(buildRealtimeHrCommand(HR_REALTIME_MODE.CONTINUE)), [0x04, 0x02]);
});

test('心率命令字与 GB 一致', () => {
  assert.equal(HR_CMD.REALTIME_SET, 0x04);
  assert.equal(HR_CMD.REALTIME_ACK, 0x05);
  assert.equal(HR_REALTIME_MODE.STOP, 0x00);
  assert.equal(HR_REALTIME_MODE.START, 0x01);
  assert.equal(HR_REALTIME_MODE.CONTINUE, 0x02);
});

test('parseRealtimeHeartRate：正常值 [0x00, bpm]', () => {
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 78])), 78);
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 25])), 25);
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 249])), 249);
});

test('parseRealtimeHeartRate：首字节不是 0 就无效', () => {
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x01, 78])), null);
});

test('parseRealtimeHeartRate：255 是未测量哨兵', () => {
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 255])), null);
});

test('parseRealtimeHeartRate：超出合理范围丢弃', () => {
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 24])), null, '低于 25');
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 250])), null, '高于 249');
});

test('parseRealtimeHeartRate：长度不是 2 就无效', () => {
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00])), null);
  assert.equal(parseRealtimeHeartRate(new Uint8Array([0x00, 78, 0])), null);
});

/* ------------------------------------------------------------------ */
/* 电量                                                                */
/* ------------------------------------------------------------------ */

test('电量命令：请求是单字节 [0x03]', () => {
  assert.deepEqual(Array.from(buildBatteryRequest()), [0x03]);
  assert.equal(BATTERY_CMD.REQUEST, 0x03);
  assert.equal(BATTERY_CMD.REPLY, 0x04);
});

test('parseBatteryPayload：解出电量百分比', () => {
  const info = parseBatteryPayload(new Uint8Array([0x04, 85, 0, 0, 0]));
  assert.ok(info);
  assert.equal(info!.level, 85);
});

test('parseBatteryPayload：0 和 100 都是合法电量', () => {
  assert.equal(parseBatteryPayload(new Uint8Array([0x04, 0, 0]))!.level, 0);
  assert.equal(parseBatteryPayload(new Uint8Array([0x04, 100, 0]))!.level, 100);
});

test('parseBatteryPayload：>100 视为无效', () => {
  assert.equal(parseBatteryPayload(new Uint8Array([0x04, 101, 0])), null);
});

test('parseBatteryPayload：命令字不对返回 null', () => {
  assert.equal(parseBatteryPayload(new Uint8Array([0x03, 85])), null);
});

/* ------------------------------------------------------------------ */
/* chunked 帧往返                                                      */
/* ------------------------------------------------------------------ */

test('encodeEndpointFrames：单帧明文，能被 decodeEndpointFrame 解回', () => {
  const payload = buildRealtimeStepsCommand(true);
  const frames = encodeEndpointFrames(ZEPP_OS_ENDPOINT.STEPS, 1, payload, { mtu: 247 });

  assert.equal(frames.length, 1, '2 字节命令应该只产生 1 帧');
  const back = decodeEndpointFrame(frames[0]!);
  assert.ok(back);
  assert.equal(back!.endpoint, ZEPP_OS_ENDPOINT.STEPS);
  assert.deepEqual(Array.from(back!.payload), Array.from(payload));
});

test('encodeEndpointFrames：心率命令往返一致', () => {
  const payload = buildRealtimeHrCommand(HR_REALTIME_MODE.CONTINUE);
  const frames = encodeEndpointFrames(ZEPP_OS_ENDPOINT.HEART_RATE, 5, payload, { mtu: 247 });
  const back = decodeEndpointFrame(frames[0]!);
  assert.ok(back);
  assert.equal(back!.endpoint, ZEPP_OS_ENDPOINT.HEART_RATE);
  assert.deepEqual(Array.from(back!.payload), [0x04, 0x02]);
});

test('encodeEndpointFrames：帧首字节必须是 0x03、未加密', () => {
  const frames = encodeEndpointFrames(ZEPP_OS_ENDPOINT.BATTERY, 1, buildBatteryRequest(), {
    mtu: 247,
  });
  const f = frames[0]!;
  assert.equal(f[0], 0x03, 'chunked magic');
  assert.equal((f[1]! & 0x08) === 0, true, '不能是加密帧（端点命令走明文）');
});

test('decodeEndpointFrame：拒绝加密帧', () => {
  const frames = encodeEndpointFrames(ZEPP_OS_ENDPOINT.STEPS, 1, buildStepsQueryCommand(), {
    mtu: 247,
  });
  const f = new Uint8Array(frames[0]!);
  f[1] = f[1]! | 0x08; // 置 ENCRYPTED 位
  assert.equal(decodeEndpointFrame(f), null);
});

test('decodeEndpointFrame：拒绝非 chunked 帧', () => {
  assert.equal(decodeEndpointFrame(new Uint8Array([0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0])), null);
});
