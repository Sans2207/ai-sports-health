/**
 * 训练模块测试（规格 A2 / A3 / A4 / A5）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  brzycki,
  buildLoadSeries,
  buildStrengthCurve,
  calcAcwr,
  entryVolume,
  epley,
  estimateOneRm,
  findNewRecords,
  formatDuration,
  formatVolume,
  computePersonalRecords,
  recommendedIntensity,
  sessionVolume,
  setVolume,
  suggestDailyIntensity,
  suggestProgression,
  summarizeLastPerformance,
  volumeByExercise,
  weeklyVolume,
} from '../src/index.ts';
import type { WorkoutForStats } from '../src/domain/types.ts';

/* ----------------------------- 1RM ----------------------------- */

test('1RM · Brzycki w × 36 / (37 − r)', () => {
  assert.equal(brzycki(100, 5), 112.5); // 3600 / 32
  assert.equal(brzycki(100, 1), 100); // 单次即本身
  assert.equal(brzycki(100, 37), null); // 分母 0，无意义
});

test('1RM · Epley w × (1 + r / 30)', () => {
  assert.ok(Math.abs(epley(100, 5)! - 116.6667) < 0.001);
  assert.equal(epley(100, 1), 100);
});

test('1RM · 默认取两式平均', () => {
  const v = estimateOneRm(100, 5);
  assert.equal(v, Math.round(((112.5 + 116.6667) / 2) * 10) / 10); // 114.6
  assert.equal(estimateOneRm(100, 5, 'brzycki'), 112.5);
  assert.equal(estimateOneRm(100, 5, 'epley'), 116.7);
});

test('强度对照表（取不超过目标次数的最近档位，偏保守）', () => {
  assert.equal(recommendedIntensity(4), 90);
  assert.equal(recommendedIntensity(5), 85); // 表里没有 5 次档，落到 6 次档 85%
  assert.equal(recommendedIntensity(8), 80);
  assert.equal(recommendedIntensity(30), 60);
});

/* ----------------------------- 容量 ----------------------------- */

test('训练容量 = Σ(重量 × 次数)，热身组不计入', () => {
  assert.equal(setVolume({ setIndex: 1, weightKg: 100, reps: 5 }), 500);
  assert.equal(setVolume({ setIndex: 1, weightKg: 100, reps: 5, isWarmup: true }), 0);

  const session: WorkoutForStats = {
    sportType: 'strength_training',
    startAt: '2026-10-01T10:00:00+08:00',
    entries: [
      {
        exerciseId: 1,
        exerciseName: '卧推',
        sets: [
          { setIndex: 1, weightKg: 60, reps: 10, isWarmup: true },
          { setIndex: 2, weightKg: 100, reps: 5 },
          { setIndex: 3, weightKg: 100, reps: 5 },
        ],
      },
    ],
  };

  assert.equal(entryVolume(session.entries![0]!), 1000);
  assert.equal(sessionVolume(session), 1000);
  assert.equal(formatVolume(1000), '1 t');
  assert.equal(formatVolume(850), '850 kg');
  assert.equal(formatVolume(850, 't'), '0.85 t');
});

test('按动作汇总容量', () => {
  const sessions: WorkoutForStats[] = [
    {
      sportType: 'strength_training',
      startAt: '2026-10-01T10:00:00+08:00',
      entries: [
        { exerciseId: 1, exerciseName: '卧推', sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] },
        { exerciseId: 2, exerciseName: '深蹲', sets: [{ setIndex: 1, weightKg: 120, reps: 5 }] },
      ],
    },
    {
      sportType: 'strength_training',
      startAt: '2026-10-03T10:00:00+08:00',
      entries: [{ exerciseId: 1, exerciseName: '卧推', sets: [{ setIndex: 1, weightKg: 105, reps: 5 }] }],
    },
  ];

  const rows = volumeByExercise(sessions);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.exerciseName, '卧推'); // 500 + 525 = 1025
  assert.equal(rows[0]!.volumeKg, 1025);
  assert.equal(rows[1]!.exerciseName, '深蹲'); // 600
  assert.equal(rows[1]!.volumeKg, 600);
  assert.equal(rows[0]!.topWeightKg, 105);
});

