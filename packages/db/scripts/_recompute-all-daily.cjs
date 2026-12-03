/**
 * 量化时区 bug 的历史影响面：全量重算并对比
 *
 * ## 为什么必须做这一步
 * 修了函数只影响**未来**的物化。库里 900+ 行 `daily_summary` 是旧逻辑算出来的，
 * 不重算就还是错的 —— 这正是本项目反复强调的
 * 「改 SQL 文件 ≠ 改已有数据」（见文档 §11.3）。
 *
 * 用法：
 *   node packages/db/scripts/_recompute-all-daily.cjs            # 只看对比
 *   node packages/db/scripts/_recompute-all-daily.cjs --apply    # 真的重算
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

const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);
const info = (m) => console.log(`\x1b[36m· ${m}\x1b[0m`);

async function main() {
  const apply = process.argv.includes('--apply');
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    console.log('════════ 全量日汇总重算 ════════');
    console.log(`模式: ${apply ? '写库（真的重算）' : '只对比（不动数据）'}`);

    // 找出所有需要重算的 (user, date)
    const targets = await c.query(`
      select distinct user_id, date
        from daily_summary
       order by user_id, date
    `);
    info(`共 ${targets.rows.length} 个 (用户, 日期) 组合`);

    // 记录重算前的快照
    const before = new Map();
    for (const r of targets.rows) {
      const k = `${r.user_id}|${r.date.toISOString().slice(0, 10)}`;
      const v = await c.query(
        `select steps, resting_hr, spo2, stress, pai, sleep_min
           from daily_summary where user_id = $1::bigint and date = $2::date`,
        [r.user_id, r.date],
      );
      before.set(k, v.rows[0]);
    }

    if (!apply) {
      // 只对比：用新函数试算，但不落库（用事务回滚模拟）
      info('试算模式：逐个用新逻辑取值并与现有值比较（不落库）');
      let diffCount = 0;
      let checked = 0;

      for (const r of targets.rows) {
        const k = `${r.user_id}|${r.date.toISOString().slice(0, 10)}`;
        const old = before.get(k);

        // 用新逻辑直接查（模拟函数内部的两条主要路径）
        const nv = await c.query(
          `select
             (select coalesce(sum(coalesce((value->>'steps')::numeric,(value->>'count')::numeric)),0)::int
                from health_sample
               where user_id = $1::bigint and metric='steps'
                 and ts >= (($2::date)::timestamp at time zone 'Asia/Shanghai')
                 and ts <  ((($2::date)+1)::timestamp at time zone 'Asia/Shanghai')) as steps_new,
             (select min(coalesce((value->>'bpm')::numeric,(value->>'v')::numeric))::int
                from health_sample
               where user_id = $1::bigint and metric='heart_rate'
                 and ts >= (($2::date)::timestamp at time zone 'Asia/Shanghai')
                 and ts <  ((($2::date)+1)::timestamp at time zone 'Asia/Shanghai')
                 and coalesce((value->>'bpm')::numeric,(value->>'v')::numeric) between 1 and 249) as hr_new`,
          [r.user_id, r.date],
        );

        const newSteps = nv.rows[0].steps_new;
        checked++;
        // 步数变化最直观
        if (Number(old?.steps ?? 0) !== Number(newSteps ?? 0)) {
          diffCount++;
          if (diffCount <= 10) {
            console.log(
              `  ${k}: 步数 ${old?.steps ?? '-'} → ${newSteps ?? '-'}`,
            );
          }
        }
      }

      console.log('');
      if (checked === 0) {
        info('没有可对比的日期');
      } else if (diffCount > 0) {
        ok(`${diffCount}/${checked} 个日期的步数会变（这就是时区错位的影响面）`);
        info('加 --apply 真的重算');
      } else {
        info('所有日期步数都不变（可能这批数据的时间戳都落在无边界处）');
      }
      return;
    }

    /* ---- 真的重算 ---- */
    let changed = 0;
    let processed = 0;
    for (const r of targets.rows) {
      await c.query(
        'select fn_materialize_daily_summary($1::bigint, $2::date)',
        [r.user_id, r.date],
      );
      processed++;

      const k = `${r.user_id}|${r.date.toISOString().slice(0, 10)}`;
      const after = await c.query(
        `select steps, resting_hr, spo2, stress, pai, sleep_min
           from daily_summary where user_id = $1::bigint and date = $2::date`,
        [r.user_id, r.date],
      );
      const o = before.get(k);
      const a = after.rows[0];
      if (JSON.stringify(o) !== JSON.stringify(a)) changed++;
    }

    ok(`已重算 ${processed} 个日期，其中 ${changed} 个结果发生变化`);

    // 校验：静息心率不应出现 255
    const sentinel = await c.query(`
      select count(*)::int n from daily_summary
       where resting_hr >= 250 or resting_hr = 0
    `);
    if (sentinel.rows[0].n === 0) ok('无 255 哨兵 / 0 值污染静息心率');
    else bad(`${sentinel.rows[0].n} 行静息心率异常`);

    // 校验：步数不应出现负数
    const neg = await c.query(`
      select count(*)::int n from daily_summary where steps < 0
    `);
    if (neg.rows[0].n === 0) ok('无负步数');
    else bad(`${neg.rows[0].n} 行负步数`);
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
