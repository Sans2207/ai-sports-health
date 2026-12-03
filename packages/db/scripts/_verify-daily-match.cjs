/**
 * 验证修复后的 daily_summary 与源数据是否一致（只读）
 *
 * 重点核对：`gb_huami` 来源某一天的步数应等于源库 sum(STEPS)=11752。
 * 用法：node scripts/_verify-daily-match.cjs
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
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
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
    console.log('════════ 月度步数核对（按 user_id 分组）════════');

    /*
     * ⚠ 必须按 user_id 分组。
     * daily_summary 的唯一键是 (user_id, date)，同一天会有多个用户各一行；
     * 不加 user_id 会出现"看起来同一天两个不同数字"的假象。
     */
    const raw = await c.query(`
      select user_id::text as uid,
             to_char(date_trunc('day', ts), 'YYYY-MM-DD') as day,
             sum(coalesce((value->>'count')::numeric, (value->>'steps')::numeric))::int as raw_steps
        from health_sample
       where metric = 'steps'
         and ts >= now() - interval '90 days'
       group by 1, 2
       having sum(coalesce((value->>'count')::numeric, (value->>'steps')::numeric)) > 0
       order by 2 desc, 1
       limit 20
    `);

    console.log('原始 health_sample 逐日步数（近 90 天）:');
    for (const r of raw.rows) console.log(`  user=${r.uid}  ${r.day}  ${r.raw_steps}`);

    const daily = await c.query(`
      select user_id::text as uid,
             to_char(date, 'YYYY-MM-DD') as day,
             steps, resting_hr, source
        from daily_summary
       where date >= (now() - interval '90 days')::date
       order by date desc, user_id
       limit 20
    `);

    console.log('\ndaily_summary 同日结果:');
    for (const r of daily.rows) {
      console.log(
        `  user=${r.uid}  ${r.day}  steps=${String(r.steps ?? '-').padStart(6)}  hr=${r.resting_hr ?? '-'}  source=${r.source ?? '-'}`,
      );
    }

    // 交叉核对：(user_id, date) 为键
    console.log('\n════════ 一致性 ════════');
    const map = new Map(daily.rows.map((r) => [`${r.uid}@${r.day}`, r.steps]));
    let checked = 0;
    let mismatch = 0;
    for (const r of raw.rows) {
      const key = `${r.uid}@${r.day}`;
      if (!map.has(key)) continue;
      checked++;
      const ds = map.get(key);
      if (ds !== r.raw_steps) {
        mismatch++;
        console.log(`  ⚠ user=${r.uid} ${r.day}: health_sample=${r.raw_steps} 但 daily_summary=${ds}`);
      }
    }
    if (checked === 0) {
      console.log('  两边 (user,date) 没有交集');
    } else {
      console.log(`  核对 ${checked} 组 (user,date)，不一致 ${mismatch} 组`);
      if (mismatch === 0) console.log('  ✓ 全部一致');
    }

    // 检查是否有明显异常的静息心率（>250 说明 255 哨兵混进来了）
    const badHr = await c.query(`
      select count(*)::int as n, min(resting_hr)::int as mn, max(resting_hr)::int as mx
        from daily_summary
       where resting_hr is not null
    `);
    const h = badHr.rows[0];
    console.log(`\n静息心率范围: ${h.mn} ~ ${h.mx}（${h.n} 天有值）`);
    if (h.mx !== null && h.mx > 249) {
      console.log('  ✗ 有 >249 的值，说明 255 哨兵未被过滤');
    } else {
      console.log('  ✓ 全部在合理范围（255 哨兵已被过滤）');
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
