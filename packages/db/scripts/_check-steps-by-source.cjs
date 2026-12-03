/**
 * 核对每个来源用哪个 JSON 键存步数 —— 决定汇总函数该怎么写才不漏数据。
 */
const { Client } = require('pg');

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  const r = await c.query(`
    select source,
           count(*) filter (where value ? 'steps') as has_steps_key,
           count(*) filter (where value ? 'count') as has_count_key,
           count(*) as total
      from health_sample
     where metric = 'steps'
     group by source
     order by total desc
  `);

  console.log('=== steps 的键名分布（按来源）===');
  for (const x of r.rows) {
    console.log(
      `  ${String(x.source).padEnd(14)} steps键=${String(x.has_steps_key).padStart(6)}  ` +
        `count键=${String(x.has_count_key).padStart(5)}  共=${x.total}`,
    );
  }

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
