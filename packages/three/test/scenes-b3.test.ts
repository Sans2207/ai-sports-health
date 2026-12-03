/**
 * B3 场景纵深（规格 §19.5 B3）的纯逻辑测试
 *
 * 与 `scenes.test.ts` 同样的规矩：被测文件（`scenes/*.ts`）刻意不 import
 * three / React，所以**几何与动画参数都能脱离浏览器跑**。
 * 3D 组件本身测不了（需要 WebGL 上下文），能测的就是
 * "喂给它什么数 → 它算出什么"。
 *
 * 重点覆盖规格 §19.5 B3 的两条硬指标：
 *  - **draw call ≤120**：落在"实例数 / 网格数"上（水晶柱 1 个 InstancedMesh）
 *  - **三角面 ≤300k**：落在 `triangleCount` 上（山脊 24、飘带 3504、柱阵 1800）
 * 以及"扫描线 uniform 取值域"（写进 shader 的 uniform 越界会直接画穿画面）。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { allowsCanvas, allowsContinuousFrames, qualityFromTier, type EffectQuality } from '../src/scenes/quality.ts';
import {
  buildHeartRidge,
  heartRidgeBuffers,
  heartRidgeSummary,
  heartZoneOf,
  normalizeBpm,
  normalizeHeartSeries,
  sanitizeBpm,
  HEART_ZONES,
  type HeartRidgePoint,
} from '../src/scenes/heart-ridge.ts';
import {
  buildHeartRibbon,
  buildRouteRibbon,
  decimateByTolerance,
  formatPaceLabel,
  hexToRgb,
  paceColorOf,
  projectRoute,
  ribbonTubeColors,
  routeRibbonSummary,
  simplifyProjected,
  thinToMax,
  DEFAULT_MAX_RIBBON_POINTS,
  type RibbonPoint,
} from '../src/scenes/route-ribbon.ts';
import {
  buildCrystalColumns,
  crystalFieldSummary,
  normalizeWeightSeries,
  sanitizeWeight,
  weightColorOf,
  MAX_CRYSTAL_COLUMNS,
  type WeightPoint,
} from '../src/scenes/crystal-columns.ts';
import {
  buildLoadSurface,
  loadGradientColor,
  scanlineUniforms,
  surfaceNormals,
  surfaceProgress,
  SCANLINE_DEFAULTS,
  type LoadPoint,
} from '../src/scenes/load-surface.ts';

/* ================================================================== */
/* 效果档位（规格 §19.1「两档华丽」）                                    */
/* ================================================================== */

test('B3 档位：能力档 → 效果档（high=full / medium=standard / low·none=calm）', () => {
  assert.equal(qualityFromTier('high'), 'full');
  assert.equal(qualityFromTier('medium'), 'standard');
  assert.equal(qualityFromTier('low'), 'calm');
  assert.equal(qualityFromTier('none'), 'calm');
});

test('B3 档位：只有 full 档能申请常驻帧，calm 档不建画布', () => {
  for (const quality of ['full', 'standard', 'calm'] as EffectQuality[]) {
    assert.equal(allowsContinuousFrames(quality), quality === 'full');
    assert.equal(allowsCanvas(quality), quality !== 'calm');
  }
});

/* ================================================================== */
/* 心率山脊：顶点/颜色数组长度与边界                                     */
/* ================================================================== */

const WEEK: HeartRidgePoint[] = [
  { date: '2026-10-09', bpm: 62 },
  { date: '2026-10-10', bpm: 118 },
  { date: '2026-10-11', bpm: 171 },
  { date: '2026-10-12', bpm: 96 },
  { date: '2026-10-13', bpm: 152 },
  { date: '2026-10-14', bpm: 70 },
  { date: '2026-10-15', bpm: 133 },
];

