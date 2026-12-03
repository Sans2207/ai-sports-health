/**
 * B1（材质与光）+ B2（动效编排）的纯逻辑测试
 *
 * 这个包的分层纪律（README「分层原则」）：
 *  **凡是不需要 WebGL 就能算的，都必须在不带 .tsx 的纯函数文件里**。
 * 所以本文件能覆盖 B1/B2 的几乎全部决定数字的地方：
 *
 *  - B1：材质参数边界、三点光构成、接地影纹理尺寸与渐变停靠点、
 *        装配弹簧的单调性与收敛（"何时可以停 invalidate"的判据）
 *  - B2：Sparkles 参数边界、S7 汇聚轨迹在 t∈[0,1] 内、
 *        confetti 粒子数上限与 ≤2.5s 时间轴、S8 数字滚动的单调与精确落点、
 *        Trail 历史槽位与透明度衰减
 *
 * 测不到的部分（与 README「未被单测覆盖的部分」同源）：
 *  实际渲染效果、`frameloop="demand"` 下浏览器是否真的不再出帧、
 *  真机帧率。这些必须在浏览器里复核，本文件不假装覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PARTICLE_BUDGET,
  TRAIL_BUDGET,
  clampCount,
  hasSeen,
  markSeen,
  particleBudget,
  prefersReducedMotion,
  qualityFromRichness,
  resolveRichness,
  safeLocalStorage,
  trailBudget,
  type KeyValueStore,
} from '../src/richness.ts';
import {
  BRUSHED_STEEL_BASE,
  CAST_IRON_BASE,
  brushedSteelParams,
  castIronParams,
  createBrushedStreakTexture,
  createGhostMaterial,
  createStudioLighting,
  ghostParams,
  studioLightingSpec,
} from '../src/materials.ts';
import {
  DEFAULT_MAX_TEXTURE_SIZE,
  MIN_TEXTURE_SIZE,
  clampTextureSize,
  contactShadowPlan,
  createContactShadowTexture,
  drawContactShadow,
  nextPowerOfTwo,
  validateStops,
  type CanvasLikeContext,
} from '../src/contact-shadow.ts';
import {
  DEFAULT_ASSEMBLY_SPRING,
  assemblyDuration,
  flightOrigin,
  spreadAngles,
  springPose,
  springProgress,
  springRemaining,
  springSettleTime,
  staggerDelay,
} from '../src/assembly-animation.ts';
import {
  DEFAULT_SPARKLE_COLOR,
  SPARKLE_LIMITS,
  createRandom,
  resolveSparkleOptions,
  sparklePositions,
  sparkleSeeds,
  sparkleTwinkle,
} from '../src/scenes/sparkles.ts';
import {
  DEFAULT_RING_RADII,
  GATHER_INTRO_MS,
  INTRO_SEEN_KEY,
  buildGatheringPlan,
  clamp01,
  gatherProgressAt,
  gatheringSettled,
  gatheringSummary,
  introGate,
  quadraticBezier,
  sampleGatherPath,
} from '../src/scenes/gathering-rings.ts';
import { CONFETTI_BUDGET } from '../src/richness.ts';
import {
  MAX_CELEBRATION_MS,
  celebrationSummary,
  celebrationTimeline,
  confettiParticleOpacity,
  countAlive,
  planConfetti,
  rollNumber,
  sampleCelebration,
  stepConfetti,
} from '../src/confetti.ts';
import {
  DEFAULT_TRAIL,
  clampTrailIndex,
  createTrailBuffer,
  pushTrailSample,
  resolveTrailOptions,
  shouldSampleTrail,
  trailOpacity,
  trailSlotIndex,
  type TrailPose,
} from '../src/scenes/trail.ts';

/* ================================================================== */
/* 华丽档位与预算（§19.1②③）                                            */
/* ================================================================== */

test('定档：flag 关 / 设备不够 / reduced-motion 一律退到 calm', () => {
  assert.equal(resolveRichness({ flagOn: false, tier: 'high' }), 'calm', 'flag 没开就别想华丽');
  assert.equal(resolveRichness({ flagOn: true, tier: 'none' }), 'calm');
  assert.equal(resolveRichness({ flagOn: true, tier: 'low' }), 'calm');
  assert.equal(resolveRichness({ flagOn: true, tier: 'high', reducedMotion: true }), 'calm');
});

test('定档：medium → standard，high → full（§19.1② 两档华丽）', () => {
  assert.equal(resolveRichness({ flagOn: true, tier: 'medium' }), 'standard');
  assert.equal(resolveRichness({ flagOn: true, tier: 'high' }), 'full');
  assert.equal(qualityFromRichness('full'), 'high');
  assert.equal(qualityFromRichness('standard'), 'medium');
  assert.equal(qualityFromRichness('calm'), 'low');
});

