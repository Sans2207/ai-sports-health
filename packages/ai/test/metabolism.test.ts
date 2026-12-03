/**
 * 自适应代谢引擎（AME）工具测试
 *
 * 重点验证四件事：
 *  ① 工具真的能跑通（参数解析、返回值结构）；
 *  ② 伴侣可见性护栏生效——对方把身体数据设为 private 时 AI 必须读不到；
 *  ③ **未标定时不得把公式值当成实测值讲出去**——整个引擎最容易误导用户
 *     的地方，必须在工具层挡住；
 *  ④ 这些工具不走「预览 → confirm」写链路（只读 / 只重算派生缓存）。
 *
 * 返回形状说明：`executeTool` 返回的是 **GuardResult**，里面裹着工具自己的
 * `ToolResult`（{ ok, data?, message, denied? }）。所以访问实际数据要 `r.data.data`。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { calcBmr, predictMetabolicTrend } from '@ash/core';
import { executeTool, previewWrite, confirmToolCall } from '../src/guardrail.ts';
import { TOOL_COUNTS, getTool, isWriteTool, toolKind } from '../src/tools/index.ts';
import { createContext, createFakeRepo } from './fake-repo.ts';
import type { ToolContext, ToolResult, MetabolicSnapshot } from '../src/tools/types.ts';

/** 档案：用来派生公式 BMR，保证快照内部自洽 */
const PROFILE = { heightCm: 165, ageYears: 28, gender: 'female' as const } as const;

/** 解一层 GuardResult，拿到工具自己的 ToolResult */
async function run(
  tool: string,
  args: unknown,
  ctx: ToolContext,
): Promise<ToolResult<unknown>> {
  const r = await executeTool(tool, args, ctx);
  assert.equal(r.ok, true, `guard 层不应失败：${r.ok ? '' : r.error.message}`);
  return r.data as ToolResult<unknown>;
}

/** 已标定完成的快照（数值由 core 派生，保证内部自洽） */
function calibratedSnapshot(): MetabolicSnapshot {
  const weightKg = 58.4;
  const formulaBmrKcal = calcBmr({ ...PROFILE, weightKg }).value; // 1314
  const adaptedBmrKcal = 1310;
  // tomorrow 直接用 core 算——测试关注的是「工具接线是否一致」，
  // 公式本身的正确性由 core 的单测负责，这里不能自己再抄一遍。
  const tomorrow = predictMetabolicTrend({
    baseline: {
      adaptedBmrKcal,
      formulaBmrKcal,
      currentWeightKg: weightKg,
      trendKgPerWeek: -0.42,
      adaptationFactor: adaptedBmrKcal / formulaBmrKcal,
      activityFactor: 1.36,
      avgExerciseNetKcal: 180,
      calibrationConfidence: 0.82,
    },
    profile: { ...PROFILE, bodyFatPct: null },
    horizonDays: 1,
    inDeficit: true,
  })[0]!;

  return {
    modelVersion: 'ame-1.0.0',
    calibrated: true,
    calibrationReason: null,
    gender: 'female',
    ageYears: 28,
    heightCm: 165,
    bodyFatPct: null,
    referenceWeightKg: weightKg,
    restingHr: 56,
    maxHrRef: 186,
    formulaBmrKcal,
    adaptedBmrKcal,
    bmrSource: 'calibrated',
    measuredExpenditureKcal: 1990,
    adaptationFactor: Number((adaptedBmrKcal / formulaBmrKcal).toFixed(3)),
    activityFactor: 1.36,
    activityFactorSource: 'steps',
    avgExerciseNetKcal: 180,
    declaredActivityLevel: 'light',
    declaredActivityLabel: '轻度活动',
    trendKgPerWeek: -0.42,
    weightNoiseKg: 0.31,
    tomorrow: {
      predictedWeightKg: tomorrow.predictedWeightKg,
      predictedFormulaBmrKcal: tomorrow.predictedFormulaBmrKcal,
      predictedBmrKcal: tomorrow.predictedBmrKcal,
      bmrDeltaKcal: tomorrow.bmrDeltaKcal,
      bmrDeltaFromWeightKcal: 0,
      bmrDeltaFromAdaptationKcal: 0,
      predictedTdeeKcal: tomorrow.predictedTdeeKcal,
      predictedTdeeWithExerciseKcal: tomorrow.predictedTdeeWithExerciseKcal,
      expectedExerciseNetKcal: 180,
      confidence: 0.78,
      summary: '测试',
      notes: [],
    },
    dailyTargetKcal: 1643,
    formulaBasedTargetKcal: 1685,
    targetDeltaKcal: -42,
    goalType: 'cut',
    goalLabel: '减脂',
    strength: {
      level: 'intermediate',
      levelLabel: '中级',
      lifts: [],
      score: 0.5,
      leanMassRatio: 0.78,
      enoughData: true,
      summary: '中级',
      notes: [],
    },
    confidence: 0.82,
    confidenceLevel: 'high',
    dataDays: 28,
    weightPoints: 26,
    intakeDays: 27,
    intakeCoverage: 0.964,
    avgSteps: 9800,
    summary: '已标定',
    warnings: [],
    facts: ['a', 'b', 'c'],
  };
}

