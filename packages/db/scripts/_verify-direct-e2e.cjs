/**
 * 直连链路端到端验证：直连产出的数据形状 → 真实 API → 真实库
 *
 * ## 为什么这个验证重要
 * `band-direct.test.ts` 用的是**假 transport**，只验编排逻辑；
 * 它不断言"这些数据真能进库"。而 `/api/health/stream` 有 `METRICS` 枚举校验，
 * 不在枚举里的 metric 会**静默 400** —— 数据看着发出去，其实一条没进。
 *
 * 本脚本模拟 `convertSamples` 的真实产出（键名 `bpm`/`count`/`stage`），
 * 走真实 HTTP、真实数据库，逐条核对。
 *
 * 用法：
 *   node _tools/verify-direct-e2e.cjs
 */
const path = require('node:path');
const fs = require('node:fs');
const { Client } = require('pg');

const REPO = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health';
const BASE = 'http://127.0.0.1:3500';

function loadEnv() {
  // 本脚本在 packages/db/scripts/ 下 → 仓库根 .env 在三级之上。
  // 直接拼绝对路径最稳（相对路径层级容易数错）。
  const candidates = [
    path.join(REPO, '.env'),
    path.resolve(__dirname, '../../../.env'),
    path.resolve(__dirname, '../../.env'),
    path.resolve(__dirname, '../.env'),
  ];
  for (const p of candidates) {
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
  // .env 里叫 BRIDGE_INGEST_TOKEN（app 侧校验 x-bridge-token 头）
  const token =
    process.env.BRIDGE_INGEST_TOKEN ||
    process.env.BRIDGE_TOKEN ||
    process.env.DEVICE_BRIDGE_TOKEN;
  if (!token) {
    console.log('缺少 BRIDGE_INGEST_TOKEN，无法验证');
    process.exit(1);
  }

  console.log('════════ 直连链路端到端验证 ════════');
  info(`API: ${BASE}`);

  // 用一个绝不会撞库的测试设备 ID
  const DEVICE = `e2e-direct-${Date.now()}`;
  const baseTs = Date.now() - 3600_000;

  /*
   * 完全按 `convertSamples` 的真实产出形状构造：
   *   heart_rate → { bpm }
   *   steps      → { count }
   *   sleep_stage→ { stage }
   *   spo2       → { spo2 }
   *   stress     → { stress }
   */
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const ts = baseTs + i * 60_000;
    samples.push({ metric: 'heart_rate', ts, value: { bpm: 60 + i } });
    samples.push({ metric: 'steps', ts, value: { count: 10 + i } });
    samples.push({ metric: 'spo2', ts, value: { spo2: 96 + (i % 3) } });
    samples.push({ metric: 'stress', ts, value: { stress: 30 + i } });
    samples.push({ metric: 'sleep_stage', ts, value: { stage: i % 2 ? 'deep' : 'light' } });
  }

  console.log(`\n提交 ${samples.length} 条样本（5 个 metric × 10 个时间点）`);

  const res = await fetch(`${BASE}/api/health/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-token': token },
    body: JSON.stringify({ deviceId: DEVICE, source: 'band_direct', samples }),
  });

  const body = await res.json().catch(() => ({}));
  console.log(`HTTP ${res.status}  ${JSON.stringify(body)}`);

  if (res.status !== 200) {
    bad(`API 拒绝: ${res.status} ${JSON.stringify(body)}`);
    process.exit(1);
  }

  const received = body?.data?.received;
  const written = body?.data?.written;
  if (received === samples.length) ok(`API 收到全部 ${received} 条`);
  else bad(`API 只收到 ${received} / ${samples.length}`);

  if (written === samples.length) ok(`全部 ${written} 条写入`);
  else bad(`只写入 ${written} / ${samples.length}`);
  if (written === undefined) {
    bad('响应里没有 written 字段');
  }

  // 逐条核对数据库
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]schema=[^&]*/, ''),
  });
  await c.connect();

  try {
    const rows = await c.query(
      `select metric, count(*)::int n,
              min(ts) a, max(ts) b
         from health_sample
        where device_id = $1
        group by metric order by metric`,
      [DEVICE],
    );

    console.log('\n库里实际内容:');
    for (const r of rows.rows) {
      console.log(`  ${r.metric.padEnd(14)} ${r.n} 条`);
    }

    const expect = {
      heart_rate: 10,
      steps: 10,
      spo2: 10,
      stress: 10,
      sleep_stage: 10,
    };

    console.log('\n──── 断言 ────');
    const got = Object.fromEntries(rows.rows.map((r) => [r.metric, r.n]));
    let allOk = true;
    for (const [m, n] of Object.entries(expect)) {
      if (got[m] === n) ok(`${m} ${n} 条`);
      else {
        bad(`${m} 应有 ${n} 条，实际 ${got[m] ?? 0}`);
        allOk = false;
      }
    }

    // value 形状必须保持对象（数据库汇总依赖这些键）
    console.log('\n──── value 形状（汇总函数依赖这些键）────');
    for (const metric of ['heart_rate', 'steps', 'sleep_stage', 'spo2', 'stress']) {
      const v = await c.query(
        `select value from health_sample where device_id = $1 and metric = $2 limit 1`,
        [DEVICE, metric],
      );
      const val = v.rows[0]?.value;
      const isObj = val && typeof val === 'object';
      const key = { heart_rate: 'bpm', steps: 'count', sleep_stage: 'stage', spo2: 'spo2', stress: 'stress' }[metric];
      if (isObj && key in val) ok(`${metric} → { ${key}: ${JSON.stringify(val[key])} }`);
      else {
        bad(`${metric} 形状错: ${JSON.stringify(val)}`);
        allOk = false;
      }
    }

    // 时间戳精度
    const t = await c.query(
      `select min(ts) a from health_sample where device_id = $1`,
      [DEVICE],
    );
    const drift = Math.abs(t.rows[0].a.getTime() - baseTs);
    if (drift <= 1000) ok(`时间戳无偏移（差 ${drift}ms）`);
    else bad(`时间戳偏移 ${drift}ms`);

    // 清理
    await c.query(`delete from health_sample where device_id = $1`, [DEVICE]);
    info('已清理测试数据');

    console.log('\n════════ 结论 ════════');
    if (allOk) {
      ok('直连产出的 5 种数据全部能经 API 真正入库，形状正确');
    } else {
      bad('有数据没能入库，见上面 ✗');
      process.exitCode = 1;
    }
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
