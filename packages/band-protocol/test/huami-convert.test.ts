/**
 * 原始样本 → health_sample 转换测试
 *
 * ## 为什么这个文件重要
 * 过滤规则直接决定"哪些数据进库"。写错任何一条，要么曲线被污染
 * （把未佩戴时的 255 当成心率），要么有效数据被丢掉（把浅睡当成"没在睡"）。
 *
 * ## 规则来源
 * 判定逻辑必须与 `packages/db/src/gadgetbridge/huami-adapters.ts` **完全一致**，
 * 因为两条链路（直连 / 导出导入）写同一张表。任何改动都要两边同步。
 *
 * 关键常量：
 *   RAW_KIND 115 = 未佩戴，118 = 充电
 *   HEART_RATE 255 = 未测量（哨兵值，不是"心率 255"）
 *   睡眠：121/122/123 是"自定义深睡/REM/清醒"，120 需要看位掩码
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  convertSamples,
  decodeSleepStage,
  HR_UNMEASURED,
  isValidHeartRate,
  isWorn,
  RAW_KIND,
  type RawSampleLike,
} from '../src/huami-convert.ts';

/** 造一条样本，默认"已佩戴、心率正常、走了一步、不在睡" */
function sample(over: Partial<RawSampleLike> = {}): RawSampleLike {
  return {
    rawKind: RAW_KIND.OUTDOOR_RUNNING, // 64，普通活动
    rawIntensity: 0,
    steps: 1,
    heartRate: 80,
    unknown1: 0,
    sleep: 0,
    deepSleep: 0,
    remSleep: 0,
    ...over,
  };
}

const at = (min: number): Date => new Date(2026, 9, 21, 8, min, 0);

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

test('RAW_KIND：未佩戴 115、充电 118（真机数据里这两个占绝大多数）', () => {
  assert.equal(RAW_KIND.NOT_WORN, 115);
  assert.equal(RAW_KIND.CHARGING, 118);
  // 真机统计：47765 条里 46062 条是 115 —— 说明过滤必须可靠
  assert.equal(RAW_KIND.NOT_WORN, 0x73);
});

test('HR_UNMEASURED 是 255', () => {
  assert.equal(HR_UNMEASURED, 255);
  assert.equal(HR_UNMEASURED, 0xff);
});

/* ------------------------------------------------------------------ */
/* 佩戴判定                                                            */
/* ------------------------------------------------------------------ */

test('isWorn：未佩戴(115) / 充电(118) 判为未佩戴', () => {
  assert.equal(isWorn(sample({ rawKind: RAW_KIND.NOT_WORN })), false);
  assert.equal(isWorn(sample({ rawKind: RAW_KIND.CHARGING })), false);
});

test('isWorn：普通活动(64) 判为已佩戴', () => {
  assert.equal(isWorn(sample({ rawKind: RAW_KIND.OUTDOOR_RUNNING })), true);
  assert.equal(isWorn(sample({ rawKind: 0 })), true);
});

test('isWorn：睡眠类 kind(120/121/122/123) 判为已佩戴', () => {
  for (const k of [
    RAW_KIND.SLEEP,
    RAW_KIND.CUSTOM_DEEP_SLEEP,
    RAW_KIND.CUSTOM_REM_SLEEP,
    RAW_KIND.CUSTOM_AWAKE_SLEEP,
  ]) {
    assert.equal(isWorn(sample({ rawKind: k })), true, `kind=${k} 应判为已佩戴`);
  }
});

/* ------------------------------------------------------------------ */
/* 心率有效性                                                          */
/* ------------------------------------------------------------------ */

test('isValidHeartRate：255 是"未测量"哨兵，不是有效心率', () => {
  // ★ 这是最容易错的一条：255 看起来在 1..300 范围内
  assert.equal(isValidHeartRate(255), false);
});

test('isValidHeartRate：1..249 有效（250+ 视为异常）', () => {
  assert.equal(isValidHeartRate(1), true);
  assert.equal(isValidHeartRate(60), true);
  assert.equal(isValidHeartRate(120), true);
  assert.equal(isValidHeartRate(200), true);
  // 250/254 不是哨兵但也不可能是真人静息心率，判为异常更安全
  assert.equal(isValidHeartRate(250), false);
  assert.equal(isValidHeartRate(0), false);
  assert.equal(isValidHeartRate(-5), false);
  assert.equal(isValidHeartRate(Number.NaN), false);
});

/* ------------------------------------------------------------------ */
/* 睡眠分期                                                            */
/* ------------------------------------------------------------------ */

test('decodeSleepStage：121/122/123 直接映射深睡/REM/清醒', () => {
  assert.equal(decodeSleepStage(sample({ rawKind: RAW_KIND.CUSTOM_DEEP_SLEEP })), 'deep');
  assert.equal(decodeSleepStage(sample({ rawKind: RAW_KIND.CUSTOM_REM_SLEEP })), 'rem');
  assert.equal(decodeSleepStage(sample({ rawKind: RAW_KIND.CUSTOM_AWAKE_SLEEP })), 'awake');
});

