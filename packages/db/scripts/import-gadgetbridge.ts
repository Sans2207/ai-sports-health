/**
 * Gadgetbridge SQLite 导入器（路线 ②）
 *
 * 数据来源：Gadgetbridge nightly 的「数据库导出」产出的 SQLite 文件。
 * 设计依据：`小米手环11数据接入-Gadgetbridge方案.md` §5（表结构、时间戳单位、坑清单）。
 *
 * ## 与 MiFitness 导入器的关系
 * 幂等键、批量 COPY、import_batch 记账、时区口径全部**照抄** `import-mifitness.ts`：
 *   - 幂等：`ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING`
 *   - 批量：temp table + `COPY FROM STDIN`（pg-copy-streams 不可用则退化为多行 INSERT）
 *   - 来源：`source = 'gb_sqlite'`（与 mifitness / band_live / phone_relay 互不复用）
 *
 * ## 与 MiFitness **不同**的地方（都是文档点名的坑，别照抄）
 * 1. **时间戳单位按表家族固定，不能猜**：
 *      XIAOMI_ACTIVITY_SAMPLE.TIMESTAMP       = 秒
 *      XIAOMI_SLEEP_TIME_SAMPLE.TIMESTAMP     = 毫秒
 *      XIAOMI_DAILY_SUMMARY_SAMPLE.TIMESTAMP  = 毫秒
 *      BASE_ACTIVITY_SUMMARY.START_TIME/END_TIME = 毫秒
 * 2. **睡眠表必须过滤 `TOTAL_DURATION IS NOT NULL`**（两个 Parser 都写这张表，
 *    后者只写起止不写时长 → 不过滤会读到 NULL 行或翻倍）。
 * 3. **日汇总与逐分钟不能相加**（会翻倍）；日维度只取日汇总表。
 * 4. **心率 255 是非法哨兵**，必须 `BETWEEN 1 AND 300`。
 * 5. **ACTIVE_CALORIES 的未测量是 -1 / -1000**，必须 `> 0`。
 * 6. **DISTANCE_CM 是厘米**，统一换成分米存（与项目既定口径一致，见文档坑 5）。
 *
 * 用法：
 *   node scripts/import-gadgetbridge.ts --db <Gadgetbridge.db> --user me@example.com
 *   node scripts/import-gadgetbridge.ts --db <...> --user 1 --dry-run
 */

import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { Client } from 'pg';
import { createPgClient, formatMs } from './_lib.ts';
import { openGadgetbridgeDb, type GbDb } from '../src/gadgetbridge/sqlite.ts';
import {
  assertExpectedTables,
  readActivitySamples,
  readDailySummaries,
  readSleepSessions,
  readSleepStages,
  readWorkouts,
  type GbHealthSample,
  type GbSleepSession,
  type GbWorkout,
} from '../src/gadgetbridge/adapters.ts';

const SOURCE = 'gb_sqlite';
const DEVICE_ID_DEFAULT = 'xiaomi-band-11';

interface CliOptions {
  db: string;
  user: string;
  dryRun: boolean;
  limit?: number;
  batchSize: number;
  deviceId: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    db: '',
    user: '',
    dryRun: false,
    batchSize: 50_000,
    deviceId: DEVICE_ID_DEFAULT,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === '--db' && next) opts.db = next;
    else if (arg === '--user' && next) opts.user = next;
    else if (arg === '--limit' && next) opts.limit = Number(next);
    else if (arg === '--batch' && next) opts.batchSize = Number(next);
    else if (arg === '--device' && next) opts.deviceId = next;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
  }

  if (!opts.user) throw new Error('必须指定 --user <邮箱或用户ID>');
  if (!opts.db) throw new Error('必须指定 --db <Gadgetbridge.db>');
  if (!statSync(opts.db).isFile()) throw new Error(`不是文件: ${opts.db}`);
  return opts;
}

function printHelp(): void {
  console.log(`
Gadgetbridge SQLite 导入器（路线 ②）

  --db <path>       Gadgetbridge 导出的 .db 文件（必填）
  --user <id|email> 归属用户（必填）
  --device <id>     device_id，默认 ${DEVICE_ID_DEFAULT}
  --limit <n>       仅导入前 n 条（调试用）
  --batch <n>       每批行数，默认 50000
  --dry-run         只解析不写库，输出统计
`);
}

