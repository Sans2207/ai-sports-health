/**
 * 核对 workout_session 里手环运动记录的真实内容
 *
 * 用法：node packages/db/scripts/_check-workouts-db.cjs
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
    console.log('════════ workout_session 内容 ════════');

    const all = await c.query(`
      select source, count(*)::int n
        from workout_session
       group by source
       order by n desc
    `);
    console.log('按来源:');
    for (const r of all.rows) console.log(`  ${String(r.source).padEnd(16)} ${r.n}`);

    const gb = await c.query(`
      select id::text, sport_type, start_at, end_at, duration_s, source, extra
        from workout_session
       where source = 'gadgetbridge'
       order by start_at desc
    `);

    console.log(`\n手环同步来的运动 (${gb.rows.length} 场):`);
    for (const r of gb.rows) {
      console.log(
        `  ${r.start_at.toISOString()}  ${r.sport_type}  ` +
          `${r.duration_s}s (${(r.duration_s / 60).toFixed(1)} 分钟)`,
      );
      console.log(`      extra: ${JSON.stringify(r.extra)}`);
    }

    console.log('\n──── 断言 ────');
    const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
    const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);

    if (gb.rows.length === 1) {
      ok('只有 1 场（14 行重复没有变成 14 场）');
    } else {
      bad(`有 ${gb.rows.length} 场，期望 1 场`);
    }

    const w = gb.rows[0];
    if (w) {
      if (w.sport_type === 'outdoor_running') ok(`类型正确: ${w.sport_type}`);
      else bad(`类型错误: ${w.sport_type}`);

      if (w.duration_s > 0 && w.duration_s < 86400) ok(`时长合理: ${w.duration_s} 秒`);
      else bad(`时长异常: ${w.duration_s}`);

      if (w.end_at && w.start_at < w.end_at) ok('时间顺序正确');
      else bad('时间顺序错误');
    }

    // 唯一约束是否真实存在
    const idx = await c.query(`
      select indexname from pg_indexes
       where tablename = 'workout_session'
         and indexdef like '%UNIQUE%'
    `);
    console.log(`\n唯一索引: ${idx.rows.map((r) => r.indexname).join(', ') || '(无)'}`);
    if (idx.rows.length > 0) ok('有唯一约束兜底幂等');
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
