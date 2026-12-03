/**
 * 核对 heart_rate 的 JSON 键名分布 —— 决定汇总函数该认哪些键。
 *
 * 目前知道两种写入口径：
 *   - mifitness 导入 / 手环导入：`{ "bpm": N }`
 *   - `/api/health/stream` 实时通道：`{ "v": N }`
 * 两者混在一张表里，汇总若只认一个键就会漏掉另一半。
 */
const { Client } = require('pg');

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  const r = await c.query(`
    select source,
           count(*) filter (where value ? 'bpm')  as has_bpm,
           count(*) filter (where value ? 'v')    as has_v,
           count(*) filter (where value ? 'value') as has_value,
           count(*) as total
      from health_sample
     where metric = 'heart_rate'
     group by source
     order by total desc
  `);

  console.log('=== heart_rate 的键名分布（按来源）===');
  for (const x of r.rows) {
    console.log(
      `  ${String(x.source).padEnd(14)} bpm=${String(x.has_bpm).padStart(7)}  ` +
        `v=${String(x.has_v).padStart(5)}  value=${String(x.has_value).padStart(4)}  共=${x.total}`,
    );
  }

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
