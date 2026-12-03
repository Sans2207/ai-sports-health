/**
 * 验证 PAI 是否落库并进了日报
 *
 * 用法：node packages/db/scripts/_verify-pai.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

function loadEnv() {
  for (const rel of ['../../../.env', '../../.env', '.env']) {
    const p = path.resolve(__dirname, rel);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let v = m[2];
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = v;
    }
    return p;
  }
  return null;
}

async function main() {
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
  const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);
  const info = (m) => console.log(`\x1b[36m· ${m}\x1b[0m`);

  try {
    console.log('════════ PAI 落库验证 ════════');

    const byMetric = await c.query(`
      select metric, count(*)::int n, min(ts) a, max(ts) b
        from health_sample
       where metric in ('pai','daily.pai')
       group by metric order by metric
    `);
    console.log('按 metric（全部来源）:');
    for (const r of byMetric.rows) {
      console.log(
        `  ${r.metric.padEnd(12)} ${String(r.n).padStart(4)} 条  ` +
          `${r.a.toISOString().slice(0, 10)} → ${r.b.toISOString().slice(0, 10)}`,
      );
    }

    /*
     * ⚠ 必须按 source 过滤再断言。
     * `pai` 这个 metric 不是手环独有 —— MiFitness 导入也会写它，
     * 所以"全表 43 条"里只有一部分是本次 GB 导入带来的。
     * 断言 27 条时必须带上 source='gb_huami'，否则会误判。
     */
    const gbOnly = await c.query(`
      select metric, count(*)::int n
        from health_sample
       where metric in ('pai','daily.pai') and source = 'gb_huami'
       group by metric order by metric
    `);
    console.log('\n按 metric（仅 gb_huami）:');
    for (const r of gbOnly.rows) console.log(`  ${r.metric.padEnd(12)} ${r.n} 条`);

    const otherSources = await c.query(`
      select source, count(*)::int n
        from health_sample
       where metric = 'pai' and source <> 'gb_huami'
       group by source order by n desc
    `);
    if (otherSources.rows.length > 0) {
      console.log('\n其他来源的 pai（说明这个 metric 不是手环独有）:');
      for (const r of otherSources.rows) console.log(`  ${r.source.padEnd(14)} ${r.n} 条`);
    }

    // 看一条明细，确认 value 结构
    const one = await c.query(`
      select ts, value from health_sample
       where metric = 'pai' and source = 'gb_huami'
       order by ts desc limit 1
    `);
    if (one.rows[0]) {
      console.log(`\n  最新一条 pai (${one.rows[0].ts.toISOString().slice(0, 10)}):`);
      console.log(`    ${JSON.stringify(one.rows[0].value)}`);
    }

    console.log('\n──── 断言 ────');
    const paiN = Number(gbOnly.rows.find((r) => r.metric === 'pai')?.n ?? 0);
    const dailyN = Number(gbOnly.rows.find((r) => r.metric === 'daily.pai')?.n ?? 0);

    if (paiN === 27) ok(`gb_huami 的 pai 27 条`);
    else bad(`gb_huami 的 pai ${paiN} 条，期望 27`);

    if (dailyN === 27) ok(`gb_huami 的 daily.pai 27 条`);
    else bad(`gb_huami 的 daily.pai ${dailyN} 条，期望 27`);

    const v = one.rows[0]?.value;
    if (v && typeof v.pai === 'number') ok(`value 里有无损的 pai 键: ${v.pai}`);
    else bad(`value 形状错: ${JSON.stringify(v)}`);

    if (v && typeof v.total === 'number') ok(`value 带 PAI_TOTAL: ${v.total}`);
    if (v && typeof v.minutesModerate === 'number') ok(`value 带中等强度时长: ${v.minutesModerate} 分`);

    // ---- 关键：日报里能不能读到 ----
    console.log('\n──── 日报里能不能读到 PAI ────');

    // 找一个有 daily.pai 的日期，物化它
    const d = await c.query(`
      select distinct (ts at time zone 'Asia/Shanghai')::date as day
        from health_sample where metric = 'daily.pai'
       order by day desc limit 1
    `);
    const day = d.rows[0]?.day;
    if (!day) {
      bad('找不到带 daily.pai 的日期');
      return;
    }

    const dayStr = day.toISOString().slice(0, 10);
    info(`物化日期 ${dayStr}`);

    // 两个参数都要显式给类型，否则 Postgres 报
    // "could not determine data type of parameter $1"
    await c.query('select fn_materialize_daily_summary($1::bigint, $2::date)', [1, dayStr]);

    const ds = await c.query(
      `select pai from daily_summary where user_id = $1::bigint and date = $2::date`,
      [1, dayStr],
    );

    const paiDaily = ds.rows[0]?.pai;
    if (paiDaily !== null && paiDaily !== undefined && Number(paiDaily) >= 0) {
      ok(`日报 pai = ${paiDaily}（daily.pai 已进入汇总）`);
    } else {
      bad(`日报 pai = ${paiDaily}（daily.pai 没进汇总）`);
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
