/**
 * 导入小米 Band 8/9/10/11（GB `XIAOMI_*` 表）
 *
 * ## 与 `import-gadgetbridge-huami.ts` 的分工
 * ```
 * import-gadgetbridge-huami.ts   → Band 7 及更早（HUAMI_* 宽表）
 * import-gadgetbridge-xiaomi.ts  → Band 8/9/10/11（XIAOMI_* 分表）  ← 本文件
 * ```
 * 两套数据模型完全不同，不能共用读取逻辑；但**落库口径完全一致**
 * （key 名、255 哨兵、249 上限、血氧 50~100、压力 1~100），
 * 由 `test/cross-package-consistency.test.ts` 与 `test/xiaomi-adapters.test.ts` 盯着。
 *
 * ## 用法
 * ```powershell
 * cd packages/db
 * node --env-file=../../.env scripts/import-gadgetbridge-xiaomi.ts \
 *   --db ../../../_gbdata/Gadgetbridge.db --user 1
 *
 * # 先看会导入什么（不写库）
 * node --env-file=../../.env scripts/import-gadgetbridge-xiaomi.ts \
 *   --db ../../../_gbdata/Gadgetbridge.db --user 1 --dry-run
 * ```
 *
 * ## 现在跑会发生什么
 * 截至 2026-10-22，实测导出库里 `XIAOMI_*` 全是 0 行
 * （Band 11 还没被 GB 同步过）。所以本脚本会明确报告"库里没有 Band 8-11 数据"
 * 并以 0 退出 —— 这是**正确的行为**，不是失败。
 * 在 GB 里配对 Band 11 并同步一次之后，再跑就会有数据。
 */
import { basename } from 'node:path';
import { Client } from 'pg';
import { createPgClient, formatMs } from './_lib.ts';
import { openGadgetbridgeDb } from '../src/gadgetbridge/sqlite.ts';
import type { GbHealthSample } from '../src/gadgetbridge/huami-adapters.ts';
import {
  looksLikeXiaomiDb,
  readXiaomiActivitySamples,
  readXiaomiDailySummary,
  readXiaomiManualSamples,
  readXiaomiSleepStages,
  XIAOMI_TABLES,
} from '../src/gadgetbridge/xiaomi-adapters.ts';

interface Options {
  db: string;
  user: string;
  since: Date | undefined;
  limit: number | undefined;
  dryRun: boolean;
  batchSize: number;
}

