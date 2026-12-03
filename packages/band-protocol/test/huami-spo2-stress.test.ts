/**
 * 血氧 / 压力解析测试
 *
 * 重点覆盖真机上容易出错的点：
 *   - 血氧 65 字节对齐 + 版本头
 *   - 血氧自动/手动标记（>0x80 是自动，值要减 128）
 *   - 血氧自带 epoch 秒时间戳（不靠推算）
 *   - 压力每字节一条 + 0xFF 只递进时间不产样本
 *   - 越界值丢弃
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildTypedStartCommand,
  FETCH_TYPE,
  FETCH_TYPE_LABELS,
  parseSpo2Data,
  parseStressData,
  parserKindFor,
  SPO2_SAMPLE_SIZE,
} from '../src/huami-spo2-stress.ts';

/* ------------------------------------------------------------------ */
/* 抓取类型                                                            */
/* ------------------------------------------------------------------ */

test('抓取类型字节与 Gadgetbridge 的 HuamiFetchDataType 一致', () => {
  assert.equal(FETCH_TYPE.ACTIVITY, 0x01);
  assert.equal(FETCH_TYPE.STRESS_MANUAL, 0x12);
  assert.equal(FETCH_TYPE.STRESS_AUTOMATIC, 0x13);
  assert.equal(FETCH_TYPE.SPO2_NORMAL, 0x25);
  assert.equal(FETCH_TYPE.SPO2_SLEEP, 0x26);
});

test('抓取类型都有中文标签', () => {
  for (const code of Object.values(FETCH_TYPE)) {
    assert.ok(FETCH_TYPE_LABELS[code], `类型 0x${code.toString(16)} 缺标签`);
  }
});

test('parserKindFor 正确分派解析器', () => {
  assert.equal(parserKindFor(FETCH_TYPE.SPO2_NORMAL), 'spo2');
  assert.equal(parserKindFor(FETCH_TYPE.SPO2_SLEEP), 'spo2');
  assert.equal(parserKindFor(FETCH_TYPE.STRESS_AUTOMATIC), 'stress');
  assert.equal(parserKindFor(FETCH_TYPE.STRESS_MANUAL), 'stress');
  assert.equal(parserKindFor(FETCH_TYPE.ACTIVITY), 'activity');
});

/* ------------------------------------------------------------------ */
/* 起始命令                                                            */
/* ------------------------------------------------------------------ */

test('buildTypedStartCommand：10 字节，第 2 字节是类型', () => {
  const cmd = buildTypedStartCommand(new Date(2026, 9, 23, 8, 14, 0), FETCH_TYPE.SPO2_NORMAL);
  assert.equal(cmd.length, 10);
  assert.equal(cmd[0], 0x01, '起始日期命令');
  assert.equal(cmd[1], 0x25, '血氧类型');
});

test('buildTypedStartCommand：活动类型与老的 buildStartDateCommand 结构一致', () => {
  const d = new Date(2026, 9, 23, 8, 14, 30);
  const cmd = buildTypedStartCommand(d, FETCH_TYPE.ACTIVITY);
  assert.equal(cmd[0], 0x01);
  assert.equal(cmd[1], 0x01);
  // 年份 2026 = 0x07EA 小端
  assert.equal(cmd[2], 0xea);
  assert.equal(cmd[3], 0x07);
  assert.equal(cmd[4], 10, '月份 1 起');
  assert.equal(cmd[5], 23);
  assert.equal(cmd[6], 8);
  assert.equal(cmd[7], 14);
  assert.equal(cmd[8], 30);
});

/* ------------------------------------------------------------------ */
/* 血氧解析                                                            */
/* ------------------------------------------------------------------ */

/** 造一条 65 字节血氧样本 */
function spo2Record(epochSecs, rawValue) {
  const b = new Uint8Array(SPO2_SAMPLE_SIZE);
  b[0] = epochSecs & 0xff;
  b[1] = (epochSecs >> 8) & 0xff;
  b[2] = (epochSecs >> 16) & 0xff;
  b[3] = (epochSecs >> 24) & 0xff;
  b[4] = rawValue;
  return b;
}

test('parseSpo2Data：解析单条手动测量（自带时间戳）', () => {
  const epoch = 1792570046; // 2026-10-22T20:07:26Z
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE);
  data[0] = 2; // version
  data.set(spo2Record(epoch, 96), 1); // 96 = 手动

  const out = parseSpo2Data(data);
  assert.equal(out.length, 1);
  assert.equal(out[0].spo2, 96);
  assert.equal(out[0].automatic, false);
  assert.equal(out[0].ts.getTime(), epoch * 1000, '必须用样本自带的 epoch 秒');
});