test('按周聚合容量', () => {
  const sessions: WorkoutForStats[] = [
    { sportType: 'strength_training', startAt: '2026-10-01T10:00:00+08:00', entries: [{ exerciseId: 1, sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] }] },
    { sportType: 'strength_training', startAt: '2026-10-02T10:00:00+08:00', entries: [{ exerciseId: 1, sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] }] },
    { sportType: 'strength_training', startAt: '2026-10-03T10:00:00+08:00', entries: [{ exerciseId: 1, sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] }] },
    // 下一周（10-05 周一）
    { sportType: 'strength_training', startAt: '2026-10-06T10:00:00+08:00', entries: [{ exerciseId: 1, sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] }] },
  ];

  const weeks = weeklyVolume(sessions);
  // 10-01/02/03 同属「9-28 那周」；10-06 属「10-05 那周」
  assert.equal(weeks.length, 2);
  assert.equal(weeks[0]!.weekStart, '2026-09-28');
  assert.equal(weeks[0]!.sessions, 3);
  assert.equal(weeks[0]!.volumeKg, 1500);
  assert.equal(weeks[1]!.weekStart, '2026-10-05');
});

test('时长格式化三种风格', () => {
  assert.equal(formatDuration(4980), '1:23:00');
  assert.equal(formatDuration(300), '5:00');
  assert.equal(formatDuration(4980, 'short'), '1h23m');
  assert.equal(formatDuration(4980, 'long'), '1 小时 23 分');
  assert.equal(formatDuration(0), '0:00');
});

/* ----------------------------- ACWR ----------------------------- */

function makeSessions(days: number, loadPerDay: number, startDate = '2026-09-17'): WorkoutForStats[] {
  const out: WorkoutForStats[] = [];
  const base = new Date(`${startDate}T10:00:00+08:00`);
  for (let i = 0; i < days; i++) {
    const d = new Date(base.getTime() + i * 86400000);
    out.push({ id: i + 1, sportType: 'strength_training', startAt: d.toISOString(), trainLoad: loadPerDay });
  }
  return out;
}

test('ACWR · 负荷恒定时比值 ≈ 1，落在安全区间', () => {
  const sessions = makeSessions(28, 100);
  const series = buildLoadSeries(sessions, '2026-10-14', 28);
  const acwr = calcAcwr(series, '2026-10-14');

  assert.equal(acwr.acute, 100);
  assert.equal(acwr.chronic, 100);
  assert.equal(acwr.ratio, 1);
  assert.equal(acwr.zone, 'optimal');
  assert.equal(acwr.enoughData, true);
});

test('ACWR · 负荷突然翻倍 → 进入风险区', () => {
  // 前 21 天 100，后 7 天 300
  const sessions = [...makeSessions(21, 100, '2026-09-17'), ...makeSessions(7, 300, '2026-10-08')];
  const series = buildLoadSeries(sessions, '2026-10-14', 28);
  const acwr = calcAcwr(series, '2026-10-14');

  assert.ok(acwr.ratio! > 1.3);
  assert.ok(acwr.zone === 'danger' || acwr.zone === 'caution');
});

test('ACWR · 数据不足时明确标注', () => {
  const sessions = makeSessions(2, 100, '2026-10-13');
  const series = buildLoadSeries(sessions, '2026-10-14', 28);
  const acwr = calcAcwr(series, '2026-10-14');

  assert.equal(acwr.enoughData, false);
  assert.equal(acwr.zone, 'insufficient');
});