/** 未标定：公式值，measuredExpenditureKcal 为 null */
function uncalibratedSnapshot(): MetabolicSnapshot {
  return {
    ...calibratedSnapshot(),
    calibrated: false,
    calibrationReason: '饮食记录覆盖 40%，低于 60% 的门槛',
    bmrSource: 'formula',
    adaptedBmrKcal: 1376,
    measuredExpenditureKcal: null,
    adaptationFactor: 1,
    confidence: 0,
    confidenceLevel: 'low',
    tomorrow: null,
    facts: ['未标定'],
    warnings: ['饮食记录覆盖不足'],
  };
}

/** 对方把身体数据设为 private 的上下文 */
function partnerBodyPrivate(repo: ReturnType<typeof createFakeRepo>): ToolContext {
  return createContext({
    repo,
    partnerId: 2,
    partnerVisibility: {
      workout: 'private',
      body: 'private', // ← 关键：身体数据（含代谢）对对方不可见
      nutrition: 'partner',
      cycle: 'private',
      dishRequest: 'shared',
    },
  });
}

/** 对方把身体数据对伴侣开放的上下文 */
function partnerBodyOpen(repo: ReturnType<typeof createFakeRepo>): ToolContext {
  return createContext({
    repo,
    partnerId: 2,
    partnerVisibility: {
      workout: 'private',
      body: 'partner',
      nutrition: 'partner',
      cycle: 'private',
      dishRequest: 'shared',
    },
  });
}

/** 一份可用的运动记录请求 */
function exerciseEnergyRequest(): NonNullable<
  ReturnType<typeof createFakeRepo>['getExerciseEnergyRequest'] extends () => infer R
    ? R
    : never
> {
  return {
    weightKg: 70,
    workout: {
      id: 42,
      sportType: 'outdoor_running',
      startAt: '2026-10-15T07:00:00.000Z',
      durationS: 1800,
      avgHr: 155,
      maxHr: 178,
      distanceKm: 5,
      calories: 320,
      hrZones: { warmup: 120, fat_burn: 300, aerobic: 480, anaerobic: 200, extreme: 0 },
      volumeKg: 0,
      source: 'mifitness',
    },
    profile: {
      name: '测试',
      gender: 'male',
      heightCm: 175,
      weightKg: 70,
      bodyFatPct: null,
      ageYears: 30,
      activityLevel: 'moderate',
      goalType: 'maintain',
      targetWeightKg: null,
      aiMemory: {},
    },
    adaptedBmrKcal: 1700,
    restingHr: 58,
    maxHrRef: 190,
    personalFactor: null,
  };
}

/* ------------------------------------------------------------------ */
/* ① 注册与分类                                                        */
/* ------------------------------------------------------------------ */

