/**
 * Band 8-11（`XIAOMI_*`）适配器测试
 *
 * ## 最需要盯住的是什么
 * 这套表里**三种时间戳单位混在一起**，而且错的时候不报错 ——
 * 秒当成毫秒会得到 1970 年，毫秒当成秒会得到 5 万年以后，
 * 两种结果都会安静地写进库。所以每个读取函数都配一个"单位正确"的用例，
 * 用**真实量级的数值**去验（1.7e9 vs 1.7e12），而不是拿小数字随便对付。
 *
 * ## 数据来源
 * 表结构与单位全部取自 GB 源码的 `setTimestamp()` 调用点，
 * 不是猜的（见 `xiaomi-adapters.ts` 顶部那张表）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  decodeXiaomiSleepStage,
  isPlausibleSpo2,
  isPlausibleStress,
  looksLikeXiaomiDb,
  MANUAL_TYPE,
  readXiaomiActivitySamples,
  readXiaomiDailySummary,
  readXiaomiManualSamples,
  readXiaomiSleepStages,
  XIAOMI_TABLES,
} from '../src/gadgetbridge/xiaomi-adapters.ts';
import type { GbDb } from '../src/gadgetbridge/sqlite.ts';

/* ------------------------------------------------------------------ */
/* 假库                                                                */
/* ------------------------------------------------------------------ */

/** 每张表的行数据 + 列名由调用方给 */
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>): GbDb {
  const names = new Set([...Object.keys(tables), 'DEVICE']);
  return {
    hasTable: (t: string) => names.has(t),
    tableNames: () => [...names],
    columnNames: (t: string) =>
      t === 'DEVICE'
        ? ['IDENTIFIER', 'NAME']
        : Object.keys(tables[t]?.[0] ?? {}),
    all: <T>(sql: string, params: unknown[] = []): T[] => {
      // 从 SQL 里抠出表名
      const m = sql.match(/FROM\s+"([^"]+)"/);
      const t = m?.[1];
      if (!t || !tables[t]) return [] as T[];
      let rows = tables[t]!;
      if (params.length > 0 && typeof params[0] === 'number') {
        const since = params[0] as number;
        rows = rows.filter((r) => Number(r.TIMESTAMP) >= since);
      }
      return rows as unknown as T[];
    },
    get: <T>(sql: string): T | undefined => {
      if (sql.includes('DEVICE')) {
        return { IDENTIFIER: 'EE:F7:4B:77:F2:93' } as unknown as T;
      }
      const m = sql.match(/FROM\s+"([^"]+)"/);
      const t = m?.[1];
      if (t && tables[t]) return { n: tables[t]!.length } as unknown as T;
      return undefined;
    },
    close: () => {},
  } as unknown as GbDb;
}

/** 2026-08-14 19:42:06 UTC —— 秒与毫秒两种表示 */
const T_SEC = 1786736526;
const T_MS = T_SEC * 1000;

/* ------------------------------------------------------------------ */
/* 时间戳单位（最重要）                                                  */
/* ------------------------------------------------------------------ */

test('活动表 TIMESTAMP 是秒：秒值被当成秒解释（不是毫秒）', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [
      { TIMESTAMP: T_SEC, HEART_RATE: 72, STEPS: 10, SPO2: -1, STRESS: -1 },
    ],
  });

  const out = readXiaomiActivitySamples(db);
  const hr = out.find((s) => s.metric === 'heart_rate');
  assert.ok(hr, '应产出心率样本');

  // 关键断言：解释成 2026 年，而不是 1970
  assert.equal(hr.ts.getUTCFullYear(), 2026, `秒被当成毫秒了（得到 ${hr.ts.toISOString()}）`);
  assert.equal(hr.ts.getTime(), T_MS);
});

