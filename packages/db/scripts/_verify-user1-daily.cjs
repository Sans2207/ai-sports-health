/**
 * 正确核对：用 user_id=1（手环数据真实属主）重算并验证
 *
 * ## 教训
 * 前面几轮诊断一直在用 user_id=11 查，而手环样本全在 user_id=1 上。
 * 于是"库里 0、期望 797"的矛盾全是**自己查错了用户**，
 * 不是代码 bug —— 这种"诊断脚本本身的 bug"最容易把人带偏，
 * 因为它看起来像产品逻辑出错，实际是排查工具出错。
 *
 * 现在按真实属主跑一遍：给 user 1 补上日报行并核对。
 *
 * 用法：node packages/db/scripts/_verify-user1-daily.cjs [--apply]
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
  const apply = process.argv.includes('--apply');
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    console.log('════════ user_id=1 的日报核对 ════════');
    console.log(`模式: ${apply ? '写库' : '只读'}\n`);

    // 1. 手环数据覆盖的所有北京日
    const days = await c.query(`
      select distinct to_char((ts at time zone 'Asia/Shanghai')::date,'YYYY-MM-DD') as day_txt
        from health_sample
       where user_id = 1
       order by 1
    `);
    info(`user 1 有数据的日期: ${days.rows.length} 天`);

    if (apply) {
      let n = 0;
      for (const r of days.rows) {
        await c.query('select fn_materialize_daily_summary(1, $1::date)', [r.day_txt]);
        n++;
      }
      ok(`已为 user 1 物化 ${n} 天`);
    }

    // 2. 核对：库里 steps vs 口径期望
    const cmp = await c.query(`
      with expected as (
        select coalesce(d.dt, s.dt) dt,
               coalesce(d.dsteps, s.ssteps, 0) exp
          from (select (ts at time zone 'Asia/Shanghai')::date dt,
                       max((value->>'steps')::int) dsteps
                  from health_sample where user_id=1 and metric='daily.steps' group by 1) d
          full join (select (ts at time zone 'Asia/Shanghai')::date dt,
                            sum(coalesce((value->>'steps')::numeric,(value->>'count')::numeric))::int ssteps
                       from health_sample where user_id=1 and metric='steps' group by 1) s
          using (dt)
      )
      select to_char(e.dt,'YYYY-MM-DD') as day_txt, e.exp, ds.steps
        from expected e
        left join daily_summary ds on ds.date = e.dt and ds.user_id = 1
       order by e.dt desc
    `);

    console.log('\n日期         期望步数   日报步数   一致');
    let mismatch = 0;
    let missing = 0;
    for (const x of cmp.rows) {
      const eq = x.steps !== null && Number(x.steps) === Number(x.exp);
      if (x.steps === null) missing++;
      else if (!eq) mismatch++;
      console.log(
        `  ${x.day_txt}  ${String(x.exp).padStart(9)}  ${String(x.steps ?? '无行').padStart(9)}  ${eq ? '✓' : '✗'}`,
      );
    }

    console.log('');
    if (missing === 0 && mismatch === 0) {
      ok('user 1 所有日期的步数与口径一致');
    } else {
      bad(`${missing} 天缺日报行，${mismatch} 天数值不一致`);
    }

    // 3. 该用户的其他指标
    const other = await c.query(`
      select to_char(date,'YYYY-MM-DD') as day_txt, steps, resting_hr, spo2, stress, pai, sleep_min
        from daily_summary
       where user_id = 1
       order by date desc limit 8
    `);
    console.log('\nuser 1 最近 8 天日报:');
    console.log('日期         步数    静息心率  血氧  压力  PAI  睡眠分');
    for (const x of other.rows) {
      console.log(
        `  ${x.day_txt}  ${String(x.steps ?? '-').padStart(6)}  ${String(x.resting_hr ?? '-').padStart(7)}  ` +
          `${String(x.spo2 ?? '-').padStart(4)}  ${String(x.stress ?? '-').padStart(4)}  ` +
          `${String(x.pai ?? '-').padStart(4)}  ${String(x.sleep_min ?? '-').padStart(5)}`,
      );
    }
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  console.error('ERR', err.message);
  process.exit(1);
});
