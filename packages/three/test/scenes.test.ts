/**
 * S2 / S3 / S5 / S6 的纯逻辑测试
 *
 * 这些文件（`scenes/*.ts`、`arcs/*.ts`）刻意不 import three / React，
 * 所以**全部几何与编排逻辑都能脱离浏览器跑**。3D 组件本身测不了
 * （需要 WebGL 上下文），能测的就是"喂给它什么数 → 它算出什么"。
 *
 * 覆盖：营养环分档与角度换算、负荷曲面取值与归一化、
 * 相机关键帧序列（时长 / 起止 / 单调性）、S2 幽灵比例。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildFoodGapLayout,
  buildFoodGapSlices,
  byGapUrgency,
  foodGapSummary,
  gapTier,
} from '../src/scenes/food-gaps.ts';
import {
  buildMacroArcs,
  FULL_CIRCLE,
  KCAL_PER_GRAM,
  macroGramWeights,
  macroSummary,
  macroTier,
  normalizeMacroShares,
  START_ANGLE,
} from '../src/arcs/macro-arc.ts';
import {
  buildLoadSurface,
  loadSurfaceSummary,
  loadTier,
  normalizeLoadSeries,
  peakLoad,
  sanitizeLoad,
  surfaceBuffers,
  type LoadPoint,
} from '../src/scenes/load-surface.ts';
import {
  activeSceneIndex,
  applyEasing,
  buildCameraChoreography,
  choreographySummary,
  sampleChoreography,
  type ChoreographyStep,
} from '../src/scenes/camera-choreography.ts';
import { converge, isConverged } from '../src/scenes/converge.ts';

/* ================================================================== */
/* S2 食材拆解：幽灵比例（规格 §16.1「缺失 ≠ 零」）                     */
/* ================================================================== */

test('S2 幽灵比例 = 1 − 达成比例（规格 §16.2 S2 线框幽灵）', () => {
  const slices = buildFoodGapSlices([
    { label: '鸡胸肉', achieved: 0 },
    { label: '西兰花', achieved: 0.4 },
    { label: '糙米', achieved: 1 },
  ]);

  // 完全没吃到 → 整份都是幽灵
  assert.equal(slices[0]!.solidRatio, 0);
  assert.equal(slices[0]!.ghostRatio, 1);
  assert.equal(slices[0]!.hasGhost, true);

  // 吃到一半 → 实体与幽灵各一半
  assert.equal(slices[1]!.solidRatio, 0.4);
  assert.equal(slices[1]!.ghostRatio, 0.6);
  assert.equal(slices[1]!.hasGhost, true);

  // 已满足 → 没有幽灵（否则会画一个空框在盘上）
  assert.equal(slices[2]!.solidRatio, 1);
  assert.equal(slices[2]!.ghostRatio, 0);
  assert.equal(slices[2]!.hasGhost, false);

  // 不变式：实体 + 幽灵恒等于 1
  for (const slice of slices) {
    assert.ok(Math.abs(slice.solidRatio + slice.ghostRatio - 1) < 1e-12);
  }
});

test('S2 幽灵比例的边界：NaN 当 0、负数当 0、超过 1 夹到满', () => {
  // NaN → 全缺（画满幽灵），而不是"数据没算出来就当满足"
  const [nan] = buildFoodGapSlices([{ label: '未知', achieved: Number.NaN }]);
  assert.equal(nan!.ghostRatio, 1);
  assert.equal(nan!.tier, 'missing');

  const [negative] = buildFoodGapSlices([{ label: '异常', achieved: -0.5 }]);
  assert.equal(negative!.ghostRatio, 1);

  // 超量进食 → 夹到 1，不画幽灵也不显示"满足 140%"
  const [over] = buildFoodGapSlices([{ label: '鸡蛋', achieved: 1.4 }]);
  assert.equal(over!.solidRatio, 1);
  assert.equal(over!.ghostRatio, 0);
  assert.equal(over!.hasGhost, false);
});

test('S2 分档：满足 / 部分 / 缺失', () => {
  assert.equal(gapTier(1), 'satisfied');
  assert.equal(gapTier(0.999), 'satisfied');
  assert.equal(gapTier(0.5), 'partial');
  assert.equal(gapTier(0.0005), 'missing');
  assert.equal(gapTier(0), 'missing');
});

