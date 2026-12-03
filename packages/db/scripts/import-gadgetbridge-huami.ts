/**
 * Gadgetbridge Huami/ZeppOS 导入器 —— 小米手环 7（及 Amazfit 同族）
 *
 * 与 `import-gadgetbridge.ts` 的分工：
 *   - `import-gadgetbridge.ts`  → 手环 8/9/10/11（`XIAOMI_*` 表）
 *   - `import-gadgetbridge-huami.ts`（本文件） → 手环 7（`HUAMI_*` 表）
 * 两者**不能混用**：实测手环 7 的库里 `XIAOMI_*` 全是 0 行。
 *
 * 幂等/批量/记账全部照抄既有范式：
 *   - 幂等：`ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING`
 *   - 批量：temp table + 多行 INSERT 包在事务里
 *   - 记账：`import_batch`，adapter = `gadgetbridge_huami.<段名>`
 *
 * 用法：
 *   node scripts/import-gadgetbridge-huami.ts --db <Gadgetbridge.db> --user me@example.com
 *   node scripts/import-gadgetbridge-huami.ts --db <...> --user 1 --dry-run
 *   node scripts/import-gadgetbridge-huami.ts --db <...> --user 1 --since 2026-10-01
 */

import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { Client } from 'pg';
import { createPgClient, formatMs } from './_lib.ts';
import { openGadgetbridgeDb } from '../src/gadgetbridge/sqlite.ts';
import {
  readHuamiActivitySamples,
  readHuamiHeartRateExtras,
  readHuamiPaiSamples,
  readHuamiWorkouts,
  type WorkoutSummary,
  looksLikeHuamiDb,
  HUAMI_TABLES,
  type GbHealthSample,
} from '../src/gadgetbridge/huami-adapters.ts';

const SOURCE = 'gb_huami';

interface CliOptions {
  db: string;
  user: string;
  dryRun: boolean;
  since?: Date;
  batchSize: number;
  limit?: number;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { db: '', user: '', dryRun: false, batchSize: 20_000 };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === '--db' && next) opts.db = next;
    else if (arg === '--user' && next) opts.user = next;
    else if (arg === '--since' && next) {
      const d = new Date(next);
      if (Number.isNaN(d.getTime())) throw new Error(`--since 不是合法日期: ${next}`);
      opts.since = d;
    } else if (arg === '--limit' && next) opts.limit = Number(next);
    else if (arg === '--batch' && next) opts.batchSize = Number(next);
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
Gadgetbridge Huami/ZeppOS 导入器（小米手环 7）

  --db <path>       Gadgetbridge 导出的 .db 文件（必填）
  --user <id|email> 归属用户（必填）
  --since <date>    只导入该时间之后的数据（增量导入，如 2026-10-01）
  --limit <n>       仅读前 n 行原始记录（调试用）
  --batch <n>       每批行数，默认 20000
  --dry-run         只解析不写库，输出统计
