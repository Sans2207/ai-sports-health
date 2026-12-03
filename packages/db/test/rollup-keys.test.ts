/**
 * `daily_summary` 兜底聚合的键名兼容测试
 *
 * ## 为什么需要这个文件
 * `health_sample.value` 是自由 JSON，不同写入口径的键名不一样（2026-10-21 实测）：
 *
 * | metric | 来源 | 键 |
 * |---|---|---|
 * | `steps` | mifitness | `{"steps": N}`（98104 行） |
 * | `steps` | gb_huami（手环 7） | `{"count": N}`（284 行） |
 * | `heart_rate` | mifitness / gb_huami | `{"bpm": N}` |
 * | `heart_rate` | band_live（实时通道） | `{"v": N}` |
 *
 * `004_functions.sql` 的兜底聚合原来只认一个键，导致**手环的步数被静默算成 0**
 * （实测 `MAX(value->>'steps')` = 0，而真实合计 11752）。
 * 这种"不报错但结果错"的缺陷最难发现，所以用测试钉住。
 *
 * ## 测什么
 * 这里不连数据库，只验证**聚合表达式的语义**：把同一套 SQL 表达式跑在内存 SQLite
 * 上，确认双键 COALESCE + SUM 能把两种形状都算进去。
 * （生产用的是 Postgres，但 `COALESCE` / `SUM` 语义一致，足以锁住逻辑。）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

/**
 * 建一个最小表，模拟 `health_sample` 里 value 是 JSON 文本。
 */
function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE health_sample (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      metric TEXT NOT NULL,
      ts TEXT NOT NULL,
      value TEXT NOT NULL
    )
  `);
  return db;
}

function insert(
  db: DatabaseSync,
  rows: Array<{ source: string; metric: string; value: unknown }>,
): void {
  const stmt = db.prepare(
    'INSERT INTO health_sample (user_id, source, metric, ts, value) VALUES (1, ?, ?, ?, ?)',
  );
  rows.forEach((r, i) => {
    stmt.run(r.source, r.metric, `2026-10-21T0${i % 10}:00:00Z`, JSON.stringify(r.value));
  });
}

/**
 * 步数兜底的新写法：SUM + 双键 COALESCE。
 * 与 `004_functions.sql` 里的表达式保持一致。
 */
function sumSteps(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(json_extract(value,'$.steps'), json_extract(value,'$.count'))), 0) AS total
         FROM health_sample
        WHERE user_id = 1 AND metric = 'steps'`,
    )
    .get() as { total: number };
  return Number(row.total);
}

/** 旧写法：只认 steps 键，且用 MAX（两个 bug 叠加） */
function sumStepsOldWay(db: DatabaseSync): number {
  const row = db
    .prepare(
      `SELECT COALESCE(MAX(json_extract(value,'$.steps')), 0) AS total
         FROM health_sample
        WHERE user_id = 1 AND metric = 'steps'`,
    )
    .get() as { total: number };
  return Number(row.total);
}

/**
 * 静息心率兜底的新写法：MIN + 双键 COALESCE + 范围过滤。
 *
 * 上限是 **249 而非 300**：手环用 255 表示"未测量"，上限 300 会让 255 通过，
 * 静息心率就被污染成 255（这个坑是写测试时真踩到的）。
 */
function minHeartRate(db: DatabaseSync): number | null {
  const row = db
    .prepare(
      `SELECT MIN(COALESCE(json_extract(value,'$.bpm'), json_extract(value,'$.v'))) AS hr
         FROM health_sample
        WHERE user_id = 1
          AND metric = 'heart_rate'
          AND COALESCE(json_extract(value,'$.bpm'), json_extract(value,'$.v')) BETWEEN 1 AND 249`,
    )
    .get() as { hr: number | null };
  return row.hr == null ? null : Number(row.hr);
}

/* ------------------------------------------------------------------ */