test('AME 工具 · 4 个全部注册且都不是写工具', () => {
  assert.equal(TOOL_COUNTS.metabolism, 4);
  assert.equal(TOOL_COUNTS.total, 28);

  for (const name of [
    'get_metabolic_profile',
    'predict_metabolism',
    'explain_exercise_burn',
    'recalibrate_metabolism',
  ]) {
    assert.ok(getTool(name), `${name} 应已注册`);
    // 关键：AME 工具不需要预览确认卡片
    assert.equal(isWriteTool(name), false, `${name} 不应是写工具`);
    assert.notEqual(toolKind(name), 'write');
  }

  assert.equal(toolKind('get_metabolic_profile'), 'read');
  assert.equal(toolKind('predict_metabolism'), 'read');
  assert.equal(toolKind('explain_exercise_burn'), 'read');
  // recalibrate 名字像写操作，但只重算派生缓存，归为 generate
  assert.equal(toolKind('recalibrate_metabolism'), 'generate');
});

/* ------------------------------------------------------------------ */
/* ② get_metabolic_profile                                             */
/* ------------------------------------------------------------------ */

test('get_metabolic_profile · 返回标定结论并附口径说明', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: calibratedSnapshot() }) });
  const res = await run('get_metabolic_profile', {}, ctx);

  assert.equal(res.ok, true);
  const data = res.data as Record<string, unknown>;
  assert.equal(data.calibrated, true);
  assert.equal(data.adaptedBmrKcal, 1310);
  assert.equal(data.measuredExpenditureKcal, 1990);
  assert.match(String(data._口径说明), /实测数据标定/);
  assert.match(res.message, /实测总消耗 1990/);
});

test('get_metabolic_profile · 未标定时明确警告"不要把公式值当实测值"', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: uncalibratedSnapshot() }) });
  const res = await run('get_metabolic_profile', {}, ctx);

  assert.equal(res.ok, true);
  const data = res.data as Record<string, unknown>;
  assert.equal(data.calibrated, false);
  assert.equal(data.measuredExpenditureKcal, null, '未标定时不得给出"实测"消耗');
  assert.equal(data.adaptedBmrKcal, 1376, '未标定时返回的是公式值');
  assert.match(String(data._口径说明), /未完成自适应标定/);
  assert.match(String(data._口径说明), /不要把公式值说成实测值/);
  assert.match(res.message, /尚未完成自适应标定/);
});

test('get_metabolic_profile · 没快照时引导触发自动计算', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: null }) });
  const res = await run('get_metabolic_profile', {}, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.data, null);
  assert.match(res.message, /会自动计算/);
});

test('get_metabolic_profile · 未传 date 时回退到服务端今天', async () => {
  const ctx = createContext({
    repo: createFakeRepo({ metabolicSnapshot: calibratedSnapshot() }),
    today: '2026-10-16',
  });
  const res = await run('get_metabolic_profile', {}, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.message.includes('2026-10-16'), true, '消息应提到查询的日期');
});

test('get_metabolic_profile · 传了非法日期时参数校验失败', async () => {
  const ctx = createContext({ repo: createFakeRepo() });
  const r = await executeTool('get_metabolic_profile', { date: '2026/10/16' }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : r.error.code, 'invalid_args');
});

/* ------------------------------------------------------------------ */
/* ③ predict_metabolism                                                */
/* ------------------------------------------------------------------ */

test('predict_metabolism · 逐日预测首日与快照的明日预测一致', async () => {
  const snap = calibratedSnapshot();
  const ctx = createContext({
    repo: createFakeRepo({ metabolicSnapshot: snap }),
    today: '2026-10-16',
  });

  const res = await run('predict_metabolism', { days: 7 }, ctx);
  assert.equal(res.ok, true);

  const data = res.data as {
    forecast: Array<{ offsetDays: number; date: string; predictedBmrKcal: number }>;
    tomorrowBmrKcal: number | null;
  };
  assert.equal(data.forecast.length, 7);
  assert.equal(data.forecast[0]!.offsetDays, 1);
  assert.equal(data.forecast[0]!.date, '2026-10-17');
  // 明天与快照里已有的 tomorrow 结论必须一致，否则两条口径打架
  assert.equal(data.tomorrowBmrKcal, snap.tomorrow!.predictedBmrKcal);
  assert.equal(data.forecast[0]!.predictedBmrKcal, snap.tomorrow!.predictedBmrKcal);
});

