/**
 * MiFitness 时区换算测试（规格 9.4 关键）
 *
 * 若此处出错，导入的历史数据时间会整体偏移，且难以察觉。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  localDateForOffset,
  mifitnessTimezoneToOffsetMinutes,
  mifitnessToLocalDateTime,
  normalizeEpochMillis,
  offsetDateTimeToUtc,
  offsetMinutesToIana,
  offsetMinutesToLabel,
  toOffsetDateTime,
} from '../src/index.ts';

test('小米 timezone 字段以 15 分钟为单位：32 → UTC+8', () => {
  assert.equal(mifitnessTimezoneToOffsetMinutes(32), 480);
  assert.equal(mifitnessTimezoneToOffsetMinutes('32'), 480);
  assert.equal(mifitnessTimezoneToOffsetMinutes(28), 420); // UTC+7
  assert.equal(mifitnessTimezoneToOffsetMinutes(0), 0);
  assert.equal(mifitnessTimezoneToOffsetMinutes(null), 0);
});

test('偏移量 → 展示标签 / IANA 名', () => {
  assert.equal(offsetMinutesToLabel(480), 'UTC+8');
  assert.equal(offsetMinutesToLabel(-330), 'UTC-5:30');
  assert.equal(offsetMinutesToIana(480), 'Asia/Shanghai');
  assert.equal(offsetMinutesToIana(999), 'UTC+16:39'); // 未登记偏移回退
});

test('时间戳数量级归一化：秒 / 毫秒都能吃', () => {
  assert.equal(normalizeEpochMillis(1760400000), 1760400000000);
  assert.equal(normalizeEpochMillis(1760400000000), 1760400000000);
  assert.equal(normalizeEpochMillis(0), null);
  assert.equal(normalizeEpochMillis('abc'), null);
});

test('按指定偏移解释时间戳（不用系统时区）', () => {
  const utcMidnight = Date.UTC(2026, 9, 14, 0, 0, 0);

  const shanghai = toOffsetDateTime(utcMidnight, 480)!;
  assert.equal(shanghai.date, '2026-10-14');
  assert.equal(shanghai.time, '08:00:00');
  assert.equal(shanghai.dateTime, '2026-10-14 08:00:00');

  const utc = toOffsetDateTime(utcMidnight, 0)!;
  assert.equal(utc.dateTime, '2026-10-14 00:00:00');
});

test('跨日边界：UTC 20:00 在东八区属于次日', () => {
  const t = Date.UTC(2026, 9, 14, 20, 0, 0);
  assert.equal(localDateForOffset(t, 480), '2026-10-15');
  assert.equal(localDateForOffset(t, 0), '2026-10-14');

  const local = mifitnessToLocalDateTime(t / 1000, 32)!;
  assert.equal(local.dateTime, '2026-10-15 04:00:00');
});

test('墙上时间 → UTC 瞬间（反向换算）', () => {
  // 东八区 2026-10-14 08:00 对应 UTC 2026-10-14 00:00
  const utc = offsetDateTimeToUtc(2026, 10, 14, 8, 0, 0, 480);
  assert.equal(utc.getTime(), Date.UTC(2026, 9, 14, 0, 0, 0));
});
