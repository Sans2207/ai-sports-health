/**
 * 验证 004_functions.sql 的兜底聚合改动：
 *   1) 新 SQL 能正常执行（不报语法错）
 *   2) 步数兜底能把 `{count:N}`（手环）与 `{steps:N}`（mifitness）都算进去
 *   3) 静息心率兜底能同时认 `bpm` 与 `v`
 *
 * 这是**只读取证**：把函数体里的 SELECT 摘出来单独跑，不改数据库。
 */
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

/* ---- 最小 .env 加载（不引 dotenv，避免多一个依赖） ---- */
function loadEnv() {
  for (const rel of ['../../../.env', '../../.env', '.env']) {
    const p = path.resolve(__dirname, rel);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      let val = m[2];
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
    }
    return p;
  }
  return null;
}

const envPath = loadEnv();
if (!process.env.DATABASE_URL) {
  console.error('✗ 找不到 DATABASE_URL；已尝试的 .env 位置见脚本内 loadEnv()');
  process.exit(1);
}

const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();

  console.log('=== 1. 步数兜底（新写法：SUM + 双键 COALESCE）===');
  const steps = await c.query(`
    select
      COALESCE(SUM(COALESCE((value->>'steps')::NUMERIC, (value->>'count')::NUMERIC)), 0)::INT as new_way,
      COALESCE(MAX((value->>'steps')::INT), 0) as old_way
    from health_sample
    where user_id = 1
      and metric = 'steps'
  `);
  console.log(`  新写法（SUM 双键）= ${steps.rows[0].new_way}`);
  console.log(`  旧写法（MAX 单键）= ${steps.rows[0].old_way}`);

  // 按来源拆开，确认手环那份没被漏掉
  const bySrc = await c.query(`
    select source,
           COALESCE(SUM(COALESCE((value->>'steps')::NUMERIC, (value->>'count')::NUMERIC)), 0)::INT as steps
      from health_sample
     where user_id = 1 and metric = 'steps'
     group by source order by steps desc
  `);
  console.log('  按来源:');
  for (const r of bySrc.rows) console.log(`    ${String(r.source).padEnd(14)} ${r.steps}`);

  console.log('\n=== 2. 静息心率兜底（新写法：MIN + 双键 COALESCE + 范围过滤）===');
  const hr = await c.query(`
    select
      MIN(COALESCE((value->>'bpm')::NUMERIC, (value->>'v')::NUMERIC))::INT as new_way,
      MIN((value->>'bpm')::INT) as old_way
    from health_sample
    where user_id = 1
      and metric = 'heart_rate'
      and COALESCE((value->>'bpm')::NUMERIC, (value->>'v')::NUMERIC) BETWEEN 1 AND 300
  `);
  console.log(`  新写法（含 v 键 + 范围过滤）= ${hr.rows[0].new_way} bpm`);
  console.log(`  旧写法（只认 bpm）          = ${hr.rows[0].old_way ?? '(null)'} bpm`);

  console.log('\n=== 3. 函数是否存在于库中 ===');
  const fn = await c.query(`
    select proname
      from pg_proc
     where proname like '%daily%' or proname like '%summary%'
     order by proname
  `);
  if (fn.rowCount === 0) console.log('  （库里没有相关函数，SQL 文件未应用）');
  else for (const r of fn.rows) console.log(`  ${r.proname}`);

  await c.end();
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
