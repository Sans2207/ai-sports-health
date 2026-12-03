/**
 * 运动历史聚合测试（周 / 月 / 年 / 总）
 *
 * 重点盯三件事：
 *  ① 边界日算哪一桶（周日 23:00 属于本周；月末最后一天属于本月）
 *  ② 空桶要补齐（柱状图不能缺格）
 *  ③ 平均心率不可加（必须是「有值的那些记录」的平均，不是加起来）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  bucketByPeriod,
  filterByRange,
  groupWorkoutsByMonth,
  groupWorkoutsBySportType,
  periodRange,
  periodRangeLabel,
  summarizeWorkouts,
  UNKNOWN_SPORT_TYPE,
  workoutsInPeriod,
} from '../src/index.ts';

/** 一条记录（只需 startAt + 若干聚合字段） */
function w(startAt: string, extra: Record<string, number | null> = {}) {
  return {
    startAt: `${startAt}T07:30:00.000Z`,
    durationS: extra.durationS ?? 1800,
    calories: extra.calories ?? 200,
    distanceKm: extra.distanceKm ?? null,
    trainLoad: extra.trainLoad ?? 50,
    volumeKg: extra.volumeKg ?? 0,
    avgHr: extra.avgHr ?? null,
  };
}

// 2026-10-16 是周五；本周一 = 2026-10-12，周日 = 2026-10-18
const TODAY = '2026-10-16';

test('汇总：各项可加，平均心率取「有值记录」的平均', () => {
  const totals = summarizeWorkouts([
    w('2026-10-12', { durationS: 3600, calories: 300, distanceKm: 5, trainLoad: 80, volumeKg: 1000, avgHr: 140 }),
    w('2026-10-13', { durationS: 1800, calories: 150, distanceKm: null, trainLoad: 40, volumeKg: 0, avgHr: 120 }),
    w('2026-10-14', { durationS: 1200, calories: 100, distanceKm: 0, trainLoad: 20, volumeKg: 500, avgHr: null }),
  ]);

  assert.equal(totals.count, 3);
  assert.equal(totals.durationS, 6600);
  assert.equal(totals.calories, 550);
  assert.equal(totals.distanceKm, 5);
  assert.equal(totals.trainLoad, 140);
  assert.equal(totals.volumeKg, 1500);
  // (140 + 120) / 2 —— 那条 null 不参与
  assert.equal(totals.avgHr, 130);
});

test('空列表：不炸，计数 0、平均心率 null', () => {
  const totals = summarizeWorkouts([]);
  assert.equal(totals.count, 0);
  assert.equal(totals.durationS, 0);
  assert.equal(totals.avgHr, null);
});

test('周的区间是周一到周日（含），不受「今天」是周几影响', () => {
  const range = periodRange('week', TODAY);
  assert.deepEqual(range, { from: '2026-10-12', to: '2026-10-18' });
  assert.equal(periodRangeLabel('week', range), '10月12日 – 10月18日');
});

