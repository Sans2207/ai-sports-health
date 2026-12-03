/**
 * 核对一个真实缺陷：`daily_summary` 的步数兜底读 `value->>'steps'`，
 * 但手环导入写的是 `{count: N}` —— 键名不匹配，兜底永远算出 0。
 *
 * 这里只是**取证**（读），不改数据。修法见 005 迁移。
 */
const { Client } = require('pg');

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  console.log('=== steps 的 value 形状（按来源）===');
  const shapes = await c.query(`
    select source, metric, value
      from health_sample
     where metric = 'steps'
     order by ts desc
     limit 6
  `);
  for (const r of shapes.rows) {
    console.log(`  ${String(r.source).padEnd(14)} ${JSON.stringify(r.value)}`);
  }

  console.log('\n=== 两种键名算出的步数合计 ===');
  const sum = await c.query(`
    select
      coalesce(sum((value->>'steps')::int), 0) as from_steps_key,
      coalesce(sum((value->>'count')::int), 0) as from_count_key,
      count(*) as rows
    from health_sample
    where metric = 'steps'
  `);
  const row = sum.rows[0];
  console.log(`  行数              ${row.rows}`);
  console.log(`  value->>'steps'   ${row.from_steps_key}   ← 004_functions.sql 现在用的键`);
  console.log(`  value->>'count'   ${row.from_count_key}   ← 手环/导入实际写的键`);

  console.log('\n=== heart_rate 的 bpm 键（这条是对的）===');
  const hr = await c.query(`
    select coalesce(min((value->>'bpm')::int), 0) as min_bpm, count(*) as rows
    from health_sample
    where metric = 'heart_rate'
  `);
  console.log(`  行数 ${hr.rows[0].rows}  最低心率 ${hr.rows[0].min_bpm}`);

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
