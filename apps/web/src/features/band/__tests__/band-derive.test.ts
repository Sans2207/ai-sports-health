/**
 * `band-derive.ts` 的单元测试。
 *
 * 为什么这些函数值得单独测：它们是**两端共用的唯一实现**。
 * 桌面端和手机端的页面布局可以不同，但 913 步对应多少千卡、睡眠分段怎么折，
 * 必须两边完全一样 —— 一旦这里算错，两端会同时错，而且很难从截图上发现。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  estimateActiveKcal,
  flatSleepStructure,
  foldSleepSegments,
  longDuration,
  shortDuration,
  sleepVerdict,
} from '../band-derive.ts';

/* ------------------------------------------------------------------ */
/* 热量估算                                                            */
/* ------------------------------------------------------------------ */

test('estimateActiveKcal：真实数据量级与手环一致', () => {
  // 913 步 / 69.7 kg → 29 千卡（与实测输出对齐）
  assert.equal(estimateActiveKcal(913, 69.7).kcal, 29);
  // 2054 步 → 64
  assert.equal(estimateActiveKcal(2054, 69.7).kcal, 64);
  // 3196 步 → 100
  assert.equal(estimateActiveKcal(3196, 69.7).kcal, 100);
});

test('estimateActiveKcal：热量与步数严格单调递增', () => {
  let prev = -1;
  for (const steps of [0, 500, 913, 2000, 5000, 10000, 20000]) {
    const { kcal } = estimateActiveKcal(steps, 70);
    assert.ok(kcal > prev, `${steps} 步的 ${kcal} 应大于前一个 ${prev}`);
    prev = kcal;
  }
});

test('estimateActiveKcal：体力越大同样步数消耗越多', () => {
  const light = estimateActiveKcal(5000, 50).kcal;
  const heavy = estimateActiveKcal(5000, 90).kcal;
  assert.ok(heavy > light, '体重高应消耗更多');
});

test('estimateActiveKcal：脏输入不抛错，退化为 0', () => {
  for (const bad of [null, undefined, NaN, Infinity, -100, 0]) {
    assert.equal(estimateActiveKcal(bad as number | null | undefined, 70).kcal, 0);
  }
});

test('estimateActiveKcal：缺体重时用兜底值并标记出来', () => {
  const noWeight = estimateActiveKcal(1000, null);
  assert.ok(noWeight.kcal > 0);
  assert.equal(noWeight.weightFallback, true, '缺体重必须能被界面识别出来');

  const withWeight = estimateActiveKcal(1000, 70);
  assert.equal(withWeight.weightFallback, false);
});

test('estimateActiveKcal：异常体重（0 / 负数 / 离谱值）也走兜底', () => {
  for (const bad of [0, -5, 5, 1000]) {
    assert.equal(estimateActiveKcal(1000, bad).weightFallback, true, `体重 ${bad} 应走兜底`);
  }
});

/* ------------------------------------------------------------------ */
/* 睡眠分段折叠                                                        */
/* ------------------------------------------------------------------ */

const T0 = Date.UTC(2026, 10, 3, 14, 40); // 22:40 Asia/Shanghai
const MIN = 60_000;

test('foldSleepSegments：同阶段相邻样本合并成一段', () => {
  const samples = [
    { stage: 'light', ts: T0 },
    { stage: 'light', ts: T0 + 10 * MIN },
    { stage: 'light', ts: T0 + 20 * MIN },
    { stage: 'deep', ts: T0 + 30 * MIN },
    { stage: 'deep', ts: T0 + 40 * MIN },
    { stage: 'light', ts: T0 + 50 * MIN },
  ];
  const r = foldSleepSegments(samples);
  /*
   * 三段：浅 30 分 → 深 20 分 → 浅 5 分(末段补一个采样间隔)。
   * 第一段是 30 而不是 20 —— 因为前三个 light 样本各领到自己的间隔
   * （20→30、30→40、40→50 共 30 分钟），这正是"合并相邻同样本"的含义。
   */
  assert.equal(r.segments.length, 3, '三段：浅 → 深 → 浅');
  const [s0, s1, s2] = r.segments;
  assert.equal(s0?.stage, 2);
  assert.equal(s0?.minutes, 30);
  assert.equal(s1?.stage, 3);
  assert.equal(s1?.minutes, 20);
  assert.equal(s2?.stage, 2);
});

test('foldSleepSegments：各阶段合计等于总时长', () => {
  const samples = [
    { stage: 'light', ts: T0 },
    { stage: 'deep', ts: T0 + 15 * MIN },
    { stage: 'rem', ts: T0 + 45 * MIN },
    { stage: 'awake', ts: T0 + 55 * MIN },
    { stage: 'light', ts: T0 + 60 * MIN },
  ];
  const r = foldSleepSegments(samples);
  const sum = Object.values(r.byStage).reduce((a, b) => a + b, 0);
  assert.equal(sum, r.totalMinutes, '分段合计必须与总时长一致');
});

