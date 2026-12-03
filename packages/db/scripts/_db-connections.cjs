/**
 * 数据库连接数诊断 + 清理空闲连接
 *
 * "sorry, too many clients already" = Postgres 的 max_connections 用完了。
 * 常见原因：反复跑 dev server / 导入脚本，连接没释放。
 *
 * 用法：
 *   node scripts/_db-connections.cjs          # 只看
 *   node scripts/_db-connections.cjs --clean  # 清掉空闲超过 30 秒的连接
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
  const clean = process.argv.includes('--clean');
  loadEnv();
  const url = process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, '');

  /*
   * 注意：诊断本身也需要一个连接。如果池已满、连诊断都连不上，
   * 就提示用户手动重启 Postgres（或用 --clean 重试）。
   */
  const c = new Client({ connectionString: url });
  try {
    await c.connect();
  } catch (e) {
    console.log(`连不上数据库: ${e.message}`);
    console.log('\n池可能已满。处理办法：');
    console.log('  1. 关掉所有 dev server / 导入脚本');
    console.log('  2. 重启 Postgres 服务：Restart-Service postgresql*');
    process.exit(1);
  }

  try {
    const settings = await c.query(
      `select name, setting from pg_settings where name in ('max_connections','superuser_reserved_connections')`,
    );
    console.log('════════ 连接上限 ════════');
    for (const r of settings.rows) console.log(`  ${r.name} = ${r.setting}`);

    const byState = await c.query(`
      select coalesce(state,'(null)') as state,
             count(*)::int n,
             count(*) filter (where state = 'idle') as idle
        from pg_stat_activity
       where datname = current_database()
       group by state
       order by n desc
    `);
    console.log('\n════════ 当前连接 ════════');
    let total = 0;
    for (const r of byState.rows) {
      total += r.n;
      console.log(`  ${String(r.state).padEnd(20)} ${r.n}`);
    }
    console.log(`  合计 ${total}`);

    const idle = await c.query(`
      select pid, application_name, state,
             now() - state_change as idle_for
        from pg_stat_activity
       where datname = current_database()
         and state = 'idle'
         and pid <> pg_backend_pid()
         and now() - state_change > interval '30 seconds'
       order by idle_for desc
    `);
    console.log(`\n════════ 空闲超过 30 秒的连接 (${idle.rows.length}) ════════`);
    for (const r of idle.rows.slice(0, 15)) {
      console.log(
        `  pid=${r.pid}  app=${(r.application_name || '-').slice(0, 24)}  idle ${r.idle_for}`,
      );
    }

    if (clean && idle.rows.length > 0) {
      console.log('\n════════ 清理 ════════');
      let killed = 0;
      for (const r of idle.rows) {
        try {
          await c.query('select pg_terminate_backend($1)', [r.pid]);
          killed++;
        } catch {
          /* 权限不足或已退出，忽略 */
        }
      }
      console.log(`  已终止 ${killed} 个空闲连接`);
    } else if (idle.rows.length > 0) {
      console.log('\n提示：加 --clean 可终止这些空闲连接');
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