test('步数：手环用 count 键，兜底聚合必须认得', () => {
  const db = makeDb();
  insert(db, [
    { source: 'gb_huami', metric: 'steps', value: { count: 7 } },
    { source: 'gb_huami', metric: 'steps', value: { count: 4 } },
    { source: 'gb_huami', metric: 'steps', value: { count: 57 } },
  ]);

  assert.equal(sumSteps(db), 68, '手环的 count 键必须被算进去');
  // 旧写法把手环数据全漏了 —— 这就是那个静默 bug
  assert.equal(sumStepsOldWay(db), 0, '旧写法（只认 steps 键）会算成 0');

  db.close();
});

test('步数：mifitness 用 steps 键，也要认得', () => {
  const db = makeDb();
  insert(db, [
    { source: 'mifitness', metric: 'steps', value: { steps: 1200 } },
    { source: 'mifitness', metric: 'steps', value: { steps: 800 } },
  ]);

  assert.equal(sumSteps(db), 2000);
  assert.equal(sumStepsOldWay(db), 1200, '旧写法用 MAX 只会得到单条最大值');

  db.close();
});

test('步数：两种来源混在一起时都要算进合计', () => {
  const db = makeDb();
  insert(db, [
    { source: 'mifitness', metric: 'steps', value: { steps: 5000 } },
    { source: 'gb_huami', metric: 'steps', value: { count: 11752 } },
  ]);

  assert.equal(sumSteps(db), 16752, '双键 COALESCE 应同时命中两种形状');
  assert.equal(sumStepsOldWay(db), 5000, '旧写法漏掉手环那 11752');

  db.close();
});

test('步数：用 SUM 而不是 MAX（每分钟增量要累加）', () => {
  const db = makeDb();
  // 同一天 60 分钟，每分钟 10 步 → 合计 600
  const rows = Array.from({ length: 60 }, () => ({
    source: 'gb_huami',
    metric: 'steps',
    value: { count: 10 },
  }));
  insert(db, rows);

  assert.equal(sumSteps(db), 600, 'SUM 得到全天 600 步');
  assert.equal(sumStepsOldWay(db), 0, 'MAX 得到 0（因为 steps 键不存在）');

  db.close();
});

test('心率：bpm 与 v 两种键都能读出', () => {
  const db = makeDb();
  insert(db, [
    { source: 'gb_huami', metric: 'heart_rate', value: { bpm: 72 } },
    { source: 'mifitness', metric: 'heart_rate', value: { bpm: 66 } },
    { source: 'band_live', metric: 'heart_rate', value: { v: 58 } },
  ]);

  assert.equal(minHeartRate(db), 58, '最低值来自 band_live 的 v 键');

  db.close();
});

test('心率：255 与越界值被范围过滤排除（静息心率不能被哨兵污染）', () => {
  const db = makeDb();
  insert(db, [
    { source: 'gb_huami', metric: 'heart_rate', value: { bpm: 255 } }, // 未测量哨兵
    { source: 'gb_huami', metric: 'heart_rate', value: { bpm: 9999 } }, // 脏数据
    { source: 'gb_huami', metric: 'heart_rate', value: { bpm: 64 } },
  ]);

  assert.equal(minHeartRate(db), 64, '255 与 9999 都不该被当成静息心率');

  db.close();
});

test('心率：没有合法值时返回 null（而不是 0）', () => {
  const db = makeDb();
  insert(db, [{ source: 'gb_huami', metric: 'heart_rate', value: { bpm: 255 } }]);

  assert.equal(minHeartRate(db), null, '无有效心率时必须是 null，不能编造 0');

  db.close();
});

test('sleep_stage 是文本值，不参与数值聚合', () => {
  const db = makeDb();
  insert(db, [
    { source: 'gb_huami', metric: 'sleep_stage', value: { stage: 'deep' } },
    { source: 'gb_huami', metric: 'sleep_stage', value: { stage: 'light' } },
  ]);

  // 步数聚合不该把睡眠行算进来
  assert.equal(sumSteps(db), 0);
  const n = db
    .prepare(
      `SELECT json_extract(value,'$.stage') AS stage FROM health_sample WHERE metric='sleep_stage' LIMIT 1`,
    )
    .get() as { stage: string };
  assert.equal(n.stage, 'deep');

  db.close();
});