test('S2 排序：缺得最多的排前面（叙事重点是"还缺什么"）', () => {
  const slices = buildFoodGapSlices([
    { label: 'A', achieved: 1 },
    { label: 'B', achieved: 0.2 },
    { label: 'C', achieved: 0.7 },
  ]);

  const sorted = [...slices].sort(byGapUrgency);
  assert.deepEqual(
    sorted.map((s) => s.label),
    ['B', 'C', 'A'],
  );
});

test('S2 布局：缺得多的炸得更远，且不超 maxNodes', () => {
  const slices = buildFoodGapSlices([
    { label: '齐', achieved: 1 },
    { label: '半', achieved: 0.5 },
    { label: '无', achieved: 0 },
  ]);

  const { nodes, truncated } = buildFoodGapLayout(slices, { maxNodes: 3 });
  assert.equal(truncated, 0);
  // 按缺口排序 → 第 0 个是"无"
  assert.deepEqual(
    nodes.map((n) => n.label),
    ['无', '半', '齐'],
  );

  const dist = (index: number) => Math.hypot(nodes[index]!.explodeOffset[0], nodes[index]!.explodeOffset[2]);
  assert.ok(dist(0) > dist(1), '缺口 100% 应比缺口 50% 炸得更远');
  assert.ok(dist(1) > dist(2), '缺口 50% 应比缺口 0% 炸得更远');

  // 超出上限的部分被截断，且数量如实报出
  const many = buildFoodGapSlices(Array.from({ length: 15 }, (_, i) => ({ label: `料${i}`, achieved: i / 15 })));
  const capped = buildFoodGapLayout(many, { maxNodes: 12 });
  assert.equal(capped.nodes.length, 12);
  assert.equal(capped.truncated, 3);
});

test('S2 引线从盘心出发且不为零长度', () => {
  const { nodes } = buildFoodGapLayout(buildFoodGapSlices([{ label: '鸡胸肉', achieved: 0.5 }]));
  const node = nodes[0]!;
  assert.deepEqual(node.leaderStart, [0, 0.05, 0]);
  assert.ok(Math.hypot(node.leaderEnd[0], node.leaderEnd[2]) > 0);
});

test('S2 空数据不崩，且文案明确说"暂无"', () => {
  assert.deepEqual(buildFoodGapSlices(undefined), []);
  assert.deepEqual(buildFoodGapSlices(null), []);
  assert.deepEqual(buildFoodGapSlices([]), []);

  const summary = foodGapSummary(undefined);
  assert.equal(summary.hasData, false);
  assert.equal(summary.missingCount, 0);
});

test('S2 文案如实报缺口数量与百分比', () => {
  const summary = foodGapSummary([
    { label: '鸡胸肉', achieved: 0 },
    { label: '西兰花', achieved: 0.25 },
    { label: '糙米', achieved: 1 },
  ]);

  assert.equal(summary.hasData, true);
  assert.equal(summary.missingCount, 2);
  assert.deepEqual(summary.missingLabels, ['鸡胸肉', '西兰花']);
  assert.match(summary.label, /还缺 2 项/);
  assert.match(summary.label, /鸡胸肉还差 100%/);
  assert.match(summary.label, /西兰花还差 75%/);
});

/* ================================================================== */
/* S3 营养环：分档与角度换算（规格 §16.2 S3 弧长=占比、环厚=克数）        */
/* ================================================================== */

test('S3 占比归一化后三项和为 1', () => {
  const shares = normalizeMacroShares({ protein: 30, fat: 20, carbs: 50 });
  assert.ok(Math.abs(shares.protein + shares.fat + shares.carbs - 1) < 1e-3);
  assert.equal(shares.protein, 0.3);
  assert.equal(shares.carbs, 0.5);
});

test('S3 全 0 时不均分成 1/3（不凭空造一顿饭）', () => {
  const shares = normalizeMacroShares({ protein: 0, fat: 0, carbs: 0 });
  assert.deepEqual(shares, { protein: 0, fat: 0, carbs: 0 });

  const negative = normalizeMacroShares({ protein: -10, fat: 0, carbs: 0 });
  assert.deepEqual(negative, { protein: 0, fat: 0, carbs: 0 });

  const nan = normalizeMacroShares({ protein: Number.NaN, fat: 1, carbs: 1 });
  assert.equal(nan.protein, 0);
  assert.ok(Math.abs(nan.fat + nan.carbs - 1) < 1e-3);
});

