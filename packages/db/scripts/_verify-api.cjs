/**
 * 模拟 /api/health/live 的取数逻辑，验证 APP 侧真的能读到手环 7 的数据。
 *
 * 用 pg 而不是 Prisma：本机沙箱下 `prisma generate` 被拦（引擎 copyfile EPERM），
 * 而这里要验证的只是「数据形状能否被 numberOf() 认出来」这一点，SQL 等价即可。
 */
const { Client } = require('pg');

function numberOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (!value || typeof value !== 'object') return null;
  for (const key of ['v', 'bpm', 'count', 'value']) {
    const n = value[key];
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');
const USER_ID = 1;
const DEVICE = 'ee-f7-4b-77-f2-93';

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  console.log('=== /api/health/live 模拟（deviceId=' + DEVICE + '）===');
  for (const metric of ['heart_rate', 'steps', 'sleep_stage', 'heart_rate_max']) {
    const r = await c.query(
      `SELECT value, ts, source, device_id
         FROM health_sample
        WHERE user_id = $1 AND metric = $2 AND device_id = $3
        ORDER BY ts DESC LIMIT 1`,
      [USER_ID, metric, DEVICE],
    );
    if (r.rowCount === 0) {
      console.log(`  ✗ ${metric.padEnd(16)} 查不到`);
      continue;
    }
    const row = r.rows[0];
    const n = numberOf(row.value);
    const shown = n === null ? '✗ 取值失败' : `✓ ${n}`;
    console.log(
      `  ${metric.padEnd(16)} ${shown.padEnd(10)} ts=${row.ts.toISOString()} raw=${JSON.stringify(row.value)}`,
    );
  }

  const since = new Date(Date.now() - 60 * 60 * 1000);
  const cnt = await c.query(
    `SELECT count(*)::int n FROM health_sample
      WHERE user_id = $1 AND device_id = $2 AND ts >= $3`,
    [USER_ID, DEVICE, since],
  );
  console.log(`\n最近一小时条数（countLastHour）: ${cnt.rows[0].n}`);

  const src = await c.query(
    `SELECT source, count(*)::int n FROM health_sample WHERE user_id=$1 GROUP BY source ORDER BY n DESC`,
    [USER_ID],
  );
  console.log('\n各来源总量:');
  for (const r of src.rows) console.log(`  ${r.source.padEnd(14)} ${r.n}`);

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