test('心率山脊：空数据不生成任何顶点（组件据此走静态替身，不画空山脊）', () => {
  for (const input of [undefined, null, []] as Array<HeartRidgePoint[] | undefined | null>) {
    const ridge = buildHeartRidge(input, 7);
    assert.equal(ridge.hasData, false);
    assert.equal(ridge.vertices.length, 0);
    assert.equal(ridge.indices.length, 0);
    assert.equal(ridge.triangleCount, 0);

    const buffers = heartRidgeBuffers(ridge);
    assert.equal(buffers.positions.length, 0);
    assert.equal(buffers.colors.length, 0);
  }
});

test('心率山脊：全部是无效心率（0/NaN/负数）时同样判无数据', () => {
  const ridge = buildHeartRidge(
    [
      { date: 'a', bpm: 0 },
      { date: 'b', bpm: Number.NaN },
      { date: 'c', bpm: -5 },
    ],
    7,
  );
  assert.equal(ridge.hasData, false);
  assert.equal(ridge.peakBpm, 0);
});

test('心率山脊：单点也生成完整一行（不退化成一个点）', () => {
  const ridge = buildHeartRidge([{ date: 'only', bpm: 120 }], 7);
  assert.equal(ridge.hasData, true);
  assert.equal(ridge.columns, 1);
  assert.equal(ridge.vertices.length, 3, '1 列 × 3 行');
  assert.equal(ridge.indices.length, 0, '单列没有 quad');

  const buffers = heartRidgeBuffers(ridge);
  assert.equal(buffers.positions.length, 9);
  assert.equal(buffers.colors.length, 9);
});

test('心率山脊：全平的一周高度全部相等，且不是 NaN', () => {
  const flat = Array.from({ length: 7 }, (_, i) => ({ date: `d${i}`, bpm: 90 }));
  const ridge = buildHeartRidge(flat, 7);

  assert.equal(ridge.columns, 7);
  const heights = ridge.samples.map((sample) => sample.height);
  assert.ok(heights.every((h) => Number.isFinite(h)), '不能有 NaN');
  assert.equal(new Set(heights).size, 1, '全平 → 高度全等');
  assert.ok(heights[0]! > 0, '90 次/分不该是 0 高度');

  for (const vertex of ridge.vertices) {
    assert.ok(Number.isFinite(vertex.y));
    for (const channel of [vertex.r, vertex.g, vertex.b]) {
      assert.ok(channel >= 0 && channel <= 1, '颜色分量必须在 0~1');
    }
  }
});

test('心率山脊：顶点/颜色/索引三者长度自洽且索引不越界', () => {
  const ridge = buildHeartRidge(WEEK, 7);
  assert.equal(ridge.rows, 3);
  assert.equal(ridge.vertices.length, 7 * 3);
  // (7−1) 段 × (3−1) 带 × 2 三角 × 3 顶点
  assert.equal(ridge.indices.length, 6 * 2 * 2 * 3);
  assert.equal(ridge.triangleCount, 24, '远低于 §19.5 B3 的 300k 上限');

  for (const index of ridge.indices) {
    assert.ok(index >= 0 && index < ridge.vertices.length, '索引不能越界');
  }

  const buffers = heartRidgeBuffers(ridge);
  assert.equal(buffers.positions.length, ridge.vertices.length * 3);
  assert.equal(buffers.colors.length, ridge.vertices.length * 3);
  assert.equal(buffers.indices.length, ridge.indices.length);
});

test('心率山脊：中间一行是脊线，两侧按 edgeFalloff 塌下去', () => {
  const ridge = buildHeartRidge([{ date: 'a', bpm: 150 }, { date: 'b', bpm: 150 }], 7, {
    edgeFalloff: 0.5,
    maxHeight: 1,
  });

  const [edge0, ridge0, edge1] = ridge.vertices.slice(0, 3);
  const peak = ridge.samples[0]!.height;

  assert.ok(Math.abs(ridge0!.y - peak) < 1e-6, '脊线行 = 目标高度');
  assert.ok(Math.abs(edge0!.y - peak * 0.5) < 1e-6, '侧行 = 目标高度 × edgeFalloff');
  assert.ok(Math.abs(edge1!.y - peak * 0.5) < 1e-6);
  assert.ok(edge0!.z < ridge0!.z && ridge0!.z < edge1!.z, '三行沿进深排开');
});

