/**
 * 增强层纯逻辑测试（能力分档 / 开关判定 / 片数换算）
 *
 * 这些函数决定了"要不要建 canvas"，一旦判错就会出现
 * "低端机上掉帧"或"高端机上白白少了效果"，所以必须有测试兜着。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyGpu, isSoftwareRenderer, type GpuProbeResult } from '../src/capability.ts';
import { plateSummary, clamp01, MAX_PLATES_PER_SIDE } from '../src/plate-summary.ts';
import { shouldRender3d } from '../src/flag.ts';
import { MUSCLE_IDS, MUSCLE_LABELS, MUSCLE_SIDE, normalizeMuscleLoad } from '../src/types.ts';

/* --------------------------- 软件渲染识别 --------------------------- */

test('软件渲染器一律识别出来（规格 §5.4③）', () => {
  assert.equal(isSoftwareRenderer('Google SwiftShader'), true);
  assert.equal(isSoftwareRenderer('Mesa/X.org llvmpipe (LLVM 15.0)'), true);
  assert.equal(isSoftwareRenderer('Microsoft Basic Render Driver'), true);
  assert.equal(isSoftwareRenderer('ANGLE (NVIDIA GeForce RTX 3050 Laptop Direct3D11)'), false);
  assert.equal(isSoftwareRenderer(null), false);
});

/* ----------------------------- 能力分档 ----------------------------- */

const base: GpuProbeResult = {
  webglVersion: 2,
  renderer: 'ANGLE (NVIDIA GeForce RTX 3050)',
  software: false,
  deviceMemoryGb: 16,
  hardwareConcurrency: 16,
  saveData: false,
};

test('无 WebGL → none，且不建 canvas', () => {
  const cap = classifyGpu({ ...base, webglVersion: null });
  assert.equal(cap.tier, 'none');
  assert.equal(cap.canRender3D, false);
  assert.match(cap.reason, /不支持 WebGL/);
});

test('软件渲染 → none（不建 canvas）', () => {
  const cap = classifyGpu({ ...base, renderer: 'Google SwiftShader', software: true });
  assert.equal(cap.tier, 'none');
  assert.equal(cap.canRender3D, false);
  assert.match(cap.reason, /软件渲染/);
});

test('省电/省流量模式 → low，尊重用户意图', () => {
  const cap = classifyGpu({ ...base, saveData: true });
  assert.equal(cap.tier, 'low');
  assert.equal(cap.canRender3D, false);
  assert.match(cap.reason, /省电|省流量/);
});

test('低端机（≤4G 内存或 ≤4 核）→ low，不给 3D', () => {
  assert.equal(classifyGpu({ ...base, deviceMemoryGb: 4 }).tier, 'low');
  assert.equal(classifyGpu({ ...base, hardwareConcurrency: 4 }).tier, 'low');
  assert.equal(classifyGpu({ ...base, deviceMemoryGb: 4 }).canRender3D, false);
});

test('WebGL1 且规格够 → medium（可渲染但限制 DPR、关阴影）', () => {
  const cap = classifyGpu({ ...base, webglVersion: 1 });
  assert.equal(cap.tier, 'medium');
  assert.equal(cap.canRender3D, true);
  assert.equal(cap.maxDpr, 1.5);
  assert.equal(cap.allowShadows, false);
});

test('WebGL2 + 规格充足 → high', () => {
  const cap = classifyGpu(base);
  assert.equal(cap.tier, 'high');
  assert.equal(cap.maxDpr, 2);
  assert.equal(cap.allowShadows, true);
});

test('拿不到设备内存时按 4GB 保守估计（不会误判成高端机）', () => {
  const cap = classifyGpu({ ...base, deviceMemoryGb: null, hardwareConcurrency: null });
  assert.equal(cap.tier, 'low');
});

/* ----------------------------- 开关组合 ----------------------------- */

test('3D 必须同时满足「开关打开」与「设备支持」', () => {
  assert.equal(shouldRender3d(true, { canRender3D: true }), true);
  assert.equal(shouldRender3d(false, { canRender3D: true }), false);
  assert.equal(shouldRender3d(true, { canRender3D: false }), false);
  assert.equal(shouldRender3d(false, { canRender3D: false }), false);
});

/* ----------------------------- 片数换算 ----------------------------- */

test('完成度 → 片数（0%、50%、100%、超出）', () => {
  assert.equal(plateSummary(0).achieved, 0);
  assert.equal(plateSummary(0.5).achieved, 3);
  assert.equal(plateSummary(1).achieved, MAX_PLATES_PER_SIDE);

  // 超出 100% 时图形不溢出（片数封顶），但文案里的百分比如实反映
  const over = plateSummary(1.42);
  assert.equal(over.achieved, MAX_PLATES_PER_SIDE);
  assert.match(over.label, /142%/);

  assert.match(plateSummary(0.5).label, /3 \/ 6 片/);
});

test('非法输入不产生 NaN 文案', () => {
  assert.equal(clamp01(Number.NaN), 0);
  assert.equal(clamp01(-1), 0);
  assert.equal(clamp01(Infinity), 1);
  assert.match(plateSummary(Number.NaN).label, /0%/);
});

/* ------------------------------- 肌群 ------------------------------- */

test('16 个肌群都有中文名与正反面归属', () => {
  assert.equal(MUSCLE_IDS.length, 16);
  for (const muscle of MUSCLE_IDS) {
    assert.ok(MUSCLE_LABELS[muscle], `${muscle} 缺少中文名`);
    assert.ok(['front', 'back'].includes(MUSCLE_SIDE[muscle]), `${muscle} 缺少正反面归属`);
  }
  assert.equal(MUSCLE_SIDE.chest, 'front');
  assert.equal(MUSCLE_SIDE.lats, 'back');
});

test('肌群负荷按本周最高容量归一化（不同体重的人可比）', () => {
  const rows = normalizeMuscleLoad([
    { muscle: 'chest', volumeKg: 5000 },
    { muscle: 'quads', volumeKg: 2500 },
    { muscle: 'biceps', volumeKg: 0 },
  ]);

  assert.equal(rows[0]!.muscle, 'chest');
  assert.equal(rows[0]!.load, 1);
  assert.equal(rows[1]!.load, 0.5);
  assert.equal(rows[2]!.load, 0);
});

test('全为 0 时不会出现除零', () => {
  const rows = normalizeMuscleLoad([
    { muscle: 'chest', volumeKg: 0 },
    { muscle: 'quads', volumeKg: 0 },
  ]);
  assert.deepEqual(
    rows.map((r) => r.load),
    [0, 0],
  );
});