test('预算：任何请求都压到档位上限，calm 档恒为 0（氛围层先降级）', () => {
  assert.equal(PARTICLE_BUDGET.full, 260);
  assert.equal(clampCount(Number.NaN, 0, 260), 0, 'NaN 按最小代价处理');
  assert.equal(clampCount(-50, 0, 260), 0);
  assert.equal(clampCount(1e9, 0, 260), 260);
  assert.equal(particleBudget(10_000, 'full'), PARTICLE_BUDGET.full);
  assert.equal(particleBudget(10_000, 'standard'), PARTICLE_BUDGET.standard);
  assert.equal(particleBudget(10_000, 'calm'), 0);
  assert.equal(trailBudget(99, 'standard'), TRAIL_BUDGET.standard);
  assert.equal(trailBudget(99, 'calm'), 0);
  assert.ok(particleBudget(undefined, 'full') > 0, '不给数量时用该档的合理默认值');
});

test('二次访问标记：读写可注入，隐私模式（store=null）不抛错', () => {
  const store = new Map<string, string>();
  const injected: KeyValueStore = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };

  assert.equal(hasSeen(injected, INTRO_SEEN_KEY), false);
  markSeen(injected, INTRO_SEEN_KEY);
  assert.equal(hasSeen(injected, INTRO_SEEN_KEY), true);

  assert.doesNotThrow(() => markSeen(null, INTRO_SEEN_KEY));
  assert.equal(hasSeen(null, INTRO_SEEN_KEY), false, '没有存储时当作没看过');

  assert.equal(typeof INTRO_SEEN_KEY, 'string');
  assert.equal(safeLocalStorage(), null, 'node 环境没有 window');
  assert.equal(prefersReducedMotion(), false, '没有 matchMedia 时按"不限制"处理');
});

/* ================================================================== */
/* B1 材质与光                                                         */
/* ================================================================== */

test('材质：所有数值恒在合法区间，幽灵材质永远半透明', () => {
  for (const quality of ['high', 'medium', 'low'] as const) {
    const iron = castIronParams(quality);
    const steel = brushedSteelParams(quality);
    const ghost = ghostParams(quality);

    for (const m of [iron, steel, ghost]) {
      assert.ok(m.metalness >= 0 && m.metalness <= 1, `metalness=${m.metalness}`);
      assert.ok(m.roughness >= 0.02 && m.roughness <= 1, `roughness=${m.roughness}`);
      assert.ok(m.envMapIntensity >= 0 && m.envMapIntensity <= 4, `envMapIntensity=${m.envMapIntensity}`);
      assert.ok(m.opacity >= 0 && m.opacity <= 1, `opacity=${m.opacity}`);
    }

    assert.equal(ghost.transparent, true, '未达成的片必须半透明 —— 这是「缺失≠零」的画法');
    assert.ok(ghost.opacity < 0.5);
  }
});

test('材质：降画质只改 roughness / envMapIntensity，**不改 metalness**（材料不能被降级换掉）', () => {
  const high = brushedSteelParams('high');
  const low = brushedSteelParams('low');

  assert.equal(high.metalness, low.metalness, 'metalness 是物性：亮钢材降级后仍是钢材');
  assert.ok(low.roughness > high.roughness, '低画质损失的是反射细节');
  assert.ok(low.envMapIntensity < high.envMapIntensity);
  assert.equal(BRUSHED_STEEL_BASE.metalness > CAST_IRON_BASE.metalness, true, '不锈钢比铸铁更像金属');
});

test('材质：非法输入被夹回合法值（NaN 不能一路传到 three）', () => {
  const iron = castIronParams('medium', { metalness: Number.NaN, roughness: -3, envMapIntensity: 99, opacity: 5 });
  assert.ok(Number.isFinite(iron.metalness) && iron.metalness >= 0 && iron.metalness <= 1);
  assert.ok(iron.roughness >= 0.02);
  assert.ok(iron.envMapIntensity <= 4);
  assert.equal(iron.opacity, 1);

  const material = createGhostMaterial('medium');
  assert.equal(material.transparent, true);
  material.dispose();
});

test('三点光：主光/补光/轮廓光齐全，参数有限且为正', () => {
  for (const quality of ['high', 'medium', 'low'] as const) {
    const spec = studioLightingSpec(quality);

    assert.ok(spec.ambient.intensity > 0);
    assert.ok(spec.key.intensity > 0);
    assert.ok(spec.fill.intensity > 0);
    assert.ok(spec.rim.intensity > 0);
    assert.ok(spec.key.intensity > spec.fill.intensity, '主光必须强于补光，否则没有明暗关系');

    for (const light of [spec.key, spec.fill, spec.rim]) {
      for (const axis of light.position) assert.ok(Number.isFinite(axis), `灯光位置出现非法值 ${axis}`);
      assert.ok(light.intensity > 0);
    }

    assert.ok(spec.rim.angle > 0 && spec.rim.angle < Math.PI / 2, '轮廓光必须是窄光斑');
    assert.ok(spec.rim.position[2]! < 0, '轮廓光要从背后打过来');
  }

  assert.ok(studioLightingSpec('high').softboxes.length >= 3, 'high 档才有柔光箱（PMREM 烘焙用）');
  assert.equal(studioLightingSpec('low').softboxes.length, 0, 'low 档不烘环境贴图');
  assert.equal(studioLightingSpec('low').shadows, false);
});