test('睡眠分期表 TIMESTAMP 是毫秒：毫秒值不被再乘 1000', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.sleepStage]: [{ TIMESTAMP: T_MS, STAGE: 4 }],
  });

  const out = readXiaomiSleepStages(db);
  assert.equal(out.length, 1);
  // 若错当成秒会得到 5 万年以后
  assert.equal(out[0]!.ts.getUTCFullYear(), 2026, `毫秒被当成秒了（得到 ${out[0]!.ts.toISOString()}）`);
  assert.equal(out[0]!.ts.getTime(), T_MS);
});

test('手动测量表 TIMESTAMP 是毫秒：时间正确且 TYPE 决定含义', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.manual]: [
      { TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.HR, VALUE: 66 },
      { TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.SPO2, VALUE: 97 },
      { TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.STRESS, VALUE: 42 },
    ],
  });

  const out = readXiaomiManualSamples(db);
  assert.equal(out.length, 3);
  for (const s of out) {
    assert.equal(s.ts.getUTCFullYear(), 2026, `${s.metric} 时间单位错`);
  }
  assert.equal(out.find((s) => s.metric === 'heart_rate')?.value.bpm, 66);
  assert.equal(out.find((s) => s.metric === 'spo2')?.value.spo2, 97);
  assert.equal(out.find((s) => s.metric === 'stress')?.value.stress, 42);
});

test('日汇总表 TIMESTAMP 是毫秒', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.dailySummary]: [{ TIMESTAMP: T_MS, STEPS: 8000, HR_RESTING: 60 }],
  });

  const out = readXiaomiDailySummary(db);
  const steps = out.find((s) => s.metric === 'daily.steps');
  assert.ok(steps);
  assert.equal(steps.ts.getUTCFullYear(), 2026);
});

test('since 过滤在秒单位表上要先把毫秒转成秒', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [
      { TIMESTAMP: T_SEC, HEART_RATE: 70 },
      { TIMESTAMP: T_SEC + 3600, HEART_RATE: 80 },
    ],
  });

  // since 用毫秒传入（接口统一），内部要转成秒去比较
  const out = readXiaomiActivitySamples(db, { since: new Date((T_SEC + 1800) * 1000) });
  assert.equal(out.length, 1, '应只剩第二条');
  assert.equal(out[0]!.value.bpm, 80);
});

/* ------------------------------------------------------------------ */
/* 哨兵值 -1                                                            */
/* ------------------------------------------------------------------ */

test('-1 是 GB 的"没测到"哨兵，不能写成 0 或 -1', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [
      // 心率/步数/血氧/压力全是 -1（未测量/不支持）
      { TIMESTAMP: T_SEC, HEART_RATE: -1, STEPS: -1, SPO2: -1, STRESS: -1 },
    ],
  });

  const out = readXiaomiActivitySamples(db);
  assert.deepEqual(out, [], '-1 不该产出任何样本');
});

test('步数 0 不产出（没有走动的分钟不入库，与 Band 7 口径一致）', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [{ TIMESTAMP: T_SEC, STEPS: 0 }],
  });
  assert.deepEqual(readXiaomiActivitySamples(db), []);
});

/* ------------------------------------------------------------------ */
/* 心率 255 / 249 口径                                                 */
/* ------------------------------------------------------------------ */

test('心率 255 哨兵被拒（与 Band 7 链路同一套 249 上限）', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [{ TIMESTAMP: T_SEC, HEART_RATE: 255 }],
  });
  assert.deepEqual(readXiaomiActivitySamples(db), [], '255 是"未测量"，不能入库');
});

test('心率 250 被拒、249 被接受（上限边界）', () => {
  const ok = fakeDb({ [XIAOMI_TABLES.activity]: [{ TIMESTAMP: T_SEC, HEART_RATE: 249 }] });
  assert.equal(readXiaomiActivitySamples(ok).length, 1);

  const bad = fakeDb({ [XIAOMI_TABLES.activity]: [{ TIMESTAMP: T_SEC, HEART_RATE: 250 }] });
  assert.equal(readXiaomiActivitySamples(bad).length, 0);
});

