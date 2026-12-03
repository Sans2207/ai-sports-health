/**
 * 对比 daily.steps（MiFitness 聚合行）与 steps 逐条样本合计
 *
 * ## 要回答的问题
 * 日报的 steps 优先取 `daily.steps`（MiFitness 已经算好的当日总量），
 * 只有当没有 `daily.steps` 时才回落到 `SUM(steps)`。
 *
 * 但实测发现同一天的这两个数字可能差得很远：
 *   2022-09-05: daily.steps = 31，而 steps 样本合计 = 4697
 * 差 150 倍。必须搞清楚哪个才是对的，否则修时区也只是修了个表面。
 *
 * 用法：node packages/db/scripts/_compare-steps-sources.cjs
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

  try {
    console.log('════════ daily.steps vs 样本合计 ════════\n');

    const r = await c.query(`
      with d as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               max((value->>'steps')::int) dsteps
          from health_sample where metric = 'daily.steps' group by 1
      ), s as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               sum(coalesce((value->>'steps')::numeric, (value->>'count')::numeric))::int ssteps
          from health_sample where metric = 'steps' group by 1
      )
      select d.dt, d.dsteps, s.ssteps,
             round(100.0 * d.dsteps / s.ssteps) as pct
        from d join s using (dt)
       where d.dsteps is not null and s.ssteps > 0
       order by d.dt desc
       limit 25
    `);

    console.log('日期          daily.steps  样本合计   占比%');
    for (const x of r.rows) {
      console.log(
        `${x.dt.toISOString().slice(0, 10)}  ${String(x.dsteps).padStart(10)}  ` +
          `${String(x.ssteps).padStart(9)}  ${String(x.pct).padStart(6)}`,
      );
    }

    // 统计整体偏差
    const stat = await c.query(`
      with d as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               max((value->>'steps')::int) dsteps
          from health_sample where metric = 'daily.steps' group by 1
      ), s as (
        select (ts at time zone 'Asia/Shanghai')::date dt,
               sum(coalesce((value->>'steps')::numeric, (value->>'count')::numeric))::int ssteps
          from health_sample where metric = 'steps' group by 1
      )
      select count(*)::int n,
             count(*) filter (where abs(d.dsteps - s.ssteps) <= 5)::int close_n,
             count(*) filter (where d.dsteps < s.ssteps * 0.5)::int too_small,
             count(*) filter (where d.dsteps > s.ssteps * 1.5)::int too_big
        from d join s using (dt)
       where d.dsteps is not null and s.ssteps > 0
    `);

    const st = stat.rows[0];
    console.log(`\n对比天数: ${st.n}`);
    console.log(`  两者接近（差 ≤5）: ${st.close_n}`);
    console.log(`  daily.steps 明显偏小（<50%）: ${st.too_small}`);
    console.log(`  daily.steps 明显偏大（>150%）: ${st.too_big}`);

    console.log('\n──── 结论 ────');
    if (st.too_small > 0) {
      console.log('  ⚠ 有相当一部分日期的 daily.steps 远比样本合计小。');
      console.log('    可能原因：MiFitness 的 daily 行与逐条样本覆盖的时间段不同');
      console.log('    （比如 daily 行只统计了白天，样本覆盖全天），');
      console.log('    或 daily 行本身是残缺数据。');
      console.log('    在没弄清之前，**不应擅自改优先级** ——');
      console.log('    改成"永远用 SUM"会让本来正确的 8280 变成别的数。');
    }
    if (st.close_n === st.n) {
      console.log('  ✓ 所有日期两个口径一致，说明 daily.steps 可靠，保持优先。');
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