test('心率山脊：心率区间五色（按 %HRmax 划分，越红越高）', () => {
  assert.equal(heartZoneOf(0)?.id, undefined, '没记录 → 没有区间');
  assert.equal(heartZoneOf(Number.NaN), null);
  assert.equal(heartZoneOf(90)?.id, 'z1'); // 90/190 ≈ 47%
  assert.equal(heartZoneOf(125)?.id, 'z2'); // 66%
  assert.equal(heartZoneOf(142)?.id, 'z3'); // 75%
  assert.equal(heartZoneOf(160)?.id, 'z4'); // 84%
  assert.equal(heartZoneOf(180)?.id, 'z5'); // 95%
  assert.equal(HEART_ZONES.length, 5, '规格写的是"心率区间五色"');
  assert.equal(HEART_ZONES[0]!.color, '#3B82F6', '最低档是蓝');
  assert.equal(HEART_ZONES[4]!.color, '#F43F5E', '最高档是红');
});

test('心率山脊：高度按绝对心率带归一化（静息=0，接近最大心率=1）', () => {
  assert.equal(sanitizeBpm(Number.NaN), 0);
  assert.equal(sanitizeBpm(-1), 0);
  assert.equal(normalizeBpm(40), 0, '下沿以下一律 0');
  assert.equal(normalizeBpm(190), 1, '上沿以上一律 1');
  assert.equal(normalizeBpm(115), 0.5);
  assert.equal(normalizeBpm(Number.NaN), 0);
  assert.equal(normalizeBpm(100, 50, 100), 0, '区间退化（max ≤ floor）不除零');
});

test('心率山脊：只取最近 N 天（数组尾部是最新）', () => {
  const samples = normalizeHeartSeries(WEEK, 3);
  assert.equal(samples.length, 3);
  assert.equal(samples[2]!.date, '2026-10-15');
});

test('心率山脊：文案报出峰值日期与日均（读屏也要能读到）', () => {
  const summary = heartRidgeSummary(WEEK, 7);
  assert.equal(summary.hasData, true);
  assert.equal(summary.peakBpm, 171);
  assert.equal(summary.peakDate, '2026-10-11');
  assert.match(summary.label, /2026-10-11/);
  assert.match(heartRidgeSummary(undefined, 7).label, /暂无/);
});

/* ================================================================== */
/* 轨迹飘带：投影与抽稀                                                 */
/* ================================================================== */

const ROUTE: RibbonPoint[] = [
  { lat: 39.9042, lng: 116.4074, ele: 40, timeMs: 1_700_000_000_000 },
  { lat: 39.9142, lng: 116.4074, ele: 52, timeMs: 1_700_000_300_000 },
  { lat: 39.9142, lng: 116.4274, ele: 48, timeMs: 1_700_000_700_000 },
  { lat: 39.9042, lng: 116.4274, ele: 41, timeMs: 1_700_001_100_000 },
];

test('轨迹飘带：以首点为原点的米制投影（东为 +x，北为 −z）', () => {
  const { points, distanceM, hasElevation } = projectRoute(ROUTE);
  assert.equal(points.length, 4);

  assert.equal(points[0]!.x, 0, '首点是原点');
  assert.equal(points[0]!.z, 0);
  assert.equal(points[0]!.eleDelta, 0);

  // 往北 0.01° ≈ 1112 米 → z 取负
  assert.ok(points[1]!.z < -1000 && points[1]!.z > -1200, `北向 z=${points[1]!.z}`);
  assert.ok(Math.abs(points[1]!.x) < 1, '纯北向不该有东向偏移');

  // 北京纬度上往东 0.02° ≈ 1706 米（cos(39.9°) ≈ 0.767）
  assert.ok(points[2]!.x > 1600 && points[2]!.x < 1800, `东向 x=${points[2]!.x}`);

  // 0.01° 纬 ≈ 1112m（两段）+ 0.02° 经 ≈ 1707m（北京纬度）
  assert.ok(distanceM > 3800 && distanceM < 4000, `总距离 ${distanceM}m 应在 3.8~4.0km`);
  assert.equal(hasElevation, true);
});