test('decodeSleepStage：非睡眠 kind 返回 null（不在睡就不该产生分期）', () => {
  assert.equal(decodeSleepStage(sample({ rawKind: RAW_KIND.OUTDOOR_RUNNING })), null);
  assert.equal(decodeSleepStage(sample({ rawKind: RAW_KIND.NOT_WORN })), null);
});

test('decodeSleepStage：kind=120 靠位掩码判，rem 优先于 deep', () => {
  // 120 是"睡眠中"，具体分期要看 remSleep/deepSleep 字段（高位置 1 表示该阶段）
  // 规则：rem > 55 → rem；否则 deep > 42 → deep；否则 light
  const s = (rem: number, deep: number): RawSampleLike =>
    sample({ rawKind: RAW_KIND.SLEEP, remSleep: rem, deepSleep: deep });

  // REM 优先
  assert.equal(decodeSleepStage(s(60, 60)), 'rem', '两者都超阈值时 REM 优先');
  assert.equal(decodeSleepStage(s(56, 0)), 'rem', 'rem=56 过线');
  assert.equal(decodeSleepStage(s(55, 0)), 'light', 'rem=55 不过线');
  // 然后是 deep
  assert.equal(decodeSleepStage(s(0, 43)), 'deep', 'deep=43 过线');
  assert.equal(decodeSleepStage(s(0, 42)), 'light', 'deep=42 不过线');
  assert.equal(decodeSleepStage(s(0, 0)), 'light', '都没过线 → 浅睡');
});

test('decodeSleepStage：kind=120 的高位掩码要剥掉（&127）', () => {
  // 上游 `rem = remSleep & 127`。高位置 1 是标志位，不是数值的一部分。
  // 128 + 60 = 188 → 剥掉高位是 60 → 应判 rem
  assert.equal(
    decodeSleepStage(sample({ rawKind: RAW_KIND.SLEEP, remSleep: 188, deepSleep: 0 })),
    'rem',
    '188 & 127 = 60 > 55 → rem',
  );
  // 128 + 50 = 178 → 50，不过 55 线 → light
  assert.equal(
    decodeSleepStage(sample({ rawKind: RAW_KIND.SLEEP, remSleep: 178, deepSleep: 0 })),
    'light',
  );
  // deep 同样掩码
  assert.equal(
    decodeSleepStage(sample({ rawKind: RAW_KIND.SLEEP, remSleep: 0, deepSleep: 128 + 43 })),
    'deep',
    '171 & 127 = 43 > 42 → deep',
  );
});

/* ------------------------------------------------------------------ */
/* 转换主流程                                                          */
/* ------------------------------------------------------------------ */

test('convertSamples：正常佩戴样本产出三条（心率/步数/睡眠）', () => {
  const { samples, dropped } = convertSamples([
    { ts: at(0), sample: sample({ steps: 5, heartRate: 88, rawKind: RAW_KIND.SLEEP, remSleep: 60 }) },
  ]);

  assert.equal(samples.length, 3);
  assert.equal(samples[0]!.metric, 'heart_rate');
  assert.deepEqual(samples[0]!.value, { bpm: 88 });
  assert.equal(samples[1]!.metric, 'steps');
  assert.deepEqual(samples[1]!.value, { count: 5 });
  assert.equal(samples[2]!.metric, 'sleep_stage');
  assert.deepEqual(samples[2]!.value, { stage: 'rem' });

  assert.deepEqual(dropped, {
    notWorn: 0,
    heartRateUnmeasured: 0,
    stepsZero: 0,
    notSleeping: 0,
  });
});

test('convertSamples：未佩戴样本被整体丢弃（不产生任何指标）', () => {
  const { samples, dropped } = convertSamples([
    {
      ts: at(0),
      sample: sample({ rawKind: RAW_KIND.NOT_WORN, heartRate: HR_UNMEASURED, steps: 0 }),
    },
  ]);

  assert.equal(samples.length, 0, '未佩戴不应产生任何样本');
  assert.equal(dropped.notWorn, 1);
  // ★ 关键：未佩戴时不进入后续判定，所以心率/步数的计数不应增加
  assert.equal(dropped.heartRateUnmeasured, 0, '未佩戴先 continue，不该再计心率未测');
  assert.equal(dropped.stepsZero, 0, '同理不该计步数为零');
});

test('convertSamples：充电(118) 也被丢弃', () => {
  const { samples, dropped } = convertSamples([
    { ts: at(0), sample: sample({ rawKind: RAW_KIND.CHARGING }) },
  ]);
  assert.equal(samples.length, 0);
  assert.equal(dropped.notWorn, 1);
});

