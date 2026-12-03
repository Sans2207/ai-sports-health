/**
 * Gadgetbridge 适配器单测。
 *
 * 用 Node 内置的 `node:sqlite` 现造一个内存库，按 GBDaoGenerator 推出来的表名/列名建表，
 * 灌几行边界数据，验证：
 *   1. 表缺失时报错信息是否可操作（带实际表名）；
 * 2. 时间戳单位（秒 vs 毫秒）是否按表家族正确解析；
 *   3. 过滤规则（心率 255 哨兵、卡路里 -1/-1000、睡眠 TOTAL_DURATION 为空）是否生效；
 *   4. 厘米 → 分米换算；
 *   5. 幂等键是否稳定（同一行读两次得到同样的 ts）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { openGadgetbridgeDb } from '../src/gadgetbridge/sqlite.ts';
import {
  GB_TABLES,
  assertExpectedTables,
  readActivitySamples,
  readDailySummaries,
  readSleepSessions,
  readSleepStages,
  decodeSleepStage,
  SLEEP_STAGE_NAMES,
  secondsToDate,
  millisToDate,
} from '../src/gadgetbridge/adapters.ts';

/** 造一个内存库并返回临时文件路径（openGadgetbridgeDb 需要文件路径） */
function makeDb(build: (db: DatabaseSync) => void): { path: string; cleanup: () => void } {
  const path = `${process.env.TEMP ?? '.'}/gb-test-${Math.random().toString(36).slice(2)}.db`;
  const db = new DatabaseSync(path);
  build(db);
  db.close();
  return { path, cleanup: () => { try { rmSync(path, { force: true }); } catch { /* 忽略 */ } } };
}

/* ------------------------------------------------------------------ */
/* 时间戳：秒 vs 毫秒                                                  */
/* ------------------------------------------------------------------ */

test('secondsToDate：秒级时间戳正确转成 Date（ACTIVITY_SAMPLE 用秒）', () => {
  // 2026-10-19 00:00:00 UTC = 1792368000 秒
  const d = secondsToDate(1792368000);
  assert.ok(d instanceof Date);
  assert.equal(d!.toISOString(), '2026-10-19T00:00:00.000Z');
});

test('millisToDate：毫秒级时间戳正确转成 Date（SLEEP/DAILY 用毫秒）', () => {
  const d = millisToDate(1792368000000);
  assert.ok(d instanceof Date);
  assert.equal(d!.toISOString(), '2026-10-19T00:00:00.000Z');
});

test('两个转换函数对同一个时刻的秒/毫秒输入给出相同结果（防单位写反）', () => {
  const sec = secondsToDate(1792368000);
  const ms = millisToDate(1792368000000);
  assert.equal(sec!.getTime(), ms!.getTime());
});

test('非法时间戳返回 null（0 / 负数 / NaN / 非数字）', () => {
  for (const v of [0, -1, NaN, 'abc', null, undefined]) {
    assert.equal(secondsToDate(v), null, `secondsToDate(${String(v)})`);
    assert.equal(millisToDate(v), null, `millisToDate(${String(v)})`);
  }
});

test('decodeSleepStage：编码表与上游 XiaomiSampleProvider 的 switch 一致', () => {
  // 上游：2=DEEP 3=LIGHT 4=REM 5=AWAKE，其余 UNKNOWN
  assert.deepEqual(SLEEP_STAGE_NAMES, { 2: 'deep', 3: 'light', 4: 'rem', 5: 'awake' });
  assert.equal(decodeSleepStage(2), 'deep');
  assert.equal(decodeSleepStage(3), 'light');
  assert.equal(decodeSleepStage(4), 'rem');
  assert.equal(decodeSleepStage(5), 'awake');
  // 1 在上游没有定义（落到 UNKNOWN），这里也不能瞎猜成 deep/light
  assert.equal(decodeSleepStage(1), 'unknown-1');
  assert.equal(decodeSleepStage(null), 'unknown');
  assert.equal(decodeSleepStage('abc'), 'unknown');
});

