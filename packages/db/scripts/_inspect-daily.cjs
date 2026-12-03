/**
 * 看 daily_summary 的表结构与最新几行（只读）
 * 用法：node scripts/_inspect-daily.cjs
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
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      if (process.env[m[1]] === undefined) process.env[m[1]] = val;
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
    const cols = await c.query(
      `select column_name, data_type
         from information_schema.columns
        where table_name = 'daily_summary'
        order by ordinal_position`,
    );
    console.log('════════ daily_summary 列 ════════');
    for (const r of cols.rows) {
      console.log(`  ${r.column_name.padEnd(28)} ${r.data_type}`);
    }

    // 猜日期列名（date / day / summary_date / ts）
    const dateCol = cols.rows
      .map((r) => r.column_name)
      .find((n) => ['date', 'day', 'summary_date', 'stat_date'].includes(n));

    const stepsCol = cols.rows
      .map((r) => r.column_name)
      .find((n) => n.includes('step'));

    const hrCol = cols.rows.map((r) => r.column_name).find((n) => n.includes('hr') || n.includes('heart'));

    console.log(`\n识别到: 日期=${dateCol ?? '?'} 步数=${stepsCol ?? '?'} 心率=${hrCol ?? '?'}`);

    if (dateCol && stepsCol) {
      const rows = await c.query(
        `select ${dateCol} as d, ${stepsCol} as steps, ${hrCol ?? 'null'} as hr
           from daily_summary
          order by ${stepsCol} desc nulls last
          limit 8`,
      );
      console.log('\n════════ 步数最高的 8 天 ════════');
      for (const r of rows.rows) {
        console.log(`  ${String(r.d).padEnd(12)} steps=${String(r.steps ?? '-').padStart(6)}  hr=${r.hr ?? '-'}`);
      }
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
