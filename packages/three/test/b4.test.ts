/**
 * B4（魔法时刻）的纯逻辑测试
 *
 * 覆盖两个"新场景"的可单测部分（分层纪律见 README：不带 WebGL 能算的必须能算）：
 *
 *  - S12 AI 光核：状态兜底、音量清洗、频率/幅度/颜色映射、uniform 硬边界、
 *    逐帧脉动的相位连续性、三档出帧策略、无障碍文案
 *  - S10 锅下世界门户：向日葵布局的确定性与容量、悬浮分层、备齐比例语义
 *    （**缺省按 1**，与 S2 的缺口清单刻意相反）、锅盖掀合缓动、
 *    `setScissorTest` 裁剪矩形的 y 翻转与越界夹取
 *
 * 测不到的（与 README「未被单测覆盖的部分」同源）：门户第二趟渲染的真实画面、
 * 着色器编译是否成功、加法混合在具体 GPU 上的观感。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AI_CORE_LIMITS,
  AI_CORE_PROFILES,
  aiCoreBlend,
  aiCoreColor,
  aiCoreFramePolicy,
  aiCoreLabel,
  aiCorePulse,
  mixHex,
  parseHexColor,
  pulseAmplitude,
  pulseFrequency,
  pulseOffset,
  pulsePhase,
  resolveAiCoreState,
  sanitizeVolume,
  type AiCoreState,
} from '../src/scenes/ai-core.ts';
import {
  DEFAULT_LID_DURATION_MS,
  GOLDEN_ANGLE,
  MAX_LID_ANGLE,
  MAX_PORTAL_INGREDIENTS,
  PORTAL_PALETTE,
  buildMicroScene,
  lidAngle,
  lidOpenness,
  lidProgress,
  portalScissorRect,
  portalSummary,
  resolvePortalMode,
  sanitizeAchieved,
  type PortalIngredient,
} from '../src/scenes/pot-portal.ts';

/* ================================================================== */
/* S12 · AI 光核                                                       */
/* ================================================================== */

test('resolveAiCoreState：脏值一律兜底成 idle，合法值容忍大小写与空白', () => {
  assert.equal(resolveAiCoreState('thinking'), 'thinking');
  assert.equal(resolveAiCoreState('  THINKING '), 'thinking');
  assert.equal(resolveAiCoreState('Speaking'), 'speaking');
  assert.equal(resolveAiCoreState('error'), 'idle');
  assert.equal(resolveAiCoreState(''), 'idle');
  assert.equal(resolveAiCoreState(null), 'idle');
  assert.equal(resolveAiCoreState(42), 'idle');
  assert.equal(resolveAiCoreState(undefined), 'idle');
});

test('sanitizeVolume：NaN / 负数 / >1 全部夹到 [0,1]', () => {
  assert.equal(sanitizeVolume(0), 0);
  assert.equal(sanitizeVolume(0.5), 0.5);
  assert.equal(sanitizeVolume(1), 1);
  assert.equal(sanitizeVolume(1.7), 1); // >1 按满音量，不是按 0
  assert.equal(sanitizeVolume(-0.3), 0);
  assert.equal(sanitizeVolume(Number.NaN), 0);
  assert.equal(sanitizeVolume(Number.POSITIVE_INFINITY), 0, 'Infinity 不是真实音量，按静音兜底');
  assert.equal(sanitizeVolume(null), 0);
  assert.equal(sanitizeVolume(undefined), 0);
});

