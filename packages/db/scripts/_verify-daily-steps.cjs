/**
 * 重算后的最终核对：daily_summary.steps 应当等于主口径
 *
 * ## 口径定义（务必记住）
 * ```
 * 有 daily.steps（MiFitness 已聚合）  → 直接用它（实测 321/638 天与样本合计完全一致，
 *                                        仅 1 天残缺、0 天偏大，是可靠主口径）
 * 没有 daily.steps                    → 回落到 SUM(steps 逐条样本)
 * ```
 *
 * 本脚本按这个口径逐日重算"期望值"，与库里的实际值比对。
 *
 * 用法：node packages/db/scripts/_verify-daily-steps.cjs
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

async function main() {
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    console.log('════════ 重算后步数核对 ════════\n');

    // 期望值：按口径算
    /*
     * ⚠ 日期一律用 `to_char` 转文本，不要传 JS Date。
     * `date` 是 DATE 类型，node-postgres 解析成本地时区 Date，
     * 再 toISOString() 会偏一天，导致看起来"查错了行"。
     */
    const r = await c.query(`
      with d as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               max((value->>'steps')::int) dsteps
          from health_sample where metric = 'daily.steps' group by 1
      ), s as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               sum(coalesce((value->>'steps')::numeric, (value->>'count')::numeric))::int ssteps
          from health_sample where metric = 'steps' group by 1
      ), expected as (
        select coalesce(d.dt, s.dt) dt,
               coalesce(d.dsteps, s.ssteps, 0) exp_steps
          from d full join s using (dt)
      )
      select to_char(e.dt,'YYYY-MM-DD') as day_txt,
             e.exp_steps, ds.steps, ds.user_id
        from expected e
        join daily_summary ds on ds.date = e.dt
       where ds.steps is distinct from e.exp_steps
       order by e.dt desc
    `);

    console.log(`月度汇总与期望值不一致的行: ${r.rows.length}`);
    for (const x of r.rows.slice(0, 15)) {
      console.log(`  ${x.day_txt} user=${x.user_id}  库里=${x.steps}  期望=${x.exp_steps}`);
    }

    // 反过来：库里 total 天数
    const tot = await c.query('select count(*)::int n from daily_summary');
    console.log(`\ndaily_summary 总行数: ${tot.rows[0].n}`);

    if (r.rows.length === 0) {
      ok('全部日期的 steps 都与口径一致');
    } else {
      bad(`${r.rows.length} 个日期不一致`);
    }

    // 静息心率范围检查
    const hr = await c.query(`
      select min(resting_hr) a, max(resting_hr) b,
             count(*) filter (where resting_hr is not null)::int n
        from daily_summary
    `);
    console.log(`\n静息心率: ${hr.rows[0].a} ~ ${hr.rows[0].b}（${hr.rows[0].n} 天有值）`);
    if (hr.rows[0].b <= 249 && hr.rows[0].a >= 1) ok('静息心率范围合理（未混入 255 哨兵）');
    else bad('静息心率超出 1~249');

    // 血氧 / 压力
    const sp = await c.query(`
      select count(*) filter (where spo2 is not null)::int spo2n,
             min(spo2) smin, max(spo2) smax,
             count(*) filter (where stress is not null)::int stressn,
             min(stress) stmin, max(stress) stmax
        from daily_summary
    `);
    const q = sp.rows[0];
    console.log(`\n血氧: ${q.spo2n} 天有值（${q.smin ?? '-'} ~ ${q.smax ?? '-'}）`);
    console.log(`压力: ${q.stressn} 天有值（${q.stmin ?? '-'} ~ ${q.stmax ?? '-'}）`);
    if (q.smax === null || (q.smin >= 50 && q.smax <= 100)) ok('血氧在 50~100');
    else bad('血氧越界');
    if (q.stmax === null || (q.stmin >= 1 && q.stmax <= 100)) ok('压力在 1~100');
    else bad('压力越界');

    // PAI
    const pai = await c.query(`
      select count(*) filter (where pai is not null)::int n, min(pai) a, max(pai) b
        from daily_summary
    `);
    console.log(`\nPAI: ${pai.rows[0].n} 天有值（${pai.rows[0].a ?? '-'} ~ ${pai.rows[0].b ?? '-'}）`);
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