test('S3 分档：≥50% 主导、≥25% 均衡、其余少量、0 缺项', () => {
  assert.equal(macroTier(0.6), 'dominant');
  assert.equal(macroTier(0.5), 'dominant');
  assert.equal(macroTier(0.3), 'balanced');
  assert.equal(macroTier(0.25), 'balanced');
  assert.equal(macroTier(0.1), 'minor');
  assert.equal(macroTier(0), 'none');
  assert.equal(macroTier(Number.NaN), 'none');
});

test('S3 角度换算：弧长 = 占比 × 一整圈，且三段首尾相接', () => {
  const arcs = buildMacroArcs({ protein: 30, fat: 20, carbs: 50 });

  // 弧长严格正比于占比 —— 规格原话「弧长=占比」，所以不能有任何修正项
  assert.ok(Math.abs(arcs[0]!.sweepAngle - 0.3 * FULL_CIRCLE) < 1e-9);
  assert.ok(Math.abs(arcs[1]!.sweepAngle - 0.2 * FULL_CIRCLE) < 1e-9);
  assert.ok(Math.abs(arcs[2]!.sweepAngle - 0.5 * FULL_CIRCLE) < 1e-9);

  // 起点从 12 点（π/2）开始，逐段顺时针累加
  assert.equal(arcs[0]!.startAngle, START_ANGLE);
  for (let i = 1; i < arcs.length; i += 1) {
    assert.ok(
      Math.abs(arcs[i]!.startAngle - arcs[i - 1]!.endAngle) < 1e-9,
      '相邻两段必须首尾相接，不能有缝也不能重叠',
    );
  }
  for (const arc of arcs) {
    assert.ok(Math.abs(arc.endAngle - (arc.startAngle + arc.sweepAngle)) < 1e-9);
  }

  // 三段合起来刚好是一整圈（不多不少，所以"占比加起来=100%"这件事在画面上成立）
  const totalSweep = arcs.reduce((sum, arc) => sum + arc.sweepAngle, 0);
  assert.ok(Math.abs(totalSweep - FULL_CIRCLE) < 1e-9, `三段弧长合计 ${totalSweep} 应等于一整圈`);
});

test('S3 环厚 = 克数比例：同样占比下脂肪环更厚（9 vs 4 kcal/g）', () => {
  // 蛋白 30%、脂肪 30%：脂肪热量密度高 → 同样占比用更少克 → 等效克数比例更低
  const grams = macroGramWeights(normalizeMacroShares({ protein: 30, fat: 30, carbs: 0 }));

  // 30 kcal 的蛋白 = 7.5g，30 kcal 的脂肪 = 3.33g，所以脂肪的克数份额更小
  assert.ok(grams.fat < grams.protein);
  assert.ok(Math.abs(grams.protein + grams.fat - 1) < 1e-3);

  // 环厚随克数比例单调递增，且落在 minTube..maxTube 之间
  const arcs = buildMacroArcs({ protein: 30, fat: 30, carbs: 40 });
  const byKey = new Map(arcs.map((arc) => [arc.key, arc]));

  for (const arc of arcs) {
    assert.ok(arc.tube >= 0.045, '环厚不低于下限');
    assert.ok(arc.tube <= 0.16, '环厚不超上限');
  }
  // 碳水占比最高 → 克数份额也最高 → 环最厚
  assert.ok(byKey.get('carbs')!.tube > byKey.get('protein')!.tube);
});

test('S3 占比为 0 的那一层不画弧（缺失 ≠ 零，画满会骗人）', () => {
  const arcs = buildMacroArcs({ protein: 1, fat: 0, carbs: 0 });
  assert.equal(arcs[0]!.sweepAngle > 0, true);

  const fat = arcs[1]!;
  assert.equal(fat.share, 0);
  assert.equal(fat.sweepAngle, 0);
  assert.equal(fat.tier, 'none');

  // 克数全 0 时环厚落到下限（仍能看见一圈细线），不会变成奇异几何
  const grams = macroGramWeights(normalizeMacroShares({ protein: 0, fat: 0, carbs: 0 }));
  assert.deepEqual(grams, { protein: 0, fat: 0, carbs: 0 });
});