/* ----------------------------- 主流程 ----------------------------- */

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  console.log(`\n=== Gadgetbridge 导入开始 ===`);
  console.log(`文件: ${basename(opts.db)}`);
  console.log(`用户: ${opts.user}  模式: ${opts.dryRun ? 'DRY-RUN' : '写库'}\n`);

  const db = openGadgetbridgeDb(opts.db);
  try {
    // §5.5：表名是按生成器规则推的，必须先对一遍
    assertExpectedTables(db);

    const client = opts.dryRun ? null : createPgClient();
    if (client) await client.connect();

    let userId = 0;
    if (!opts.dryRun && client) {
      userId = await resolveUserId(client, opts.user);
      console.log(`用户 ID = ${userId}\n`);
    }

    const startedAt = Date.now();
    const adapterTag = 'gadgetbridge_sqlite';

    // ---- 1. 逐分钟活动样本 → health_sample ----
    const t1 = Date.now();
    const activity = readActivitySamples(db, opts.limit);
    const acResult = opts.dryRun
      ? { inserted: 0, skipped: activity.samples.length }
      : await copySamples(client!, userId, activity.samples, opts.batchSize);
    await recordBatch(client, userId, basename(opts.db), adapterTag + '.activity', {
      totalRows: activity.totalRows,
      inserted: acResult.inserted,
      skipped: acResult.skipped,
      durationMs: Date.now() - t1,
    });
    console.log(
      `✓ 逐分钟样本  总 ${activity.totalRows} · 新增 ${acResult.inserted} · 跳过 ${acResult.skipped} · ${formatMs(Date.now() - t1)}`,
    );

    // ---- 2. 日汇总 → health_sample（metric = gb_daily.*）----
    const t2 = Date.now();
    const daily = readDailySummaries(db, opts.limit);
    const dResult = opts.dryRun
      ? { inserted: 0, skipped: daily.samples.length }
      : await copySamples(client!, userId, daily.samples, opts.batchSize);
    await recordBatch(client, userId, basename(opts.db), adapterTag + '.daily', {
      totalRows: daily.totalRows,
      inserted: dResult.inserted,
      skipped: dResult.skipped,
      durationMs: Date.now() - t2,
    });
    console.log(
      `✓ 日汇总      总 ${daily.totalRows} · 新增 ${dResult.inserted} · 跳过 ${dResult.skipped} · ${formatMs(Date.now() - t2)}`,
    );

    // ---- 3. 睡眠 → health_sample（gb_sleep.session / gb_sleep.stage）----
    const t3 = Date.now();
    const sleep = readSleepSessions(db, opts.limit);
    const stages = readSleepStages(db, opts.limit);
    const sleepAll = [...sleep.samples, ...stages.samples];
    const sResult = opts.dryRun
      ? { inserted: 0, skipped: sleepAll.length }
      : await copySamples(client!, userId, sleepAll, opts.batchSize);
    await recordBatch(client, userId, basename(opts.db), adapterTag + '.sleep', {
      totalRows: sleep.totalRows + stages.totalRows,
      inserted: sResult.inserted,
      skipped: sResult.skipped,
      durationMs: Date.now() - t3,
    });
    console.log(
      `✓ 睡眠        会话 ${sleep.totalRows} · 分期 ${stages.totalRows} · 新增 ${sResult.inserted} · ${formatMs(Date.now() - t3)}`,
    );

    // ---- 4. 运动记录 → workout_session（不做，先只报告）----
    const workouts = readWorkouts(db, opts.limit);
    if (workouts.totalRows > 0) {
      console.log(`\n  运动记录 ${workouts.totalRows} 条（本次未入库，见文档 §3.3 运动明细说明）`);
    }

    if (client) await client.end();
    console.log(`\n=== 全部完成，总耗时 ${formatMs(Date.now() - startedAt)} ===\n`);
  } finally {
    db.close();
  }
}

/** 按邮箱或 ID 解析用户（与 mifitness 导入器同口径） */
async function resolveUserId(client: Client, user: string): Promise<number> {
  const asNumber = Number(user);
  if (Number.isInteger(asNumber) && asNumber > 0) return asNumber;

  const res = await client.query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [user]);
  if (res.rowCount === 0) throw new Error(`找不到用户: ${user}`);
  return Number(res.rows[0]!.id);
}

async function recordBatch(
  client: Client | null,
  userId: number,
  filename: string,
  adapter: string,
  r: { totalRows: number; inserted: number; skipped: number; durationMs: number },
): Promise<void> {
  if (!client) return;
  await client.query(
    `INSERT INTO import_batch (user_id, filename, adapter, total_rows, inserted, skipped, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, filename, adapter, r.totalRows, r.inserted, r.skipped, r.durationMs],
  );
}

/** 批量写 health_sample（幂等 + COPY 优先），照抄 mifitness 的做法 */
async function copySamples(
  client: Client,
  userId: number,
  batch: GbHealthSample[],
  batchSize: number,
): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  for (let i = 0; i < batch.length; i += batchSize) {
    const slice = batch.slice(i, i + batchSize);
    inserted += await copyOneBatch(client, userId, slice);
  }
  return { inserted, skipped: Math.max(0, batch.length - inserted) };
}

async function copyOneBatch(client: Client, userId: number, batch: GbHealthSample[]): Promise<number> {
  await client.query(`
    CREATE TEMP TABLE IF NOT EXISTS tmp_gb_sample (
      user_id   BIGINT,
      source    TEXT,
      device_id TEXT,
      metric    TEXT,
      ts        TIMESTAMPTZ,
      value     JSONB
    )
  `);

  await client.query('BEGIN');
  try {
    const tuples: string[] = [];
    const values: unknown[] = [];
    batch.forEach((row, i) => {
      const b = i * 6;
      tuples.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
      values.push(userId, SOURCE, row.deviceId, row.metric, row.ts, JSON.stringify(row.value));
    });
    if (tuples.length > 0) {
      await client.query(
        `INSERT INTO tmp_gb_sample (user_id, source, device_id, metric, ts, value) VALUES ${tuples.join(',')}`,
        values,
      );
    }

    const res = await client.query(`
      INSERT INTO health_sample (user_id, device_id, metric, ts, value, source)
      SELECT user_id, device_id, metric, ts, value, source FROM tmp_gb_sample
      ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING
    `);

    await client.query('TRUNCATE tmp_gb_sample');
    await client.query('COMMIT');
    return res.rowCount ?? 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

void ({} as GbDb);
void ({} as GbSleepSession);
void ({} as GbWorkout);

main().catch((err) => {
  console.error('\n✗ 导入失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