/* ------------------------------------------------------------------ */
/* 表缺失：报错必须可操作                                              */
/* ------------------------------------------------------------------ */

test('assertExpectedTables：缺表时报错要带「实际有哪些表」，否则用户没法自查', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec('CREATE TABLE SOME_OTHER_TABLE (ID INTEGER)');
  });
  try {
    const gb = openGadgetbridgeDb(path);
    assert.throws(
      () => assertExpectedTables(gb),
      (err: unknown) => {
        const msg = (err as Error).message;
        assert.match(msg, /缺少预期表/);
        // 必须列出实际表名，用户才知道该怎么改
        assert.match(msg, /SOME_OTHER_TABLE/);
        return true;
      },
    );
    gb.close();
  } finally {
    cleanup();
  }
});

test('assertExpectedTables：表齐全时不抛错', () => {
  const { path, cleanup } = makeDb((db) => {
    for (const t of Object.values(GB_TABLES)) {
      if (t === GB_TABLES.sleepStagesSample) continue; // 这张是「可选」
      db.exec(`CREATE TABLE ${t} (TIMESTAMP INTEGER)`);
    }
  });
  try {
    const gb = openGadgetbridgeDb(path);
    assert.doesNotThrow(() => assertExpectedTables(gb));
    gb.close();
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 活动样本：过滤规则                                                  */
/* ------------------------------------------------------------------ */

test('readActivitySamples：心率 255 是哨兵必须丢弃，合法心率保留', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.activitySample} (
      TIMESTAMP INTEGER, HEART_RATE INTEGER, STEPS INTEGER, CALORIES INTEGER, DISTANCE_CM INTEGER)`);
    const ins = db.prepare(`INSERT INTO ${GB_TABLES.activitySample} VALUES (?, ?, ?, ?, ?)`);
    ins.run(1792368000, 72, 0, 0, 0);      // 只有心率
    ins.run(1792368060, 255, 0, 0, 0);     // 哨兵 255 → 丢弃
    ins.run(1792368120, 0, 0, 0, 0);       // 心率 0 → 丢弃（不在 1..300）
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readActivitySamples(gb);
    const hrs = r.samples.filter((s) => s.metric === 'heart_rate');
    assert.equal(hrs.length, 1, '只有一条合法心率');
    assert.equal(hrs[0]!.value.bpm, 72);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readActivitySamples：卡路里 -1 / -1000 是未测量必须丢弃（真实列名是 ACTIVE_CALORIES）', () => {
  const { path, cleanup } = makeDb((db) => {
    // 用真实的列名建表：生成代码里是 ACTIVE_CALORIES，不是 CALORIES
    db.exec(`CREATE TABLE ${GB_TABLES.activitySample} (
      TIMESTAMP INTEGER, HEART_RATE INTEGER, STEPS INTEGER, ACTIVE_CALORIES INTEGER, DISTANCE_CM INTEGER)`);
    const ins = db.prepare(`INSERT INTO ${GB_TABLES.activitySample} VALUES (?, ?, ?, ?, ?)`);
    ins.run(1792368000, 70, 0, -1, 0);
    ins.run(1792368060, 70, 0, -1000, 0);
    ins.run(1792368120, 70, 0, 5, 0);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readActivitySamples(gb);
    const cals = r.samples.filter((s) => s.metric === 'calories');
    assert.equal(cals.length, 1);
    assert.equal(cals[0]!.value.kcal, 5);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readActivitySamples：DISTANCE_CM（厘米）换算成分米', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.activitySample} (
      TIMESTAMP INTEGER, HEART_RATE INTEGER, STEPS INTEGER, ACTIVE_CALORIES INTEGER, DISTANCE_CM INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.activitySample} VALUES (?, ?, ?, ?, ?)`)
      .run(1792368000, 70, 0, 0, 1234); // 1234 cm = 123.4 dm → 123
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readActivitySamples(gb);
    const dist = r.samples.find((s) => s.metric === 'distance');
    assert.ok(dist);
    assert.equal(dist!.value.dm, 123);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readActivitySamples：秒级时间戳被正确解析（不能当成毫秒）', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.activitySample} (TIMESTAMP INTEGER, HEART_RATE INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.activitySample} VALUES (?, ?)`).run(1792368000, 88);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readActivitySamples(gb);
    assert.equal(r.samples[0]!.ts.toISOString(), '2026-10-19T00:00:00.000Z');
    gb.close();
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 睡眠：TOTAL_DURATION 过滤                                           */
/* ------------------------------------------------------------------ */

test('readSleepSessions：过滤 WAKEUP_TIME 为 NULL 的行（与 Gadgetbridge 官方口径一致）', () => {
  const { path, cleanup } = makeDb((db) => {
    // 真实列名：TIMESTAMP / WAKEUP_TIME / TOTAL_DURATION / IS_AWAKE / *_DURATION
    db.exec(`CREATE TABLE ${GB_TABLES.sleepTime} (
      TIMESTAMP INTEGER, WAKEUP_TIME INTEGER, IS_AWAKE INTEGER, TOTAL_DURATION INTEGER)`);
    const ins = db.prepare(`INSERT INTO ${GB_TABLES.sleepTime} VALUES (?, ?, ?, ?)`);
    ins.run(1792368000000, 1792393200000, 0, 420);  // 完整会话：有 wakeupTime
    ins.run(1792368000000, null, 0, 420);           // 缺 wakeupTime → 过滤
    ins.run(1792370000000, 1792395200000, 0, 300);  // 完整会话
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepSessions(gb);
    assert.equal(r.samples.length, 2, '缺 WAKEUP_TIME 的行应被过滤');
    assert.equal(r.totalRows, 2);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readSleepSessions：**不能**用 TOTAL_DURATION 过滤（有起止但无时长汇总是合法会话）', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.sleepTime} (
      TIMESTAMP INTEGER, WAKEUP_TIME INTEGER, IS_AWAKE INTEGER, TOTAL_DURATION INTEGER)`);
    const ins = db.prepare(`INSERT INTO ${GB_TABLES.sleepTime} VALUES (?, ?, ?, ?)`);
    // 有完整起止、但 TOTAL_DURATION 为空 —— Gadgetbridge 自己会用 sanitizeStages 兜底，
    // 属于合法会话，**必须保留**。第一版代码用 TOTAL_DURATION 过滤会把它丢掉。
    ins.run(1792368000000, 1792393200000, 0, null);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepSessions(gb);
    assert.equal(r.samples.length, 1, '有 WAKEUP_TIME 但无 TOTAL_DURATION 的行必须保留');
    gb.close();
  } finally {
    cleanup();
  }
});

test('readSleepSessions：毫秒时间戳正确解析', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.sleepTime} (TIMESTAMP INTEGER, TOTAL_DURATION INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.sleepTime} VALUES (?, ?)`).run(1792368000000, 420);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepSessions(gb);
    assert.equal(r.samples[0]!.ts.toISOString(), '2026-10-19T00:00:00.000Z');
    gb.close();
  } finally {
    cleanup();
  }
});

test('readSleepStages：STAGE 数字编码正确解码成语义名（2=deep 3=light 4=rem 5=awake）', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.sleepStagesSample} (TIMESTAMP INTEGER, STAGE INTEGER)`);
    const ins = db.prepare(`INSERT INTO ${GB_TABLES.sleepStagesSample} VALUES (?, ?)`);
    ins.run(1792368000000, 2);
    ins.run(1792368060000, 3);
    ins.run(1792368120000, 4);
    ins.run(1792368180000, 5);
    ins.run(1792368240000, 9); // 未知编码，不能丢
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepStages(gb);
    const names = r.samples.map((s) => s.value.stageName);
    assert.deepEqual(names, ['deep', 'light', 'rem', 'awake', 'unknown-9']);
    // 原始值也要保留，便于排查
    assert.equal(r.samples[0]!.value.stage, 2);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readSleepStages：STAGE 为 NULL 的行记入 dropped', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.sleepStagesSample} (TIMESTAMP INTEGER, STAGE INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.sleepStagesSample} VALUES (?, ?)`).run(1792368000000, null);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepStages(gb);
    assert.equal(r.samples.length, 0);
    assert.equal(r.dropped.stage_null, 1);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readSleepStages：表不存在时安静返回空（老版本 Gadgetbridge 可能没这张表）', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.sleepTime} (TIMESTAMP INTEGER, TOTAL_DURATION INTEGER)`);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readSleepStages(gb);
    assert.equal(r.totalRows, 0);
    assert.deepEqual(r.samples, []);
    assert.ok(r.dropped.table_absent);
    gb.close();
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 日汇总                                                              */
/* ------------------------------------------------------------------ */