test('负荷兜底口径：无 train_load 时用 kcal，再退到时长估算', () => {
  const kcalSession: WorkoutForStats = { sportType: 'cycling', startAt: '2026-10-14T10:00:00+08:00', calories: 420 };
  const durationSession: WorkoutForStats = { sportType: 'yoga', startAt: '2026-10-14T10:00:00+08:00', durationS: 1800 };

  const seriesKcal = buildLoadSeries([kcalSession], '2026-10-14', 7);
  assert.equal(seriesKcal[6]!.load, 420);

  const seriesDuration = buildLoadSeries([durationSession], '2026-10-14', 7);
  assert.equal(seriesDuration[6]!.load, 150); // 30min × 5
});

test('今日建议强度会因睡眠不足降档', () => {
  const series = buildLoadSeries(makeSessions(28, 100), '2026-10-14', 28);
  const acwr = calcAcwr(series, '2026-10-14');

  const normal = suggestDailyIntensity({ acwr });
  assert.equal(normal.level, 'moderate');

  const tired = suggestDailyIntensity({ acwr, sleepMin: 300 });
  assert.equal(tired.level, 'light');
  assert.ok(tired.reasons.some((r) => r.includes('睡眠')));

  const risk = suggestDailyIntensity({
    acwr: { ...acwr, zone: 'danger', ratio: 1.8 },
  });
  assert.equal(risk.level, 'rest');
});

/* --------------------------- 训练递进 --------------------------- */

test('递进 · 加重型：重量 +step，次数不变', () => {
  const s = suggestProgression(
    { weightKg: 100, reps: 8, completedSets: 3 },
    { type: 'weight', step: 2.5 },
    3,
  );
  assert.equal(s.weightKg, 102.5);
  assert.equal(s.reps, 8);
  assert.equal(s.change, 'weight');
});

test('递进 · 次数型：未到上限先加次数，到上限后加重并重置', () => {
  const next = suggestProgression(
    { weightKg: 60, reps: 8, completedSets: 3 },
    { type: 'reps', step: 1, maxReps: 12, minReps: 8 },
    3,
  );
  assert.equal(next.change, 'reps');
  assert.equal(next.reps, 9);
  assert.equal(next.weightKg, 60);

  const overflow = suggestProgression(
    { weightKg: 60, reps: 12, completedSets: 3 },
    { type: 'reps', step: 1, maxReps: 12, minReps: 8 },
    3,
  );
  assert.equal(overflow.change, 'weight');
  assert.equal(overflow.weightKg, 61);
  assert.equal(overflow.reps, 8);
});

test('递进 · RIR 型：先逼近力竭，到 0 后加重并复位', () => {
  const next = suggestProgression({ weightKg: 80, reps: 6, rir: 2 }, { type: 'rir', step: 1 });
  assert.equal(next.change, 'rir');
  assert.equal(next.rir, 1);

  const overflow = suggestProgression({ weightKg: 80, reps: 6, rir: 0 }, { type: 'rir', step: 1 });
  assert.equal(overflow.change, 'weight');
  assert.equal(overflow.weightKg, 81); // step = 1kg
  assert.equal(overflow.rir, 2);
});

test('递进 · 上次未完成组数时不递进', () => {
  const s = suggestProgression(
    { weightKg: 100, reps: 8, completedSets: 2 },
    { type: 'weight', step: 2.5 },
    3,
  );
  assert.equal(s.change, 'none');
  assert.equal(s.weightKg, 100);
  assert.match(s.reason, /2\/3 组/);
});

test('递进 · 降载周期重量 −10%', () => {
  const s = suggestProgression({ weightKg: 100, reps: 8 }, { type: 'weight', step: 2.5, deload: true });
  assert.equal(s.change, 'deload');
  assert.equal(s.weightKg, 90);
});

test('递进 · 重量受器械上限约束', () => {
  const s = suggestProgression({ weightKg: 100, reps: 8 }, { type: 'weight', step: 5, maxWeightKg: 100 });
  assert.equal(s.weightKg, 100);
  assert.match(s.reason, /器械上限/);
});