test('S3 三层同心：半径逐层外扩', () => {
  const arcs = buildMacroArcs({ protein: 30, fat: 30, carbs: 40 });
  assert.ok(arcs[0]!.radius < arcs[1]!.radius);
  assert.ok(arcs[1]!.radius < arcs[2]!.radius);
});

test('S3 kcal/g 常量是营养学标准值', () => {
  assert.equal(KCAL_PER_GRAM.protein, 4);
  assert.equal(KCAL_PER_GRAM.fat, 9);
  assert.equal(KCAL_PER_GRAM.carbs, 4);
});

test('S3 无数据时文案说"无法计算"，不编一个占比出来', () => {
  const summary = macroSummary({ protein: 0, fat: 0, carbs: 0 });
  assert.equal(summary.hasData, false);
  assert.equal(summary.dominant, null);
  assert.match(summary.label, /无法计算/);

  const ok = macroSummary({ protein: 30, fat: 20, carbs: 50 });
  assert.equal(ok.hasData, true);
  assert.equal(ok.dominant, 'carbs');
  assert.match(ok.label, /蛋白质 30%/);
  assert.match(ok.label, /以碳水为主/);
});

/* ================================================================== */
/* S5 负荷曲面：取值与归一化（规格 §16.2 S5）                          */
/* ================================================================== */

const SERIES: LoadPoint[] = [
  { date: '2026-10-01', load: 0 },
  { date: '2026-10-02', load: 50 },
  { date: '2026-10-03', load: 100 },
  { date: '2026-10-04', load: 25 },
];

test('S5 非法负荷被清成 0（负数/NaN/Infinity 都不该把曲面拉穿）', () => {
  assert.equal(sanitizeLoad(-5), 0);
  assert.equal(sanitizeLoad(Number.NaN), 0);
  assert.equal(sanitizeLoad(Infinity), 0);
  assert.equal(sanitizeLoad(42), 42);
  assert.equal(sanitizeLoad(0), 0);
});

test('S5 归一化以窗口内峰值为 1（轻重量级的人看到同一张形状图）', () => {
  const samples = normalizeLoadSeries(SERIES);
  assert.equal(samples.length, 4);

  // 峰值日归一化到 1
  assert.equal(peakLoad(SERIES), 100);
  assert.equal(samples[2]!.normalized, 1);
  assert.equal(samples[2]!.height, 1);

  // 其余按比例
  assert.equal(samples[1]!.normalized, 0.5);
  assert.equal(samples[3]!.normalized, 0.25);

  // 休息日是真的 0（不插值补齐 —— 补齐就是在骗人）
  assert.equal(samples[0]!.normalized, 0);
  assert.equal(samples[0]!.tier, 'rest');

  // 日期原样保留（图例/文案要用）
  assert.equal(samples[2]!.date, '2026-10-03');
});

test('S5 全 0 序列不除零', () => {
  const samples = normalizeLoadSeries([
    { date: 'd1', load: 0 },
    { date: 'd2', load: 0 },
  ]);
  assert.deepEqual(
    samples.map((s) => s.normalized),
    [0, 0],
  );
  assert.equal(peakLoad([{ date: 'd', load: 0 }]), 0);
});

test('S5 只取最近 N 天（数组尾部是最新）', () => {
  const points = Array.from({ length: 45 }, (_, i) => ({ date: `d${i + 1}`, load: i + 1 }));
  const samples = normalizeLoadSeries(points, 30);

  assert.equal(samples.length, 30);
  // 尾部 = 最近：d45 被保留，d15 之前的被切掉
  assert.equal(samples[29]!.date, 'd45');
  assert.equal(samples[0]!.date, 'd16');
  // 窗口内峰值仍是 1（切窗口会重新归一化）
  assert.equal(samples[29]!.normalized, 1);
});

test('S5 分档：≥80% 峰、≥50% 高、≥25% 中、其余低、0 休息', () => {
  assert.equal(loadTier(0.95), 'peak');
  assert.equal(loadTier(0.8), 'peak');
  assert.equal(loadTier(0.6), 'high');
  assert.equal(loadTier(0.5), 'high');
  assert.equal(loadTier(0.3), 'mid');
  assert.equal(loadTier(0.25), 'mid');
  assert.equal(loadTier(0.1), 'low');
  assert.equal(loadTier(0), 'rest');
  assert.equal(loadTier(Number.NaN), 'rest');
});