test('pulseFrequency：idle 恒定；speaking 随音量上浮且有上限', () => {
  // idle 不受音量影响（待机不该被音量打扰）
  assert.equal(pulseFrequency('idle', 0), AI_CORE_PROFILES.idle.frequency);
  assert.equal(pulseFrequency('idle', 1), AI_CORE_PROFILES.idle.frequency);

  // thinking 有基础增益，但不吃音量
  assert.equal(pulseFrequency('thinking', 0), AI_CORE_PROFILES.thinking.frequency);
  assert.ok(pulseFrequency('thinking', 0) > pulseFrequency('idle', 0), '思考要比待机快');

  // speaking：音量 0 → 基础；音量 1 → 基础 + 增益（并被上限夹住）
  const base = pulseFrequency('speaking', 0);
  const loud = pulseFrequency('speaking', 1);
  assert.ok(loud > base, '说话越响亮动越快');
  assert.ok(loud <= AI_CORE_LIMITS.frequency[1], '不超过频率上限');

  // 超大音量不会越过硬边界（音量上限即 1，故频率上限 = 基础 + 增益）
  assert.equal(pulseFrequency('speaking', 99), AI_CORE_PROFILES.speaking.frequency + AI_CORE_PROFILES.speaking.frequencyGain);
  assert.ok(pulseFrequency('speaking', 99) <= AI_CORE_LIMITS.frequency[1], '不超过硬上限');
});

test('pulseAmplitude：三态幅度都在 [0, 0.4] 内且 idle 最小', () => {
  const idle = pulseAmplitude('idle');
  const thinking = pulseAmplitude('thinking');
  const speakingLoud = pulseAmplitude('speaking', 1);

  assert.ok(idle < thinking, '思考幅度大于待机');
  assert.ok(speakingLoud > pulseAmplitude('speaking', 0), '说话幅度随音量上浮');
  for (const value of [idle, thinking, speakingLoud, pulseAmplitude('speaking', 99)]) {
    assert.ok(value >= AI_CORE_LIMITS.amplitude[0] && value <= AI_CORE_LIMITS.amplitude[1], `幅度越界: ${value}`);
  }
});

test('aiCoreBlend：蓝→紫位置；speaking 随音量往紫再推但不超过 1', () => {
  assert.equal(aiCoreBlend('idle'), 0, '待机纯蓝');
  assert.equal(aiCoreBlend('thinking'), 1, '思考推到纯紫');
  assert.equal(aiCoreBlend('speaking', 0), AI_CORE_PROFILES.speaking.blend);

  const loud = aiCoreBlend('speaking', 1);
  assert.ok(loud > aiCoreBlend('speaking', 0), '越响越热');
  assert.ok(loud <= 1, '推不过纯紫');
  // 音量上限即 1，故 blend 上限 = 基准 + 0.22
  assert.equal(aiCoreBlend('speaking', 99), AI_CORE_PROFILES.speaking.blend + 0.22);
});

test('parseHexColor：长短合法、非法返回 null', () => {
  assert.deepEqual(parseHexColor('#3B82F6'), { r: 0x3b, g: 0x82, b: 0xf6 });
  assert.deepEqual(parseHexColor('3B82F6'), { r: 0x3b, g: 0x82, b: 0xf6 });
  assert.deepEqual(parseHexColor('#abc'), { r: 0xaa, g: 0xbb, b: 0xcc });
  assert.equal(parseHexColor('#12345'), null);
  assert.equal(parseHexColor('#gggggg'), null);
  assert.equal(parseHexColor(''), null);
  assert.equal(parseHexColor(null), null);
});

test('mixHex：端点、非法输入与 t 夹取', () => {
  assert.equal(mixHex('#000000', '#ffffff', 0), '#000000');
  assert.equal(mixHex('#000000', '#ffffff', 1), '#ffffff');
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(mixHex('#000000', '#ffffff', 5), '#ffffff', 't>1 夹到端点');
  assert.equal(mixHex('#000000', '#ffffff', -3), '#000000', 't<0 夹到端点');
  assert.equal(mixHex('#000000', 'oops', 0.5), '#000000', '一端非法返回另一端');
  assert.equal(mixHex('oops', '#ffffff', 0.5), '#ffffff');
  assert.equal(mixHex('oops', 'nope', 0.5), '#3B82F6', '两端非法返回兜底色');
  assert.equal(mixHex('#000000', '#ffffff', Number.NaN), '#000000', 'NaN 的 t 按 0');
});