test('readDailySummaries：按指标拆成多条 sample，且未归类字段不丢', () => {
  const { path, cleanup } = makeDb((db) => {
    // 用真实列名：STEPS / CALORIES / HR_AVG / TIMEZONE / 外加一个上游将来可能新增的列
    db.exec(`CREATE TABLE ${GB_TABLES.dailySummary} (
      TIMESTAMP INTEGER, DEVICE_ID INTEGER, USER_ID INTEGER, TIMEZONE TEXT,
      STEPS INTEGER, CALORIES INTEGER, HR_AVG INTEGER, FUTURE_FIELD INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.dailySummary} VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(1792368000000, 1, 1, 'Asia/Shanghai', 8000, 320, 62, 999);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readDailySummaries(gb);
    const byMetric = new Map(r.samples.map((s) => [s.metric, s.value]));

    assert.equal(byMetric.get('gb_daily.steps')!.steps, 8000);
    assert.equal(byMetric.get('gb_daily.calories')!.calories, 320);
    assert.equal(byMetric.get('gb_daily.heart_rate')!.hr_avg, 62, '心率组字段');

    // 上游新增的、我们没归类的列，必须落到 gb_daily.other，不能丢
    const other = byMetric.get('gb_daily.other');
    assert.ok(other, '未归类字段必须进 gb_daily.other');
    assert.equal(other!.future_field, 999);
    assert.equal(other!.timezone, 'Asia/Shanghai', '时区口径要保留');

    // 元数据列不能混进业务指标
    assert.equal(byMetric.get('gb_daily.steps')!.device_id, undefined);
    gb.close();
  } finally {
    cleanup();
  }
});

test('readDailySummaries：所有业务字段都为 NULL 的行记入 dropped 而不是产出空 sample', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.dailySummary} (TIMESTAMP INTEGER, STEPS INTEGER, CALORIES INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.dailySummary} VALUES (?, ?, ?)`).run(1792368000000, null, null);
  });
  try {
    const gb = openGadgetbridgeDb(path);
    const r = readDailySummaries(gb);
    assert.equal(r.samples.length, 0);
    assert.equal(r.dropped.all_fields_null, 1);
    gb.close();
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 幂等键稳定性                                                        */
/* ------------------------------------------------------------------ */

test('同一行读两次得到完全相同的 (metric, ts)，保证 ON CONFLICT 幂等', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec(`CREATE TABLE ${GB_TABLES.activitySample} (TIMESTAMP INTEGER, HEART_RATE INTEGER)`);
    db.prepare(`INSERT INTO ${GB_TABLES.activitySample} VALUES (?, ?)`).run(1792368000, 66);
  });
  try {
    const gb1 = openGadgetbridgeDb(path);
    const a = readActivitySamples(gb1).samples;
    gb1.close();
    const gb2 = openGadgetbridgeDb(path);
    const b = readActivitySamples(gb2).samples;
    gb2.close();

    assert.equal(a.length, b.length);
    assert.equal(a[0]!.metric, b[0]!.metric);
    assert.equal(a[0]!.ts.getTime(), b[0]!.ts.getTime());
  } finally {
    cleanup();
  }
});
