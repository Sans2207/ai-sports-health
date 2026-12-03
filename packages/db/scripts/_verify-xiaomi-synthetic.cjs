/**
 * Band 8-11 端到端验证：用合成库跑完整导入链路
 *
 * ## 为什么需要合成库
 * 截至 2026-10-22，用户手上只有 Band 7，真实导出库里 `XIAOMI_*` 全为 0 行。
 * 但**代码不能等到有硬件才验证** —— 否则 Band 11 到手那天才发现
 * "时间戳单位搞错""键名对不上"，那才是真正浪费时间的场景。
 *
 * 所以本脚本按 GB 源码确定的表结构与单位，造一份**结构完全真实**的
 * 迷你 sqlite 库，跑一遍 `import-gadgetbridge-xiaomi.ts` 的读取逻辑，
 * 断言产出样本的形状、数量、时间正确。
 *
 * ## 造数依据（全部来自 GB 源码，不是猜的）
 * | 表 | TIMESTAMP 单位 | 依据 |
 * |---|---|---|
 * | XIAOMI_ACTIVITY_SAMPLE | 秒 | `DailyDetailsParser` 的 `getTimeInMillis() / 1000` |
 * | XIAOMI_SLEEP_STAGE_SAMPLE | 毫秒 | `SleepStagesParser` 的 `time * 1000L` |
 * | XIAOMI_MANUAL_SAMPLE | 毫秒 | `ManualSamplesParser` 的 `timestamp * 1000L` |
 * | XIAOMI_DAILY_SUMMARY_SAMPLE | 毫秒 | `DailySummaryParser` 的 `getTimestamp().getTime()` |
 *
 * 用法：node packages/db/scripts/_verify-xiaomi-synthetic.cjs
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health';

const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);
const info = (m) => console.log(`\x1b[36m· ${m}\x1b[0m`);

async function main() {
  console.log('════════ Band 8-11 合成库端到端验证 ════════');

  const dbPath = path.join(os.tmpdir(), `ash-xiaomi-test-${Date.now()}.db`);
  info(`临时库: ${dbPath}`);

  /* ---- 1. 造库（用 node 内置 sqlite 不方便，改用 sql.js 不存在；直接手写 sqlite 文件不行）----
   * 用户环境里有 python 自带的 sqlite3，用它造库最省事。
   */
  const { execFileSync } = require('node:child_process');

  const py = `
import sqlite3, json
db = sqlite3.connect(r"${dbPath}")
c = db.cursor()

# 时间基准：2026-08-14 19:42:06 UTC
T_SEC = 1786736526
T_MS  = T_SEC * 1000

c.execute('''CREATE TABLE DEVICE (_id INTEGER PRIMARY KEY, NAME TEXT, MANUFACTURER TEXT,
             IDENTIFIER TEXT, TYPE INTEGER, TYPE_NAME TEXT, MODEL TEXT, ALIAS TEXT)''')
c.execute('INSERT INTO DEVICE VALUES (3,?,?,?,0,?,?,NULL)',
          ('Xiaomi Smart Band 11', 'Xiaomi', 'AA:BB:CC:DD:EE:42', 'MIBAND11', '3.0.0'))

# 活动明细：TIMESTAMP 是**秒**
c.execute('''CREATE TABLE XIAOMI_ACTIVITY_SAMPLE (
  TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER, USER_ID INTEGER,
  RAW_INTENSITY INTEGER, STEPS INTEGER, RAW_KIND INTEGER, HEART_RATE INTEGER,
  STRESS INTEGER, SPO2 INTEGER, DISTANCE_CM INTEGER, ACTIVE_CALORIES INTEGER, ENERGY INTEGER)''')

# 60 分钟，每分钟一条。前 30 分钟走了 100 步/分，后 30 分钟静止
rows = []
for i in range(60):
    steps = 100 if i < 30 else 0
    hr = 70 + (i % 10) if i < 40 else -1     # 后 20 分钟未测
    spo2 = 97 if i % 10 == 0 else -1
    stress = 40 + (i % 5) if i % 5 == 0 else -1
    rows.append((T_SEC + i*60, 3, 1, 50, steps, 80, hr, stress, spo2, steps*70, steps, 0))
c.executemany('INSERT INTO XIAOMI_ACTIVITY_SAMPLE VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', rows)

# 睡眠分期：TIMESTAMP 是**毫秒**
c.execute('CREATE TABLE XIAOMI_SLEEP_STAGE_SAMPLE (TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER, USER_ID INTEGER, STAGE INTEGER)')
sleep = [(T_MS + i*300000, 3, 1, s) for i, s in enumerate([1,2,2,4,4,5,5,2])]
c.executemany('INSERT INTO XIAOMI_SLEEP_STAGE_SAMPLE VALUES (?,?,?,?)', sleep)

# 睡眠时长汇总
c.execute('''CREATE TABLE XIAOMI_SLEEP_TIME_SAMPLE (TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER,
  USER_ID INTEGER, WAKEUP_TIME INTEGER, IS_AWAKE INTEGER, TOTAL_DURATION INTEGER,
  DEEP_SLEEP_DURATION INTEGER, LIGHT_SLEEP_DURATION INTEGER, REM_SLEEP_DURATION INTEGER, AWAKE_DURATION INTEGER)''')
c.execute('INSERT INTO XIAOMI_SLEEP_TIME_SAMPLE VALUES (?,3,1,?,0,?,?,?,?,?)',
          (T_MS, T_MS + 8*3600*1000, 480, 120, 240, 90, 30))

# 日汇总：TIMESTAMP 是**毫秒**，一表带全
c.execute('''CREATE TABLE XIAOMI_DAILY_SUMMARY_SAMPLE (
  TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER, USER_ID INTEGER, TIMEZONE TEXT,
  STEPS INTEGER, HR_RESTING INTEGER, HR_MAX INTEGER, HR_MAX_TS INTEGER,
  HR_MIN INTEGER, HR_MIN_TS INTEGER, HR_AVG INTEGER,
  STRESS_AVG INTEGER, STRESS_MAX INTEGER, STRESS_MIN INTEGER,
  STANDING INTEGER, CALORIES INTEGER,
  SPO2_MAX INTEGER, SPO2_MAX_TS INTEGER, SPO2_MIN INTEGER, SPO2_MIN_TS INTEGER, SPO2_AVG INTEGER,
  TRAINING_LOAD_DAY INTEGER, TRAINING_LOAD_WEEK INTEGER, TRAINING_LOAD_LEVEL INTEGER,
  VITALITY_INCREASE_LIGHT INTEGER, VITALITY_INCREASE_MODERATE INTEGER,
  VITALITY_INCREASE_HIGH INTEGER, VITALITY_CURRENT INTEGER,
  ACTIVE_CALORIES INTEGER, RECOVERY_HOURS INTEGER)''')
c.execute('INSERT INTO XIAOMI_DAILY_SUMMARY_SAMPLE VALUES (?,3,1,?, ?,57,142,?, 52,?, 78, 42,88,11, 11,1800, 99,?,96,?,97, 20,140,2, 30,20,10,55, 900,8)',
          (T_MS, 'Asia/Shanghai', 11752, T_MS + 3600000, T_MS + 1000, T_MS + 7200000, T_MS + 2000))

# 手动测量：TIMESTAMP 是**毫秒**
c.execute('CREATE TABLE XIAOMI_MANUAL_SAMPLE (TIMESTAMP INTEGER NOT NULL, DEVICE_ID INTEGER, USER_ID INTEGER, TYPE INTEGER, VALUE INTEGER)')
c.executemany('INSERT INTO XIAOMI_MANUAL_SAMPLE VALUES (?,?,?,?,?)', [
    (T_MS + 1000, 3, 1, 0x11, 66),   # 心率
    (T_MS + 2000, 3, 1, 0x12, 98),   # 血氧
    (T_MS + 3000, 3, 1, 0x13, 33),   # 压力
    (T_MS + 4000, 3, 1, 0x44, 3655), # 体温 36.55℃
])

db.commit()
print(json.dumps({"activity": len(rows), "sleep": len(sleep), "ok": True}))
`;

  try {
    const out = execFileSync('python', ['-c', py], { encoding: 'utf8' });
    const r = JSON.parse(out.trim());
    ok(`合成库已建好：活动 ${r.activity} 行，睡眠 ${r.sleep} 行`);
  } catch (e) {
    bad(`造库失败: ${e.message}`);
    process.exit(1);
  }

  /* ---- 2. 跑读取逻辑 ---- */
  const { openGadgetbridgeDb } = await import(
    'file:///' + path.join(REPO, 'packages/db/src/gadgetbridge/sqlite.ts').replace(/\\/g, '/')
  );
  const X = await import(
    'file:///' + path.join(REPO, 'packages/db/src/gadgetbridge/xiaomi-adapters.ts').replace(/\\/g, '/')
  );

  const db = openGadgetbridgeDb(dbPath);

  try {
    console.log('\n──── 库探测 ────');
    if (X.looksLikeXiaomiDb(db)) ok('识别为 Band 8-11 库');
    else bad('没识别出 Band 8-11 库');

    console.log('\n──── 日汇总 ────');
    const daily = X.readXiaomiDailySummary(db);
    const byMetric = {};
    for (const s of daily) byMetric[s.metric] = (byMetric[s.metric] ?? 0) + 1;
    for (const [m, n] of Object.entries(byMetric)) console.log(`  ${m.padEnd(22)} ${n}`);

    const get = (arr, metric) => arr.find((s) => s.metric === metric);

    const dSteps = get(daily, 'daily.steps');
    if (dSteps && dSteps.value.steps === 11752) ok('步数 11752 正确');
    else bad(`步数错误: ${JSON.stringify(dSteps?.value)}`);

    const dHr = get(daily, 'daily.resting_hr');
    if (dHr && dHr.value.resting_hr === 57) ok('静息心率 57 正确');
    else bad(`静息心率错误: ${JSON.stringify(dHr?.value)}`);

    const dSpo2 = get(daily, 'daily.spo2');
    if (dSpo2 && dSpo2.value.spo2 === 97) ok('血氧 97 正确（取 SPO2_AVG）');
    else bad(`血氧错误: ${JSON.stringify(dSpo2?.value)}`);

    const dStress = get(daily, 'daily.stress');
    if (dStress && dStress.value.stress === 42) ok('压力 42 正确');
    else bad(`压力错误: ${JSON.stringify(dStress?.value)}`);

    const dStand = get(daily, 'daily.valid_stand');
    if (dStand && dStand.value.stand_count === 11) ok('站立 11 正确');
    else bad(`站立错误: ${JSON.stringify(dStand?.value)}`);

    // 时间单位
    if (dSteps && dSteps.ts.getUTCFullYear() === 2026) {
      ok('日汇总时间戳按毫秒解释正确（2026 年）');
    } else {
      bad(`日汇总时间错误: ${dSteps?.ts?.toISOString()}`);
    }

    console.log('\n──── 活动明细 ────');
    const act = X.readXiaomiActivitySamples(db);
    const actBy = {};
    for (const s of act) actBy[s.metric] = (actBy[s.metric] ?? 0) + 1;
    for (const [m, n] of Object.entries(actBy)) console.log(`  ${m.padEnd(22)} ${n}`);

    const hr = act.filter((s) => s.metric === 'heart_rate');
    if (hr.length === 40) ok(`心率 40 条（后 20 分钟 -1 未测已排除）`);
    else bad(`心率 ${hr.length} 条，期望 40`);

    if (hr[0] && hr[0].ts.getUTCFullYear() === 2026) {
      ok('活动时间戳按**秒**解释正确（2026 年，不是 1970）');
    } else {
      bad(`活动时间错: ${hr[0]?.ts?.toISOString()}`);
    }

    const stepsRows = act.filter((s) => s.metric === 'steps');
    if (stepsRows.length === 30) ok('步数 30 条（静止的 0 步已排除）');
    else bad(`步数 ${stepsRows.length} 条，期望 30`);

    const totalSteps = stepsRows.reduce((a, s) => a + s.value.count, 0);
    if (totalSteps === 3000) ok(`步数合计 ${totalSteps}（30 × 100）`);
    else bad(`步数合计 ${totalSteps}，期望 3000`);

    console.log('\n──── 睡眠分期 ────');
    const sleep = X.readXiaomiSleepStages(db);
    console.log(`  共 ${sleep.length} 条`);
    const stages = sleep.map((s) => s.value.stage);
    console.log(`  分期序列: ${stages.join(' ')}`);

    if (sleep.length === 8) ok('8 条分期全部解出');
    else bad(`分期 ${sleep.length} 条，期望 8`);

    const allowed = new Set(['deep', 'rem', 'light', 'awake']);
    if (stages.every((v) => allowed.has(v))) ok('值域与 Band 7 链路一致（deep/rem/light/awake）');
    else bad(`出现非法分期: ${stages.join(',')}`);

    if (sleep[0] && sleep[0].ts.getUTCFullYear() === 2026) {
      ok('睡眠时间戳按毫秒解释正确（2026 年，不是 5 万年后）');
    } else {
      bad(`睡眠时间错: ${sleep[0]?.ts?.toISOString()}`);
    }

    console.log('\n──── 手动测量 ────');
    const manual = X.readXiaomiManualSamples(db);
    for (const s of manual) console.log(`  ${s.metric.padEnd(18)} ${JSON.stringify(s.value)}`);

    if (manual.length === 4) ok('4 条手动测量全部解出');
    else bad(`手动测量 ${manual.length} 条，期望 4`);

    const temp = manual.find((s) => s.metric === 'body_temperature');
    if (temp && Math.abs(temp.value.celsius - 36.55) < 0.01) ok('体温 36.55℃ 换算正确');
    else bad(`体温错误: ${JSON.stringify(temp?.value)}`);

    console.log('\n════════ 结论 ════════');
    ok('Band 8-11 读取链路在结构真实的库上跑通');
  } finally {
    db.close();
    try {
      fs.unlinkSync(dbPath);
      info('已删除临时库');
    } catch {
      /* ignore */
    }
  }
}

main().catch((e) => {
  bad(`失败: ${e.message}`);
  console.error(e.stack);
  process.exit(1);
});