test('影棚灯组：没有 renderer 时退回纯实时光（降级替身），可整体调光与释放', () => {
  const rig = createStudioLighting({ quality: 'medium' });

  assert.equal(rig.environment, null, '没有 renderer 就不打 envMap —— 而不是让金属全黑');
  assert.ok(rig.group.children.length >= 4, '环境光 + 主光 + 补光 + 轮廓光');
  assert.ok(rig.group.children.some((child) => child.name === 'key'));
  assert.ok(rig.group.children.some((child) => child.name === 'fill'));
  assert.ok(rig.group.children.some((child) => child.name === 'rim'));

  rig.setIntensity(0.5);
  rig.setIntensity(Number.NaN);
  assert.doesNotThrow(() => rig.dispose());
  assert.equal(rig.group.children.length, 0, '释放后不该留下孤儿节点');
});

test('拉丝贴图：SSR / node 环境返回 null，不抛错（降级替身由此成立）', () => {
  assert.equal(createBrushedStreakTexture(128), null);
});

/* ================================================================== */
/* 接地柔影                                                            */
/* ================================================================== */

test('纹理尺寸：吸成 2 的幂并夹在 [32, 512]', () => {
  assert.equal(nextPowerOfTwo(1), 1);
  assert.equal(nextPowerOfTwo(100), 128);
  assert.equal(nextPowerOfTwo(256), 256);
  assert.equal(nextPowerOfTwo(Number.NaN), 1, '非法值不让进 three');
  assert.equal(nextPowerOfTwo(-8), 1);

  assert.equal(clampTextureSize(100), 128);
  assert.equal(clampTextureSize(1), MIN_TEXTURE_SIZE, '小于下限吸到 32');
  assert.equal(clampTextureSize(4096), DEFAULT_MAX_TEXTURE_SIZE, '大于上限吸到 512');

  for (const size of [32, 64, 128, 256, 512]) {
    const value = clampTextureSize(size);
    assert.equal(Math.log2(value) % 1, 0, `${value} 必须是 2 的幂`);
    assert.ok(value >= MIN_TEXTURE_SIZE && value <= DEFAULT_MAX_TEXTURE_SIZE);
  }
});

test('接地影 plan：尺寸随画质走，影面跟着接地半径缩放，不透明度恒在 0~1', () => {
  const medium = contactShadowPlan({ radius: 1, padding: 1.35, opacity: 0.55 });
  assert.equal(medium.textureSize, 256);
  assert.equal(Math.round(medium.planeSize * 1000), Math.round(1 * 2 * 1.35 * 1000));
  assert.equal(medium.opacity, 0.55);

  assert.equal(contactShadowPlan({ quality: 'high' }).textureSize, 512);
  assert.equal(contactShadowPlan({ quality: 'low' }).textureSize, 128);
  assert.equal(contactShadowPlan({ quality: 'high', maxTextureSize: 128 }).textureSize, 128, '上限优先于画质建议值');

  assert.equal(contactShadowPlan({ opacity: 5 }).opacity, 1, '不合法的不透明度要夹住');
  assert.equal(contactShadowPlan({ opacity: Number.NaN }).opacity, 0.55, 'NaN 回落默认值');
  assert.ok(contactShadowPlan({ opacity: 0.55, quality: 'low' }).opacity < 0.55, '低端机把影子压淡');

  assert.ok(medium.y > 0, '必须离地一点点，否则与地面 z-fighting');
  assert.equal(validateStops(medium.stops), true, '渐变停靠点必须严格递增且落在 0~1');
});