test('foldSleepSegments：不认识的阶段被跳过而不是猜测', () => {
  const samples = [
    { stage: 'light', ts: T0 },
    { stage: 'unspecified', ts: T0 + 10 * MIN },
    { stage: null, ts: T0 + 20 * MIN },
    { stage: 'deep', ts: T0 + 30 * MIN },
  ];
  const r = foldSleepSegments(samples);
  const stages = r.segments.map((s) => s.stage);
  assert.ok(!stages.includes(NaN as unknown as 0), '不应产生 NaN 阶段');
  assert.equal(r.segments.length, 2, '只保留能识别的两段');
});

test('foldSleepSegments：间隔过大时断开，不糊成一段长线', () => {
  const samples = [
    { stage: 'light', ts: T0 },
    { stage: 'light', ts: T0 + 10 * MIN },
    // 中间摘了手环 3 小时
    { stage: 'light', ts: T0 + 190 * MIN },
    { stage: 'light', ts: T0 + 200 * MIN },
  ];
  const r = foldSleepSegments(samples);
  /*
   * 关键断言是"没有把 3 小时的空档算进睡眠"：
   *   · 第 1 个样本 → 第 2 个样本：10 分钟 ✓
   *   · 第 2 个 → 第 3 个：190 分钟，超过 MAX_GAP，**不计入**
   *   · 第 3 个 → 第 4 个：10 分钟 ✓
   *   · 末段补 5 分钟
   * 合计 25 分钟。若断档被计入会得到 205 分钟。
   */
  assert.ok(r.totalMinutes < 60, `断档不该计入（实际 ${r.totalMinutes} 分钟）`);
  assert.equal(r.totalMinutes, 25, '只累计有效间隔');
});

test('foldSleepSegments：空输入返回空结构且 isFlat', () => {
  const r = foldSleepSegments([]);
  assert.equal(r.segments.length, 0);
  assert.equal(r.totalMinutes, 0);
  assert.equal(r.isFlat, true);
  assert.equal(r.startLabel, null);
});

test('foldSleepSegments：样本太少时 isFlat，页面不画图', () => {
  const r = foldSleepSegments([{ stage: 'light', ts: T0 }]);
  assert.equal(r.isFlat, true, '只有一条样本不该画结构图');
});

test('foldSleepSegments：足够多的分段给出钟点标签', () => {
  const samples = [
    { stage: 'light', ts: T0 },
    { stage: 'deep', ts: T0 + 60 * MIN },
    { stage: 'rem', ts: T0 + 120 * MIN },
    { stage: 'light', ts: T0 + 180 * MIN },
    { stage: 'awake', ts: T0 + 240 * MIN },
  ];
  const r = foldSleepSegments(samples);
  assert.ok(r.startLabel, '应有入睡钟点');
  assert.ok(r.endLabel, '应有起床钟点');
  assert.match(r.startLabel!, /^\d{2}:\d{2}$/);
});

test('foldSleepSegments：只有总时长时 flatSleepStructure 不伪造分段', () => {
  const r = flatSleepStructure(376);
  assert.equal(r.totalMinutes, 376);
  assert.equal(r.segments.length, 0);
  assert.equal(r.isFlat, true);
  assert.equal(r.byStage[3], 0, '兜底不应编造深睡分钟数');
});

/* ------------------------------------------------------------------ */
/* 格式化                                                              */
/* ------------------------------------------------------------------ */

test('shortDuration：主卡用的紧凑写法', () => {
  assert.equal(shortDuration(376), '6h16');
  assert.equal(shortDuration(360), '6h');
  assert.equal(shortDuration(46), '46m');
  assert.equal(shortDuration(null), null);
  assert.equal(shortDuration(0), null);
  assert.equal(shortDuration(-5), null);
});

test('longDuration：副标题用的完整写法', () => {
  assert.equal(longDuration(376), '6 小时 16 分');
  assert.equal(longDuration(360), '6 小时');
  assert.equal(longDuration(46), '46 分');
  assert.equal(longDuration(null), null);
});

test('sleepVerdict：7–9 小时为正常区间', () => {
  assert.equal(sleepVerdict(376), 'low', '6h16 偏低');
  assert.equal(sleepVerdict(7 * 60), 'ok');
  assert.equal(sleepVerdict(8 * 60), 'ok');
  assert.equal(sleepVerdict(9 * 60), 'ok');
  assert.equal(sleepVerdict(10 * 60), 'high');
  assert.equal(sleepVerdict(null), null);
  assert.equal(sleepVerdict(0), null);
});
