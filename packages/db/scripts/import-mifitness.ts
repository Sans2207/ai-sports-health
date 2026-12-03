/**
 * MiFitness 全量导入器（规格第 9 章）
 *
 * 设计要点（逐条对应规格）：
 *  - **全量入库**：所有 CSV 全量灌入，不做有损聚合（§9.3）
 *  - **幂等去重**：统一 `INSERT ... ON CONFLICT DO NOTHING`
 *      · workout_session  → (user_id, start_at, sport_type)      §9.3
 *      · health_sample    → (user_id, device_id, metric, ts)     §9.3
 *      · body_measurement → (user_id, date)                      §9.3
 *    同一文件导 10 次 = 导 1 次
 *  - **批量灌入**：health_sample 走 `COPY` 到临时表再合并，
 *    每 5 万行一个事务（§9.4）
 *  - **时区**：一律用 MiFitness 的 timezone 字段（15 分钟单位）换算，
 *    绝不使用系统时区（§9.4）
 *  - **可追溯**：每批写一条 import_batch（文件名/总行数/新增/跳过/耗时）（§9.3）
 *
 * 用法：
 *   node scripts/import-mifitness.ts --dir ../MiFitness导出目录 --user me@example.com
 *   node scripts/import-mifitness.ts --file hlth_center_sport_record.csv --user 1 --dry-run
 */

import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Client } from 'pg';
import { normalizeMifitnessSport } from '@ash/core';
import { chunk, createPgClient, formatMs, streamCsvObjects } from './_lib.ts';
import {
  detectAdapter,
  parseDailyAggregate,
  parseFitnessSample,
  parseProfile,
  parseSportRecord,
  type ImportedWorkout,
} from '../src/mifitness/adapters.ts';

/* ----------------------------- 参数解析 ----------------------------- */

interface CliOptions {
  dir?: string;
  file?: string;
  user: string;
  dryRun: boolean;
  limit?: number;
  batchSize: number;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { user: '', dryRun: false, batchSize: 50_000 };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === '--dir' && next) opts.dir = next;
    else if (arg === '--file' && next) opts.file = next;
    else if (arg === '--user' && next) opts.user = next;
    else if (arg === '--limit' && next) opts.limit = Number(next);
    else if (arg === '--batch' && next) opts.batchSize = Number(next);
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
  }

  if (!opts.user) throw new Error('必须指定 --user <邮箱或用户ID>');
  if (!opts.dir && !opts.file) throw new Error('必须指定 --dir 或 --file');
  return opts;
}

function printHelp(): void {
  console.log(`
MiFitness 全量导入器

  --file <path>     导入单个 CSV
  --dir  <path>     导入目录下全部可识别的 CSV
  --user <id|email> 归属用户（必填）
  --limit <n>       仅导入前 n 行（调试用）
  --batch <n>       每批行数，默认 50000
  --dry-run         只解析不写库，输出统计
`);
}