test('接地影渐变：停靠点严格递增、alpha 单调衰减（假 ctx 验证，不需要浏览器）', () => {
  const plan = contactShadowPlan({ radius: 1.2 });
  const offsets: number[] = [];
  const colors: string[] = [];
  let cleared = 0;
  let filled = 0;

  const fake: CanvasLikeContext = {
    clearRect: () => {
      cleared += 1;
    },
    createRadialGradient: () => ({
      addColorStop: (offset: number, color: string) => {
        offsets.push(offset);
        colors.push(color);
      },
    }),
    fillRect: () => {
      filled += 1;
    },
    fillStyle: '',
  };

  drawContactShadow(fake, plan);

  assert.equal(cleared, 1, '先擦一遍，避免复用画布时叠加油污');
  assert.equal(filled, 1);
  assert.ok(offsets.length >= 2);
  let previous = -1;
  for (const offset of offsets) {
    assert.ok(offset >= 0 && offset <= 1, `停靠点 ${offset} 越界`);
    assert.ok(offset > previous, '停靠点必须递增，否则 Canvas 会抛 IndexSizeError');
    previous = offset;
  }
  for (const color of colors) assert.match(color, /^rgba\(0,0,0,/);

  assert.equal(createContactShadowTexture({ radius: 1 }), null, 'node 里没有 document → 走降级替身');
});

/* ================================================================== */
/* B1 装配弹簧                                                         */
/* ================================================================== */

test('弹簧：t=0 剩余为 1，随后单调递减趋于 0（ζ=1 临界阻尼）', () => {
  assert.equal(Math.round(springRemaining(0) * 1e12) / 1e12, 1);

  let previous = 1;
  for (let t = 0.05; t <= 2; t += 0.05) {
    const remaining = springRemaining(t);
    assert.ok(remaining < previous + 1e-12, `剩余位移在 t=${t} 处没有继续下降`);
    assert.ok(remaining > 0, 'ζ≥1 不该震荡过冲到负值');
    previous = remaining;
  }
  assert.ok(springRemaining(2) < 0.02, '两秒内必须基本到位');
});

test('弹簧位姿：progress 单调递增，且位移分量单调推向终点（可据此stop帧）', () => {
  const options = { from: [3.4, 1.4, 2.0] as const, to: [0.5, 0, 0] as const };

  let previousProgress = -1;
  let previousDistance = Number.POSITIVE_INFINITY;
  for (let t = 0; t <= 1.2; t += 0.01) {
    const pose = springPose(t, options);
    assert.ok(pose.progress >= previousProgress - 1e-9, `progress 在 t=${t} 处回退了`);
    assert.ok(pose.progress >= 0 && pose.progress <= 1, `progress=${pose.progress} 越界`);

    const distance = Math.hypot(
      pose.position[0] - options.to[0],
      pose.position[1] - options.to[1],
      pose.position[2] - options.to[2],
    );
    assert.ok(distance <= previousDistance + 1e-9, `在 t=${t} 处反而远离了装配位`);
    previousProgress = pose.progress;
    previousDistance = distance;
  }
});

test('弹簧位姿：终点精确落在装配位，且 settled=true（就可以停 invalidate）', () => {
  const options = { from: [3.4, 1.4, 2.0] as const, to: [0.5, 0, 0] as const };
  const settleAt = springSettleTime(DEFAULT_ASSEMBLY_SPRING.omega, DEFAULT_ASSEMBLY_SPRING.zeta, DEFAULT_ASSEMBLY_SPRING.epsilon);
  const pose = springPose(settleAt + 0.05, options);

  // epsilon 是"剩余位移比例"，所以位置误差 = epsilon × 起点到装配位的距离
  const span = Math.hypot(options.from[0] - options.to[0], options.from[1] - options.to[1], options.from[2] - options.to[2]);
  const tol = DEFAULT_ASSEMBLY_SPRING.epsilon * span * 1.01;

  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(pose.position[axis]! - options.to[axis]!) < tol, `第 ${axis} 轴没到位`);
  }
  assert.equal(pose.settled, true, '到位之后必须返回 settled，否则会一直空转出帧');
  assert.equal(pose.opacity, 1);
  assert.equal(pose.scale, 1);
  assert.ok(springPose(settleAt, options).settled, '刚好到 solve 时间也算到位');
  assert.equal(springPose(0, options).settled, false);
});

test('弹簧：settleTime 之后剩余位移确实小于 epsilon（两种打包方式一致）', () => {
  const epsilon = DEFAULT_ASSEMBLY_SPRING.epsilon;
  for (const zeta of [1, 1.4, 2.5]) {
    const settle = springSettleTime(9, zeta, epsilon);
    assert.ok(Number.isFinite(settle) && settle > 0, `ζ=${zeta} 没算出有限的收敛时间`);
    assert.ok(Math.abs(springRemaining(settle, 9, zeta)) <= epsilon + 1e-9, `ζ=${zeta} 的收敛判定不成立`);
    assert.ok(Math.abs(springRemaining(settle - 0.05, 9, zeta)) > epsilon, `ζ=${zeta} 的收敛时间偏保守`);
  }
});

test('装配编排：错峰封顶、起飞角均分、总时长 = 最后一片延迟 + 单片收敛', () => {
  assert.equal(staggerDelay(0), 0);
  assert.equal(staggerDelay(3), 0.055 * 3);
  assert.equal(staggerDelay(999), 0.42, '错峰总量必须封顶，否则十条以上会拖过 1s');
  assert.equal(staggerDelay(Number.NaN), 0);

  const angles = spreadAngles(6);
  assert.equal(angles.length, 6);
  const unique = new Set(angles.map((a) => a.toFixed(6)));
  assert.equal(unique.size, 6, '六片的起飞角必须互不相同');

  const origin = flightOrigin([0.5, 0, 0], 0, 3.4);
  assert.ok(Math.abs(origin[0] - 0.5 - 3.4) < 1e-9, '角度 0 的起飞位在 +X 方向 3.4 处');
  assert.ok(origin[1]! > 0, '起飞位略高于装配位，飞入时才读得出下落');

  const settle = springSettleTime();
  assert.ok(assemblyDuration(6) >= settle, '总时长不可能短于单片收敛时间');
  assert.ok(assemblyDuration(6) < settle + 0.5, '错峰封顶后总时长不该失控');
  assert.equal(springProgress(0), 0);
  assert.equal(springProgress(Number.POSITIVE_INFINITY), 1);
});

