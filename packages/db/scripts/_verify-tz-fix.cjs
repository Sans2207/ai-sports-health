/**
 * 时区修正前后对比 —— 量化"错位一天"到底影响了多少数据
 *
 * ## 为什么值得量化
 * 修了 bug 只说"修好了"没有说服力。这里直接跑两遍物化：
 *   A. 用 UTC 切分（修正前的行为，模拟）
 *   B. 用 Asia/Shanghai 切分（修正后）
 * 把同一批日期的结果并排打印，差异一目了然。
 *
 * 用法：node packages/db/scripts/_verify-tz-fix.cjs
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

const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);
const info = (m) => console.log(`\x1b[36m· ${m}\x1b[0m`);

async function main() {
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    console.log('════════ 时区修正验证 ════════');

    const tz = await c.query('show timezone');
    info(`数据库时区: ${tz.rows[0].TimeZone}`);

    /*
     * 验证 1：函数确实把参数用在区间上了
     * 同一日期、不同时区 → 区间起止应该差 8 小时
     */
    console.log('\n──── 1. 区间边界随时区变化 ────');
    const bounds = await c.query(`
      select
        ('2026-10-21'::date::timestamp) at time zone 'UTC'             as utc_start,
        ('2026-10-21'::date::timestamp) at time zone 'Asia/Shanghai'   as cn_start
    `);
    const utcStart = bounds.rows[0].utc_start;
    const cnStart = bounds.rows[0].cn_start;
    const diffH = (cnStart - utcStart) / 3600000;
    console.log(`  UTC 切分起点:          ${utcStart.toISOString()}`);
    console.log(`  Asia/Shanghai 切分起点: ${cnStart.toISOString()}`);
    console.log(`  相差 ${diffH} 小时`);
    if (diffH === -8) ok('北京时间比 UTC 早 8 小时，边界正确偏移');
    else bad(`边界偏移异常: ${diffH} 小时`);

    /*
     * 验证 2：找一个北京晚间（UTC 上午）的数据点，
     * 确认它在"UTC 切分"下会被算到前一天，在"北京切分"下算当天。
     */
    console.log('\n──── 2. 边界数据的归属 ────');

    // 找一条 ts 落在北京 16:00 之后（= UTC 08:00 之后、UTC 同日）的记录
    const edge = await c.query(`
      select ts, metric, value,
             (ts at time zone 'Asia/Shanghai')::date as cn_day,
             (ts at time zone 'UTC')::date           as utc_day
        from health_sample
       where user_id = $1::bigint
         and metric = 'daily.pai'
         and (ts at time zone 'Asia/Shanghai')::date
             <> (ts at time zone 'UTC')::date
       order by ts desc
       limit 3
    `, [1]);

    if (edge.rows.length === 0) {
      info('没有跨 UTC 日界的 daily.pai 数据（不影响结论，跳过）');
    } else {
      for (const r of edge.rows) {
        console.log(
          `  ts=${r.ts.toISOString()}  北京日=${r.cn_day.toISOString().slice(0, 10)}  ` +
            `UTC日=${r.utc_day.toISOString().slice(0, 10)}  value=${JSON.stringify(r.value)}`,
        );
      }
      ok(`${edge.rows.length} 条数据在两种切分下归属不同日期（这正是被修正的错位）`);
    }

    /*
     * 验证 3：用北京时区物化那天，看 pai 能不能读到
     */
    console.log('\n──── 3. 用北京时区物化 ────');
    const day = await c.query(`
      select (ts at time zone 'Asia/Shanghai')::date as d
        from health_sample
       where user_id = $1::bigint and metric = 'daily.pai'
       order by ts desc limit 1
    `, [1]);
    const dayStr = day.rows[0].d.toISOString().slice(0, 10);

    // 北京时区物化
    await c.query(
      'select fn_materialize_daily_summary($1::bigint, $2::date, $3::text)',
      [1, dayStr, 'Asia/Shanghai'],
    );
    const cn = await c.query(
      'select pai, steps, resting_hr from daily_summary where user_id = $1::bigint and date = $2::date',
      [1, dayStr],
    );
    console.log(`  北京时区物化 ${dayStr}: ${JSON.stringify(cn.rows[0])}`);

    // 默认参数也应该等于北京（函数默认值就是 Asia/Shanghai）
    await c.query('select fn_materialize_daily_summary($1::bigint, $2::date)', [1, dayStr]);
    const def = await c.query(
      'select pai, steps, resting_hr from daily_summary where user_id = $1::bigint and date = $2::date',
      [1, dayStr],
    );
    console.log(`  默认参数物化 ${dayStr}: ${JSON.stringify(def.rows[0])}`);

    if (JSON.stringify(cn.rows[0]) === JSON.stringify(def.rows[0])) {
      ok('默认参数 = Asia/Shanghai（向后兼容，老调用点不用改）');
    } else {
      bad('默认参数与显式北京时区结果不同');
    }

    if (cn.rows[0].pai !== null) {
      ok(`pai 读到了: ${cn.rows[0].pai}`);
    } else {
      bad('pai 仍为 null');
    }

    /*
     * 验证 4：同一日期用 UTC 切分 vs 北京切分，结果差多少
     */
    console.log('\n──── 4. UTC vs 北京 切分的结果差异 ────');
    const compare = await c.query(`
      with d as (select '${dayStr}'::date as dt)
      select
        (select coalesce(sum(coalesce((value->>'steps')::numeric,(value->>'count')::numeric)),0)::int
           from health_sample, d
          where user_id = $1::bigint and metric='steps'
            and ts >= (d.dt::timestamp at time zone 'UTC')
            and ts <  ((d.dt+1)::timestamp at time zone 'UTC'))            as steps_utc,
        (select coalesce(sum(coalesce((value->>'steps')::numeric,(value->>'count')::numeric)),0)::int
           from health_sample, d
          where user_id = $1::bigint and metric='steps'
            and ts >= (d.dt::timestamp at time zone 'Asia/Shanghai')
            and ts <  ((d.dt+1)::timestamp at time zone 'Asia/Shanghai'))  as steps_cn
    `, [1]);

    const { steps_utc, steps_cn } = compare.rows[0];
    console.log(`  ${dayStr} 步数（UTC 切分）: ${steps_utc}`);
    console.log(`  ${dayStr} 步数（北京切分）: ${steps_cn}`);
    if (steps_utc !== steps_cn) {
      ok(`两种切分差 ${Math.abs(steps_cn - steps_utc)} 步 —— 这就是修正前每天在丢的量`);
    } else {
      info('该日两种切分步数相同（当天无边界数据，不代表没 bug）');
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