/* ----------------------------- 主流程 ----------------------------- */

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const files = resolveFiles(opts);

  console.log(`\n=== MiFitness 导入开始 ===`);
  console.log(`用户: ${opts.user}  文件数: ${files.length}  模式: ${opts.dryRun ? 'DRY-RUN' : '写库'}\n`);

  const client = opts.dryRun ? null : createPgClient();
  if (client) await client.connect();

  let userId = 0;
  if (!opts.dryRun && client) {
    userId = await resolveUserId(client, opts.user);
    console.log(`用户 ID = ${userId}\n`);
  }

  const startedAt = Date.now();

  for (const file of files) {
    const adapter = detectAdapter(file);
    const filename = basename(file);

    if (adapter === 'unknown') {
      console.log(`- 跳过（无法识别的文件）: ${filename}`);
      continue;
    }

    const t0 = Date.now();
    let totalRows = 0;
    let inserted = 0;
    let skipped = 0;

    try {
      switch (adapter) {
        case 'mifitness_sport': {
          const r = await importSportRecords(client, userId, file, opts);
          totalRows = r.totalRows;
          inserted = r.inserted;
          skipped = r.skipped;
          break;
        }
        case 'mifitness_fitness': {
          const r = await importHealthSamples(client, userId, file, opts, { daily: false });
          totalRows = r.totalRows;
          inserted = r.inserted;
          skipped = r.skipped;
          break;
        }
        case 'mifitness_aggregated': {
          const r = await importHealthSamples(client, userId, file, opts, { daily: true });
          totalRows = r.totalRows;
          inserted = r.inserted;
          skipped = r.skipped;
          break;
        }
        case 'mifitness_profile': {
          totalRows = await importProfile(client, userId, file, opts);
          inserted = totalRows;
          break;
        }
      }
    } catch (err) {
      console.error(`✗ ${filename} 导入失败：`, err instanceof Error ? err.message : err);
      continue;
    }

    const durationMs = Date.now() - t0;

    if (!opts.dryRun && client) {
      await client.query(
        `INSERT INTO import_batch (user_id, filename, adapter, total_rows, inserted, skipped, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [userId, filename, adapter, totalRows, inserted, skipped, durationMs],
      );
    }

    console.log(
      `✓ ${filename}  [${adapter}]\n    总行 ${totalRows} · 新增 ${inserted} · 跳过 ${skipped} · 耗时 ${formatMs(durationMs)}`,
    );
  }

  if (client) await client.end();
  console.log(`\n=== 全部完成，总耗时 ${formatMs(Date.now() - startedAt)} ===\n`);
}

/** 解析出待导入文件列表 */
function resolveFiles(opts: CliOptions): string[] {
  if (opts.file) return [opts.file];
  if (!opts.dir) return [];
  return readdirSync(opts.dir)
    .filter((f) => f.toLowerCase().endsWith('.csv'))
    .map((f) => join(opts.dir!, f))
    .filter((p) => statSync(p).isFile());
}

/** 按邮箱或 ID 解析用户 */
async function resolveUserId(client: Client, user: string): Promise<number> {
  const asNumber = Number(user);
  if (Number.isInteger(asNumber) && asNumber > 0) return asNumber;

  const res = await client.query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [user]);
  if (res.rowCount === 0) throw new Error(`找不到用户: ${user}`);
  return Number(res.rows[0]!.id);
}

/* ------------------------- 1. 运动记录 ------------------------- */

async function importSportRecords(
  client: Client | null,
  userId: number,
  file: string,
  opts: CliOptions,
): Promise<{ totalRows: number; inserted: number; skipped: number }> {
  const rows: ImportedWorkout[] = [];
  const unknownTypes = new Set<string>();
  let totalRows = 0;

  for await (const raw of streamCsvObjects(file)) {
    if (opts.limit && totalRows >= opts.limit) break;
    totalRows++;

    const parsed = parseSportRecord(raw);
    if (!parsed) continue;

    const { code, known } = normalizeMifitnessSport(parsed.rawSportType);
    if (!known) unknownTypes.add(parsed.rawSportType);
    rows.push({ ...parsed, sportType: code });
  }

  if (unknownTypes.size > 0) {
    console.log(`    ⚠ 未登记的运动类型（将原样入库，请在运动类型表中补登记）: ${[...unknownTypes].join(', ')}`);
  }

  if (!client || opts.dryRun) return { totalRows, inserted: 0, skipped: totalRows - rows.length };

  let inserted = 0;
  for (const batch of chunk(rows, 500)) {
    const result = await insertWorkoutBatch(client, userId, batch);
    inserted += result;
  }

  return { totalRows, inserted, skipped: rows.length - inserted };
}

/** 批量插入运动记录，返回新增条数 */
async function insertWorkoutBatch(client: Client, userId: number, batch: ImportedWorkout[]): Promise<number> {
  if (batch.length === 0) return 0;

  const columns = [
    'user_id', 'sport_type', 'start_at', 'end_at', 'timezone',
    'duration_s', 'calories', 'total_calories',
    'avg_hr', 'max_hr', 'min_hr', 'hr_zones',
    'train_effect', 'aerobic_effect_level', 'anaerobic_effect_level',
    'train_load', 'train_load_level', 'recover_hours',
    'distance_km', 'extra', 'source',
  ];

  const values: unknown[] = [];
  const tuples: string[] = [];

  batch.forEach((w, i) => {
    const base = i * columns.length;
    tuples.push(`(${columns.map((_, c) => `$${base + c + 1}`).join(', ')})`);
    values.push(
      userId,
      w.sportType,
      w.startAt,
      w.endAt,
      w.timezone,
      w.durationS,
      w.calories,
      w.totalCalories,
      w.avgHr,
      w.maxHr,
      w.minHr,
      w.hrZones ? JSON.stringify(w.hrZones) : null,
      w.trainEffect,
      w.aerobicEffectLevel,
      w.anaerobicEffectLevel,
      w.trainLoad,
      w.trainLoadLevel,
      w.recoverHours,
      w.distanceKm,
      JSON.stringify(w.raw ?? {}),
      'mifitness',
    );
  });

  const sql = `
    INSERT INTO workout_session (${columns.join(', ')})
    VALUES ${tuples.join(', ')}
    ON CONFLICT (user_id, start_at, sport_type) DO NOTHING
    RETURNING id
  `;

  const res = await client.query(sql, values as never[]);
  return res.rowCount ?? 0;
}

/* ------------------------- 2/3. 高频采样与日聚合 ------------------------- */

async function importHealthSamples(
  client: Client | null,
  userId: number,
  file: string,
  opts: CliOptions,
  mode: { daily: boolean },
): Promise<{ totalRows: number; inserted: number; skipped: number }> {
  let totalRows = 0;

  if (!client || opts.dryRun) {
    for await (const _row of streamCsvObjects(file)) {
      if (opts.limit && totalRows >= opts.limit) break;
      totalRows++;
    }
    return { totalRows, inserted: 0, skipped: 0 };
  }

  let inserted = 0;
  let buffer: Array<{ deviceId: string; metric: string; ts: Date; value: Record<string, unknown> }> = [];

  const flush = async () => {
    if (buffer.length === 0) return;
    inserted += await copySamplesToHealthSample(client, userId, buffer);
    buffer = [];
  };

  for await (const row of streamCsvObjects(file)) {
    if (opts.limit && totalRows >= opts.limit) break;
    totalRows++;

    const parsed = mode.daily ? parseDailyAggregate(row) : parseFitnessSample(row);
    if (!parsed) continue;

    buffer.push({ deviceId: parsed.deviceId, metric: parsed.metric, ts: parsed.ts, value: parsed.value });

    if (buffer.length >= opts.batchSize) await flush();
  }

  await flush();

  // 日聚合导入后立即物化 daily_summary（规格 §9.3）
  if (mode.daily) {
    // daily.* 的 ts 存的是"当地日期的 UTC 零点"，因此按 UTC 渲染即为当地日期，
    // 与数据库会话时区无关（避免服务器时区导致整体错一天）
    const dates = await client.query<{ d: string }>(
      `SELECT DISTINCT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d
         FROM health_sample
        WHERE user_id = $1 AND metric LIKE 'daily.%'`,
      [userId],
    );
    for (const { d } of dates.rows) {
      await client.query('SELECT fn_materialize_daily_summary($1, $2::date)', [userId, d]);
    }
    console.log(`    已物化 ${dates.rowCount} 天的 daily_summary`);
  }

  return { totalRows, inserted, skipped: Math.max(0, totalRows - inserted) };
}

/**
 * 用 COPY 灌入临时表再合并到正式表（规格 §9.4 推荐做法）。
 *
 * 若 pg-copy-streams 不可用，退化为多行 INSERT（慢一些但结果一致）。
 */
async function copySamplesToHealthSample(
  client: Client,
  userId: number,
  batch: Array<{ deviceId: string; metric: string; ts: Date; value: Record<string, unknown> }>,
): Promise<number> {
  // 临时表在连接期内复用，每批灌完 TRUNCATE（不用 ON COMMIT DROP，
  // 否则第一个事务提交后临时表就没了）
  await client.query(`
    CREATE TEMP TABLE IF NOT EXISTS tmp_health_sample (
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
    await writeTempTable(client, userId, batch);

    const res = await client.query(`
      INSERT INTO health_sample (user_id, device_id, metric, ts, value, source)
      SELECT user_id, device_id, metric, ts, value, source FROM tmp_health_sample
      ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING
    `);

    await client.query('TRUNCATE tmp_health_sample');
    await client.query('COMMIT');
    return res.rowCount ?? 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** 优先 COPY FROM STDIN；pg-copy-streams 不可用时退化为多行 INSERT */
async function writeTempTable(
  client: Client,
  userId: number,
  batch: Array<{ deviceId: string; metric: string; ts: Date; value: Record<string, unknown> }>,
): Promise<void> {
  const copyModule = await loadCopyStreams();

  if (copyModule) {
    const stream = client.query(
      copyModule.from(
        `COPY tmp_health_sample (user_id, source, device_id, metric, ts, value)
         FROM STDIN WITH (FORMAT csv, QUOTE '"', ESCAPE '"')`,
      ) as never,
    ) as unknown as NodeJS.WritableStream & { on(ev: string, cb: (arg?: unknown) => void): void };

    await new Promise<void>((resolve, reject) => {
      stream.on('error', reject as (arg?: unknown) => void);
      stream.on('finish', () => resolve());
      for (const row of batch) {
        stream.write(
          [
            String(userId),
            'mifitness',
            csvCell(row.deviceId),
            csvCell(row.metric),
            row.ts.toISOString(),
            csvCell(JSON.stringify(row.value)),
          ].join(',') + '\n',
        );
      }
      stream.end();
    });
    return;
  }

  const tuples: string[] = [];
  const values: unknown[] = [];
  batch.forEach((row, i) => {
    const b = i * 6;
    tuples.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`);
    values.push(userId, 'mifitness', row.deviceId, row.metric, row.ts, JSON.stringify(row.value));
  });

  await client.query(
    `INSERT INTO tmp_health_sample (user_id, source, device_id, metric, ts, value) VALUES ${tuples.join(', ')}`,
    values as never[],
  );
}

/** 动态加载 pg-copy-streams；未安装时返回 null 并走退化路径 */
async function loadCopyStreams(): Promise<{ from: (sql: string) => unknown } | null> {
  try {
    const mod = (await import('pg-copy-streams')) as unknown as { from: (sql: string) => unknown };
    return typeof mod.from === 'function' ? mod : null;
  } catch {
    return null;
  }
}

/** CSV 单元格转义 */
function csvCell(value: string): string {
  if (value.includes('"') || value.includes(',') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/* ------------------------- 4. 档案 ------------------------- */

async function importProfile(
  client: Client | null,
  userId: number,
  file: string,
  opts: CliOptions,
): Promise<number> {
  const rows: Array<Record<string, string>> = [];
  for await (const row of streamCsvObjects(file)) rows.push(row);

  const profile = rows[0] ? parseProfile(rows[0]) : null;
  if (!profile) return 0;

  console.log(
    `    档案: MaxHrm=${profile.maxHrm ?? '--'}  DailyCalGoal=${profile.dailyCalorieGoal ?? '--'}  ` +
      `DailyStepGoal=${profile.dailyStepGoal ?? '--'}  InitialWeight=${profile.initialWeightKg ?? '--'}kg`,
  );

  if (!client || opts.dryRun) return 1;

  // 小米档案只作为参考信息：初始体重写入今天（幂等，不覆盖已有记录）；
  // 目标步数/热量等由用户在本应用的档案页自行设定，不自动覆盖用户选择。
  if (profile.initialWeightKg) {
    await client.query(
      `INSERT INTO body_measurement (user_id, date, weight_kg, source)
       VALUES ($1, CURRENT_DATE, $2, 'mifitness')
       ON CONFLICT (user_id, date) DO NOTHING`,
      [userId, profile.initialWeightKg],
    );
  }

  return 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