/* ================================================================== */
/* B2 Sparkles                                                         */
/* ================================================================== */

test('Sparkles 参数边界：任何非法输入都被夹住，且 count 不越过档位预算', () => {
  const standard = resolveSparkleOptions({ count: Number.NaN, size: Number.NaN, speed: -5, opacity: 9, drift: Number.NaN });

  assert.equal(standard.count, Math.round(PARTICLE_BUDGET.standard * 0.6), 'NaN 数量给该档默认值');
  assert.equal(standard.size, 11, 'NaN 尺寸回落到默认而不是变成 0 或 NaN 顶点');
  assert.equal(standard.speed, SPARKLE_LIMITS.speed[0]);
  assert.equal(standard.opacity, SPARKLE_LIMITS.opacity[1]);
  assert.equal(standard.drift, 0.05);
  assert.equal(standard.color, DEFAULT_SPARKLE_COLOR);

  const huge = resolveSparkleOptions({ count: 10_000, size: 1e6, tier: 'full' });
  assert.equal(huge.count, PARTICLE_BUDGET.full, '再大的请求也不越过 full 档预算');
  assert.equal(huge.size, SPARKLE_LIMITS.size[1]);

  const negative = resolveSparkleOptions({ count: -20, size: -1, tier: 'standard' });
  assert.equal(negative.count, 0, '负数粒数按 0 处理（组件会因此返回降级替身）');
  assert.equal(negative.size, SPARKLE_LIMITS.size[0]);

  assert.equal(resolveSparkleOptions({ tier: 'calm' }).count, 0, 'calm 档不给粒子');
});

test('Sparkles 分布：同一种子永得同一份分布，且全在分布盒内', () => {
  const scale = [1.2, 0.85, 1.2] as const;
  const first = sparklePositions(48, 7, scale);
  const second = sparklePositions(48, 7, scale);

  assert.equal(first.length, 48 * 3);
  assert.deepEqual(Array.from(first), Array.from(second), '种子化随机必须可复现（截图对比才有意义）');

  for (let i = 0; i < 48; i += 1) {
    assert.ok(Math.abs(first[i * 3]!) <= scale[0] + 1e-9);
    assert.ok(Math.abs(first[i * 3 + 1]!) <= scale[1] + 1e-9);
    assert.ok(Math.abs(first[i * 3 + 2]!) <= scale[2] + 1e-9);
  }

  const seeds = sparkleSeeds(48, 7);
  assert.equal(seeds.length, 48);
  for (const value of seeds) assert.ok(value >= 0 && value < 1);

  const random = createRandom(20261015);
  const a = random();
  const b = random();
  assert.ok(a >= 0 && a < 1 && b >= 0 && b < 1);
  assert.notEqual(a, b);
});

test('Sparkles 闪烁：亮度恒在 0~1，非法时间不产生 NaN', () => {
  for (const t of [0, 0.3, 1.7, Number.NaN, Number.POSITIVE_INFINITY]) {
    const value = sparkleTwinkle(0.42, t);
    assert.ok(Number.isFinite(value), `t=${t} 得到了非法亮度`);
    assert.ok(value >= 0 && value <= 1);
    assert.notEqual(sparkleTwinkle(0.11, 0), sparkleTwinkle(0.87, 0), '同一时刻不同种子亮度应当不同（否则整片同频呼吸）');
  }
});

/* ================================================================== */
/* B2 S7 汇聚开场                                                      */
/* ================================================================== */

test('S7 时长：默认 ≤1.2s（规格 §19.3 S7 的硬指标）', () => {
  assert.ok(GATHER_INTRO_MS <= 1200, `开场 ${GATHER_INTRO_MS}ms 超了 1.2s`);
  assert.ok(GATHER_INTRO_MS >= 600, '太快就读不出"汇聚"，只是一个闪现');
});