test('轨迹飘带：非法经纬度被丢弃（|lat| ≤ 90、|lng| ≤ 180）', () => {
  const projected = projectRoute([
    { lat: 91, lng: 116 },
    { lat: 39.9, lng: 999 },
    { lat: Number.NaN, lng: 116 },
    { lat: 39.9, lng: 116.1 },
  ]);
  assert.equal(projected.points.length, 1);
});

test('轨迹飘带：1000 点被抽稀到 ≤ 220（§19.5 B3 三角面预算的保底）', () => {
  // 一条 1000 点的正弦环线：既有直线段也有大量拐弯
  const many: RibbonPoint[] = Array.from({ length: 1000 }, (_, i) => {
    const t = (i / 999) * Math.PI * 4;
    return {
      lat: 39.9 + Math.sin(t) * 0.01,
      lng: 116.4 + Math.cos(t) * 0.01,
      ele: 40 + Math.sin(t * 3) * 20,
      timeMs: 1_700_000_000_000 + i * 2000,
    };
  });

  const ribbon = buildRouteRibbon(many);
  assert.equal(ribbon.hasData, true);
  assert.ok(
    ribbon.pointCount <= DEFAULT_MAX_RIBBON_POINTS,
    `抽稀后 ${ribbon.pointCount} 点必须 ≤ ${DEFAULT_MAX_RIBBON_POINTS}`,
  );
  assert.ok(ribbon.pointCount > 2, '不能把一条环线抽没');
  assert.equal(ribbon.triangleCount, (ribbon.pointCount - 1) * 8 * 2);
  assert.ok(ribbon.triangleCount < 300_000, '§19.5 B3：三角面 ≤300k');
});

test('轨迹飘带：抽稀保住拐点、丢掉直线上的点', () => {
  // 一条直线（10 个共线点）+ 一个直角拐点
  const straight = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, z: 0 }));
  assert.deepEqual(decimateByTolerance(straight, 1), [0, 9], '直线只剩首尾');

  const corner = [
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 20, z: 0 },
    { x: 20, z: 50 },
    { x: 20, z: 100 },
  ];
  assert.deepEqual(decimateByTolerance(corner, 1), [0, 2, 4], '拐点必须留下');
});

