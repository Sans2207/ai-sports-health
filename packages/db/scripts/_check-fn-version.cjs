/**
 * 检查数据库里的函数定义是不是最新版（含 249 上限与 SUM 步数）
 *
 * 只读，不改库。用法：node scripts/_check-fn-version.cjs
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
      let val = m[2];
      const q1 = val.startsWith('"') && val.endsWith('"');
      const q2 = val.startsWith("'") && val.endsWith("'");
      if (q1 || q2) val = val.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
    }
    return p;
  }
  return null;
}

async function main() {
  loadEnv();
  if (!process.env.DATABASE_URL) {
    console.error('找不到 DATABASE_URL');
    process.exit(1);
  }

  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    const names = ['fn_materialize_daily_summary', 'fn_resting_heart_rate'];
    const r = await c.query(
      `select proname, prosrc from pg_proc where proname = any($1::text[])`,
      [names],
    );

    console.log('════════ 库里函数版本检查 ════════');
    if (r.rows.length === 0) {
      console.log('  ⚠ 库里没有这些函数（可能还没跑过迁移）');
    }

    for (const row of r.rows) {
      const s = row.prosrc;
      const has249 = /\b249\b/.test(s);
      const has300 = /\b300\b/.test(s);
      const hasSum = /\bSUM\s*\(/i.test(s);
      const hasMax = /\bMAX\s*\(/i.test(s);

      console.log(`\n  ${row.proname}  (${s.length} 字符)`);
      console.log(`    249 上限:  ${has249 ? '✓ 有' : '✗ 无'}${has300 ? '   ⚠ 同时出现 300' : ''}`);
      console.log(`    步数聚合:  ${hasSum ? 'SUM ✓' : ''}${hasMax ? ' MAX ⚠' : ''}`);

      if (!has249 || (!hasSum && hasMax)) {
        console.log(`    → 需要更新（跑 apply-sql.ts 或直接执行 004_functions.sql）`);
      } else {
        console.log('    → 看起来是最新版');
      }
    }

    // 也检查 SQL 文件本身的定义，确认文件是新的
    const sqlPath = path.resolve(__dirname, '../sql/004_functions.sql');
    if (fs.existsSync(sqlPath)) {
      const file = fs.readFileSync(sqlPath, 'utf8');
      console.log('\n  文件 004_functions.sql:');
      console.log(`    249 上限:  ${/\b249\b/.test(file) ? '✓ 有' : '✗ 无'}`);
      console.log(`    SUM 聚合:  ${/\bSUM\s*\(/i.test(file) ? '✓ 有' : '✗ 无'}`);
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