test('S7 编排：粒子数受控、三环都有人、延迟 ≤0.35', () => {
  const plan = buildGatheringPlan({ count: 180 });

  assert.equal(plan.particles.length, 180, '配额应当用满请求数');
  assert.equal(plan.ringCount, 3);
  assert.equal(plan.ringRadii.length, 3);
  assert.equal(plan.durationMs, GATHER_INTRO_MS);

  const perRing = new Set(plan.particles.map((p) => p.ring));
  assert.equal(perRing.size, 3, '三环不能有一环是空的');

  for (const particle of plan.particles) {
    assert.ok(particle.delay01 >= 0 && particle.delay01 <= 0.35, '预留至少 65% 的时间给收拢');
    assert.ok(particle.seed >= 0 && particle.seed < 1);
    for (const axis of [...particle.start, ...particle.control, ...particle.target]) {
      assert.ok(Number.isFinite(axis), '轨迹点出现非法值会让整片点云消失');
    }
  }

  // 外环半径最大 → 分到的粒子最多（按半径加权，视觉密度才均匀）
  const counts = [0, 1, 2].map((ring) => plan.particles.filter((p) => p.ring === ring).length);
  assert.ok(counts[0]! > counts[2]!);

  assert.equal(buildGatheringPlan({ count: Number.NaN }).particles.length, 0, '非法数量不生成粒子');
  assert.equal(buildGatheringPlan({ count: 1e6 }).particles.length, 600, '请求量也要有绝对上限');
  assert.match(gatheringSummary(plan), /3 环/);
  assert.match(gatheringSummary(plan), /1\.10 秒/);
  assert.deepEqual([...DEFAULT_RING_RADII], [1.05, 0.78, 0.52]);
});

test('S7 轨迹：t∈[0,1] 时所有派生量都不越界，且不跑出凸包', () => {
  const plan = buildGatheringPlan({ count: 60, seed: 5 });

  for (const particle of plan.particles) {
    for (let t = 0; t <= 1.0001; t += 0.02) {
      const sample = sampleGatherPath(particle, t);

      assert.ok(sample.progress >= 0 && sample.progress <= 1, `progress=${sample.progress} 越出 [0,1]`);
      assert.ok(sample.opacity >= 0 && sample.opacity <= 1, `opacity=${sample.opacity} 越界`);
      assert.ok(sample.scale > 0 && sample.scale <= 1, `scale=${sample.scale} 越界`);

      for (const axis of sample.position) assert.ok(Number.isFinite(axis), `t=${t} 处位置非法`);

      // 二次贝塞尔的凸包性质：每一轴都夹在 start / control / target 三者之间
      for (let axis = 0; axis < 3; axis += 1) {
        const lo = Math.min(particle.start[axis]!, particle.control[axis]!, particle.target[axis]!) - 1e-9;
        const hi = Math.max(particle.start[axis]!, particle.control[axis]!, particle.target[axis]!) + 1e-9;
        assert.ok(sample.position[axis]! >= lo && sample.position[axis]! <= hi, `t=${t} 轴 ${axis} 飞出了凸包`);
      }
    }
  }
});

test('S7 收敛：t=1 精确落到位，且 t 越界时被夹端面', () => {
  const plan = buildGatheringPlan({ count: 40, seed: 11 });

  for (const particle of plan.particles) {
    const landed = sampleGatherPath(particle, 1);
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(Math.abs(landed.position[axis]! - particle.target[axis]!) < 1e-9, `第 ${axis} 轴没有精确落在环上`);
    }
    assert.equal(landed.opacity, 1);
    assert.equal(landed.scale, 1);
    assert.equal(landed.settled, true);

    // 越界时间一律吸附到端面：负数停在起飞位，超过 1 停在环上
    const early = sampleGatherPath(particle, -3);
    assert.deepEqual([...early.position], [...particle.start]);
    assert.equal(early.progress, 0);

    const late = sampleGatherPath(particle, 99);
    assert.deepEqual([...late.position], [...landed.position]);
  }

  assert.equal(gatheringSettled(plan, 0.5), false);
  assert.equal(gatheringSettled(plan, 1), true);
  assert.equal(gatherProgressAt(Number.NaN, 1000), 1, '非法时间按"已经放完"处理');
  assert.equal(gatherProgressAt(-5, 1000), 0);
  assert.equal(gatherProgressAt(500, 1000), 0.5);
  assert.equal(clamp01(Number.NaN), 0);
});

test('S7 贝塞尔：凸包性质独立于偶然参数（纯函数自检）', () => {
  const a = [0, 0, 0] as const;
  const control = [2, 3, -4] as const;
  const b = [1, 1, 1] as const;
  const mid = quadraticBezier(a, control, b, 0.5);
  // 中点应等于 (a + 2c + b)/4
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(Math.abs(mid[axis]! - (a[axis]! + 2 * control[axis]! + b[axis]!) / 4) < 1e-12);
  }
  assert.deepEqual([...quadraticBezier(a, control, b, 0)], [...a]);
  assert.deepEqual([...quadraticBezier(a, control, b, 1)], [...b]);
});

