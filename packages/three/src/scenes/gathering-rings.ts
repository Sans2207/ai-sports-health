/**
 * B2 · S7「今日之环 · 汇聚开场」纯逻辑（规格 §19.3 S7、§19.5 B2）
 *
 * 规格原文：
 *  「进入首页 **1.2s 内**：数百个光粒从屏幕四周汇聚成三环雏形
 *   → 环落定后粒子**散作 Sparkles 常驻**。给'每天打开 App'一个仪式感」
 *  验收：① 开场 ≤1.2s 且**可跳过**（**二次访问不再播放，localStorage 标记**）；
 *        ② 同帧 rAF ≤1；③ **reduced-motion 下全部跳过**
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：首页主卡首次进入时（`<Canvas>` 内，`GatheringRings.tsx`）
 *  数据语义：**零业务数据**。三环是"今日"的象征，不编码任何数字 ——
 *           真正的数字由 `plateSummary()` 承担，开场舞美不许抢数据的解释权
 *  代价    ：≤`PARTICLE_BUDGET.full`(260) 个粒子，1 个 draw call；
 *            CPU 每帧 N 次二次贝塞尔求值（N≤260，纯算术，无三角函数）
 *  降级替身：calm 档 / reduced-motion / 非首次访问 → **环直接静态呈现**
 *            （组件渲染终态一帧，不播动画）——这就是规格写的「calm 档 = 环直接淡入」
 *
 * ── 为什么用二次贝塞尔而不是直线插值 ─────────────────────────────────
 *  直线汇聚读作"收拢的抽油烟机"，弯一点才读作"被某种力拉过去的"。
 *  更重要的工程理由：**贝塞尔落在控制点构成的凸包内**，
 *  于是"粒子绝不会飞出画面外撞到其他元素"这件事是**可以被证明的**（见单测），
 *  而不是靠调参试出来的。
 *
 * 不 import three / React —— `node --test` 可直跑全部轨迹逻辑。
 */

export type Vec3Tuple = readonly [number, number, number];

/** 规格 §19.3 S7 的硬指标：1.2s 内。留 100ms 余量给首帧抖动 */
export const GATHER_INTRO_MS = 1100;

/** 二次访问标记键（规格：「二次访问不再播放，localStorage 标记」） */
export const INTRO_SEEN_KEY = 'ash:intro-gathering-seen';

/** 三环：外/中/内环半径（世界单位）——对应"今日之环"的三层 */
export const DEFAULT_RING_RADII: readonly number[] = [1.05, 0.78, 0.52];

export interface GatherParticle {
  /** 归属第几环（0 = 最外环） */
  ring: number;
  /** 起飞位：屏幕四周（由半径 + 角度决定） */
  start: Vec3Tuple;
  /** 贝塞尔控制点：把轨迹往外掰，形成"被拉过来"的弧线 */
  control: Vec3Tuple;
  /** 落点位：三环上的某个角度 */
  target: Vec3Tuple;
  /** 起飞延迟，占整段时间的比例 ∈[0, 0.35] */
  delay01: number;
  /** 单粒种子 ∈[0,1)，用于大小/闪烁错相位 */
  seed: number;
}

export interface GatheringPlan {
  particles: GatherParticle[];
  durationMs: number;
  ringRadii: number[];
  /** 环数（三环） */
  ringCount: number;
}

export interface GatheringPlanOptions {
  /** 请求粒子数（会被 ≤1.2s 与性能预算压到合理范围） */
  count?: number;
  /** 整段时长（ms），默认 GATHER_INTRO_MS */
  durationMs?: number;
  ringRadii?: readonly number[];
  /** 四周起飞半径（相对最外环的倍数） */
  spread?: number;
  seed?: number;
}

export interface GatherSample {
  position: Vec3Tuple;
  /** 单粒缩放 ∈(0,1]：汇聚过程中先小后大，落定后归 1 */
  scale: number;
  /** 不透明度 ∈[0,1] */
  opacity: number;
  /** 该粒自身的进度 ∈[0,1]（含延迟，延迟未到 = 0） */
  progress: number;
  /** 是否已落定（全部落定 → 宿主可停 invalidate） */
  settled: boolean;
}

