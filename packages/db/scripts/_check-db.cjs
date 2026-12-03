const { Client } = require('pg');

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  const n = await c.query('select count(*)::int n from health_sample');
  console.log('health_sample 现有行数:', n.rows[0].n);

  const us = await c.query('select id, email from "user" order by id limit 5');
  console.log('用户:');
  for (const r of us.rows) console.log('  ', r.id, r.email);

  const src = await c.query(
    'select source, count(*)::int n from health_sample group by source order by n desc',
  );
  console.log('现有来源:');
  for (const r of src.rows) console.log('  ', r.source, r.n);

  const met = await c.query(
    'select metric, count(*)::int n from health_sample group by metric order by n desc limit 20',
  );
  console.log('现有 metric:');
  for (const r of met.rows) console.log('  ', r.metric, r.n);

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