test('S7 门禁：五条任一命中都不播，但**静态三环仍然要画**（除了设备不支持）', () => {
  const base = { enabled: true, canRender3d: true, tier: 'standard' as const, seen: false, reducedMotion: false };

  const first = introGate(base);
  assert.equal(first.play, true);
  assert.equal(first.renderStatic, true);

  for (const patch of [
    { enabled: false },
    { canRender3d: false },
    { tier: 'calm' as const },
    { reducedMotion: true },
    { seen: true },
  ]) {
    const result = introGate({ ...base, ...patch });
    assert.equal(result.play, false, `门禁 ${JSON.stringify(patch)} 没有生效`);
    assert.ok(result.reason.length > 0, '每一条不播都要能给用户一个解释');
  }

  const unsupported = introGate({ ...base, enabled: false });
  assert.equal(unsupported.renderStatic, false, '连 3D 都跑不了就不画三环，交给 2D');

  const second = introGate({ ...base, seen: true });
  assert.match(second.reason, /非首次进入/);
});

/* ================================================================== */
/* B2 S8 PR 庆祝                                                       */
/* ================================================================== */

test('S8 时间轴：总时长恒 ≤2.5s（规格 §19.3 S8 硬指标）', () => {
  const timeline = celebrationTimeline();
  assert.ok(timeline.totalMs <= MAX_CELEBRATION_MS, `${timeline.totalMs}ms 超了 2.5s`);
  assert.equal(timeline.totalMs, timeline.swingMs + timeline.freezeMs + timeline.burstMs + timeline.rollMs);

  const bloated = celebrationTimeline({ swingMs: 3000, freezeMs: 2000, burstMs: 2000, rollMs: 4000 });
  assert.equal(bloated.totalMs, MAX_CELEBRATION_MS, '超长输入必须被压回来，而不是放任超标');
  assert.ok(bloated.swingMs > 0 && bloated.freezeMs > 0 && bloated.burstMs > 0, '压缩时相位不能被压没');

  const garbage = celebrationTimeline({ swingMs: Number.NaN, rollMs: -20 });
  assert.ok(garbage.totalMs <= MAX_CELEBRATION_MS);
  assert.ok(Number.isFinite(garbage.swingMs) && garbage.rollMs >= 0);
});

test('S8 数字滚动：单调不减，且**终点精确等于新纪录**（不许约等于）', () => {
  let previous = Number.NEGATIVE_INFINITY;
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const value = rollNumber(100, 107.5, t);
    assert.ok(value >= previous - 1e-12, `t=${t} 处数字回退了，读起来会像纪录被改小`);
    previous = value;
  }
  assert.equal(rollNumber(100, 107.5, 1), 107.5, '落点必须精确');
  assert.equal(rollNumber(100, 107.5, 0), 100);
  assert.equal(rollNumber(Number.NaN, Number.NaN, 1), 0, '非法输入不产生 NaN 文本');
  assert.equal(rollNumber(5, 5, 0.5), 5, '没破纪录时数字也不许漂');
});

test('S8 相位顺序：挥动 → 定格 → 爆炸 → 滚动，且彩纸只在爆炸之后才开画', () => {
  const timeline = celebrationTimeline();
  const record = { from: 100, to: 107.5 };

  assert.equal(sampleCelebration(timeline, 0, record).burstStarted, false);
  assert.equal(sampleCelebration(timeline, timeline.swingMs - 1, record).phase, 'swing');
  assert.equal(sampleCelebration(timeline, timeline.swingMs + 1, record).phase, 'freeze');

  const atBurst = sampleCelebration(timeline, timeline.swingMs + timeline.freezeMs + 1, record);
  assert.equal(atBurst.phase, 'burst');
  assert.equal(atBurst.burstStarted, true, '必须先举手，注意力到位了才释放');
  assert.ok(atBurst.numberValue === 100, '爆炸瞬间数字还没开始滚');

  const rolling = sampleCelebration(timeline, timeline.totalMs - 1, record);
  assert.equal(rolling.phase, 'rolling');
  assert.ok(rolling.numberValue > 100 && rolling.numberValue <= 107.5);
  assert.ok(rolling.burstOpacity < 1, '彩纸要自己收干净，不能等组件卸载');

  const finished = sampleCelebration(timeline, timeline.totalMs, record);
  assert.equal(finished.numberValue, 107.5, '结束时必须是精确新纪录');
  assert.equal(finished.finished, true);

  // 全过程数字单调不减
  let previous = 0;
  for (let ms = 0; ms <= timeline.totalMs; ms += 10) {
    const value = sampleCelebration(timeline, ms, record).numberValue;
    assert.ok(value >= previous - 1e-12);
    previous = value;
  }

  assert.equal(sampleCelebration(timeline, Number.NaN, record).numberValue, 100, '非法时间按起点处理');
  assert.match(celebrationSummary(100, 107.5), /100kg → 107\.5kg/);
});