test('convertSamples：心率 255（未测）丢弃，但步数照常保留', () => {
  const { samples, dropped } = convertSamples([
    { ts: at(0), sample: sample({ heartRate: HR_UNMEASURED, steps: 3 }) },
  ]);

  assert.equal(dropped.heartRateUnmeasured, 1);
  // 心率丢了，步数还在
  assert.equal(samples.length, 1);
  assert.equal(samples[0]!.metric, 'steps');
  assert.deepEqual(samples[0]!.value, { count: 3 });
});

test('convertSamples：步数为 0 丢弃（每分钟增量，0 表示没动，入库无意义）', () => {
  const { samples, dropped } = convertSamples([
    { ts: at(0), sample: sample({ steps: 0, heartRate: 70 }) },
  ]);

  assert.equal(dropped.stepsZero, 1);
  assert.equal(samples.length, 1);
  assert.equal(samples[0]!.metric, 'heart_rate');
});

test('convertSamples：不在睡时不产生 sleep_stage', () => {
  const { samples, dropped } = convertSamples([
    { ts: at(0), sample: sample({ rawKind: RAW_KIND.OUTDOOR_RUNNING }) },
  ]);

  assert.equal(dropped.notSleeping, 1);
  assert.ok(!samples.some((s) => s.metric === 'sleep_stage'));
});

test('convertSamples：时间戳原样保留（分钟级间隔）', () => {
  const { samples } = convertSamples([
    { ts: at(0), sample: sample() },
    { ts: at(1), sample: sample() },
    { ts: at(2), sample: sample() },
  ]);

  const hrs = samples.filter((s) => s.metric === 'heart_rate');
  assert.equal(hrs.length, 3);
  assert.equal(hrs[0]!.ts.getTime(), at(0).getTime());
  assert.equal(hrs[1]!.ts.getTime(), at(1).getTime());
  assert.equal(hrs[2]!.ts.getTime(), at(2).getTime());
  // 相邻样本正好差 1 分钟
  assert.equal(hrs[1]!.ts.getTime() - hrs[0]!.ts.getTime(), 60_000);
});

test('convertSamples：真实一天的数据形状（大量未佩戴 + 少量有效）', () => {
  // 模拟真机：60 分钟里 50 分钟未佩戴，10 分钟有效
  const timed: Array<{ ts: Date; sample: RawSampleLike }> = [];
  for (let i = 0; i < 50; i++) {
    timed.push({
      ts: at(i),
      sample: sample({ rawKind: RAW_KIND.NOT_WORN, heartRate: HR_UNMEASURED, steps: 0 }),
    });
  }
  for (let i = 50; i < 60; i++) {
    timed.push({ ts: at(i), sample: sample({ heartRate: 70 + (i % 10), steps: 2 }) });
  }

  const { samples, dropped } = convertSamples(timed);

  assert.equal(dropped.notWorn, 50);
  // 10 个有效样本 × (1 心率 + 1 步数) = 20；睡眠不在其中
  assert.equal(samples.filter((s) => s.metric === 'heart_rate').length, 10);
  assert.equal(samples.filter((s) => s.metric === 'steps').length, 10);
  assert.equal(dropped.stepsZero, 0);
});

test('convertSamples：空输入返回空结果（不崩）', () => {
  const r = convertSamples([]);
  assert.deepEqual(r.samples, []);
  assert.deepEqual(r.dropped, {
    notWorn: 0,
    heartRateUnmeasured: 0,
    stepsZero: 0,
    notSleeping: 0,
  });
});

test('convertSamples：丢弃计数语义 —— 未佩戴先 continue，不重复计数', () => {
  // 四条样本，每类各触发一次
  const timed = [
    // ① 未佩戴：只计 notWorn，后面的心率/步数/睡眠判定都不执行
    { ts: at(0), sample: sample({ rawKind: RAW_KIND.NOT_WORN }) },
    // ② 已佩戴但心率未测：计 heartRateUnmeasured；睡眠照常判定（不在睡 → notSleeping）
    { ts: at(1), sample: sample({ heartRate: HR_UNMEASURED }) },
    // ③ 已佩戴但 0 步：计 stepsZero；睡眠照常判定
    { ts: at(2), sample: sample({ steps: 0 }) },
    // ④ 普通活动：心率/步数都有效，只是不在睡 → notSleeping
    { ts: at(3), sample: sample({ rawKind: RAW_KIND.OUTDOOR_RUNNING }) },
  ];

  const { dropped } = convertSamples(timed);

  assert.equal(dropped.notWorn, 1, '只有第 ① 条算未佩戴');
  assert.equal(dropped.heartRateUnmeasured, 1, '只有第 ② 条心率未测');
  assert.equal(dropped.stepsZero, 1, '只有第 ③ 条步数为零');
  // ★ 第 ① 条在 notWorn 分支就 continue 了，不会走到睡眠判定，
  //   所以是 ②③④ 共 3 次，不是 4 次
  assert.equal(dropped.notSleeping, 3, '未佩戴的样本不算进 notSleeping');
});