test('aiCoreColor：三态颜色互不相同且都是合法十六进制', () => {
  const colors: string[] = [];
  for (const state of ['idle', 'thinking', 'speaking'] as AiCoreState[]) {
    const color = aiCoreColor(state, 0.5);
    // 大小写都合法（toHex 产出小写，但 colorFrom 常量是大写）
    assert.match(color, /^#[0-9a-fA-F]{6}$/, `非法颜色: ${color}`);
    colors.push(color.toLowerCase());
  }
  assert.equal(new Set(colors).size, 3, '三态颜色必须可区分');
  // mixHex 产出小写，常量是大写 —— 比较时统一大小写
  assert.equal(aiCoreColor('idle').toLowerCase(), AI_CORE_PROFILES.idle.colorFrom.toLowerCase(), '待机 = 色带起点（蓝）');
  assert.equal(aiCoreColor('thinking').toLowerCase(), AI_CORE_PROFILES.idle.colorTo.toLowerCase(), '思考 = 色带终点（紫）');
});

test('pulseOffset：幅度内起伏，NaN 时间按 0', () => {
  const max = pulseAmplitude('thinking', 1);
  for (const t of [0, 0.1, 0.37, 1, 2.5, 100]) {
    const offset = pulseOffset('thinking', 1, t);
    assert.ok(Math.abs(offset) <= max + 1e-12, `t=${t} 越界: ${offset}`);
  }
  assert.equal(pulseOffset('idle', 0, Number.NaN), 0, 'NaN 时间 → 0（GPU 上 sin(NaN) 是未定义行为）');
});

test('pulsePhase：归一化到 [0,1)，负频率与 NaN 安全', () => {
  assert.equal(pulsePhase(1, 0), 0);
  assert.ok(pulsePhase(1, 0.25) > 0.24 && pulsePhase(1, 0.25) < 0.26);
  assert.equal(pulsePhase(1, 1), 0, '整周期归零');
  assert.equal(pulsePhase(1, 1.25), 0.25, '跨周期取模');
  assert.equal(pulsePhase(-2, 0.3), 0.4, '负频率也归一化到 [0,1)');
  assert.equal(pulsePhase(Number.NaN, 0.3), 0, 'NaN 频率按 0');
});

test('aiCorePulse：一次算齐全套 uniform，且 scale = 1 ± 幅度', () => {
  const pulse = aiCorePulse('thinking', 0.5, 1.2);
  assert.equal(pulse.state, 'thinking');
  assert.equal(pulse.volume, 0.5);
  assert.ok(pulse.scale >= 1 - AI_CORE_LIMITS.amplitude[1]);
  assert.ok(pulse.scale <= 1 + AI_CORE_LIMITS.amplitude[1]);
  assert.ok(pulse.glow >= AI_CORE_LIMITS.glow[0] && pulse.glow <= AI_CORE_LIMITS.glow[1]);
  assert.ok(pulse.phase >= 0 && pulse.phase < 1);
  assert.match(pulse.color, /^#[0-9a-fA-F]{6}$/);

  // 脏状态被兜底后，输出仍然是自洽的（不会出现 state='idle' 但颜色是紫的）
  const fallback = aiCorePulse('bogus', 0.9, 0.4);
  assert.equal(fallback.state, 'idle');
  assert.equal(fallback.color.toLowerCase(), AI_CORE_PROFILES.idle.colorFrom.toLowerCase());
  assert.equal(fallback.volume, 0.9, '音量只清洗不丢弃');
});

test('aiCorePulse：相位连续——频率突变时波形不跳', () => {
  // 用 t×f 而非累加相位，就是为了这一条：同一时刻换状态，offset 仍然在幅度内
  const before = pulseOffset('idle', 0, 3.3);
  const after = pulseOffset('thinking', 0, 3.3);
  assert.ok(Math.abs(before) <= AI_CORE_PROFILES.idle.amplitude + 1e-12);
  assert.ok(Math.abs(after) <= AI_CORE_PROFILES.thinking.amplitude + 1e-12);
  // 两者的正弦参数差最多是整周期外的连续量，不允许出现 >1 的跳变
  assert.ok(Math.abs(after - before) < 1, `切换跳变过大: ${before} → ${after}`);
});

test('aiCoreFramePolicy：三档 + reduced-motion 的出帧策略', () => {
  // calm：不建画布
  const calm = aiCoreFramePolicy({ quality: 'calm', state: 'thinking' });
  assert.equal(calm.canvas, false);
  assert.equal(calm.continuous, false);
  assert.ok(calm.reason.length > 0);

  // full：常驻呼吸（全站唯一的活物）
  const full = aiCoreFramePolicy({ quality: 'full', state: 'idle' });
  assert.equal(full.canvas, true);
  assert.equal(full.continuous, true);

  // standard + idle：定格不烧电（§16.4③）
  const standardIdle = aiCoreFramePolicy({ quality: 'standard', state: 'idle' });
  assert.equal(standardIdle.canvas, true);
  assert.equal(standardIdle.continuous, false);

  // standard + thinking/speaking：期间出帧
  assert.equal(aiCoreFramePolicy({ quality: 'standard', state: 'thinking' }).continuous, true);
  assert.equal(aiCoreFramePolicy({ quality: 'standard', state: 'speaking' }).continuous, true);

  // reduced-motion：建画布但不定格之外的任何东西都不动（颜色仍区分状态）
  const reduced = aiCoreFramePolicy({ quality: 'full', state: 'thinking', reducedMotion: true });
  assert.equal(reduced.canvas, true);
  assert.equal(reduced.continuous, false);

  // reduced-motion 也不该把 full 的常驻打开
  assert.equal(aiCoreFramePolicy({ quality: 'full', state: 'speaking', reducedMotion: true }).continuous, false);
});

test('aiCoreLabel：只描述状态，不编造数值', () => {
  assert.equal(aiCoreLabel('idle'), 'AI 助手待机中');
  assert.equal(aiCoreLabel('thinking'), 'AI 助手正在思考');
  assert.equal(aiCoreLabel('speaking', 0.5), 'AI 助手正在语音回复');
  assert.equal(aiCoreLabel('speaking', 0), 'AI 助手正在回复');
  assert.equal(aiCoreLabel('speaking', 0.02), 'AI 助手正在回复', '静音阈值 0.05');
  assert.equal(aiCoreLabel('nonsense'), 'AI 助手待机中', '脏值走兜底态');
  for (const text of [aiCoreLabel('idle'), aiCoreLabel('thinking'), aiCoreLabel('speaking', 1)]) {
    assert.ok(!/\d/.test(text), `文案不该含数值: ${text}`);
  }
});

/* ================================================================== */
/* S10 · 锅下世界门户                                                   */
/* ================================================================== */

const SAMPLE_INGREDIENTS: PortalIngredient[] = [
  { label: '番茄', achieved: 1 },
  { label: '鸡蛋', achieved: 0.5 },
  { label: '葱花' },
  { label: '盐', achieved: 0 },
];

test('sanitizeAchieved：缺省与 NaN 按 1（这里是"锅里有什么"不是"还差什么"）', () => {
  assert.equal(sanitizeAchieved(undefined), 1);
  assert.equal(sanitizeAchieved(null), 1);
  assert.equal(sanitizeAchieved(Number.NaN), 1);
  assert.equal(sanitizeAchieved(0), 0);
  assert.equal(sanitizeAchieved(0.42), 0.42);
  assert.equal(sanitizeAchieved(1), 1);
  assert.equal(sanitizeAchieved(2.5), 1, '越界夹到 1');
  assert.equal(sanitizeAchieved(-1), 0);
});

test('buildMicroScene：向日葵排布确定性 + 容量截断如实上报', () => {
  const scene = buildMicroScene(SAMPLE_INGREDIENTS);
  assert.equal(scene.items.length, 4);
  assert.equal(scene.truncated, 0);
  assert.equal(scene.hasData, true);

  // 同一份输入两次构建必须完全一致（无随机）
  assert.deepEqual(buildMicroScene(SAMPLE_INGREDIENTS), scene);

  // 全部落在锅口半径内、三层悬浮带内
  for (const item of scene.items) {
    const [x, y, z] = item.position;
    assert.ok(Math.hypot(x, z) <= scene.radius + 1e-12, '径向不超锅口');
    assert.ok(y >= scene.baseY - 1e-12 && y <= scene.baseY + scene.height + 1e-12, '高度不越层');
    assert.ok(item.radius > 0);
    assert.ok(item.floatAmplitude > 0);
    assert.match(item.labelText, /./);
  }

  // 三层悬浮：相邻两件的层索引不同（错开避免遮挡）
  const layers = scene.items.map((item) => item.index % 3);
  assert.equal(new Set(layers).size, Math.min(3, scene.items.length));

  // 超过 maxItems 截断，且 truncated 如实告知
  const many: PortalIngredient[] = Array.from({ length: 20 }, (_, i) => ({ label: `食材${i}` }));
  const capped = buildMicroScene(many, { maxItems: 5 });
  assert.equal(capped.items.length, 5);
  assert.equal(capped.truncated, 15);
  assert.equal(capped.hasData, true);

  // 空输入 / 全空标签
  const empty = buildMicroScene([]);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.hasData, false);
  assert.equal(buildMicroScene(null).hasData, false);
  assert.equal(buildMicroScene(undefined).truncated, 0);
  assert.equal(buildMicroScene([{ label: '   ' }, { label: '' }]).items.length, 0, '空标签不算食材');
  assert.equal(buildMicroScene([null as unknown as PortalIngredient]).items.length, 0, '脏条目被过滤');
});

test('buildMicroScene：缺得多的飘得更明显、备齐的更大更实（与 S2 同一条叙事）', () => {
  const scene = buildMicroScene(SAMPLE_INGREDIENTS);
  const [tomato, egg, , salt] = scene.items;

  // 盐 achieved=0 → 浮动幅度最大；番茄 achieved=1 → 最小
  assert.ok(salt.floatAmplitude > egg.floatAmplitude, '缺口越大浮动越明显');
  assert.ok(tomato.floatAmplitude < egg.floatAmplitude);

  // 备齐的半径最大
  assert.ok(tomato.radius > egg.radius);
  assert.ok(salt.radius < egg.radius);

  // 标签文案：备齐只报菜名，有缺口要报百分比
  assert.equal(tomato.labelText, '番茄');
  assert.equal(egg.labelText, '鸡蛋 还差 50%');
  assert.equal(salt.labelText, '盐 还差 100%');
});

test('buildMicroScene：相位错开（相邻两件绝不同频呼吸）', () => {
  const scene = buildMicroScene(SAMPLE_INGREDIENTS);
  for (let i = 1; i < scene.items.length; i += 1) {
    const delta = Math.abs(scene.items[i].floatPhase - scene.items[i - 1].floatPhase);
    assert.ok(delta > 1e-6, `相邻相位过近: ${scene.items[i - 1].floatPhase} vs ${scene.items[i].floatPhase}`);
  }
  // 相位归一化
  for (const item of scene.items) {
    assert.ok(item.floatPhase >= 0 && item.floatPhase < 1);
  }
  // 标签锚点归一化到 [-1, 1]
  for (const item of scene.items) {
    assert.ok(Math.abs(item.labelAnchor[0]) <= 1 + 1e-12);
    assert.ok(Math.abs(item.labelAnchor[1]) <= 1 + 1e-12);
  }
});

test('buildMicroScene：maxItems=0 / 负值时不崩', () => {
  const zero = buildMicroScene(SAMPLE_INGREDIENTS, { maxItems: 0 });
  assert.equal(zero.items.length, 0);
  assert.equal(zero.truncated, 4);

  const negative = buildMicroScene(SAMPLE_INGREDIENTS, { maxItems: -3 });
  assert.equal(negative.items.length, 0);
  assert.equal(negative.truncated, 4);
});

test('lidAngle / lidProgress / lidOpenness：掀合的确定性', () => {
  // 角度：0 合、1 全掀、越界与 NaN 吸附
  assert.equal(lidAngle(0), 0);
  assert.equal(lidAngle(1), MAX_LID_ANGLE);
  assert.equal(lidAngle(0.5), MAX_LID_ANGLE / 2);
  assert.equal(lidAngle(2), MAX_LID_ANGLE);
  assert.equal(lidAngle(-1), 0);
  assert.equal(lidAngle(Number.NaN), 0, 'NaN 进矩阵会整锅消失');

  // 缓动：easeOutCubic，起手快落位慢，严格单调
  let previous = -1;
  for (const ms of [0, 100, 300, 600, 899, 900, 1200]) {
    const value = lidProgress(ms, DEFAULT_LID_DURATION_MS);
    assert.ok(value >= 0 && value <= 1, `进度越界: ${value}`);
    assert.ok(value >= previous, '进度必须单调不减');
    previous = value;
  }
  assert.equal(lidProgress(0), 0);
  assert.equal(lidProgress(DEFAULT_LID_DURATION_MS), 1);
  assert.equal(lidProgress(DEFAULT_LID_DURATION_MS * 2), 1, '超时不回摆');
  assert.equal(lidProgress(100, 0), 1, '时长 0 视为瞬间完成');
  assert.equal(lidProgress(-50), 0, '负时间视为未开始');
  assert.equal(lidProgress(Number.NaN), 0);

  // 起手快：前 1/3 时间完成过半
  assert.ok(lidProgress(300, 900) > 0.5, 'easeOutCubic 前段应过半');
  // 落位慢：最后 1/10 时间增量 < 5%
  assert.ok(lidProgress(900, 900) - lidProgress(810, 900) < 0.05, '末段应明显放缓');

  // 从半开状态继续掀：起点被尊重
  const mid = lidOpenness(0.5, 1, 0);
  assert.ok(Math.abs(mid - 0.5) < 1e-12, 'elapsed=0 时保持起点');
  assert.equal(lidOpenness(0.2, 0.8, DEFAULT_LID_DURATION_MS), 0.8, '跑满到达终点');
  assert.equal(lidOpenness(1, 0, DEFAULT_LID_DURATION_MS), 0, '合上亦然');
  // 脏起点/终点按 0 处理；450ms 时 easeOutCubic 进度 = 1-(1-0.5)³ = 0.875
  assert.equal(lidOpenness(Number.NaN, 1, 450), 0.875, '脏起点按 0');
  assert.equal(lidOpenness(0.5, Number.NaN, 450), 0.5 - 0.5 * 0.875, '脏终点按 0');
  assert.equal(lidOpenness(0.5, 1, Number.NaN), 0.5, '脏耗时按未开始');
});

test('resolvePortalMode：规格三档直接落地 + 空锅不建画布', () => {
  // full → 门户视口（第二趟渲染）
  const full = resolvePortalMode('full', 6);
  assert.equal(full.mode, 'portal');
  assert.equal(full.canvas, true);
  assert.ok(full.reason.includes('full'));

  // standard → 列表展开动画（无 WebGL）
  const standard = resolvePortalMode('standard', 6);
  assert.equal(standard.mode, 'list');
  assert.equal(standard.canvas, false);

  // calm → 静态列表
  const calm = resolvePortalMode('calm', 6);
  assert.equal(calm.mode, 'static');
  assert.equal(calm.canvas, false);

  // 空锅：任何档位都不建画布（空锅比空列表更难解释）
  for (const quality of ['full', 'standard', 'calm'] as const) {
    const result = resolvePortalMode(quality, 0);
    assert.equal(result.mode, 'static');
    assert.equal(result.canvas, false);
    assert.ok(result.reason.length > 0);
  }

  // 脏份数按 0
  assert.equal(resolvePortalMode('full', -2).mode, 'static');
  assert.equal(resolvePortalMode('full', Number.NaN).mode, 'static');
  assert.equal(resolvePortalMode('full', 2.7).mode, 'portal', '小数向下取整');
});

test('portalScissorRect：y 翻转、圆心夹取与画布内收敛', () => {
  // 基础：左上原心的入参翻成左下原点
  const rect = portalScissorRect({
    canvasWidth: 800,
    canvasHeight: 600,
    centerX: 400,
    centerY: 300,
    radiusPx: 100,
  });
  assert.equal(rect.size, 200);
  assert.equal(rect.x, 300);
  assert.equal(rect.y, 200, '600 - 300 - 100');

  // 圆心贴边：夹回画布内
  const near = portalScissorRect({ canvasWidth: 800, canvasHeight: 600, centerX: 790, centerY: 10, radiusPx: 100 });
  assert.equal(near.x, 600, '右侧夹住');
  assert.equal(near.y, 400, '下侧夹住（翻转后）');

  // 半径超画布：退化成内切圆
  const huge = portalScissorRect({ canvasWidth: 300, canvasHeight: 200, centerX: 150, centerY: 100, radiusPx: 5000 });
  assert.equal(huge.size, 200, '取短边');
  assert.equal(huge.x, 50);
  assert.equal(huge.y, 0);

  // 画布比正方形还小：居中（不会出现负 size）
  const tiny = portalScissorRect({ canvasWidth: 50, canvasHeight: 40, centerX: 25, centerY: 20, radiusPx: 100 });
  assert.equal(tiny.size, 40);
  assert.equal(tiny.x, 5);
  assert.equal(tiny.y, 0);

  // 脏输入：NaN / 0 / 负数
  const dirty = portalScissorRect({ canvasWidth: 800, canvasHeight: 600, centerX: Number.NaN, centerY: Number.NaN, radiusPx: 0 });
  assert.equal(dirty.size, 2, '半径至少 1px');
  assert.ok(dirty.x >= 0 && dirty.y >= 0);
  const negative = portalScissorRect({ canvasWidth: 0, canvasHeight: 0, centerX: 0, centerY: 0, radiusPx: -5 });
  assert.equal(negative.size, 2);
  assert.ok(Number.isFinite(negative.x) && Number.isFinite(negative.y));
});

test('portalSummary：读屏文案给得出数量与样名', () => {
  const filled = portalSummary(SAMPLE_INGREDIENTS);
  assert.equal(filled.hasData, true);
  assert.equal(filled.count, 4);
  assert.match(filled.label, /锅里有 4 样食材/);
  assert.ok(filled.label.includes('番茄'));

  const empty = portalSummary([]);
  assert.equal(empty.hasData, false);
  assert.equal(empty.count, 0);
  assert.ok(empty.label.length > 0, '空锅也要有一句话');

  const many = portalSummary(Array.from({ length: 8 }, (_, i) => ({ label: `食材${i}` })));
  assert.match(many.label, /等 8 样/, '超出 4 样时汇总数量');
});

test('常量自洽：调色板非空、黄金角与掀角在合理区间', () => {
  assert.ok(PORTAL_PALETTE.length >= 6, '配色要够循环');
  assert.ok(new Set(PORTAL_PALETTE).size === PORTAL_PALETTE.length, '配色不重复');
  assert.ok(MAX_LID_ANGLE > Math.PI / 4 && MAX_LID_ANGLE < Math.PI / 2, '78° 左右');
  assert.ok(GOLDEN_ANGLE > 2.3 && GOLDEN_ANGLE < 2.5);
  assert.equal(MAX_PORTAL_INGREDIENTS, 12, '与四要素登记的三角面预算一致');
});