`);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  console.log(`\n=== Gadgetbridge (Huami/ZeppOS) 导入 ===`);
  console.log(`文件: ${basename(opts.db)}`);
  console.log(`用户: ${opts.user}  模式: ${opts.dryRun ? 'DRY-RUN' : '写库'}`);
  if (opts.since) console.log(`增量: 自 ${opts.since.toISOString()}`);
  console.log('');

  const db = openGadgetbridgeDb(opts.db);

  try {
    if (!looksLikeHuamiDb(db)) {
      throw new Error(
        `这个库里没有 ${HUAMI_TABLES.activitySample}，不像是手环 7 的数据。\n` +
          `  若用的是手环 8/9/10/11，请运行 import-gadgetbridge.ts`,
      );
    }

    const client = opts.dryRun ? null : createPgClient();
    if (client) await client.connect();

    let userId = 0;
    if (client) {
      userId = await resolveUserId(client, opts.user);
      console.log(`用户 ID = ${userId}\n`);
    }

    const startedAt = Date.now();

    // ---- 1. 逐分钟活动样本（心率 / 步数 / 睡眠分期）----
    const t1 = Date.now();
    const activity = readHuamiActivitySamples(db, { since: opts.since, limit: opts.limit });
    console.log(`  原始行 ${activity.totalRows}`);
    if (activity.range) {
      console.log(
        `  时间范围 ${fmt(activity.range.from)} → ${fmt(activity.range.to)}`,
      );
    }
    // 按 metric 统计，让"哪些数据真的进来了"一目了然
    const byMetric = countBy(activity.samples, (s) => s.metric);
    for (const [m, n] of Object.entries(byMetric).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${m.padEnd(14)} ${n}`);
    }
    console.log(`  过滤统计: ${JSON.stringify(activity.dropped)}`);

    const acResult = client
      ? await insertSamples(client, userId, activity.samples, opts.batchSize)
      : { inserted: 0, skipped: activity.samples.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_huami.activity', {
      totalRows: activity.totalRows,
      inserted: acResult.inserted,
      skipped: acResult.skipped,
      durationMs: Date.now() - t1,
    });
    console.log(
      `✓ 活动样本  新增 ${acResult.inserted} · 跳过 ${acResult.skipped} · ${formatMs(Date.now() - t1)}\n`,
    );

    // ---- 2. 心率散点（运动最高心率 / 静息 / 手动）----
    const t2 = Date.now();
    const extras = readHuamiHeartRateExtras(db, { since: opts.since });
    const exByMetric = countBy(extras, (s) => s.metric);
    for (const [m, n] of Object.entries(exByMetric)) console.log(`    ${m.padEnd(20)} ${n}`);

    const exResult = client
      ? await insertSamples(client, userId, extras, opts.batchSize)
      : { inserted: 0, skipped: extras.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_huami.hr_extra', {
      totalRows: extras.length,
      inserted: exResult.inserted,
      skipped: exResult.skipped,
      durationMs: Date.now() - t2,
    });
    console.log(
      `✓ 心率散点  新增 ${exResult.inserted} · 跳过 ${exResult.skipped} · ${formatMs(Date.now() - t2)}\n`,
    );

    // ---- 3. PAI（运动负荷评分）----
    const t3 = Date.now();
    const pai = readHuamiPaiSamples(db, { since: opts.since });
    const paiByMetric = countBy(pai, (s) => s.metric);
    for (const [m, n] of Object.entries(paiByMetric)) console.log(`    ${m.padEnd(14)} ${n}`);

    const paiResult = client
      ? await insertSamples(client, userId, pai, opts.batchSize)
      : { inserted: 0, skipped: pai.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_huami.pai', {
      totalRows: pai.length,
      inserted: paiResult.inserted,
      skipped: paiResult.skipped,
      durationMs: Date.now() - t3,
    });
    console.log(
      `✓ PAI 评分  新增 ${paiResult.inserted} · 跳过 ${paiResult.skipped} · ${formatMs(Date.now() - t3)}\n`,
    );

    // ---- 4. 运动记录（BASE_ACTIVITY_SUMMARY）----
    const t4 = Date.now();
    const workouts = readHuamiWorkouts(db, { since: opts.since });
    console.log(`  去重后运动 ${workouts.length} 场`);
    for (const w of workouts) {
      console.log(
        `    ${fmt(w.startTime)}  ${String(w.durationMin).padStart(6)} 分钟  ` +
          `kind=${w.activityKind} (${w.activityType})`,
      );
    }

    const wResult = client
      ? await insertWorkouts(client, userId, workouts)
      : { inserted: 0, skipped: workouts.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_huami.workout', {
      totalRows: workouts.length,
      inserted: wResult.inserted,
      skipped: wResult.skipped,
      durationMs: Date.now() - t4,
    });
    console.log(
      `✓ 运动记录  新增 ${wResult.inserted} · 跳过 ${wResult.skipped} · ${formatMs(Date.now() - t4)}\n`,
    );

    if (client) await client.end();
    console.log(`=== 完成，总耗时 ${formatMs(Date.now() - startedAt)} ===\n`);
  } finally {
    db.close();
  }
}

