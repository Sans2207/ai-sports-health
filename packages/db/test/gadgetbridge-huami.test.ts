/**
 * Huami/ZeppOS 适配器单测（小米手环 7）。
 *
 * 重点锁住三类**真踩过的坑**：
 *   1. 心率 255 是「未测量」哨兵，不是 255bpm（实测占 47195/47765 行）
 *   2. 睡眠 DEEP_SLEEP / REM_SLEEP 带高位标志，必须先 `& 127`
 *   3. 秒 / 毫秒时间戳按表家族固定，不能统一处理
 *
 * 数据取自真机导出库（2026-10-21, Xiaomi Smart Band 7, FW 0.91.133.5）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { openGadgetbridgeDb } from '../src/gadgetbridge/sqlite.ts';
import {
  HUAMI_TABLES,
  decodeSleepStage,
  epochToDate,
  isValidHeartRate,
  looksLikeHuamiDb,
  readHuamiActivitySamples,
  readHuamiHeartRateExtras,
  resolveDeviceId,
} from '../src/gadgetbridge/huami-adapters.ts';

function makeDb(build: (db: DatabaseSync) => void): { path: string; cleanup: () => void } {
  const path = `${process.env.TEMP ?? '.'}/gb-huami-${Math.random().toString(36).slice(2)}.db`;
  const db = new DatabaseSync(path);
  build(db);
  db.close();
  return { path, cleanup: () => { try { rmSync(path, { force: true }); } catch { /* 忽略 */ } } };
}

