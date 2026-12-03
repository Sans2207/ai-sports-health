const { Client } = require('pg');
const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  console.log('=== 本次导入的来源统计 ===');
  const r = await c.query(
    "select metric, count(*)::int n, min(ts) mn, max(ts) mx from health_sample where source='gb_huami' group by metric order by n desc",
  );
  for (const x of r.rows) {
    console.log(`  ${x.metric.padEnd(18)} ${String(x.n).padStart(5)}  ${x.mn.toISOString()} → ${x.mx.toISOString()}`);
  }

  console.log('\n=== 心率样本（最近 10 条，验证数值合理）===');
  const hr = await c.query(
    "select ts, value from health_sample where source='gb_huami' and metric='heart_rate' order by ts desc limit 10",
  );
  for (const x of hr.rows) console.log(`  ${x.ts.toISOString()}  ${JSON.stringify(x.value)}`);

  console.log('\n=== 睡眠分期分布（验证解码正确）===');
  const sl = await c.query(
    "select value->>'stage' st, count(*)::int n from health_sample where source='gb_huami' and metric='sleep_stage' group by st order by n desc",
  );
  for (const x of sl.rows) console.log(`  ${x.st.padEnd(8)} ${x.n}`);

  console.log('\n=== 步数样本合计（应与 GB 库一致 11706 附近）===');
  const st = await c.query(
    "select sum((value->>'count')::int)::int total, count(*)::int n from health_sample where source='gb_huami' and metric='steps'",
  );
  console.log(`  合计 ${st.rows[0].total} 步 / ${st.rows[0].n} 条样本`);

  console.log('\n=== import_batch 记账 ===');
  const b = await c.query(
    "select adapter, total_rows, inserted, skipped, duration_ms from import_batch where adapter like 'gadgetbridge_huami%' order by id desc limit 4",
  );
  for (const x of b.rows) {
    console.log(`  ${x.adapter.padEnd(32)} 原始${String(x.total_rows).padStart(6)} 新增${String(x.inserted).padStart(5)} 跳过${String(x.skipped).padStart(5)} ${x.duration_ms}ms`);
  }

  console.log('\n=== 与已有 Mi Fitness 数据的时间重叠（确认没打架）===');
  const ov = await c.query(`
    select source, count(*)::int n
    from health_sample
    where metric='heart_rate' and ts >= '2026-10-21 00:00:00+08'
    group by source order by n desc
  `);
  for (const x of ov.rows) console.log(`  ${x.source.padEnd(12)} ${x.n}`);

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