/* ------------------------------------------------------------------ */
/* 血氧 / 压力 区间                                                    */
/* ------------------------------------------------------------------ */

test('血氧区间 50~100，与 SQL 兜底口径一致', () => {
  assert.equal(isPlausibleSpo2(97), true);
  assert.equal(isPlausibleSpo2(50), true, '下限含');
  assert.equal(isPlausibleSpo2(100), true, '上限含');
  assert.equal(isPlausibleSpo2(49), false, '低于 50 视为测量失败');
  assert.equal(isPlausibleSpo2(30), false);
  assert.equal(isPlausibleSpo2(-1), false);
  assert.equal(isPlausibleSpo2(0), false);
});

test('压力区间 1~100，与 SQL 兜底口径一致', () => {
  assert.equal(isPlausibleStress(50), true);
  assert.equal(isPlausibleStress(1), true);
  assert.equal(isPlausibleStress(100), true);
  assert.equal(isPlausibleStress(0), false);
  assert.equal(isPlausibleStress(101), false);
  assert.equal(isPlausibleStress(-1), false);
});

/* ------------------------------------------------------------------ */
/* 日汇总：一表带全                                                     */
/* ------------------------------------------------------------------ */

test('日汇总同时写 daily.* 与逐条 metric（两个分支都有数据）', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.dailySummary]: [
      { TIMESTAMP: T_MS, STEPS: 11752, HR_RESTING: 57, SPO2_AVG: 97, STRESS_AVG: 42, STANDING: 11 },
    ],
  });

  const out = readXiaomiDailySummary(db);
  const metrics = new Set(out.map((s) => s.metric));

  // daily.* 供 fn_materialize 的第一优先级分支
  assert.ok(metrics.has('daily.steps'), '缺 daily.steps');
  assert.ok(metrics.has('daily.resting_hr'), '缺 daily.resting_hr');
  assert.ok(metrics.has('daily.spo2'), '缺 daily.spo2');
  assert.ok(metrics.has('daily.stress'), '缺 daily.stress');
  assert.ok(metrics.has('daily.valid_stand'), '缺 daily.valid_stand');

  // 逐条 metric 供兜底分支
  assert.ok(metrics.has('steps'), '缺 steps');
  assert.ok(metrics.has('spo2'), '缺 spo2');
  assert.ok(metrics.has('stress'), '缺 stress');
});

test('日汇总：步数是当日总量，不做 SUM/MAX 变换', () => {
  const db = fakeDb({ [XIAOMI_TABLES.dailySummary]: [{ TIMESTAMP: T_MS, STEPS: 11752 }] });
  const out = readXiaomiDailySummary(db);
  assert.equal(out.find((s) => s.metric === 'daily.steps')?.value.steps, 11752);
});

test('日汇总：血氧优先取 SPO2_AVG，缺失才退化', () => {
  const a = fakeDb({ [XIAOMI_TABLES.dailySummary]: [{ TIMESTAMP: T_MS, SPO2_AVG: 96, SPO2_MAX: 99 }] });
  assert.equal(readXiaomiDailySummary(a).find((s) => s.metric === 'spo2')?.value.spo2, 96);

  const b = fakeDb({ [XIAOMI_TABLES.dailySummary]: [{ TIMESTAMP: T_MS, SPO2_MAX: 99 }] });
  assert.equal(readXiaomiDailySummary(b).find((s) => s.metric === 'spo2')?.value.spo2, 99);
});

/* ------------------------------------------------------------------ */
/* 睡眠分期枚举                                                        */
/* ------------------------------------------------------------------ */

test('睡眠分期：GB 整数枚举映射到四值', () => {
  assert.equal(decodeXiaomiSleepStage(1), 'awake');
  assert.equal(decodeXiaomiSleepStage(2), 'light');
  assert.equal(decodeXiaomiSleepStage(4), 'deep');
  assert.equal(decodeXiaomiSleepStage(5), 'rem');
});