test('predict_metabolism · days 超出 1~30 时参数校验失败', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: calibratedSnapshot() }) });
  const r = await executeTool('predict_metabolism', { days: 999 }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : r.error.code, 'invalid_args');

  const r0 = await executeTool('predict_metabolism', { days: 0 }, ctx);
  assert.equal(r0.ok, false);
});

test('predict_metabolism · 没快照时不硬算', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: null }) });
  const res = await run('predict_metabolism', { days: 3 }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.data, null);
  assert.match(res.message, /无法预测/);
});

/* ------------------------------------------------------------------ */
/* ④ explain_exercise_burn                                            */
/* ------------------------------------------------------------------ */

test('explain_exercise_burn · 返回多模型对照与净/总消耗', async () => {
  const ctx = createContext({
    repo: createFakeRepo({ exerciseEnergyRequest: exerciseEnergyRequest() }),
  });

  const res = await run('explain_exercise_burn', { workoutId: 42 }, ctx);
  assert.equal(res.ok, true);

  const data = res.data as {
    workout: { sportLabel: string; source: string };
    deviceReportedKcal: number | null;
    deviceVsModelRatio: number | null;
    result: {
      netKcal: number;
      grossKcal: number;
      models: Array<{ model: string; available: boolean; weight: number }>;
      primaryModel: string;
      confidence: number;
      summary: string;
    };
  };

  assert.equal(data.workout.sportLabel, '户外跑');
  assert.equal(data.workout.source, 'mifitness');
  assert.equal(data.deviceReportedKcal, 320);
  assert.ok(data.deviceVsModelRatio != null && data.deviceVsModelRatio > 0);
  assert.ok(data.result.netKcal > 0, '应给出正的净消耗');
  assert.ok(data.result.netKcal < data.result.grossKcal, '净消耗应小于总消耗');
  assert.ok(data.result.confidence > 0, '有心率+静息心率时置信度应大于 0');
  // 心率 + 静息心率齐备 → 应能推出摄氧量并启用最强的模型
  assert.equal(data.result.primaryModel, 'keytel_vo2max');
  assert.match(res.message, /Keytel 心率\+摄氧量法/);
});

test('explain_exercise_burn · 设备值明显高于模型时给出解释通道', async () => {
  const req = exerciseEnergyRequest();
  // 把手表报的一次中等强度跑步吹到 900 kcal
  req.workout.calories = 900;
  req.workout.durationS = 1800;

  const ctx = createContext({ repo: createFakeRepo({ exerciseEnergyRequest: req }) });
  const res = await run('explain_exercise_burn', { workoutId: 42 }, ctx);
  const data = res.data as { deviceVsModelRatio: number | null };

  assert.ok(
    data.deviceVsModelRatio != null && data.deviceVsModelRatio > 2,
    `ratio 应明显大于 2，实得 ${data.deviceVsModelRatio}`,
  );
});

test('explain_exercise_burn · 没这条运动记录时明确说明', async () => {
  const ctx = createContext({ repo: createFakeRepo({ exerciseEnergyRequest: null }) });
  const res = await run('explain_exercise_burn', { workoutId: 999 }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.data, null);
  assert.match(res.message, /没找到 ID 为 999/);
});

test('explain_exercise_burn · workoutId 必须为正整数', async () => {
  const ctx = createContext({ repo: createFakeRepo() });
  for (const bad of [-1, 0, 1.5]) {
    const r = await executeTool('explain_exercise_burn', { workoutId: bad }, ctx);
    assert.equal(r.ok, false, `workoutId=${bad} 应校验失败`);
  }
});

/* ------------------------------------------------------------------ */
/* ⑤ recalibrate_metabolism                                            */
/* ------------------------------------------------------------------ */