test('月的区间是整月；年的区间是整年', () => {
  assert.deepEqual(periodRange('month', '2026-10-16'), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(periodRange('month', '2026-02-10'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(periodRange('year', TODAY), { from: '2026-01-01', to: '2026-12-31' });
  assert.equal(periodRangeLabel('month', { from: '2026-10-01', to: '2026-10-31' }), '2026年10月');
  assert.equal(periodRangeLabel('year', { from: '2026-01-01', to: '2026-12-31' }), '2026年');
});

test('「总」的区间是数据自身的跨度，没有数据时退化为今天', () => {
  const range = periodRange('all', TODAY, [w('2026-10-14'), w('2025-11-03'), w('2026-01-20')]);
  assert.deepEqual(range, { from: '2025-11-03', to: '2026-10-14' });
  assert.equal(periodRangeLabel('all', range), '2025-11 – 2026-10');

  const empty = periodRange('all', TODAY, []);
  assert.deepEqual(empty, { from: TODAY, to: TODAY });
});

test('边界日：周日 23:00 属于本周，周一 00:00 也属于本周', () => {
  const list = [
    w('2026-10-12', { calories: 100 }), // 周一（边界左）
    w('2026-10-18', { calories: 200 }), // 周日（边界右）
    w('2026-10-11', { calories: 400 }), // 上周日 → 不该进
    w('2026-10-19', { calories: 400 }), // 下周一 → 不该进
  ];
  const inWeek = workoutsInPeriod(list, 'week', TODAY);
  assert.equal(inWeek.length, 2);
  assert.equal(summarizeWorkouts(inWeek).calories, 300);
});

test('月末 / 月初的边界：10-31 属于 10 月，11-01 不属于', () => {
  const list = [w('2026-10-01'), w('2026-10-31'), w('2026-09-30'), w('2026-11-01')];
  const inMonth = workoutsInPeriod(list, 'month', '2026-10-16');
  assert.equal(inMonth.length, 2);
  assert.deepEqual(
    inMonth.map((x) => x.startAt.slice(0, 10)),
    ['2026-10-01', '2026-10-31'],
  );
});

test('周视图按天分桶：固定 7 格，没练的那天是 0 而不是缺格', () => {
  const buckets = bucketByPeriod(
    [w('2026-10-12', { durationS: 3600, calories: 300 }), w('2026-10-16', { durationS: 1800, calories: 150 })],
    'week',
    TODAY,
  );

  assert.equal(buckets.length, 7);
  assert.deepEqual(
    buckets.map((b) => b.key),
    ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'],
  );
  assert.deepEqual(
    buckets.map((b) => b.totals.durationS),
    [3600, 0, 0, 0, 1800, 0, 0],
  );
  assert.equal(buckets[0]!.totals.calories, 300);
  assert.equal(buckets[1]!.totals.count, 0);
  // 轴的标签用周几
  assert.equal(buckets[0]!.label, '一');
  assert.equal(buckets[0]!.detail, '10月12日 周一');
});

test('月视图按天分桶：格数 = 当月天数（闰年 2 月为 29）', () => {
  const october = bucketByPeriod([], 'month', '2026-10-16');
  assert.equal(october.length, 31);

  const february = bucketByPeriod([], 'month', '2028-02-10'); // 2028 是闰年
  assert.equal(february.length, 29);

  const februaryNormal = bucketByPeriod([], 'month', '2026-02-10');
  assert.equal(februaryNormal.length, 28);
});

test('年视图按月分桶：12 格，标签「1月…12月」', () => {
  const buckets = bucketByPeriod([w('2026-03-05', { calories: 500 }), w('2026-03-20', { calories: 100 })], 'year', TODAY);
  assert.equal(buckets.length, 12);
  assert.equal(buckets[0]!.key, '2026-01');
  assert.equal(buckets[0]!.label, '1月');
  assert.equal(buckets[11]!.key, '2026-12');
  // 三月两根合并成一根
  assert.equal(buckets[2]!.totals.count, 2);
  assert.equal(buckets[2]!.totals.calories, 600);
  assert.equal(buckets[3]!.totals.count, 0);
});

test('总视图按年分桶：只覆盖数据跨度里的年份', () => {
  const buckets = bucketByPeriod(
    [w('2025-11-03'), w('2026-01-20'), w('2026-10-14'), w('2026-10-15')],
    'all',
    TODAY,
  );
  assert.deepEqual(
    buckets.map((b) => b.key),
    ['2025', '2026'],
  );
  assert.equal(buckets[0]!.label, '2025年');
  assert.equal(buckets[0]!.totals.count, 1);
  assert.equal(buckets[1]!.totals.count, 3);
});

test('分桶里的平均心率是「该桶内有值记录」的平均', () => {
  const buckets = bucketByPeriod(
    [
      w('2026-10-12', { avgHr: 150 }),
      w('2026-10-12', { avgHr: 110 }),
      w('2026-10-13', { avgHr: 160 }),
      w('2026-10-14', { avgHr: null }),
    ],
    'week',
    TODAY,
  );
  assert.equal(buckets[0]!.totals.avgHr, 130); // (150+110)/2
  assert.equal(buckets[1]!.totals.avgHr, 160);
  assert.equal(buckets[2]!.totals.avgHr, null); // 有记录但都没有心率
});

test('filterByRange 含首尾', () => {
  const list = [w('2026-10-01'), w('2026-10-15'), w('2026-10-16'), w('2026-10-17')];
  const inside = filterByRange(list, { from: '2026-10-01', to: '2026-10-16' });
  assert.equal(inside.length, 3);
});

test('按月分组：新的月份在前，组内保持传入顺序（倒序）', () => {
  const groups = groupWorkoutsByMonth([
    w('2026-10-15'),
    w('2026-10-02'),
    w('2026-09-28'),
    w('2025-12-31'),
  ]);

  assert.deepEqual(
    groups.map((g) => g.key),
    ['2026-10', '2026-09', '2025-12'],
  );
  assert.equal(groups[0]!.label, '2026年10月');
  assert.equal(groups[0]!.items.length, 2);
  assert.equal(groups[0]!.items[0]!.startAt.slice(0, 10), '2026-10-15');
  assert.equal(groups[0]!.totals.count, 2);
  assert.equal(groups[2]!.label, '2025年12月');
});

test('分组时空列表返回空数组', () => {
  assert.deepEqual(groupWorkoutsByMonth([]), []);
});

/* ------------------------------------------------------------------ */
/* 按运动类型分类统计                                                    */
/* ------------------------------------------------------------------ */

/** 带类型码的记录（分类统计用） */
function s(sportType: string | undefined, startAt: string, extra: Record<string, number | null> = {}) {
  return { ...w(startAt, extra), sportType };
}

test('按类型分组：各类型独立汇总，时长与次数占比之和为 1', () => {
  const groups = groupWorkoutsBySportType([
    s('strength_training', '2026-10-12', { durationS: 3600, calories: 300 }),
    s('strength_training', '2026-10-14', { durationS: 1800, calories: 150 }),
    s('outdoor_run', '2026-10-13', { durationS: 1800, calories: 200, distanceKm: 5 }),
  ]);

  assert.equal(groups.length, 2);
  // 按总时长降序：力量 5400 > 跑步 1800
  assert.equal(groups[0]!.sportType, 'strength_training');
  assert.equal(groups[0]!.totals.durationS, 5400);
  assert.equal(groups[0]!.totals.count, 2);
  assert.equal(groups[0]!.totals.calories, 450);

  assert.equal(groups[1]!.sportType, 'outdoor_run');
  assert.equal(groups[1]!.totals.durationS, 1800);
  assert.equal(groups[1]!.totals.distanceKm, 5);

  // 占比：力量 5400/7200 = 0.75，跑步 0.25
  assert.equal(groups[0]!.durationShare, 0.75);
  assert.equal(groups[1]!.durationShare, 0.25);
  assert.equal(groups[0]!.countShare, 2 / 3);
  assert.equal(groups[1]!.countShare, 1 / 3);

  const sum = groups.reduce((acc, g) => acc + g.durationShare, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, '时长占比之和应为 1');
});

test('按类型分组：时长全为 0 时占比是 0 而不是 NaN', () => {
  const groups = groupWorkoutsBySportType([
    s('strength_training', '2026-10-12', { durationS: 0 }),
    s('outdoor_run', '2026-10-13', { durationS: 0 }),
  ]);

  assert.equal(groups.length, 2);
  for (const g of groups) {
    assert.equal(g.durationShare, 0);
    assert.ok(!Number.isNaN(g.durationShare), '不能出现 NaN');
  }
  assert.equal(groups[0]!.countShare, 0.5);
});

test('按类型分组：缺 sportType 或空字符串归到同一个「未分类」桶', () => {
  const groups = groupWorkoutsBySportType([
    s('strength_training', '2026-10-12'),
    s(undefined, '2026-10-13'),
    s('', '2026-10-14'),
  ]);

  const unknown = groups.find((g) => g.sportType === UNKNOWN_SPORT_TYPE);
  assert.ok(unknown, '应存在未分类桶');
  assert.equal(unknown!.totals.count, 2, 'undefined 与空串应合并进同一个桶');
});

test('按类型分组：firstAt / lastAt 与传入顺序无关（内部按时间升序）', () => {
  const groups = groupWorkoutsBySportType([
    // 故意打乱顺序，最新的一条放最前
    s('outdoor_run', '2026-10-18', { durationS: 1800 }),
    s('outdoor_run', '2026-10-12', { durationS: 1800 }),
    s('outdoor_run', '2026-10-15', { durationS: 1800 }),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.firstAt!.slice(0, 10), '2026-10-12');
  assert.equal(groups[0]!.lastAt!.slice(0, 10), '2026-10-18');
  assert.equal(groups[0]!.items[0]!.startAt.slice(0, 10), '2026-10-12');
});

test('按类型分组：空列表返回空数组', () => {
  assert.deepEqual(groupWorkoutsBySportType([]), []);
});
