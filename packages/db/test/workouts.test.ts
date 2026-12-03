/**
 * 运动记录读取测试（`BASE_ACTIVITY_SUMMARY`）
 *
 * ## 为什么必须测去重
 * GB 每次同步都会把**同一场运动**再插一遍，表上没有唯一约束。
 * 实测数据库里 14 行 `BASE_ACTIVITY_SUMMARY` 完全是同一条：
 * ```
 *   唯一组合 (START_TIME,END_TIME,KIND,RAW) = 1
 *   总行数                                  = 14
 * ```
 * 不去重的话，一场 58 分钟的跑步会被导入成 14 场，
 * 总时长虚增到 13.6 小时 —— 而且**不会报错**，只是数字悄悄错掉。
 *
 * 这类 bug 只能靠测试盯住，因为它"看起来很成功"。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { activityKindLabel, readHuamiWorkouts, type WorkoutSummary } from '../src/gadgetbridge/huami-adapters.ts';
import type { GbDb } from '../src/gadgetbridge/sqlite.ts';

/**
 * 极简内存假库，只实现 adapters 用到的那几个方法。
 *
 * 用假库而不是真文件：真库路径依赖开发机目录结构，CI 上不存在；
 * 而这里要验的是**去重与时间换算逻辑**，与真实 sqlite 无关。
 */
function fakeDb(rows: Array<Record<string, unknown>>, cols?: string[]): GbDb {
  const columns = cols ?? ['_id', 'START_TIME', 'END_TIME', 'ACTIVITY_KIND', 'RAW_SUMMARY_DATA'];
  const isWorkout = (sql: string) => sql.includes('BASE_ACTIVITY_SUMMARY');

  return {
    hasTable: (t: string) => t === 'BASE_ACTIVITY_SUMMARY' || t === 'DEVICE',
    tableNames: () => ['BASE_ACTIVITY_SUMMARY', 'DEVICE'],
    columnNames: (t: string) =>
      t === 'BASE_ACTIVITY_SUMMARY' ? columns : ['IDENTIFIER', 'NAME'],
    all: <T>(sql: string, params: unknown[] = []): T[] => {
      if (!isWorkout(sql)) return [] as T[];
      let out = rows;
      // 仿真 WHERE START_TIME >= ?
      if (params.length > 0 && typeof params[0] === 'number') {
        const since = params[0] as number;
        out = out.filter((r) => Number(r.START_TIME) >= since);
      }
      return out as unknown as T[];
    },
    get: <T>(sql: string): T | undefined => {
      if (sql.includes('DEVICE')) {
        return { IDENTIFIER: 'EE:F7:4B:77:F2:93', NAME: 'Band 7' } as unknown as T;
      }
      return undefined;
    },
    close: () => {},
  } as unknown as GbDb;
}

/** 造一行运动摘要（时间用毫秒） */
function row(
  startMs: number,
  endMs: number,
  kind = 67109041,
  raw = new Uint8Array([0x00, 0x80, 0x0a, 0x03]),
): Record<string, unknown> {
  return { _id: 1, START_TIME: startMs, END_TIME: endMs, ACTIVITY_KIND: kind, RAW_SUMMARY_DATA: raw };
}

const T0 = Date.UTC(2026, 7, 14, 11, 42, 6); // 2026-08-14 11:42:06Z
const T1 = Date.UTC(2026, 7, 14, 12, 40, 42); // 58.6 分钟后

/* ------------------------------------------------------------------ */
/* 去重                                                                */
/* ------------------------------------------------------------------ */

test('去重：14 行完全相同的记录只产出 1 场运动', () => {
  const rows = Array.from({ length: 14 }, () => row(T0, T1));
  const out = readHuamiWorkouts(fakeDb(rows));

  assert.equal(out.length, 1, '14 行重复必须折叠成 1 场');
  assert.equal(out[0]!.durationMin, 58.6);
});

test('去重：时间或类型不同的记录各算一场', () => {
  const rows = [
    row(T0, T1, 67109041),
    row(T0, T1, 99999), // 同时间但不同类型 → 保留
    row(T1, T1 + 30 * 60_000), // 不同时间 → 保留
  ];
  const out = readHuamiWorkouts(fakeDb(rows));
  assert.equal(out.length, 3);
});