test('parseSpo2Data：自动测量标记是 +128', () => {
  const epoch = 1792570100;
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE);
  data[0] = 2;
  data.set(spo2Record(epoch, 98 + 128), 1); // 226 = 自动 + 98

  const out = parseSpo2Data(data);
  assert.equal(out.length, 1);
  assert.equal(out[0].spo2, 98, '必须减掉 128 还原');
  assert.equal(out[0].automatic, true);
});

test('parseSpo2Data：多条混排', () => {
  const e1 = 1792570000;
  const e2 = 1792573600;
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE * 2);
  data[0] = 2;
  data.set(spo2Record(e1, 95), 1);
  data.set(spo2Record(e2, 97 + 128), 1 + SPO2_SAMPLE_SIZE);

  const out = parseSpo2Data(data);
  assert.equal(out.length, 2);
  assert.equal(out[0].spo2, 95);
  assert.equal(out[0].automatic, false);
  assert.equal(out[1].spo2, 97);
  assert.equal(out[1].automatic, true);
});

test('parseSpo2Data：版本不是 2 就返回空（不抛错）', () => {
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE);
  data[0] = 1;
  assert.deepEqual(parseSpo2Data(data), []);
});

test('parseSpo2Data：越界值被丢弃', () => {
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE * 3);
  data[0] = 2;
  data.set(spo2Record(1792570000, 96), 1); // 合法
  data.set(spo2Record(1792570060, 20), 1 + SPO2_SAMPLE_SIZE); // 太低
  data.set(spo2Record(1792570120, 130), 1 + SPO2_SAMPLE_SIZE * 2); // 太高

  const out = parseSpo2Data(data);
  assert.equal(out.length, 1, '只留合法的 96');
  assert.equal(out[0].spo2, 96);
});

test('parseSpo2Data：epoch 为 0 的空槽丢弃', () => {
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE);
  data[0] = 2;
  data.set(spo2Record(0, 96), 1);
  assert.deepEqual(parseSpo2Data(data), []);
});

test('parseSpo2Data：长度不是 65 的整数倍时只取整条', () => {
  const data = new Uint8Array(1 + SPO2_SAMPLE_SIZE + 30); // 多 30 字节残片
  data[0] = 2;
  data.set(spo2Record(1792570000, 96), 1);
  const out = parseSpo2Data(data);
  assert.equal(out.length, 1, '残片忽略，不拼出半个样本');
});

test('parseSpo2Data：空输入安全', () => {
  assert.deepEqual(parseSpo2Data(new Uint8Array(0)), []);
});

/* ------------------------------------------------------------------ */
/* 压力解析                                                            */
/* ------------------------------------------------------------------ */

test('parseStressData：每字节一条，从起始时间每分钟递进', () => {
  const start = new Date(2026, 9, 23, 8, 0, 0);
  const data = new Uint8Array([35, 42, 58]);

  const out = parseStressData(data, start);
  assert.equal(out.length, 3);
  assert.equal(out[0].stress, 35);
  assert.equal(out[0].ts.getTime(), start.getTime());
  assert.equal(out[1].ts.getTime(), start.getTime() + 60_000);
  assert.equal(out[2].ts.getTime(), start.getTime() + 120_000);
});

test('parseStressData：0xFF 表示没测到，时间照常前进但不产样本', () => {
  const start = new Date(2026, 9, 23, 8, 0, 0);
  // 第 0 分钟有效、第 1 分钟缺、第 2 分钟有效
  const data = new Uint8Array([30, 0xff, 55]);

  const out = parseStressData(data, start);
  assert.equal(out.length, 2, '缺的那分钟不产样本');
  assert.equal(out[0].stress, 30);
  assert.equal(out[0].ts.getTime(), start.getTime());
  assert.equal(
    out[1].ts.getTime(),
    start.getTime() + 120_000,
    '第二条仍应在第 2 分钟（时间不能压缩）',
  );
});

test('parseStressData：>100 的值丢弃', () => {
  const start = new Date(2026, 9, 23, 8, 0, 0);
  const data = new Uint8Array([50, 150, 60]);
  const out = parseStressData(data, start);
  assert.equal(out.length, 2);
  assert.equal(out[0].stress, 50);
  assert.equal(out[1].stress, 60);
});

test('parseStressData：全 0xFF 返回空', () => {
  const start = new Date(2026, 9, 23, 8, 0, 0);
  assert.deepEqual(parseStressData(new Uint8Array([0xff, 0xff, 0xff]), start), []);
});

test('parseStressData：边界值 0 和 100 都保留', () => {
  const start = new Date(2026, 9, 23, 8, 0, 0);
  const out = parseStressData(new Uint8Array([0, 100]), start);
  assert.equal(out.length, 2);
  assert.equal(out[0].stress, 0);
  assert.equal(out[1].stress, 100);
});

test('parseStressData：空输入安全', () => {
  assert.deepEqual(parseStressData(new Uint8Array(0), new Date()), []);
});