test('轨迹飘带：等间距兜底硬压上限，且必含首尾', () => {
  assert.deepEqual(thinToMax(10, 10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // 等间距但步长不是整数：最后一个下标强制取末点，保证丝带不会少画一段
  assert.deepEqual(thinToMax(1000, 5), [0, 250, 500, 749, 999], '末点必须是最后一个');
  assert.deepEqual(thinToMax(10, 1), [0]);
  assert.deepEqual(thinToMax(0, 5), []);
  assert.ok(thinToMax(1000, 220).length === 220);
});

test('轨迹飘带：RDP 抽完仍超限时会再被等间距压到上限', () => {
  // 1000 个高频抖动点：RDP 会保留很多（每个抖都超过容差），只能靠兜底
  const jitter = Array.from({ length: 1000 }, (_, i) => ({
    x: i,
    z: i % 2 === 0 ? 0 : 200,
  }));
  const simplified = simplifyProjected(jitter as never, 64, 1);
  assert.ok(simplified.length <= 64, `兜底后 ${simplified.length} 必须 ≤ 64`);
  assert.equal(simplified[0]!.x, 0);
  assert.equal(simplified[simplified.length - 1]!.x, 999);
});

test('轨迹飘带：配速 → 颜色（越红越快，无配速给中性灰）', () => {
  assert.equal(paceColorOf(240), '#F43F5E', '4:00/km = 冲刺');
  assert.equal(paceColorOf(285), '#F59E0B', '4:45/km = 间歇');
  assert.equal(paceColorOf(310), '#A3E635', '5:10/km = 节奏');
  assert.equal(paceColorOf(360), '#22D3EE', '6:00/km = 巡航');
  assert.equal(paceColorOf(480), '#3B82F6', '8:00/km = 轻松');
  assert.equal(paceColorOf(null), '#475569', '没配速不谎报强度');
  assert.equal(paceColorOf(0), '#475569');

  const [r, g, b] = hexToRgb('#F43F5E');
  assert.ok(r > 0.9 && g < 0.3 && b < 0.4, '红色分量占主导');
});

test('轨迹飘带：管道顶点色数组长度 = (管段+1) × (环向+1) × 3 且取值 0~1', () => {
  const ribbon = buildRouteRibbon(ROUTE);
  const colors = ribbonTubeColors(ribbon, 219, 8);

  assert.equal(colors.length, (219 + 1) * (8 + 1) * 3);
  for (const value of colors) {
    assert.ok(value >= 0 && value <= 1, `颜色分量 ${value} 越界`);
  }

  // 空飘带不炸，只给全 0 的数组（组件据此跳过上色）
  assert.equal(ribbonTubeColors(buildRouteRibbon([]), 10, 8).length, 11 * 9 * 3);
});

test('轨迹飘带：无 GPX 时退化成心率飘带（规格 §19.2 原话）', () => {
  const heart = buildHeartRibbon([
    { bpm: 70 },
    { bpm: 120 },
    { bpm: 165 },
    { bpm: 140 },
  ]);

  assert.equal(heart.hasData, true);
  assert.equal(heart.source, 'heart');
  assert.equal(heart.pointCount, 4);
  assert.equal(heart.colors.length, 4);

  // 一个有效心率都没有 → 判无数据（由页面层退回 Leaflet 地图）
  assert.equal(buildHeartRibbon([]).hasData, false);
  assert.equal(buildHeartRibbon([{ bpm: 0 }, { bpm: Number.NaN }]).hasData, false);
});

test('轨迹飘带：文案报出距离/时长/配速（读屏也要能读到）', () => {
  const ribbon = buildRouteRibbon(ROUTE);
  const summary = routeRibbonSummary(ribbon);
  assert.match(summary, /公里/);
  assert.match(summary, /平均配速/);
  assert.match(routeRibbonSummary(buildRouteRibbon([])), /没有轨迹数据/);
  assert.equal(formatPaceLabel(330), '5:30');
  assert.equal(formatPaceLabel(null), '—');
});

/* ================================================================== */
/* 水晶柱阵：柱高归一化与实例化数量                                      */
/* ================================================================== */

const WEIGHTS: WeightPoint[] = Array.from({ length: 90 }, (_, i) => ({
  date: `2026-07-${String((i % 28) + 1).padStart(2, '0')}`,
  weightKg: 74 - i * 0.05,
}));

test('水晶柱阵：柱高按窗口 min/max 归一化，落在 [minHeight, maxHeight]', () => {
  const field = buildCrystalColumns(WEIGHTS, 90);
  assert.equal(field.hasData, true);
  assert.equal(field.instanceCount, 90);

  const recorded = field.columns.filter((column) => !column.missing);
  assert.equal(recorded.length, 90);

  const heaviest = field.columns.find((c) => c.weightKg === field.maxWeightKg)!;
  const lightest = field.columns.find((c) => c.weightKg === field.minWeightKg)!;
  assert.equal(heaviest.normalized, 1, '最重那天归一化 = 1');
  assert.equal(lightest.normalized, 0, '最轻那天归一化 = 0');

  for (const column of field.columns) {
    assert.ok(column.height >= field.minHeight - 1e-6 && column.height <= field.maxHeight + 1e-6);
    assert.ok(Number.isFinite(column.height), '柱高不能是 NaN');
  }
});

test('水晶柱阵：体重波动不足 1kg 时撑开窗口（不把噪声放大成假趋势）', () => {
  const samples = normalizeWeightSeries([
    { date: 'a', weightKg: 70 },
    { date: 'b', weightKg: 70.2 },
    { date: 'c', weightKg: 70.4 },
  ]);

  const values = samples.map((sample) => sample.normalized);
  assert.equal(values[0], 0.3);
  assert.equal(values[1], 0.5);
  assert.equal(values[2], 0.7);
  assert.ok(new Set(values).size === 3, '三天要有区别，但不能一个 0 一个 1');
  assert.ok(Math.max(...values) < 1 && Math.min(...values) > 0);
});

test('水晶柱阵：没称的那天是矮墩而不是消失（规格 §16.1「缺失 ≠ 零」）', () => {
  const samples = normalizeWeightSeries([
    { date: 'a', weightKg: 72 },
    { date: 'b', weightKg: 0 },
    { date: 'c', weightKg: Number.NaN },
    { date: 'd', weightKg: -3 },
  ]);

  assert.equal(samples.length, 4);
  assert.equal(samples[1]!.missing, true);
  assert.equal(samples[2]!.missing, true);
  assert.equal(samples[3]!.missing, true);
  assert.equal(sanitizeWeight(Number.NaN), 0);
  assert.equal(sanitizeWeight(-1), 0);

  // 矮墩仍然有高度（看得见"这天缺了"），但比最矮的真实记录还矮
  assert.ok(samples[1]!.height > 0, '缺数据的那天也要有柱子');
  assert.ok(samples[1]!.height < samples[0]!.height);
  assert.equal(samples[1]!.normalized, 0, '缺数据不参与归一化');
});

test('水晶柱阵：实例化数量 ≤90 且等于柱子数（1 个 draw call 画完）', () => {
  const field = buildCrystalColumns(WEIGHTS, 90);
  assert.ok(field.instanceCount <= MAX_CRYSTAL_COLUMNS, `实例数 ${field.instanceCount} 必须 ≤ 90`);
  assert.equal(field.instanceCount, field.columns.length);

  // 宿主传 200 天也要被硬夹到 90：这是"永远成立"的不变式，不靠调用方自觉
  const tooMany = buildCrystalColumns(
    Array.from({ length: 200 }, (_, i) => ({ date: `d${i}`, weightKg: 70 + (i % 10) * 0.1 })),
    200,
  );
  assert.equal(tooMany.instanceCount, MAX_CRYSTAL_COLUMNS);

  // 下标连续且与实例 id 对齐（InstancedMesh.setMatrixAt 用的就是这个下标）
  field.columns.forEach((column, index) => assert.equal(column.index, index));
  assert.equal(new Set(field.columns.map((c) => c.index)).size, field.instanceCount);
});

test('水晶柱阵：网格行列自洽，三角面远低于 300k', () => {
  const field = buildCrystalColumns(WEIGHTS, 90);
  assert.ok(field.columnsPerRow * field.rows >= field.instanceCount, '行列必须装得下所有柱子');
  assert.equal(field.columns[0]!.column, 0);
  assert.equal(field.columns[0]!.row, 0);
  assert.ok(field.triangleCount < 300_000, `三角面 ${field.triangleCount} 必须 ≤300k`);
  assert.equal(field.triangleCount, 90 * (6 * 2 + 4 * 2), '六棱柱：侧面 12 + 上下盖 8');
});

test('水晶柱阵：颜色表达"相对目标体重的偏离"，没有目标时退回蓝→红渐变', () => {
  assert.equal(weightColorOf(0, 70, 68, 74), '#334155', '没称 = 灰矮墩');
  assert.equal(weightColorOf(67, 70, 68, 74), '#3B82F6', '远低于目标 = 蓝');
  assert.equal(weightColorOf(69, 70, 68, 74), '#22D3EE', '略低于目标 = 青');
  assert.equal(weightColorOf(70, 70, 68, 74), '#A3E635', '达标 = 绿');
  assert.equal(weightColorOf(71, 70, 68, 74), '#F59E0B', '略高于目标 = 琥珀');
  assert.equal(weightColorOf(73, 70, 68, 74), '#F43F5E', '远高于目标 = 红');

  // 没给目标 → 按窗口位置取渐变（最轻偏蓝、最重偏红）
  const low = weightColorOf(68, null, 68, 74);
  const high = weightColorOf(74, null, 68, 74);
  assert.notEqual(low, high);
  assert.equal(weightColorOf(Number.NaN, null, 68, 74), '#334155');
});

test('水晶柱阵：文案报出最新体重与区间变化量', () => {
  const summary = crystalFieldSummary(WEIGHTS, 90, 70);
  assert.equal(summary.hasData, true);
  assert.ok(summary.deltaKg! < 0, '体重在下降');
  assert.match(summary.label, /公斤/);
  assert.equal(crystalFieldSummary([], 90).hasData, false);
});

/* ================================================================== */
/* 扫描线 uniform 取值域（写进 shader 的数越界会直接画穿）               */
/* ================================================================== */

test('扫描线：progress 恒在 0~1，非法时间按 0 处理', () => {
  const cases = [Number.NaN, Number.POSITIVE_INFINITY, -100, 0, 1, 2100, 4199, 4200, 8399];
  for (const elapsed of cases) {
    const state = scanlineUniforms(elapsed);
    assert.ok(state.progress >= 0 && state.progress <= 1, `progress=${state.progress} 越界`);
  }

  assert.equal(scanlineUniforms(Number.NaN).progress, 0);
  assert.equal(scanlineUniforms(-100).progress, 0);
  assert.equal(scanlineUniforms(0).progress, 0);
  assert.equal(scanlineUniforms(2100).progress, 0.5, '半个周期扫到中间');
});

test('扫描线：扫完预定圈数后 active 归 0（组件据此停 invalidate）', () => {
  const total = SCANLINE_DEFAULTS.periodMs * SCANLINE_DEFAULTS.loops;

  assert.equal(scanlineUniforms(total - 1).active, 1);
  assert.equal(scanlineUniforms(total).active, 0, '跑完就停，不申请常驻帧');
  assert.equal(scanlineUniforms(total * 10).active, 0);

  const finished = scanlineUniforms(total);
  assert.equal(finished.progress, 1, '停在时间轴末端');
  assert.equal(finished.intensity, 0, '强度归零 → 曲面恢复静态渐变');
});

test('扫描线：width / intensity / loops 被夹进安全域', () => {
  assert.equal(scanlineUniforms(1000, { width: 5 }).width, 0.5);
  assert.equal(scanlineUniforms(1000, { width: 0 }).width, 0.02);
  assert.equal(scanlineUniforms(1000, { width: Number.NaN }).width, SCANLINE_DEFAULTS.width);

  assert.equal(scanlineUniforms(1000, { intensity: 99 }).intensity, 2);
  assert.equal(scanlineUniforms(1000, { intensity: -1 }).intensity, 0);

  // loops = 0 / 负数 / 小数 → 至少扫 1 圈（4199ms < 默认周期 4200ms，应仍在扫）
  assert.equal(scanlineUniforms(4199, { loops: 0 }).active, 1);
  assert.equal(scanlineUniforms(4199, { loops: -3 }).active, 1);
  assert.equal(scanlineUniforms(4199, { loops: 1.7 }).active, 1);
  // 圈数被夹到 1 后，过了 4200ms 就该结束（不会无限扫下去）
  assert.equal(scanlineUniforms(4201, { loops: 0 }).active, 0);

  // 周期过小 / NaN → 退回默认周期，绝不出现除零
  assert.equal(scanlineUniforms(2100, { periodMs: 0 }).progress, 0.5);
  assert.equal(scanlineUniforms(2100, { periodMs: Number.NaN }).progress, 0.5);
});

test('扫描线：整段扫下来 progress 在每一圈内单调递增（到头回绕）', () => {
  const total = SCANLINE_DEFAULTS.periodMs * SCANLINE_DEFAULTS.loops;
  let previous = -1;
  let wraps = 0;

  for (let t = 0; t < total; t += 50) {
    const state = scanlineUniforms(t);
    assert.ok(state.progress >= 0 && state.progress <= 1);
    assert.equal(state.active, 1);
    if (state.progress < previous) wraps += 1;
    previous = state.progress;
  }

  assert.equal(wraps, SCANLINE_DEFAULTS.loops - 1, '两圈之间只回绕一次');
});

/* ================================================================== */
/* S5 升级：蓝→红渐变与扫描线要用的两个顶点属性                          */
/* ================================================================== */

const LOAD_SERIES: LoadPoint[] = [
  { date: '2026-10-01', load: 0 },
  { date: '2026-10-02', load: 40 },
  { date: '2026-10-03', load: 100 },
  { date: '2026-10-04', load: 25 },
];

test('S5 顶点色：蓝→红渐变，分量恒在 0~1 且越界被夹住', () => {
  for (const t of [-1, 0, 0.15, 0.5, 0.75, 1, 2, Number.NaN]) {
    const [r, g, b] = loadGradientColor(t);
    for (const channel of [r, g, b]) {
      assert.ok(channel >= 0 && channel <= 1, `t=${t} 分量 ${channel} 越界`);
    }
  }

  const low = loadGradientColor(0.15);
  const high = loadGradientColor(1);
  assert.ok(high[0]! > low[0]!, '红分量随负荷上升');
  assert.ok(high[2]! < low[2]!, '蓝分量随负荷下降');
  assert.deepEqual(loadGradientColor(-5), loadGradientColor(0), '下界夹取');
  assert.deepEqual(loadGradientColor(5), loadGradientColor(1), '上界夹取');
  assert.deepEqual(loadGradientColor(Number.NaN), loadGradientColor(0));
});

test('S5 顶点色：默认走渐变，可切回 5 档离散色', () => {
  const gradient = buildLoadSurface(LOAD_SERIES, 30);
  const tier = buildLoadSurface(LOAD_SERIES, 30, { colorMode: 'tier' });

  assert.equal(gradient.vertices.length, tier.vertices.length);
  assert.notDeepEqual(
    gradient.vertices.map((v) => [v.r, v.g, v.b]),
    tier.vertices.map((v) => [v.r, v.g, v.b]),
    '两种配色必须真的不一样',
  );
  // 休息日（load=0）在两种模式下都应该是"没有颜色"的深灰
  assert.deepEqual([gradient.vertices[0]!.r, gradient.vertices[0]!.g, gradient.vertices[0]!.b], [0.118, 0.161, 0.231]);
});

test('S5 扫描线属性：aProgress 端点为 0/1 且单调不减', () => {
  const surface = buildLoadSurface(LOAD_SERIES, 30);
  const progress = surfaceProgress(surface);

  assert.equal(progress.length, surface.vertices.length);
  assert.equal(progress[0], 0, '最老的一天 = 0');
  assert.equal(progress[progress.length - 1], 1, '最近的一天 = 1');

  for (let i = 1; i < progress.length; i += 1) {
    assert.ok(progress[i]! >= progress[i - 1]!, '沿时间轴单调不减');
    assert.ok(progress[i]! >= 0 && progress[i]! <= 1);
  }
});

test('S5 扫描线属性：法线是单位向量，长度与顶点数一致', () => {
  const surface = buildLoadSurface(LOAD_SERIES, 30);
  const normals = surfaceNormals(surface);

  assert.equal(normals.length, surface.vertices.length * 3);
  for (let i = 0; i < surface.vertices.length; i += 1) {
    const length = Math.hypot(normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!);
    assert.ok(Math.abs(length - 1) < 1e-6, `法线长度 ${length} 应为 1`);
  }

  // 空数据不炸
  assert.equal(surfaceNormals(buildLoadSurface([], 30)).length, 0);
  assert.equal(surfaceProgress(buildLoadSurface([], 30)).length, 0);
});