test('recalibrate_metabolism · 触发重算并返回新结论', async () => {
  const recomputeLog: Array<{ userId: number; date: string }> = [];
  const ctx = createContext({
    repo: createFakeRepo({
      metabolicSnapshot: uncalibratedSnapshot(),
      recomputedSnapshot: calibratedSnapshot(),
      recomputeLog,
    }),
    userId: 7,
    today: '2026-10-16',
  });

  const res = await run('recalibrate_metabolism', {}, ctx);

  assert.equal(res.ok, true);
  // 必须真的调用了数据层的重算，并把 userId / 日期传对
  assert.deepEqual(recomputeLog, [{ userId: 7, date: '2026-10-16' }]);
  const data = res.data as MetabolicSnapshot;
  assert.equal(data.calibrated, true);
  assert.equal(data.adaptedBmrKcal, 1310);
  assert.match(res.message, /已重算/);
});

test('recalibrate_metabolism · 重算后仍数据不足时如实告知', async () => {
  const ctx = createContext({ repo: createFakeRepo({ recomputedSnapshot: uncalibratedSnapshot() }) });
  const res = await run('recalibrate_metabolism', {}, ctx);
  assert.equal(res.ok, true);
  const data = res.data as MetabolicSnapshot;
  assert.equal(data.calibrated, false);
  assert.match(res.message, /数据仍不足/);
});

/* ------------------------------------------------------------------ */
/* ⑥ 伴侣可见性护栏                                                    */
/* ------------------------------------------------------------------ */

test('AME 工具 · 对方把 body 设为 private 时一律拒绝', async () => {
  const ctx = partnerBodyPrivate(
    createFakeRepo({ metabolicSnapshot: calibratedSnapshot(), exerciseEnergyRequest: exerciseEnergyRequest() }),
  );

  for (const [tool, args] of [
    ['get_metabolic_profile', { target: 'partner' }],
    ['predict_metabolism', { target: 'partner' }],
    ['explain_exercise_burn', { workoutId: 42, target: 'partner' }],
  ] as const) {
    const r = await executeTool(tool, args, ctx);
    assert.equal(r.ok, true, 'guard 层放行');
    const res = r.data as ToolResult<unknown>;
    assert.equal(res.ok, false, `${tool} 应被拒绝`);
    assert.equal(res.denied, true, `${tool} 应标记为 denied`);
    assert.match(res.message, /仅自己可见/);
  }
});

test('AME 工具 · 对方开放 body 可见时可读取', async () => {
  const ctx = partnerBodyOpen(
    createFakeRepo({ metabolicSnapshot: calibratedSnapshot(), exerciseEnergyRequest: exerciseEnergyRequest() }),
  );
  const res = await run('get_metabolic_profile', { target: 'partner' }, ctx);
  assert.equal(res.ok, true);
  assert.equal(res.denied, undefined);
});

test('AME 工具 · 没有家庭组时拒绝访问对方数据', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: calibratedSnapshot() }), partnerId: null });
  const r = await executeTool('get_metabolic_profile', { target: 'partner' }, ctx);
  const res = r.data as ToolResult<unknown>;
  assert.equal(res.ok, false);
  assert.match(res.message, /家庭组/);
});

/* ------------------------------------------------------------------ */
/* ⑦ 确认卡片（负向约束）                                              */
/* ------------------------------------------------------------------ */

test('AME 工具 · 不进入"预览 → confirm"写链路', async () => {
  const ctx = createContext({ repo: createFakeRepo({ metabolicSnapshot: calibratedSnapshot() }) });

  // previewWrite 对非写工具直接拒绝
  const r = await previewWrite('get_metabolic_profile', {}, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.ok ? '' : r.error.code, 'not_write_tool');

  // confirmToolCall 同样拒绝
  const c = await confirmToolCall(ctx, 'get_metabolic_profile', {});
  assert.equal(c.ok, false);
  assert.equal(c.ok ? '' : c.error.code, 'not_write_tool');

  // executeTool 也不会拦住它们（不是 write 类型）
  const e = await executeTool('recalibrate_metabolism', {}, ctx);
  assert.equal(e.ok, true);
});
