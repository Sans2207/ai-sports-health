/**
 * 在真实 GB 库上验证运动记录读取 + 去重
 *
 * 用法：node packages/db/scripts/_verify-workouts.cjs
 */
const path = require('node:path');

const REPO = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health';
const GB = 'D:/baiduwangpandl/personalWork/软件/_gbdata/Gadgetbridge.db';

async function main() {
  const { openGadgetbridgeDb } = await import(
    'file:///' + path.join(REPO, 'packages/db/src/gadgetbridge/sqlite.ts').replace(/\\/g, '/')
  );
  const { readHuamiWorkouts } = await import(
    'file:///' + path.join(REPO, 'packages/db/src/gadgetbridge/huami-adapters.ts').replace(/\\/g, '/')
  );

  console.log('════════ 运动记录读取验证 ════════');
  const db = openGadgetbridgeDb(GB);

  // 原始行数
  const raw = db.all('select count(*) as n from BASE_ACTIVITY_SUMMARY');
  console.log(`原始表行数: ${raw[0].n}`);

  const workouts = readHuamiWorkouts(db);
  console.log(`去重后运动数: ${workouts.length}`);

  console.log('\n明细:');
  for (const w of workouts) {
    console.log(
      `  ${w.startTime.toISOString()} → ${w.endTime.toISOString()}  ` +
        `${w.durationMin} 分钟  kind=${w.activityKind}  type=${w.activityType}`,
    );
  }

  console.log('\n──── 断言 ────');
  const ok = (m) => console.log(`\x1b[32m✓ ${m}\x1b[0m`);
  const bad = (m) => console.log(`\x1b[31m✗ ${m}\x1b[0m`);

  if (workouts.length === 1) {
    ok(`14 行重复被正确折叠成 1 场运动`);
  } else if (workouts.length < Number(raw[0].n)) {
    ok(`去重生效：${raw[0].n} 行 → ${workouts.length} 场`);
  } else {
    bad(`去重失效：${raw[0].n} 行 → ${workouts.length} 场（应 < 行数）`);
  }

  const w = workouts[0];
  if (w && w.durationMin > 0 && w.durationMin < 24 * 60) {
    ok(`时长合理: ${w.durationMin} 分钟`);
  } else {
    bad(`时长异常: ${w?.durationMin}`);
  }

  if (w && w.startTime < w.endTime) {
    ok('开始时间早于结束时间');
  } else {
    bad('时间顺序错误');
  }

  // 时长合计不能虚增
  const totalMin = workouts.reduce((a, x) => a + x.durationMin, 0);
  console.log(`\n总时长: ${totalMin} 分钟`);
  if (totalMin < 24 * 60) {
    ok('总时长在一天以内（未因重复行虚增）');
  } else {
    bad('总时长超过一天，可能未去重');
  }

  db.close();
}

main().catch((e) => {
  console.error('ERR', e.message);
  console.error(e.stack);
  process.exit(1);
});