function parseArgs(argv: string[]): Options {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const db = get('db');
  if (!db) throw new Error('必须指定 --db <Gadgetbridge.db 路径>');

  const user = get('user');
  if (!user) throw new Error('必须指定 --user <邮箱或用户ID>');

  const sinceStr = get('since');
  const limitStr = get('limit');

  return {
    db,
    user,
    since: sinceStr ? new Date(sinceStr) : undefined,
    limit: limitStr ? Number(limitStr) : undefined,
    dryRun: argv.includes('--dry-run'),
    batchSize: Number(get('batch-size') ?? 2000),
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const db = openGadgetbridgeDb(opts.db);

  try {
    console.log('\n=== Gadgetbridge (Xiaomi Band 8-11) 导入 ===');
    console.log(`文件: ${basename(opts.db)}`);
    console.log(`用户: ${opts.user}  模式: ${opts.dryRun ? 'DRY-RUN' : '写库'}`);

    /*
     * 先判断库里到底有没有 Band 8-11 的数据。
     *
     * 这一步很重要：如果用户拿的是 Band 7 的导出库，直接跑本脚本会得到
     * 一堆"0 行"，看起来像脚本坏了。明确报"库里没有 Band 8-11 数据"
     * 并提示用哪个脚本，比让用户自己猜要好。
     */
    if (!looksLikeXiaomiDb(db)) {
      console.log('\n库里没有 Band 8-11 的数据（XIAOMI_* 表全为空）。');
      console.log('两种可能：');
      console.log('  1. 你的手环是 Band 7 及更早 → 用 import-gadgetbridge-huami.ts');
      console.log('  2. Band 8-11 还没被 Gadgetbridge 同步过 → 先在 GB 里配对并同步一次');
      console.log(`\n检查过的表: ${Object.values(XIAOMI_TABLES).join(', ')}`);
      return;
    }

    const client = opts.dryRun ? null : createPgClient();
    if (client) await client.connect();

    let userId = 0;
    if (client) {
      userId = await resolveUserId(client, opts.user);
      console.log(`用户 ID = ${userId}\n`);
    }

    const startedAt = Date.now();
    const readOpts = { since: opts.since, limit: opts.limit };

    /* ---- 1. 日汇总（主入口）---- */
    const t1 = Date.now();
    const daily = readXiaomiDailySummary(db, readOpts);
    console.log(`  日汇总产出样本 ${daily.length}`);
    for (const [m, n] of Object.entries(countBy(daily, (s) => s.metric))) {
      console.log(`    ${m.padEnd(22)} ${n}`);
    }
    const dResult = client
      ? await insertSamples(client, userId, daily, opts.batchSize)
      : { inserted: 0, skipped: daily.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_xiaomi.daily', {
      totalRows: daily.length,
      inserted: dResult.inserted,
      skipped: dResult.skipped,
      durationMs: Date.now() - t1,
    });
    console.log(
      `✓ 日汇总  新增 ${dResult.inserted} · 跳过 ${dResult.skipped} · ${formatMs(Date.now() - t1)}\n`,
    );

    /* ---- 2. 分钟级活动 ---- */
    const t2 = Date.now();
    const activity = readXiaomiActivitySamples(db, readOpts);
    console.log(`  活动明细产出样本 ${activity.length}`);
    for (const [m, n] of Object.entries(countBy(activity, (s) => s.metric))) {
      console.log(`    ${m.padEnd(22)} ${n}`);
    }
    const aResult = client
      ? await insertSamples(client, userId, activity, opts.batchSize)
      : { inserted: 0, skipped: activity.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_xiaomi.activity', {
      totalRows: activity.length,
      inserted: aResult.inserted,
      skipped: aResult.skipped,
      durationMs: Date.now() - t2,
    });
    console.log(
      `✓ 活动明细  新增 ${aResult.inserted} · 跳过 ${aResult.skipped} · ${formatMs(Date.now() - t2)}\n`,
    );

    /* ---- 3. 睡眠分期 ---- */
    const t3 = Date.now();
    const sleep = readXiaomiSleepStages(db, readOpts);
    console.log(`  睡眠分期 ${sleep.length} 条`);
    const sResult = client
      ? await insertSamples(client, userId, sleep, opts.batchSize)
      : { inserted: 0, skipped: sleep.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_xiaomi.sleep', {
      totalRows: sleep.length,
      inserted: sResult.inserted,
      skipped: sResult.skipped,
      durationMs: Date.now() - t3,
    });
    console.log(
      `✓ 睡眠分期  新增 ${sResult.inserted} · 跳过 ${sResult.skipped} · ${formatMs(Date.now() - t3)}\n`,
    );

    /* ---- 4. 手动测量 ---- */
    const t4 = Date.now();
    const manual = readXiaomiManualSamples(db, readOpts);
    console.log(`  手动测量产出样本 ${manual.length}`);
    for (const [m, n] of Object.entries(countBy(manual, (s) => s.metric))) {
      console.log(`    ${m.padEnd(22)} ${n}`);
    }
    const mResult = client
      ? await insertSamples(client, userId, manual, opts.batchSize)
      : { inserted: 0, skipped: manual.length };
    await recordBatch(client, userId, basename(opts.db), 'gadgetbridge_xiaomi.manual', {
      totalRows: manual.length,
      inserted: mResult.inserted,
      skipped: mResult.skipped,
      durationMs: Date.now() - t4,
    });
    console.log(
      `✓ 手动测量  新增 ${mResult.inserted} · 跳过 ${mResult.skipped} · ${formatMs(Date.now() - t4)}\n`,
    );

    if (client) await client.end();
    console.log(`=== 完成，总耗时 ${formatMs(Date.now() - startedAt)} ===\n`);
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------ */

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
 * 批量写 health_sample（幂等）。
 *
 * 与 huami 导入器同构：`ON CONFLICT DO NOTHING` + 唯一键
 * `(user_id, device_id, metric, ts)`，所以重跑安全。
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

const MAX_ROWS_PER_STMT = 10_000;

async function insertOneBatch(
  client: Client,
  userId: number,
  batch: GbHealthSample[],
): Promise<number> {
  if (batch.length === 0) return 0;

  const params: unknown[] = [];
  const tuples: string[] = [];
  let p = 1;
  for (const s of batch.slice(0, MAX_ROWS_PER_STMT)) {
    tuples.push(`($${p}, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}::jsonb, 'gb_xiaomi')`);
    params.push(userId, s.deviceId, s.metric, s.ts, JSON.stringify(s.value));
    p += 5;
  }

  const sql =
    `INSERT INTO health_sample (user_id, device_id, metric, ts, value, source) VALUES ` +
    tuples.join(', ') +
    ` ON CONFLICT (user_id, device_id, metric, ts) DO NOTHING`;

  const res = await client.query(sql, params);
  return res.rowCount ?? 0;
}

main().catch((e) => {
  console.error('\n✗ 导入失败：', e.message);
  process.exit(1);
});