test('S5 heightfield：顶点/索引数量自洽，不越界', () => {
  const surface = buildLoadSurface(SERIES, 30);

  assert.equal(surface.hasData, true);
  assert.equal(surface.columns, 4);
  assert.equal(surface.rows, 2);
  assert.equal(surface.vertices.length, 4 * 2);
  // 4 列 × 2 行 → 3 个 quad × 2 tri × 3 顶点
  assert.equal(surface.indices.length, 3 * 2 * 3);
  assert.equal(surface.peakLoad, 100);
  assert.equal(surface.averageLoad, 43.8);

  for (const index of surface.indices) {
    assert.ok(index >= 0 && index < surface.vertices.length, '索引不能越界');
  }

  const buffers = surfaceBuffers(surface);
  assert.equal(buffers.positions.length, surface.vertices.length * 3);
  assert.equal(buffers.colors.length, surface.vertices.length * 3);
  assert.equal(buffers.indices.length, surface.indices.length);
});

test('S5 顶点高度 = 归一化高度 × maxHeight（隆起=高负荷日）', () => {
  const surface = buildLoadSurface(SERIES, 30, { maxHeight: 2 });
  // 第 3 天（load 100）是峰值 → 顶点最高
  const peakY = surface.vertices.filter((_, i) => i % 2 === 0).map((v) => v.y);
  assert.equal(Math.max(...peakY), 2);
  assert.equal(Math.min(...peakY), 0);
});

test('S5 单点数据也生成完整宽度（不退化成一条线）', () => {
  const surface = buildLoadSurface([{ date: 'only', load: 10 }], 30);
  assert.equal(surface.columns, 1);
  assert.equal(surface.vertices.length, 2);
  assert.equal(surface.indices.length, 0);
  assert.equal(surface.hasData, true);
});

test('S5 无数据时 hasData=false 且顶点为空（组件据此画休息面，不画空曲面）', () => {
  for (const input of [undefined, null, []]) {
    const surface = buildLoadSurface(input, 30);
    assert.equal(surface.hasData, false);
    assert.equal(surface.columns, 0);
    assert.equal(surface.vertices.length, 0);
    assert.equal(surface.indices.length, 0);
  }

  const summary = loadSurfaceSummary(undefined);
  assert.equal(summary.hasData, false);
  assert.equal(summary.peakDate, null);
});

test('S5 文案报出峰值日期与日均', () => {
  const summary = loadSurfaceSummary(SERIES, 30);
  assert.equal(summary.hasData, true);
  assert.equal(summary.peakDate, '2026-10-03');
  assert.equal(summary.peakValue, 100);
  assert.equal(summary.averageValue, 43.8);
  assert.match(summary.label, /2026-10-03/);
});

/* ================================================================== */
/* S6 相机接力：关键帧序列（时长 / 起止 / 单调性）                       */
/* ================================================================== */

const STEPS: ChoreographyStep[] = [
  { scene: 'dumbbell', pose: { position: [0, 1.2, 4], target: [0, 0, 0], fov: 42 }, durationMs: 1000, holdMs: 200 },
  { scene: 'macros', pose: { position: [0, 1.9, 3.4], target: [0, 0.16, 0], fov: 40 }, durationMs: 800, holdMs: 300 },
  { scene: 'load', pose: { position: [0, 1.75, 3.5], target: [0, 0, 0], fov: 44 }, durationMs: 600 },
];

test('S6 关键帧从 0 开始且时间严格单调递增', () => {
  const choreo = buildCameraChoreography(STEPS);

  assert.equal(choreo.keyframes.length, 3);
  assert.equal(choreo.keyframes[0]!.timeMs, 0);

  for (let i = 1; i < choreo.keyframes.length; i += 1) {
    assert.ok(
      choreo.keyframes[i]!.timeMs > choreo.keyframes[i - 1]!.timeMs,
      '关键帧时间必须严格递增，否则会出现"倒着飞"的帧',
    );
  }
});

