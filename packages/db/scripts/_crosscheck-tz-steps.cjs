/**
 * 交叉验证：新时区逻辑算出的步数，是否与"数据本身的日界"一致
 *
 * ## 为什么不能只看"变了 585 个"
 * 变化大不代表新值对。必须用**独立第三方口径**核对：
 * 把同一批原始样本按东八区手动分日累加，看哪个结果对得上。
 *
 * 这里选几天，把该日所有 steps 样本的 ts 和 value 打出来，
 * 人眼可核对：新值 = 落在北京日内的样本之和。
 *
 * 用法：node packages/db/scripts/_crosscheck-tz-steps.cjs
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
  loadEnv();
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    console.log('════════ 步数口径交叉验证 ════════');

    // 挑几天：既有旧值又有新值差异的
    const days = ['2022-09-04', '2022-09-05', '2022-09-06'];

    for (const day of days) {
      console.log(`\n──── ${day} ────`);

      // 当日全部 steps 样本（北京日界）
      const rows = await c.query(`
        select ts,
               coalesce((value->>'steps')::numeric,(value->>'count')::numeric) as v
          from health_sample
         where user_id = 11 and metric = 'steps'
           and ts >= ($1::date::timestamp at time zone 'Asia/Shanghai')
           and ts <  (($1::date+1)::timestamp at time zone 'Asia/Shanghai')
         order by ts
      `, [day]);

      console.log(`  样本数: ${rows.rows.length}`);
      if (rows.rows.length > 0) {
        console.log(`  首: ${rows.rows[0].ts.toISOString()} = ${rows.rows[0].v}`);
        console.log(`  末: ${rows.rows[rows.rows.length - 1].ts.toISOString()} = ${rows.rows[rows.rows.length - 1].v}`);
      }

      // 手动累加（这是独立于 SQL 的口径）
      const manual = rows.rows.reduce((a, r) => a + Number(r.v ?? 0), 0);
      console.log(`  手动累加（北京日界）: ${manual}`);

      // 旧逻辑（UTC 日界）的累加
      const utcRows = await c.query(`
        select coalesce(sum(coalesce((value->>'steps')::numeric,(value->>'count')::numeric)),0)::int as s
          from health_sample
         where user_id = 11 and metric = 'steps'
           and ts >= ($1::date::timestamp at time zone 'UTC')
           and ts <  (($1::date+1)::timestamp at time zone 'UTC')
      `, [day]);
      console.log(`  手动累加（UTC 日界，旧逻辑）: ${utcRows.rows[0].s}`);

      // 现有 daily_summary 里的值
      const ds = await c.query(
        `select steps from daily_summary where user_id = 11 and date = $1::date`,
        [day],
      );
      console.log(`  daily_summary 现有值: ${ds.rows[0]?.steps ?? '-'}`);

      if (manual !== utcRows.rows[0].s) {
        ok(`两种日界确实不同（差 ${Math.abs(manual - utcRows.rows[0].s)} 步）`);
      }
    }

    /*
     * 关键论证：哪一天的样本"跨了 UTC 日界"？
     * 如果某天有大量样本 ts 落在 UTC 前一天，那么 UTC 日界必然漏算。
     */
    console.log('\n──── 为什么会差这么多 ────');
    const wide = await c.query(`
      select
        (ts at time zone 'Asia/Shanghai')::date as cn_day,
        count(*)::int n,
        count(*) filter (where (ts at time zone 'UTC')::date
                          <> (ts at time zone 'Asia/Shanghai')::date)::int as crossing
        from health_sample
       where user_id = 11 and metric = 'steps'
       group by 1
       having count(*) filter (where (ts at time zone 'UTC')::date
                                 <> (ts at time zone 'Asia/Shanghai')::date) > 0
       order by 1 desc
       limit 5
    `);

    console.log('  日期      样本数  其中跨 UTC 日界的');
    for (const r of wide.rows) {
      console.log(`  ${r.cn_day.toISOString().slice(0, 10)}  ${String(r.n).padStart(6)}  ${r.crossing}`);
    }

    if (wide.rows.length > 0) {
      ok('确有大量样本落在"北京日界内、UTC 日界外"');
      info('所以 UTC 切分会把它们漏掉 —— 这不是误差，是系统性丢失');
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