test('睡眠分期：0（未分类）与未知值返回 null，不瞎猜', () => {
  // 猜错会把深睡算成清醒，比丢一条更糟
  assert.equal(decodeXiaomiSleepStage(0), null);
  assert.equal(decodeXiaomiSleepStage(99), null);
  assert.equal(decodeXiaomiSleepStage(null), null);
  assert.equal(decodeXiaomiSleepStage('unknown'), null);
});

test('睡眠分期：字符串形式也能认（兼容未来 GB 改存字符串）', () => {
  assert.equal(decodeXiaomiSleepStage('deep'), 'deep');
  assert.equal(decodeXiaomiSleepStage('REM'), 'rem');
  assert.equal(decodeXiaomiSleepStage('awake'), 'awake');
});

test('睡眠分期值域与 Band 7 链路完全一致', () => {
  // 两条链路写同一列，值域不同会让同一晚睡眠显示成不同分期
  const allowed = new Set(['deep', 'rem', 'light', 'awake']);
  for (const v of [1, 2, 3, 4, 5]) {
    const r = decodeXiaomiSleepStage(v);
    if (r !== null) assert.ok(allowed.has(r), `${v} 映射出了非法值 ${r}`);
  }
});

/* ------------------------------------------------------------------ */
/* 体温                                                                */
/* ------------------------------------------------------------------ */

test('体温：GB 存摄氏度×100，还原成摄氏度', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.manual]: [{ TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.TEMPERATURE, VALUE: 3655 }],
  });
  const out = readXiaomiManualSamples(db);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.metric, 'body_temperature');
  assert.equal(out[0]!.value.celsius, 36.55);
});

test('体温：越界值（0 或 9999）被丢弃', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.manual]: [
      { TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.TEMPERATURE, VALUE: 0 },
      { TIMESTAMP: T_MS, TYPE: MANUAL_TYPE.TEMPERATURE, VALUE: 9999 },
    ],
  });
  assert.deepEqual(readXiaomiManualSamples(db), []);
});

/* ------------------------------------------------------------------ */
/* 库探测                                                              */
/* ------------------------------------------------------------------ */

test('looksLikeXiaomiDb：只有表没有数据时返回 false', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [],
    [XIAOMI_TABLES.dailySummary]: [],
  });
  assert.equal(looksLikeXiaomiDb(db), false, '空表不算有数据');
});

test('looksLikeXiaomiDb：有数据时返回 true', () => {
  const db = fakeDb({ [XIAOMI_TABLES.activity]: [{ TIMESTAMP: T_SEC, HEART_RATE: 70 }] });
  assert.equal(looksLikeXiaomiDb(db), true);
});

test('looksLikeXiaomiDb：表都不存在时返回 false', () => {
  const db = {
    hasTable: () => false,
    tableNames: () => [],
    columnNames: () => [],
    all: () => [],
    get: () => undefined,
    close: () => {},
  } as unknown as GbDb;
  assert.equal(looksLikeXiaomiDb(db), false);
});

/* ------------------------------------------------------------------ */
/* 空表 / 缺列 都不能崩                                                 */
/* ------------------------------------------------------------------ */

test('各读取函数在空表上返回空数组', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.activity]: [],
    [XIAOMI_TABLES.dailySummary]: [],
    [XIAOMI_TABLES.sleepStage]: [],
    [XIAOMI_TABLES.manual]: [],
  });
  assert.deepEqual(readXiaomiActivitySamples(db), []);
  assert.deepEqual(readXiaomiDailySummary(db), []);
  assert.deepEqual(readXiaomiSleepStages(db), []);
  assert.deepEqual(readXiaomiManualSamples(db), []);
});

test('缺关键列时返回空数组（不是抛错）', () => {
  const db = fakeDb({
    [XIAOMI_TABLES.sleepStage]: [{ SOMETHING: 1 }], // 没有 TIMESTAMP/STAGE
  });
  assert.deepEqual(readXiaomiSleepStages(db), []);
});