test('去重：RAW_SUMMARY_DATA 不同则视为不同运动（防误合）', () => {
  const rows = [
    row(T0, T1, 67109041, new Uint8Array([1, 2, 3])),
    row(T0, T1, 67109041, new Uint8Array([4, 5, 6])),
  ];
  const out = readHuamiWorkouts(fakeDb(rows));
  assert.equal(out.length, 2, '原始数据不同不该被合并');
});

/* ------------------------------------------------------------------ */
/* 时长与时间                                                          */
/* ------------------------------------------------------------------ */

test('时长：按毫秒差算成分钟，保留 1 位小数', () => {
  const out = readHuamiWorkouts(fakeDb([row(T0, T1)]));
  assert.equal(out[0]!.durationMin, 58.6);
});

test('时长：跨小时的记录算对', () => {
  const start = Date.UTC(2026, 7, 14, 23, 30, 0);
  const end = Date.UTC(2026, 7, 15, 0, 45, 0); // 75 分钟，跨天
  const out = readHuamiWorkouts(fakeDb([row(start, end)]));
  assert.equal(out[0]!.durationMin, 75);
});

test('时长：零或负时长的行被丢弃（脏数据）', () => {
  const rows = [
    row(T0, T0), // 零时长
    row(T1, T0), // 结束早于开始
  ];
  const out = readHuamiWorkouts(fakeDb(rows));
  assert.equal(out.length, 0, '零/负时长不是有效运动');
});

test('时间：输出的是 UTC 时刻，不受本机时区影响', () => {
  const out = readHuamiWorkouts(fakeDb([row(T0, T1)]));
  assert.equal(out[0]!.startTime.getTime(), T0);
  assert.equal(out[0]!.endTime.getTime(), T1);
});

/* ------------------------------------------------------------------ */
/* since 过滤                                                          */
/* ------------------------------------------------------------------ */

test('since：只返回该时刻之后开始的运动', () => {
  const rows = [row(T0, T1), row(T1 + 60_000, T1 + 90 * 60_000)];
  const out = readHuamiWorkouts(fakeDb(rows), { since: new Date(T1) });
  assert.equal(out.length, 1);
  assert.equal(out[0]!.startTime.getTime(), T1 + 60_000);
});

/* ------------------------------------------------------------------ */
/* 类型翻译                                                            */
/* ------------------------------------------------------------------ */

test('类型：实测见过的 67109041 翻成 outdoor_running', () => {
  assert.equal(activityKindLabel(67109041), 'outdoor_running');
});

test('类型：认不出的保留 unknown，不自作主张猜', () => {
  // 猜错比 unknown 更糟："跑步"被算成"游泳"会污染统计
  assert.equal(activityKindLabel(12345), 'unknown');
  assert.equal(activityKindLabel(0), 'unknown');
});

test('类型：原始 kind 数字必须保留在结果里（便于以后补映射）', () => {
  const out = readHuamiWorkouts(fakeDb([row(T0, T1, 67109041)]));
  assert.equal(out[0]!.activityKind, 67109041);
});

/* ------------------------------------------------------------------ */
/* 边界                                                                */
/* ------------------------------------------------------------------ */

test('空表返回空数组（不崩）', () => {
  assert.deepEqual(readHuamiWorkouts(fakeDb([])), []);
});

test('表不存在时返回空数组（不是抛错）', () => {
  const db = {
    hasTable: () => false,
    tableNames: () => [],
    columnNames: () => [],
    all: () => [],
    get: () => undefined,
    close: () => {},
  } as unknown as GbDb;
  assert.deepEqual(readHuamiWorkouts(db), []);
});

test('缺 START_TIME/END_TIME 列时返回空数组', () => {
  const db = fakeDb([row(T0, T1)], ['_id', 'ACTIVITY_KIND']);
  assert.deepEqual(readHuamiWorkouts(db), []);
});

test('结果形状：deviceId 从 DEVICE 表取（MAC 归一成小写连字符）', () => {
  const out: WorkoutSummary[] = readHuamiWorkouts(fakeDb([row(T0, T1)]));
  // resolveDeviceId 把 MAC 归一化：EE:F7:... → ee-f7-...
  assert.equal(out[0]!.deviceId, 'ee-f7-4b-77-f2-93');
});
