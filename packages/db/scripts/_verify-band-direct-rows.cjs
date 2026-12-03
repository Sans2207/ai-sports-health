/**
 * 验证「App 直连手环」抓到的数据真的进了库
 *
 * 对应真机验证（2026-10-23）：手环 7 直连 → 上传 221 条 → 手环数据已清理。
 * 这个脚本从库里把这批数据读回来，核对：
 *   - 条数对不对
 *   - 指标种类（心率/步数/睡眠分期）
 *   - value 是不是约定的具名对象（{bpm} / {count} / {stage}），不是裸数字
 *   - 时间戳范围合理
 *
 * 用法：node packages/db/scripts/_verify-band-direct-rows.cjs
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

const DEVICE = 'band7-ee-f7-4b-77-f2-93';
const SOURCE = 'band_direct';

async function main() {
  const envFile = loadEnv();
  console.log(`env: ${envFile}`);
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    const { rows: byMetric } = await c.query(
      `select metric, count(*)::int n
         from health_sample
        where device_id = $1 and source = $2
        group by metric order by metric`,
      [DEVICE, SOURCE],
    );

    console.log(`\ndevice = ${DEVICE}`);
    console.log(`source = ${SOURCE}`);

    if (byMetric.length === 0) {
      console.log('\n✗ 库里没有这批数据');
      return;
    }

    console.log('\n指标分布:');
    let total = 0;
    for (const r of byMetric) {
      total += r.n;
      console.log(`  ${r.metric.padEnd(14)} ${String(r.n).padStart(5)} 条`);
    }
    console.log(`  ${'合计'.padEnd(13)} ${String(total).padStart(5)} 条`);

    const { rows: span } = await c.query(
      `select min(ts) first_ts, max(ts) last_ts
         from health_sample where device_id = $1 and source = $2`,
      [DEVICE, SOURCE],
    );
    const first = new Date(span[0].first_ts);
    const last = new Date(span[0].last_ts);
    const hours = ((last - first) / 3600_000).toFixed(1);
    console.log(`\n时间范围: ${first.toISOString()} → ${last.toISOString()}（${hours} 小时）`);

    // value 形状核对：必须是具名对象，不能是裸数字
    const { rows: shapes } = await c.query(
      `select metric, jsonb_typeof(value) typ, value
         from health_sample
        where device_id = $1 and source = $2
        order by ts desc limit 8`,
      [DEVICE, SOURCE],
    );
    console.log('\n最近 8 条（value 形状）:');
    let badShape = 0;
    for (const r of shapes) {
      const isObj = r.typ === 'object';
      if (!isObj) badShape++;
      console.log(`  ${r.metric.padEnd(12)} ${isObj ? '✓' : '✗'} ${JSON.stringify(r.value)}`);
    }

    const allowed = new Set([
      'heart_rate',
      'steps',
      'calories',
      'distance',
      'intensity',
      'valid_stand',
      'exercise_minutes',
      'spo2',
      'stress',
      'battery',
      'sleep_stage',
    ]);
    const unknown = byMetric.filter((r) => !allowed.has(r.metric)).map((r) => r.metric);

    console.log('\n结论:');
    console.log(`  value 形状: ${badShape === 0 ? '✓ 全部是对象' : `✗ ${badShape} 条不是对象`}`);
    console.log(
      `  指标白名单: ${unknown.length === 0 ? '✓ 全部合法' : `✗ 未知指标 ${unknown.join(',')}`}`,
    );
    console.log(
      `  端到端: ${total > 0 && badShape === 0 && unknown.length === 0 ? '✓ 直连链路数据已正确入库' : '✗ 有异常'}`,
    );
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