test('S6 总时长 = 各帧时长 + 停留（含最后一帧的停留）', () => {
  const choreo = buildCameraChoreography(STEPS);
  // 1000+200 + 800+300 + 600+0
  assert.equal(choreo.totalDurationMs, 2900);
  assert.equal(choreo.keyframes[2]!.holdUntilMs, 2900);
});

test('S6 航线连续：第 i 帧的落位就是第 i+1 帧的起飞（没有断点）', () => {
  const choreo = buildCameraChoreography(STEPS);

  // 第 0 帧没有上一站，从自己的目标机位原地起飞
  assert.deepEqual(choreo.keyframes[0]!.fromPose, choreo.keyframes[0]!.toPose);

  for (let i = 1; i < choreo.keyframes.length; i += 1) {
    assert.deepEqual(
      choreo.keyframes[i]!.fromPose,
      choreo.keyframes[i - 1]!.toPose,
      '相接的两帧必须共用同一个位姿，否则相机会在中途瞬移',
    );
  }
});

test('S6 停留段不侵入下一帧（holdUntil ≤ 下一帧起点）', () => {
  const choreo = buildCameraChoreography(STEPS);
  for (let i = 0; i < choreo.keyframes.length - 1; i += 1) {
    assert.ok(choreo.keyframes[i]!.holdUntilMs <= choreo.keyframes[i + 1]!.timeMs);
  }
});

test('S6 场景顺序去重且保持首次出现', () => {
  const choreo = buildCameraChoreography([
    { scene: 'a', pose: { position: [0, 0, 1], target: [0, 0, 0] } },
    { scene: 'b', pose: { position: [0, 0, 2], target: [0, 0, 0] } },
    { scene: 'a', pose: { position: [0, 0, 3], target: [0, 0, 0] } },
  ]);
  assert.deepEqual(choreo.scenes, ['a', 'b']);
});

test('S6 空步骤不崩（播放器什么都不做）', () => {
  const choreo = buildCameraChoreography([]);
  assert.deepEqual(choreo.keyframes, []);
  assert.equal(choreo.totalDurationMs, 0);
  assert.deepEqual(choreo.scenes, []);

  const sample = sampleChoreography(choreo, 0);
  assert.equal(sample.scene, '');
  assert.equal(sample.finished, true);
});

test('S6 非法时长被归零，不让脏数据把画面甩飞', () => {
  const choreo = buildCameraChoreography([
    { scene: 'a', pose: { position: [0, 0, 1], target: [0, 0, 0] }, durationMs: Number.NaN },
    { scene: 'b', pose: { position: [0, 0, 2], target: [0, 0, 0] }, durationMs: -500 },
  ]);

  assert.equal(choreo.keyframes[0]!.durationMs, 1200, 'NaN 走默认值');
  assert.equal(choreo.keyframes[1]!.durationMs, 1200, '负数不该被接受');
});

test('S6 采样：时间 → 场景 + 机位，且落位后进度为 1', () => {
  const choreo = buildCameraChoreography(STEPS);

  // 起点：第一站
  assert.equal(sampleChoreography(choreo, 0).scene, 'dumbbell');
  assert.equal(sampleChoreography(choreo, 0).keyframeIndex, 0);

  // 飞行途中：已经在飞往第二站（场景卸载与相机插值同帧 → 零黑帧）
  const mid = sampleChoreography(choreo, 1400);
  assert.equal(mid.scene, 'macros');
  assert.equal(mid.inFlight, true);
  assert.equal(mid.keyframeIndex, 1);

  // 停留段：停在机位上（时间轴 0–1000 飞行 / 1000–1200 停留 / 1200–2000 飞行 …）
  const held = sampleChoreography(choreo, 2100);
  assert.equal(held.scene, 'macros');
  assert.equal(held.inFlight, false);
  assert.equal(held.progress, 1);

  // 结束之后：停在最后一站并标记 finished
  const end = sampleChoreography(choreo, 99999);
  assert.equal(end.scene, 'load');
  assert.equal(end.finished, true);
  assert.equal(end.inFlight, false);
});