test('从组记录折叠出「上次表现」', () => {
  const last = summarizeLastPerformance([
    { weightKg: 60, reps: 10, isWarmup: true },
    { weightKg: 100, reps: 5, rir: 2 },
    { weightKg: 95, reps: 6, rir: 1 },
  ]);
  assert.equal(last!.weightKg, 100);
  assert.equal(last!.reps, 5);
  assert.equal(last!.completedSets, 2);

  assert.equal(summarizeLastPerformance([{ weightKg: 40, reps: 10, isWarmup: true }]), null);
});

/* ----------------------------- PR ----------------------------- */

const PR_SESSIONS: WorkoutForStats[] = [
  {
    id: 1,
    sportType: 'strength_training',
    startAt: '2026-09-01T10:00:00+08:00',
    entries: [{ exerciseId: 1, exerciseName: '卧推', sets: [{ setIndex: 1, weightKg: 100, reps: 5 }] }],
  },
  {
    id: 2,
    sportType: 'strength_training',
    startAt: '2026-09-15T10:00:00+08:00',
    entries: [{ exerciseId: 1, exerciseName: '卧推', sets: [{ setIndex: 1, weightKg: 105, reps: 5 }] }],
  },
  {
    id: 3,
    sportType: 'outdoor_running',
    startAt: '2026-09-20T07:00:00+08:00',
    distanceKm: 10,
    durationS: 3300, // 5:30/km
  },
  {
    id: 4,
    sportType: 'outdoor_running',
    startAt: '2026-10-01T07:00:00+08:00',
    distanceKm: 12,
    durationS: 3600, // 5:00/km
  },
];

test('个人纪录 · 力量类按动作追踪最大重量与 1RM', () => {
  const records = computePersonalRecords(PR_SESSIONS);
  const maxWeight = records.find((r) => r.type === 'max_weight' && r.exerciseId === 1)!;
  assert.equal(maxWeight.value, 105);

  const oneRm = records.find((r) => r.type === '1rm' && r.exerciseId === 1)!;
  assert.ok(oneRm.value > 105);
});

test('个人纪录 · 有氧类追踪最长距离与最快配速', () => {
  const records = computePersonalRecords(PR_SESSIONS);
  assert.equal(records.find((r) => r.type === 'longest_distance')!.value, 12);
  // 5:00/km 更快 → 300 秒
  assert.equal(records.find((r) => r.type === 'best_pace')!.value, 300);
});

test('个人纪录 · 无效距离不产生配速纪录', () => {
  const records = computePersonalRecords([
    { id: 9, sportType: 'walking', startAt: '2026-10-10T10:00:00+08:00', distanceKm: 0.3, durationS: 300 },
  ]);
  assert.equal(records.some((r) => r.type === 'best_pace'), false);
});

test('破纪录识别（首次建立纪录不算破纪录）', () => {
  // 前 3 次：最好距离 10km、最快配速 330s/km
  const prev = computePersonalRecords(PR_SESSIONS.slice(0, 3));
  // 第 4 次：12km、300s/km → 两项都破
  const next = computePersonalRecords(PR_SESSIONS);
  const broken = findNewRecords(prev, next);

  assert.ok(broken.some((r) => r.type === 'longest_distance'));
  assert.ok(broken.some((r) => r.type === 'best_pace'));

  // 同一份数据自我对比不应产生"新纪录"
  assert.equal(findNewRecords(next, next).length, 0);
});

test('力量曲线按日期取当天最高 1RM', () => {
  const curve = buildStrengthCurve(PR_SESSIONS, 1);
  assert.equal(curve.length, 2);
  assert.equal(curve[0]!.date, '2026-09-01');
  assert.ok(curve[1]!.oneRm > curve[0]!.oneRm);
});
