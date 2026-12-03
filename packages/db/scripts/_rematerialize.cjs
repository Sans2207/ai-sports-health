/**
 * 重新物化日汇总，并在前后对比「步数」与「静息心率」是否被修好
 *
 * 背景：`fn_materialize_daily_summary` 已更新（步数 SUM、心率 249 上限），
 * 但已物化的 `daily_summary` 行仍是旧函数算出来的值。必须重跑才会纠正。
 *
 * 用法：node scripts/_rematerialize.cjs [天数]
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
      let val = m[2];
      const q1 = val.startsWith('"') && val.endsWith('"');
      const q2 = val.startsWith("'") && val.endsWith("'");
      if (q1 || q2) val = val.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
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

  try {
    console.log('════════ 重新物化日汇总 ════════');

    // 找 fn_materialize_daily_summary 的参数签名
    const sig = await c.query(`
      select pg_get_function_identity_arguments(p.oid) as args
      from pg_proc p
      where p.proname = 'fn_materialize_daily_summary'
    `);
    console.log('函数参数:', sig.rows.map((r) => `(${r.args})`).join(' / ') || '(无)');

    // 看 daily_summary 表结构与现有行
    const tbl = await c.query(`
      select count(*)::int as n from daily_summary
    `).catch(() => ({ rows: [{ n: 0 }] }));
    console.log('daily_summary 现有行数:', tbl.rows[0].n);

    // 取几天有数据的日期做对比
    const days = await c.query(`
      select distinct to_char(date_trunc('day', ts), 'YYYY-MM-DD') as day
      from health_sample
      where ts >= now() - interval '30 days'
      order by day desc
      limit 5
    `);
    if (days.rows.length === 0) {
      console.log('近 30 天没有数据，跳过');
      return;
    }
    console.log('\n将有数据的日:', days.rows.map((r) => r.day).join(', '));

    // 对每个用户 × 每一天跑物化
    const users = await c.query(`select distinct user_id from health_sample limit 5`);
    let ok = 0;
    let fail = 0;

    for (const u of users.rows) {
      for (const d of days.rows) {
        try {
          await c.query('select fn_materialize_daily_summary($1, $2::date)', [
            u.user_id,
            d.day,
          ]);
          ok++;
        } catch (e) {
          fail++;
          if (fail <= 2) console.log(`  ⚠ user=${u.user_id} day=${d.day}: ${e.message}`);
        }
      }
    }
    console.log(`\n物化完成: 成功 ${ok} · 失败 ${fail}`);

    // 对比结果：找步数最大的几天，看是否接近 11752 这个量级
    const after = await c.query(`
      select to_char(day, 'YYYY-MM-DD') as day,
             steps, resting_hr
      from daily_summary
      where steps is not null or resting_hr is not null
      order by steps desc nulls last
      limit 5
    `).catch((e) => ({ rows: [], err: e.message }));

    if (after.rows.length > 0) {
      console.log('\n物化后（按步数降序）:');
      for (const r of after.rows) {
        console.log(`  ${r.day}  steps=${r.steps ?? '-'}  resting_hr=${r.resting_hr ?? '-'}`);
      }
    } else if (after.err) {
      console.log('\n读取 daily_summary 失败:', after.err);
    }

    console.log('\n════════ 完成 ════════');
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