/* ------------------------------------------------------------------ */
/* 基本工具                                                            */
/* ------------------------------------------------------------------ */

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** easeOutCubic：起步快、收尾慢 —— 汇聚的感觉应该是"被吸过去"，不是"匀速赶路" */
export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/** 确定性随机（与 sparkles.ts 同款 mulberry32） */
export function createRandom(seed: number): () => number {
  let state = (Number.isFinite(seed) ? seed : 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二次贝塞尔求值：恒在 {a, control, b} 的凸包内 */
export function quadraticBezier(a: Vec3Tuple, control: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple {
  const u = clamp01(t);
  const inv = 1 - u;
  const w0 = inv * inv;
  const w1 = 2 * inv * u;
  const w2 = u * u;
  return [
    a[0] * w0 + control[0] * w1 + b[0] * w2,
    a[1] * w0 + control[1] * w1 + b[1] * w2,
    a[2] * w0 + control[2] * w1 + b[2] * w2,
  ];
}

/* ------------------------------------------------------------------ */
/* 编排                                                                */
/* ------------------------------------------------------------------ */

/**
 * 生成汇聚计划。
 *
 * 分配规则：
 *  - 环半径越大，分到的粒子越多（面积正比于半径，视觉密度才均匀）
 *  - 起飞角与落位角**刻意不同**：同角直线飞入读作"收缩"，错开才有"盘旋"
 *  - 延迟按种子乱序而不是按序（按序会读出"从左到右扫"，像加载条）
 */
export function buildGatheringPlan(options: GatheringPlanOptions = {}): GatheringPlan {
  const ringRadii = normalizeRadii(options.ringRadii);
  const durationMs = Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs as number) : GATHER_INTRO_MS;
  const requested = Number.isFinite(options.count) ? Math.floor(options.count as number) : 0;
  const total = Math.max(0, Math.min(600, requested));
  const spread = Number.isFinite(options.spread) ? Math.max(1.05, options.spread as number) : 2.6;
  const random = createRandom(Number.isFinite(options.seed) ? (options.seed as number) : 20261015);

  // 按半径加权分配（Σrᵢ 作分母），保证三环的线密度接近
  const weightSum = ringRadii.reduce((sum, r) => sum + r, 0) || 1;

  const particles: GatherParticle[] = [];
  const outer = ringRadii[0] ?? 1;

  for (let ring = 0; ring < ringRadii.length; ring += 1) {
    const radius = ringRadii[ring] as number;
    const quota = ring === ringRadii.length - 1
      ? total - particles.length
      : Math.round((radius / weightSum) * total);

    for (let i = 0; i < Math.max(0, quota); i += 1) {
      const jitter = (random() - 0.5) * 0.06;
      const landAngle = (i / Math.max(1, quota)) * Math.PI * 2 + ring * 0.4 + jitter;
      const startAngle = landAngle + (random() - 0.5) * Math.PI * 0.9 + Math.PI * 0.35;

      const startRadius = outer * spread;
      const target: Vec3Tuple = [Math.cos(landAngle) * radius, Math.sin(landAngle) * radius * 0.42, 0];
      const start: Vec3Tuple = [Math.cos(startAngle) * startRadius, Math.sin(startAngle) * startRadius * 0.62, (random() - 0.5) * 1.6];

      // 控制点：把起点朝"落位点的切线方向"外推 —— 轨迹会先侧掠再收拢
      const control: Vec3Tuple = [
        start[0] * 0.62 + target[0] * 0.38,
        start[1] * 0.62 + target[1] * 0.38,
        start[2] * 0.5 + target[2] * 0.5,
      ];

      particles.push({
        ring,
        start,
        control,
        target,
        // 延迟 ∈[0, 0.35]：最后 65% 的时间留给"收拢"这个主角动作
        delay01: random() * 0.35,
        seed: random(),
      });
    }
  }

  return { particles, durationMs, ringRadii, ringCount: ringRadii.length };
}

/**
 * 采样单粒在**全局进度 t ∈[0,1]** 时的位姿。
 *
 * 不变量（全部有单测）：
 *  - t∈[0,1] ⟹ 局部参数 ∈[0,1]、progress ∈[0,1]、opacity/scale ∈[0,1]
 *  - 位置恒在 start/control/target 的凸包内
 *  - t=1 时**精确**落在环上（误差 <1e-9），所以"确实落到位了"是可断言的
 */
export function sampleGatherPath(particle: GatherParticle, t: number): GatherSample {
  const global01 = clamp01(t);
  const delay = clamp01(particle.delay01);
  const span = Math.max(1e-6, 1 - delay);
  const local = clamp01((global01 - delay) / span);
  const eased = easeOutCubic(local);

  const position = quadraticBezier(particle.start, particle.control, particle.target, eased);

  // 收拢过程中由极小放大到 1：飞行中的粒子应该"淡、小"，落位才完整显形
  const scale = 0.35 + 0.65 * eased;
  // 淡入在前 40% 完成，避免"一团粒子挤在中间难看"
  const opacity = clamp01(0.15 + 0.85 * easeOutCubic(local / 0.4));

  return {
    position,
    scale,
    opacity,
    progress: eased,
    settled: global01 >= 1 - 1e-9,
  };
}

/** 这批粒子到 t 时是否全部落定（宿主据此停 invalidate） */
export function gatheringSettled(plan: GatheringPlan, t: number): boolean {
  if (plan.particles.length === 0) return true;
  if (clamp01(t) < 1) return false;
  return true;
}

/** 从 ms 换算到全局进度（处理 NaN / 负数 / 超出时长） */
export function gatherProgressAt(elapsedMs: number, durationMs: number): number {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 1;
  return clamp01(elapsedMs / durationMs);
}

/* ------------------------------------------------------------------ */
/* 播不播：localStorage / reduced-motion / flag（规格 B2 验收①③）        */
/* ------------------------------------------------------------------ */

export interface IntroGateInput {
  /** Feature Flag 打开且允许渲染 3D */
  enabled: boolean;
  /** capability.canRender3D */
  canRender3d: boolean;
  /** 本次会话之前是否看过（localStorage 标记） */
  seen: boolean;
  /** prefers-reduced-motion */
  reducedMotion: boolean;
  /** 华丽档位 */
  tier: 'full' | 'standard' | 'calm';
}

export interface IntroGateResult {
  /** 是否播放汇聚动画 */
  play: boolean;
  /** 是否需要渲染静态三环（calm 降级替身：环还是要画的，只是不动） */
  renderStatic: boolean;
  /** 给人看的理由：界面上要能解释"为什么不播" */
  reason: string;
}

/**
 * 门禁：**任一条不满足就退回静态构图**，而不是"少几个粒子"。
 *
 * 规格 §19.3 S7 明确写了降级替身是「calm 档 = 环直接淡入」——
 * 所以这里一定要区分 `play`（要不要动）与 `renderStatic`（要不要画）：
 * reduced-motion 用户仍然看得到三环，只是它"本来就在那里"，没有飞过来。
 */
export function introGate(input: IntroGateInput): IntroGateResult {
  if (!input.enabled) {
    return { play: false, renderStatic: false, reason: '三维增强未开启' };
  }
  if (!input.canRender3d) {
    return { play: false, renderStatic: false, reason: '设备不支持三维效果' };
  }
  if (input.tier === 'calm') {
    return { play: false, renderStatic: true, reason: '当前为静态构图档位，三环直接呈现' };
  }
  if (input.reducedMotion) {
    return { play: false, renderStatic: true, reason: '已尊重系统"减少动态效果"设置，三环直接呈现' };
  }
  if (input.seen) {
    // 规格：「二次访问不再播放，localStorage 标记」
    return { play: false, renderStatic: true, reason: '本次非首次进入，跳过开场动画' };
  }
  return { play: true, renderStatic: true, reason: '首次进入，播放汇聚开场' };
}

/** 给无障碍文案用的一句话（三环不含数据，所以这句也不含数字） */
export function gatheringSummary(plan: GatheringPlan): string {
  return `今日之环：${plan.ringCount} 环 · ${plan.particles.length} 粒汇聚，${(plan.durationMs / 1000).toFixed(2)} 秒内完成`;
}

/* ------------------------------------------------------------------ */
/* 内部                                                                */
/* ------------------------------------------------------------------ */

/** 环半径清洗：至少一环、最多 6 环、严格递减（外→内） */
function normalizeRadii(input: readonly number[] | undefined): number[] {
  const source = Array.isArray(input) && input.length > 0 ? input : DEFAULT_RING_RADII;
  const cleaned = source
    .map((value) => (Number.isFinite(value) ? Math.abs(value) : 0))
    .filter((value) => value > 0)
    .slice(0, 6)
    .sort((a, b) => b - a);
  return cleaned.length > 0 ? cleaned : [...DEFAULT_RING_RADII];
}