/**
 * 写运动记录到 `workout_session`。
 *
 * ## 幂等靠表的唯一约束
 * `workout_session` 上有 `@@unique([userId, startAt, sportType])`，
 * 正好对应「同一个人、同一时刻、同一类型算同一场」。用 `ON CONFLICT DO NOTHING`
 * 让重跑安全 —— 重跑时 `inserted` 会是 0、`skipped` 等于总数。
 *
 * ## 为什么 source 写 'gadgetbridge'
 * 与 `manual` / `mifitness` / `gpx` 区分开，以后能筛选"哪些是手环同步来的"。
 */
async function insertWorkouts(
  client: Client,
  userId: number,
  workouts: WorkoutSummary[],
): Promise<{ inserted: number; skipped: number }> {
  if (workouts.length === 0) return { inserted: 0, skipped: 0 };

  let inserted = 0;
  for (const w of workouts) {
    const durationS = Math.round((w.endTime.getTime() - w.startTime.getTime()) / 1000);
    const res = await client.query(
      `INSERT INTO workout_session (user_id, sport_type, start_at, end_at, duration_s, source, extra)
       VALUES ($1, $2, $3, $4, $5, 'gadgetbridge', $6)
       ON CONFLICT (user_id, start_at, sport_type) DO NOTHING`,
      [
        userId,
        w.activityType,
        w.startTime,
        w.endTime,
        durationS,
        JSON.stringify({
          gbActivityKind: w.activityKind,
          gbDeviceId: w.deviceId,
          // 步数/热量/距离目前未从 RAW_SUMMARY_DATA 解出，留空待补
        }),
      ],
    );
    inserted += res.rowCount ?? 0;
  }

  return { inserted, skipped: workouts.length - inserted };
}

function fmt(d: Date): string {
  // 固定按本地时区显示，便于和手环/手机对时间
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function countBy<T>(items: T[], key: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) {
    const k = key(it);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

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

/**
 * 批量写 health_sample：幂等 + 事务 + 分片。
 * 与 `import-gadgetbridge.ts` 的 copyOneBatch 同构（那里也是多行 INSERT），
 * 但这里分片更小，因为单行样本数比那边的宽表产出更多。
 */
async function insertSamples(
  client: Client,
  userId: number,
  samples: GbHealthSample[],
  batchSize: number,
): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  for (let i = 0; i < samples.length; i += batchSize) {
    inserted += await insertOneBatch(client, userId, samples.slice(i, i + batchSize));
  }
  return { inserted, skipped: Math.max(0, samples.length - inserted) };
}

/** 单条 SQL 的占位符上限是 65535；每行 6 个参数 → 每次最多 10000 行 */
const MAX_ROWS_PER_STMT = 10_000;

async function insertOneBatch(
  client: Client,
  userId: number,
  batch: GbHealthSample[],
): Promise<number> {
  let inserted = 0;
  for (let off = 0; off < batch.length; off += MAX_ROWS_PER_STMT) {
    const slice = batch.slice(off, off + MAX_ROWS_PER_STMT);
    const tuples: string[] = [];
    const values: unknown[] = [];
    slice.forEach((row, i) => {
      const b = i * 6;
      tuples.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
      values.push(userId, SOURCE, row.deviceId, row.metric, row.ts, JSON.stringify(row.value));
    });

    await client.query('BEGIN');
    try {
      const res = await client.query(
        `INSERT INTO health_sample (user_id, source, device_id, metric, ts, value)
         VALUES ${tuples.join(',')}
         ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING`,
        values,
      );
      await client.query('COMMIT');
      inserted += res.rowCount ?? 0;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
  return inserted;
}

main().catch((err) => {
  console.error('\n✗ 导入失败：', err instanceof Error ? err.message : err);
  process.exit(1);
});
