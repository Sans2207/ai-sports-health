/**
 * 验证血氧/压力能否从逐条样本进到日报
 *
 * ## 验什么
 * `004_functions.sql` 原来 spo2/stress **只读 `daily.spo2` 聚合行**，
 * 逐条 `metric='spo2'` / `metric='stress'` 永远进不了日报 ——
 * 明细页看得到、日报恒为 NULL 的静默不一致。
 *
 * 本脚本造几条已知值 → 物化 → 查 daily_summary，逐字段核对。
 *
 * 用法：node scripts/_verify-spo2-stress.cjs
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

  const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
  const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);
  const info = (m) => console.log(`\x1b[36m· ${m}\x1b[0m`);

  // 用一个不会与真实数据冲突的日期 + 测试用户
  const TEST_USER = 9999;
  const DAY = '2030-06-15';
  const base = new Date(`${DAY}T10:00:00Z`);

  try {
    console.log('════════ 血氧/压力 日报兜底验证 ════════');
    info(`测试用户=${TEST_USER} 日期=${DAY}`);

    // 清理旧测试数据
    await c.query(`delete from health_sample where user_id = $1`, [TEST_USER]);
    await c.query(`delete from daily_summary where user_id = $1`, [TEST_USER]);

    /* ---- 造数据 ----
     * spo2 三条：97 / 98 / 99  → 平均 98.0
     * 再插一条 30（测量失败）→ 必须被 50~100 区间排除
     * stress 三条：40 / 50 / 60 → 平均 50
     * 再插一条 0（无效）      → 必须被 1~100 区间排除
     */
    const rows = [
      ['spo2', { spo2: 97 }],
      ['spo2', { spo2: 98 }],
      ['spo2', { spo2: 99 }],
      ['spo2', { spo2: 30 }], // 越界，应排除
      ['stress', { stress: 40 }],
      ['stress', { stress: 50 }],
      ['stress', { stress: 60 }],
      ['stress', { stress: 0 }], // 越界，应排除
    ];

    for (let i = 0; i < rows.length; i++) {
      const [metric, value] = rows[i];
      await c.query(
        `insert into health_sample (user_id, device_id, metric, ts, value, source)
         values ($1, 'test-device', $2, $3, $4::jsonb, 'band_direct')`,
        [TEST_USER, metric, new Date(base.getTime() + i * 60_000), JSON.stringify(value)],
      );
    }
    ok(`已造 ${rows.length} 条样本`);

    // 先确认没有任何 daily.* 行（否则会走优先级更高的分支）
    const dailyRows = await c.query(
      `select count(*)::int n from health_sample where user_id = $1 and metric like 'daily.%'`,
      [TEST_USER],
    );
    if (dailyRows.rows[0].n !== 0) throw new Error('测试用户不应有 daily.* 行');
    ok('确认没有 daily.* 行（会走兜底分支）');

    /* ---- 物化 ---- */
    await c.query('select fn_materialize_daily_summary($1, $2::date)', [TEST_USER, DAY]);
    ok('物化完成');

    /* ---- 查回 ---- */
    const r = await c.query(
      `select steps, spo2, stress, resting_hr from daily_summary where user_id = $1 and date = $2::date`,
      [TEST_USER, DAY],
    );

    if (r.rows.length === 0) {
      bad('daily_summary 没有生成行');
      return;
    }

    const d = r.rows[0];
    console.log('\n──── 结果 ────');
    console.log(`  spo2   = ${d.spo2}    （期望 98.0，来自 97/98/99，30 被排除）`);
    console.log(`  stress = ${d.stress}    （期望 50，来自 40/50/60，0 被排除）`);

    console.log('\n──── 断言 ────');
    if (d.spo2 !== null && Math.abs(Number(d.spo2) - 98) < 0.2) {
      ok(`血氧进了日报且值正确: ${d.spo2}`);
    } else {
      bad(`血氧错误: ${d.spo2}（期望 98.0）`);
    }

    if (d.stress === 50) {
      ok(`压力进了日报且值正确: ${d.stress}`);
    } else {
      bad(`压力错误: ${d.stress}（期望 50）`);
    }

    // 越界值确实被排除了（若没排除，spo2 会是 (97+98+99+30)/4=81，stress 会是 37.5→38）
    if (d.spo2 !== null && Number(d.spo2) < 90) {
      bad('30 没被排除（均值被拉低），50~100 区间过滤失效');
    } else {
      ok('50~100 区间过滤生效（30 未参与平均）');
    }

    /* ---- 清理 ---- */
    await c.query(`delete from health_sample where user_id = $1`, [TEST_USER]);
    await c.query(`delete from daily_summary where user_id = $1`, [TEST_USER]);
    info('已清理测试数据');
  } catch (e) {
    bad(`失败: ${e.message}`);
    // 尽力清理
    await c.query(`delete from health_sample where user_id = $1`, [TEST_USER]).catch(() => {});
    await c.query(`delete from daily_summary where user_id = $1`, [TEST_USER]).catch(() => {});
    process.exitCode = 1;
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