test('S6 同一时刻只对应一个场景（单 Canvas 约束由数据保证）', () => {
  const choreo = buildCameraChoreography(STEPS);
  const seen = new Set<string>();

  // 以 50ms 为步长扫完整段：任一时刻出现的场景 id 集合应当只有 1 个
  for (let t = 0; t <= choreo.totalDurationMs; t += 50) {
    seen.add(sampleChoreography(choreo, t).scene);
    // 同一时刻的 index 必须唯一确定
    const idx = activeSceneIndex(choreo, t);
    assert.ok(idx >= 0 && idx < choreo.keyframes.length);
  }

  assert.deepEqual([...seen].sort(), ['dumbbell', 'load', 'macros']);
});

test('S6 机位插值连续（中途不瞬移）', () => {
  const choreo = buildCameraChoreography(STEPS);

  const a = sampleChoreography(choreo, 1000);
  const b = sampleChoreography(choreo, 1001);
  const jump = Math.hypot(
    b.pose.position[0] - a.pose.position[0],
    b.pose.position[1] - a.pose.position[1],
    b.pose.position[2] - a.pose.position[2],
  );
  // 1ms 内位移应该极小；瞬移会直接等于整段距离
  assert.ok(jump < 0.05, `1ms 内位移 ${jump} 过大，说明插值不连续`);
});

test('S6 负时间与 NaN 被夹到起点，不炸画面', () => {
  const choreo = buildCameraChoreography(STEPS);
  assert.equal(sampleChoreography(choreo, -500).scene, 'dumbbell');
  assert.equal(sampleChoreography(choreo, Number.NaN).scene, 'dumbbell');
});

test('S6 缓动两端固定在 0/1 且单调不减', () => {
  for (const easing of ['linear', 'easeInOutCubic', 'easeOutCubic'] as const) {
    assert.equal(applyEasing(easing, 0), 0);
    assert.equal(applyEasing(easing, 1), 1);

    let previous = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const value = applyEasing(easing, Math.min(t, 1));
      assert.ok(value >= previous, `${easing} 必须单调不减`);
      previous = value;
    }
  }

  // 越界输入被夹紧
  assert.equal(applyEasing('easeInOutCubic', -1), 0);
  assert.equal(applyEasing('easeInOutCubic', 2), 1);
});

test('S6 fov 也跟着插值（长焦推近的手感）', () => {
  const choreo = buildCameraChoreography([
    { scene: 'a', pose: { position: [0, 0, 5], target: [0, 0, 0], fov: 30 } },
    { scene: 'b', pose: { position: [0, 0, 2], target: [0, 0, 0], fov: 60 } },
  ]);

  // 第 0 帧是"原地起飞"（from == to），fov 的变化发生在第 1 帧 [1200, 2400)
  const mid = sampleChoreography(choreo, 1800);
  assert.ok(mid.pose.fov! > 30 && mid.pose.fov! < 60, `中途 fov=${mid.pose.fov} 应在两端之间`);

  const landed = sampleChoreography(choreo, 2400);
  assert.equal(landed.pose.fov, 60);
});

test('S6 接力文案列出每一站与总时长', () => {
  const summary = choreographySummary(buildCameraChoreography(STEPS));
  assert.match(summary, /共 3 站/);
  assert.match(summary, /2\.9 秒/);
  assert.match(summary, /dumbbell/);

  assert.match(choreographySummary(buildCameraChoreography([])), /尚未编排/);
});

/* ================================================================== */
/* 收敛插值（demand 模式的"何时停 invalidate"）                        */
/* ================================================================== */

test('收敛：向目标推进且不过冲', () => {
  assert.equal(converge(0, 1, 1, 6), 1, '一帧内步长被夹到 1');
  assert.ok(converge(0, 1, 0.016, 6) > 0);
  assert.ok(converge(0, 1, 0.016, 6) < 0.2);
});

test('收敛：非法输入直接吸附到目标', () => {
  assert.equal(converge(Number.NaN, 0.5, 0.016, 6), 0.5);
  assert.equal(converge(0, Number.NaN, 0.016, 6), Number.NaN);
});

test('收敛判定：到位后为 true，于是可以停 invalidate', () => {
  assert.equal(isConverged(1, 1), true);
  assert.equal(isConverged(0.999, 1), true);
  assert.equal(isConverged(0.9, 1), false);
  assert.equal(isConverged(Number.NaN, 1), true, 'NaN 视为已收敛，避免死循环');
});
