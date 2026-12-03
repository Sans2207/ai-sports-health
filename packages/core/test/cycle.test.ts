/**
 * 经期预测测试（规格 F3）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CYCLE_DEFAULTS,
  cyclePhaseAdvice,
  extractCycleLengths,
  median,
  predictCycle,
  shouldRemindCycle,
  summarizeCycleLog,
} from '../src/index.ts';

/** 3 个完整 28 天周期 */
const HISTORY = [
  { startDate: '2026-01-01', endDate: '2026-01-05' },
  { startDate: '2026-01-29', endDate: '2026-02-02' },
  { startDate: '2026-02-26', endDate: '2026-03-02' },
  { startDate: '2026-03-26', endDate: '2026-03-30' },
];

test('周期长度提取：过滤生理上不可能的区间', () => {
  const lengths = extractCycleLengths(HISTORY);
  assert.deepEqual(lengths, [28, 28, 28]);

  // 间隔 5 天（重复录入）与 90 天（漏记）都会被丢弃
  const noisy = extractCycleLengths([
    { startDate: '2026-01-01' },
    { startDate: '2026-01-06' },
    { startDate: '2026-04-06' },
    { startDate: '2026-05-04' },
  ]);
  assert.deepEqual(noisy, [28]);
});

test('中位数', () => {
  assert.equal(median([28, 30, 26]), 28);
  assert.equal(median([28, 30, 26, 32]), 29);
  assert.equal(median([]), 0);
});

test('预测：下次经期 / 排卵日 / 易孕期', () => {
  const p = predictCycle(HISTORY, '2026-03-30');

  assert.equal(p.avgCycleLength, 28);
  assert.equal(p.source, 'history');
  assert.equal(p.validCycles, 3);
  assert.equal(p.confidence, 'medium'); // 3 个周期
  assert.equal(p.lastStart, '2026-03-26');
  assert.equal(p.nextStart, '2026-04-23'); // 03-26 + 28
  assert.equal(p.nextEnd, '2026-04-27'); // + 平均经期 5 天 − 1
  assert.equal(p.ovulation, '2026-04-09'); // 下次经期前 14 天
  assert.deepEqual(p.fertileWindow, { start: '2026-04-04', end: '2026-04-10' });
  assert.equal(p.avgPeriodLength, 5);
});

test('当前阶段判定：经期 / 卵泡期 / 排卵期 / 黄体期', () => {
  // 周期第 3 天 → 经期
  assert.equal(predictCycle(HISTORY, '2026-03-28').currentPhase, 'menstrual');
  // 周期第 8 天（04-02），距排卵 04-09 还有 7 天 → 卵泡期
  assert.equal(predictCycle(HISTORY, '2026-04-02').currentPhase, 'follicular');
  // 04-09 就是排卵日
  assert.equal(predictCycle(HISTORY, '2026-04-09').currentPhase, 'ovulation');
  // 04-15 已过排卵 → 黄体期
  assert.equal(predictCycle(HISTORY, '2026-04-15').currentPhase, 'luteal');
});

test('距下次经期的天数（负数表示已超过预测日）', () => {
  assert.equal(predictCycle(HISTORY, '2026-03-30').daysUntilNext, 24);
  assert.equal(predictCycle(HISTORY, '2026-04-25').daysUntilNext, -2);
});

test('无历史记录时用默认 28 天并给出低可信度提示', () => {
  const p = predictCycle([], '2026-10-14');
  assert.equal(p.source, 'default');
  assert.equal(p.avgCycleLength, CYCLE_DEFAULTS.cycleLength);
  assert.equal(p.confidence, 'low');
  assert.equal(p.nextStart, null);
  assert.equal(p.currentPhase, 'unknown');
  assert.match(p.note, /还没有经期记录/);
  assert.ok(p.disclaimer.includes('不构成医疗建议'));
});

test('6 个以上周期给出高可信度', () => {
  const many = Array.from({ length: 7 }, (_, i) => ({
    startDate: `2026-0${i < 1 ? 1 : 1}-${String(1 + i * 28).padStart(2, '0')}`,
  }));
  // 直接用连续日期构造更稳
  const history = [
    { startDate: '2026-01-01' },
    { startDate: '2026-01-29' },
    { startDate: '2026-02-26' },
    { startDate: '2026-03-26' },
    { startDate: '2026-04-23' },
    { startDate: '2026-05-21' },
    { startDate: '2026-06-18' },
  ];
  assert.equal(many.length, 7);
  assert.equal(predictCycle(history, '2026-06-20').confidence, 'high');
});

test('经期前 2 天提醒', () => {
  const near = predictCycle(HISTORY, '2026-04-21');
  assert.equal(near.daysUntilNext, 2);
  assert.equal(shouldRemindCycle(near), true);

  const far = predictCycle(HISTORY, '2026-04-01');
  assert.equal(shouldRemindCycle(far), false);
});

test('阶段联动建议：经期与黄体期建议降强度', () => {
  assert.equal(cyclePhaseAdvice('menstrual').trainingLevel, 'light');
  assert.equal(cyclePhaseAdvice('luteal').trainingLevel, 'moderate');
  assert.equal(cyclePhaseAdvice('follicular').trainingLevel, 'hard');
  assert.match(cyclePhaseAdvice('menstrual').trainingTip, /降低强度/);
});

test('经期记录摘要', () => {
  const s = summarizeCycleLog({
    startDate: '2026-03-26',
    endDate: '2026-03-30',
    flow: 'medium',
    symptoms: ['腹痛'],
    temperature: 36.5,
  });
  assert.equal(s.durationDays, 5);
  assert.deepEqual(s.symptoms, ['腹痛']);
  assert.equal(s.temperature, 36.5);

  const open = summarizeCycleLog({ startDate: '2026-03-26' });
  assert.equal(open.durationDays, null);
});