test('S8 彩纸：数量有硬上限，calm 档为 0（§19.1③ 氛围层先降级）', () => {
  for (const tier of ['full', 'standard'] as const) {
    const particles = planConfetti({ tier, count: 10_000 });
    assert.equal(particles.length, CONFETTI_BUDGET[tier], `${tier} 档应当被压到预算上限`);
    assert.ok(particles.length <= 180, '180 是 2D canvas 单次庆祝的绝对上限');
  }
  assert.equal(planConfetti({ tier: 'calm' }).length, 0, 'calm 档不放彩纸');
  assert.equal(planConfetti({ tier: 'full', count: Number.NaN }).length, Math.round(CONFETTI_BUDGET.full * 0.7));

  const particles = planConfetti({ tier: 'standard', count: 40 });
  for (const p of particles) {
    assert.ok(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1, '粒子出生在归一化画布内');
    assert.ok(p.life > 0);
  }
});

test('S8 物理：推进后坐标仍有限，寿命到头全部消亡（无常驻成本）', () => {
  const particles = planConfetti({ tier: 'full', count: 120 });
  assert.ok(countAlive(particles) > 0);

  for (let i = 0; i < 200; i += 1) stepConfetti(particles, 1 / 60);
  for (const p of particles) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), '出现 NaN 坐标会把整块 canvas 画坏');
    assert.ok(Number.isFinite(p.rot));
  }
  assert.equal(countAlive(particles), 0, '寿命结束就该全部消亡');
  assert.equal(confettiParticleOpacity(particles[0]!), 0);

  // dt 非法（首帧常见的巨大 delta / NaN）不清空也不推进
  const frozen = planConfetti({ tier: 'standard', count: 20 });
  const snapshot = frozen.map((p) => p.y);
  stepConfetti(frozen, Number.NaN);
  assert.deepEqual(frozen.map((p) => p.y), snapshot);

  const fresh = planConfetti({ tier: 'standard', count: 4, seed: 1 });
  assert.equal(confettiParticleOpacity(fresh[0]!), 1, '刚出生的粒子是全不透明的');
  stepConfetti(fresh, 0.05);
  assert.ok(countAlive(fresh) > 0);
});

/* ================================================================== */
/* B2 Trail                                                            */
/* ================================================================== */

test('Trail 参数：非法值被夹取，slots 不越档位预算', () => {
  const resolved = resolveTrailOptions({ slots: Number.NaN, intervalSec: -1, fade: 9 });
  assert.equal(resolved.slots, DEFAULT_TRAIL.slots);
  assert.equal(resolved.intervalSec, 0);
  assert.equal(resolved.fade, 1);
  assert.equal(trailBudget(999, 'standard'), TRAIL_BUDGET.standard, '每个副本是一次 draw call，必须封顶');
  assert.equal(trailBudget(999, 'calm'), 0);
});

test('Trail 历史缓冲：写满之前不越界，游标回绕安全', () => {
  const buffer = createTrailBuffer(4);
  assert.equal(buffer.length, 4);

  let cursor = 0;
  const pose = (value: number): TrailPose => ({ position: [value, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] });

  for (let i = 0; i < 10; i += 1) cursor = pushTrailSample(buffer, cursor, pose(i));

  assert.ok(cursor >= 0 && cursor < buffer.length, '游标必须始终在槽内');
  for (const slot of buffer) assert.ok(slot.position.every((axis) => Number.isFinite(axis)));

  const empty = createTrailBuffer(0);
  assert.equal(pushTrailSample(empty, 0, pose(1)), 0, '没有槽位也不该崩');
  assert.ok(shouldSampleTrail(1, -999, 0.04));
  assert.equal(shouldSampleTrail(1.01, 1, 0.04), false, '未到间隔不采样');
  assert.equal(clampTrailIndex(Number.NaN, 4), 0);
  assert.equal(clampTrailIndex(-1, 4), 3);
});

test('Trail 副本：历史没写满时全部退化为最新一格（否则开场会闪一道黑影）', () => {
  const total = 5;
  // filled=1（只采过一次）时，任何副本都只能读到那一格
  for (let i = 0; i < total; i += 1) {
    assert.equal(trailSlotIndex(i, 1, 1, total), 0);
  }
  // 写满之后，副本越旧读到的历史越靠后
  const latest = trailSlotIndex(0, 3, total, total);
  const oldest = trailSlotIndex(4, 3, total, total);
  assert.notEqual(latest, oldest);
  assert.ok(latest >= 0 && latest < total && oldest >= 0 && oldest < total);
});

test('Trail 透明度：越旧越淡、恒在 0~1、静止时全隐', () => {
  let previous = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 5; i += 1) {
    const value = trailOpacity(i, 5, 0.45, true);
    assert.ok(value >= 0 && value <= 1, `第 ${i} 个副本的不透明度越界`);
    assert.ok(value < previous, '残影必须越旧越淡，方向反了会读作预知的鬼影');
    previous = value;
  }
  assert.equal(trailOpacity(0, 5, 0.45, false), 0, '不在运动时残影全隐');
  assert.equal(trailOpacity(0, 0, 0.45, true) <= 0.45, true);
  assert.ok(trailOpacity(0, 5, Number.NaN, true) === 0, '非法 fade 按 0 处理');
});