/** 建一张与真机同构的 HUAMI_EXTENDED_ACTIVITY_SAMPLE */
function createHuamiSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE ${HUAMI_TABLES.activitySample} (
      TIMESTAMP INTEGER, DEVICE_ID INTEGER, USER_ID INTEGER,
      RAW_INTENSITY INTEGER, STEPS INTEGER, RAW_KIND INTEGER,
      HEART_RATE INTEGER, UNKNOWN1 INTEGER,
      SLEEP INTEGER, DEEP_SLEEP INTEGER, REM_SLEEP INTEGER
    );
    CREATE TABLE ${HUAMI_TABLES.device} (
      _id INTEGER PRIMARY KEY, NAME TEXT, MANUFACTURER TEXT,
      IDENTIFIER TEXT, TYPE INTEGER, TYPE_NAME TEXT, MODEL TEXT, ALIAS TEXT
    );
  `);
}

/* ------------------------------------------------------------------ */
/* 心率哨兵值                                                          */
/* ------------------------------------------------------------------ */

test('isValidHeartRate：255 是「未测量」哨兵，必须排除', () => {
  // 这是真机数据里最常见的值（47195/47765），一旦漏掉会把心率曲线拉爆
  assert.equal(isValidHeartRate(255), false);
  assert.equal(isValidHeartRate(66), true);
  assert.equal(isValidHeartRate(0), false);
  assert.equal(isValidHeartRate(-1), false);
  assert.equal(isValidHeartRate(301), false);
  assert.equal(isValidHeartRate(null), false);
});

/* ------------------------------------------------------------------ */
/* 时间戳：秒 vs 毫秒                                                  */
/* ------------------------------------------------------------------ */

test('epochToDate：秒级（activity sample）', () => {
  // 真机值 1792570140 → 2026-10-21 16:09 本地时间
  const d = epochToDate(1792570140);
  assert.ok(d instanceof Date);
  assert.equal(d!.getTime(), 1792570140 * 1000);
});

test('epochToDate：毫秒级（heart rate max sample）', () => {
  // 真机值 1786708491000
  const d = epochToDate(1786708491000);
  assert.ok(d instanceof Date);
  assert.equal(d!.getTime(), 1786708491000);
});

test('epochToDate：非法值返回 null', () => {
  assert.equal(epochToDate(0), null);
  assert.equal(epochToDate(-5), null);
  assert.equal(epochToDate(null), null);
  assert.equal(epochToDate(undefined), null);
});

/* ------------------------------------------------------------------ */
/* 睡眠分期解码（位编码）                                               */
/* ------------------------------------------------------------------ */

test('decodeSleepStage：DEEP_SLEEP=128 经 &127 后是 0，不是深睡', () => {
  // 真机里 128 出现 47505/47765 次，是「没有深睡」的标志，绝不能当成 128 分钟
  assert.equal(decodeSleepStage(120, 128, 0), 'light');
});

test('decodeSleepStage：深睡阈值是 >42（42 本身不算）', () => {
  assert.equal(decodeSleepStage(120, 42, 0), 'light');
  assert.equal(decodeSleepStage(120, 43, 0), 'deep');
  // 带高位标志：128+171 → 171&127=43 → deep
  assert.equal(decodeSleepStage(120, 171, 0), 'deep');
});

test('decodeSleepStage：REM 阈值是 >55', () => {
  assert.equal(decodeSleepStage(120, 0, 55), 'light');
  assert.equal(decodeSleepStage(120, 0, 56), 'rem');
  // 带高位标志：183 & 127 = 55 → 不满足 >55，仍是浅睡
  assert.equal(decodeSleepStage(120, 0, 183), 'light');
  // 184 & 127 = 56 → 满足 >55
  assert.equal(decodeSleepStage(120, 0, 184), 'rem');
});

test('decodeSleepStage：REM 优先于 deep（顺序不能反）', () => {
  // 两者同时满足时，上游先判 REM
  assert.equal(decodeSleepStage(120, 100, 60), 'rem');
});

test('decodeSleepStage：RAW_KIND 121/122/123 直接给出分期', () => {
  assert.equal(decodeSleepStage(121, 0, 0), 'deep');
  assert.equal(decodeSleepStage(122, 0, 0), 'rem');
  assert.equal(decodeSleepStage(123, 0, 0), 'awake');
});

test('decodeSleepStage：非睡眠 RAW_KIND 返回 null', () => {
  assert.equal(decodeSleepStage(115, 50, 60), null); // NOT_WORN
  assert.equal(decodeSleepStage(118, 0, 0), null);   // CHARGING
  assert.equal(decodeSleepStage(64, 0, 0), null);    // OUTDOOR_RUNNING
  assert.equal(decodeSleepStage(0, 0, 0), null);
});

/* ------------------------------------------------------------------ */
/* 整表读取                                                            */
/* ------------------------------------------------------------------ */

test('readHuamiActivitySamples：一行最多产出三条样本（心率/步数/睡眠）', () => {
  const { path, cleanup } = makeDb((db) => {
    createHuamiSchema(db);
    db.exec(`
      INSERT INTO ${HUAMI_TABLES.activitySample}
        (TIMESTAMP, DEVICE_ID, USER_ID, STEPS, RAW_KIND, HEART_RATE, SLEEP, DEEP_SLEEP, REM_SLEEP)
      VALUES (1792570140, 2, 1, 5, 120, 66, 60, 171, 0);
    `);
  });
  try {
    const db = openGadgetbridgeDb(path);
    const r = readHuamiActivitySamples(db);
    db.close();

    assert.equal(r.totalRows, 1);
    // 心率 + 步数 + 睡眠分期
    assert.equal(r.samples.length, 3);
    const metrics = r.samples.map((s) => s.metric).sort();
    assert.deepEqual(metrics, ['heart_rate', 'sleep_stage', 'steps']);
  } finally {
    cleanup();
  }
});

test('readHuamiActivitySamples：255 心率被丢弃并计数（透明化，不静默）', () => {
  const { path, cleanup } = makeDb((db) => {
    createHuamiSchema(db);
    db.exec(`
      INSERT INTO ${HUAMI_TABLES.activitySample}
        (TIMESTAMP, DEVICE_ID, USER_ID, STEPS, RAW_KIND, HEART_RATE, SLEEP, DEEP_SLEEP, REM_SLEEP)
      VALUES (1792570140, 2, 1, 0, 115, 255, 62, 128, 0);
    `);
  });
  try {
    const db = openGadgetbridgeDb(path);
    const r = readHuamiActivitySamples(db);
    db.close();

    assert.equal(r.samples.length, 0);
    assert.equal(r.dropped['heart_rate:unmeasured(255)'], 1);
    assert.equal(r.dropped['steps:zero'], 1);
    assert.equal(r.dropped['sleep:not_sleeping'], 1);
  } finally {
    cleanup();
  }
});

test('readHuamiActivitySamples：--since 能过滤（时间戳按秒比较）', () => {
  const { path, cleanup } = makeDb((db) => {
    createHuamiSchema(db);
    db.exec(`
      INSERT INTO ${HUAMI_TABLES.activitySample}
        (TIMESTAMP, DEVICE_ID, USER_ID, STEPS, RAW_KIND, HEART_RATE, SLEEP, DEEP_SLEEP, REM_SLEEP)
      VALUES
        (1792570140, 2, 1, 5, 120, 66, 60, 171, 0),
        (1790000000, 2, 1, 5, 120, 77, 60, 171, 0);
    `);
  });
  try {
    const db = openGadgetbridgeDb(path);
    const since = new Date(1791000000 * 1000);
    const r = readHuamiActivitySamples(db, { since });
    db.close();
    assert.equal(r.totalRows, 1);
  } finally {
    cleanup();
  }
});

test('readHuamiActivitySamples：缺表时给出可操作报错', () => {
  const { path, cleanup } = makeDb((db) => {
    db.exec('CREATE TABLE SOMETHING_ELSE (X INTEGER)');
  });
  try {
    const db = openGadgetbridgeDb(path);
    assert.equal(looksLikeHuamiDb(db), false);
    assert.throws(() => readHuamiActivitySamples(db), /HUAMI_EXTENDED_ACTIVITY_SAMPLE/);
    db.close();
  } finally {
    cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 设备标识 & 散点表                                                    */
/* ------------------------------------------------------------------ */

test('resolveDeviceId：从 DEVICE 表读 MAC 并规范化', () => {
  const { path, cleanup } = makeDb((db) => {
    createHuamiSchema(db);
    db.exec(`
      INSERT INTO ${HUAMI_TABLES.device} (_id, NAME, IDENTIFIER, MODEL)
      VALUES (2, 'Xiaomi Smart Band 7 F293', 'EE:F7:4B:77:F2:93', '0.91.133.5');
    `);
  });
  try {
    const db = openGadgetbridgeDb(path);
    const id = resolveDeviceId(db);
    db.close();
    assert.equal(id, 'ee-f7-4b-77-f2-93');
  } finally {
    cleanup();
  }
});

test('readHuamiHeartRateExtras：毫秒时间戳 + 255 过滤', () => {
  const { path, cleanup } = makeDb((db) => {
    createHuamiSchema(db);
    db.exec(`
      CREATE TABLE ${HUAMI_TABLES.heartRateMax} (
        TIMESTAMP INTEGER, DEVICE_ID INTEGER, USER_ID INTEGER,
        UTC_OFFSET INTEGER, HEART_RATE INTEGER
      );
      INSERT INTO ${HUAMI_TABLES.heartRateMax} VALUES
        (1786708491000, 2, 1, 28800000, 171),
        (1786708492000, 2, 1, 28800000, 255);
    `);
  });
  try {
    const db = openGadgetbridgeDb(path);
    const out = readHuamiHeartRateExtras(db);
    db.close();
    assert.equal(out.length, 1);
    assert.equal(out[0]!.metric, 'heart_rate_max');
    assert.equal(out[0]!.ts.getTime(), 1786708491000);
    assert.deepEqual(out[0]!.value, { bpm: 171 });
  } finally {
    cleanup();
  }
});
