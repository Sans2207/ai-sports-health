/**
 * B1 · 哑铃片"飞入装配"位姿插值（规格 §19.2 P-首页）
 *
 * 规格原文：「完成度变化时哑铃片**飞入装配**动画（**弹簧位姿插值**）」。
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：首页 S1 哑铃主卡（`DumbbellProgress3D` 的配重片）
 *  数据语义：`to` = 该片在杠上的装配位；`from` = 屏幕外的起飞位；
 *            动画本身**不携带任何业务数据**，完成度只决定"哪几片要飞进来"
 *  代价    ：纯函数，每片每帧 3 次 exp/幂运算；6 片/侧 ≈ 0.02ms
 *  降级替身：calm 档 / reduced-motion → 直接返回 `to` 位姿（静态构图，不运动）
 *
 * ── 为什么临界阻尼是默认值 ───────────────────────────────────────────
 *  规格说的是"弹簧"，但 `ζ<1` 的弹簧会**过冲**（overshoot）：片子会飞过头、
 *  再弹回来。对一个表示"累计完成度"的物体，过冲意味着画面短暂显示了
 *  **一个不存在的位置** —— 与 §16.1「图形要诚实」冲突。
 *  所以默认 `ζ = 1`（临界阻尼）：位移**严格单调**收敛到目标，既保留"被甩进来
 *  又被止住"的弹性手感，又不会越界。想做过冲效果的调用方可以自己把 ζ 调到 <1，
 *  但那是显式选择，不是默认行为。
 *
 * 不 import three / React —— 纯 TypeScript，`node --test` 可直跑。
 */

/** 三分量向量（只读，避免调用方手滑改坏参数） */
export type Vec3Tuple = readonly [number, number, number];

export interface SpringPoseOptions {
  /** 起飞位（通常是远离装配位的"屏幕外"点） */
  from: Vec3Tuple;
  /** 装配位（终点） */
  to: Vec3Tuple;
  /** 无阻尼角频率 ω（rad/s）：越大越快。默认 9 ≈ 0.5s 内到位 */
  omega?: number;
  /** 阻尼比 ζ：≥1 不过冲（默认 1，临界阻尼）；<1 会过冲，慎用 */
  zeta?: number;
  /** 起飞延迟（秒）：用来做逐片错峰（第一片先落，后面的依次跟上） */
  delaySec?: number;
  /** 飞行途中额外自转的圈数（可为负 = 反向拧） */
  spinTurns?: number;
  /** 起始/目标缩放（远处小、到位后恢复） */
  scaleFrom?: number;
  scaleTo?: number;
  /** 起始/目标不透明度 */
  opacityFrom?: number;
  opacityTo?: number;
  /** 判定"已装配到位"的剩余位移比例 */
  epsilon?: number;
}

export interface SpringPose {
  position: Vec3Tuple;
  /** 欧拉角 XYZ（弧度）；默认只有 Y 轴自转 */
  rotation: Vec3Tuple;
  scale: number;
  opacity: number;
  /** 归一化位移进度 0~1（ζ≥1 时单调不减）——宿主用它驱动进度相关的附属效果（如拖尾亮度） */
  progress: number;
  /** 是否已装配到位：true 时宿主可以停 invalidate（frameloop="demand" 的关键） */
  settled: boolean;
}

/** 一套默认弹簧参数（刻意**不带** `as const`：字面量类型会把调用方传进来的 number 挡在外面） */
interface AssemblySpringDefaults {
  omega: number;
  zeta: number;
  delaySec: number;
  spinTurns: number;
  scaleFrom: number;
  scaleTo: number;
  opacityFrom: number;
  opacityTo: number;
  epsilon: number;
}

export const DEFAULT_ASSEMBLY_SPRING: AssemblySpringDefaults = {
  omega: 9,
  zeta: 1,
  delaySec: 0,
  spinTurns: 0.35,
  scaleFrom: 0.55,
  scaleTo: 1,
  opacityFrom: 0.05,
  opacityTo: 1,
  epsilon: 0.002,
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * 二阶系统从静止释放后的**剩余位移比例** u(t)，满足 u(0)=1、u'(0)=0。
 *
 * - ζ = 1（临界阻尼）：u = (1 + ωt)·e^(−ωt)
 * - ζ > 1（过阻尼）  ：u = (r₂·e^(r₁t) − r₁·e^(r₂t)) / (r₂ − r₁)
 * - ζ < 1（欠阻尼）  ：u = e^(−ζωt)·(cos(ω_d t) + (ζω/ω_d)·sin(ω_d t))，会**过冲**
 *
 * 非法输入（NaN / 负数 / ω≤0）一律返回 NaN→0 语义，本函数用防御处理。
 */
export function springRemaining(t: number, omega = DEFAULT_ASSEMBLY_SPRING.omega, zeta = DEFAULT_ASSEMBLY_SPRING.zeta): number {
  // NaN / Infinity 一律视为"早已放完"（剩余 0）—— 与 converge.ts 里
  // `isConverged(NaN, target) === true` 的约定同源：坏帧不许让动画卡在半路
  if (!Number.isFinite(t)) return 0;
  const time = Math.max(0, t);
  const w = Number.isFinite(omega) && omega > 0 ? omega : DEFAULT_ASSEMBLY_SPRING.omega;
  const z = Number.isFinite(zeta) && zeta > 0 ? zeta : DEFAULT_ASSEMBLY_SPRING.zeta;

  if (zeta === 1 || Math.abs(z - 1) < 1e-9) {
    return (1 + w * time) * Math.exp(-w * time);
  }

  if (z > 1) {
    // 过阻尼：两根实根 r1 > r2（都是负数）
    const s = Math.sqrt(z * z - 1);
    const r1 = -w * (z - s);
    const r2 = -w * (z + s);
    return (r2 * Math.exp(r1 * time) - r1 * Math.exp(r2 * time)) / (r2 - r1);
  }

  // 欠阻尼
  const wd = w * Math.sqrt(1 - z * z);
  return Math.exp(-z * w * time) * (Math.cos(wd * time) + ((z * w) / wd) * Math.sin(wd * time));
}

/** 归一化位移进度 0→1（= 1 − 剩余比例） */
export function springProgress(t: number, omega?: number, zeta?: number): number {
  const remaining = springRemaining(t, omega, zeta);
  return clamp01(1 - remaining);
}

/**
 * 数值求解"到位时间"（二分）。
 *
 * 为什么不解析反解：临界/过阻尼的解里有 `t·e^(−ωt)`，反解需要 Lambert W，
 * 为它引一段数值库不值。二分 48 次精度已到 1e-14 级，一次装配只算一次。
 */
export function springSettleTime(omega?: number, zeta?: number, epsilon = DEFAULT_ASSEMBLY_SPRING.epsilon): number {
  const w = Number.isFinite(omega) && (omega as number) > 0 ? (omega as number) : DEFAULT_ASSEMBLY_SPRING.omega;
  const z = Number.isFinite(zeta) && (zeta as number) > 0 ? (zeta as number) : DEFAULT_ASSEMBLY_SPRING.zeta;
  const eps = Number.isFinite(epsilon) && epsilon > 0 ? epsilon : DEFAULT_ASSEMBLY_SPRING.epsilon;

  // 先撑到一个"肯定已经收敛"的上界（欠阻尼时 u 会震荡，用较宽松的初值再扩）
  let high = 1;
  let guard = 0;
  while (Math.abs(springRemaining(high, w, z)) > eps && guard < 80) {
    high *= 1.6;
    guard += 1;
  }

  let low = 0;
  for (let i = 0; i < 48; i += 1) {
    const mid = (low + high) / 2;
    if (Math.abs(springRemaining(mid, w, z)) > eps) low = mid;
    else high = mid;
  }
  return high;
}

/**
 * **主角**：给一个归一化时间 t（秒），算出这一片此刻的完整位姿。
 *
 * @param t      从本次装配起算的秒数（不是帧数；帧率无关）
 * @param options 起飞位 / 装配位 / 弹簧参数
 */
export function springPose(t: number, options: SpringPoseOptions): SpringPose {
  const opts = { ...DEFAULT_ASSEMBLY_SPRING, ...options };
  const delay = Number.isFinite(opts.delaySec) ? Math.max(0, opts.delaySec as number) : 0;
  const local = Math.max(0, (Number.isFinite(t) ? t : 0) - delay);

  const progress = springProgress(local, opts.omega, opts.zeta);
  const remaining = springRemaining(local, opts.omega, opts.zeta);

  const [fx, fy, fz] = options.from;
  const [tx, ty, tz] = options.to;

  // 位置：终点 + 剩余比例 × 起飞偏移（等价于 from + progress × (to − from)，写法更稳）
  const position: Vec3Tuple = [
    tx - (tx - fx) * remaining,
    ty - (ty - fy) * remaining,
    tz - (tz - fz) * remaining,
  ];

  // 自转：跟着位移走，所以停下来的瞬间自转也停 —— 不会有"到位了还在转"
  const spin = (opts.spinTurns ?? 0) * Math.PI * 2 * progress;

  const scaleFrom = Number.isFinite(opts.scaleFrom) ? Math.max(0, opts.scaleFrom as number) : 0.55;
  const scaleTo = Number.isFinite(opts.scaleTo) ? Math.max(0, opts.scaleTo as number) : 1;
  const scale = scaleTo - (scaleTo - scaleFrom) * remaining;

  const opacityFrom = Number.isFinite(opts.opacityFrom) ? clamp01(opts.opacityFrom as number) : 0.05;
  const opacityTo = Number.isFinite(opts.opacityTo) ? clamp01(opts.opacityTo as number) : 1;
  const opacity = opacityTo - (opacityTo - opacityFrom) * remaining;

  const epsilon = Number.isFinite(opts.epsilon) && (opts.epsilon as number) > 0 ? (opts.epsilon as number) : 0.002;
  const settled = delay === 0 ? Math.abs(remaining) <= epsilon : local > 0 && Math.abs(remaining) <= epsilon;

  // 收敛到位就**精确吸附**到终点：与 converge.ts 里
  // `v = settled ? target : next` 的做法同源 —— 停在 0.998 会让 CPU 侧的
  // "是否还需要出帧"永远悬着，也会让"到位"这件事在视觉上有个尾巴
  if (settled) {
    return {
      position: [tx, ty, tz],
      rotation: [0, (opts.spinTurns ?? 0) * Math.PI * 2, 0],
      scale: scaleTo,
      opacity: opacityTo,
      progress: 1,
      settled: true,
    };
  }

  return {
    position,
    rotation: [0, spin, 0],
    scale,
    opacity,
    progress,
    settled: false,
  };
}

/* ------------------------------------------------------------------ */
/* 逐片错峰 / 起飞位排布                                                */
/* ------------------------------------------------------------------ */

/**
 * 第 index 片的起飞延迟。
 *
 * 为什么要错峰：六片同时飞进来读作"一团东西砸过来"，依次飞进才读作
 * "一片一片装上" —— 后者才承载了"累计"这个语义。
 * 但错峰总量必须封顶（`maxTotal`），否则十条以上就会拖过 1s。
 */
export function staggerDelay(index: number, perStepSec = 0.055, maxTotal = 0.42): number {
  if (!Number.isFinite(index) || index <= 0) return 0;
  return Math.min(maxTotal, index * (Number.isFinite(perStepSec) ? Math.max(0, perStepSec) : 0));
}

/**
 * 起飞位：让每一片从**不同的角度**由远及近。
 *
 * 全部从同一个方向飞入会像"传送带"，从四周汇聚才像"装配"。
 * 角度由 index 均分，保证视觉上均匀铺开。
 */
export function flightOrigin(slot: Vec3Tuple, spreadAngle?: number, distance = 3.4): Vec3Tuple {
  const angle = Number.isFinite(spreadAngle) ? (spreadAngle as number) : 0;
  const [x, y, z] = slot;
  return [x + Math.cos(angle) * distance, y + 1.4, z + Math.sin(angle) * distance];
}

/** 把一圈可用起飞角分给 N 片：均分 2π 再加一点错位，避免完全对称显得呆板 */
export function spreadAngles(count: number): number[] {
  const total = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return Array.from({ length: total }, (_, i) => (i / Math.max(1, total)) * Math.PI * 2 + Math.PI / 7);
}

/**
 * 整套一次装配的总时长（秒）= 最后一片的延迟 + 单片收敛时间。
 * 宿主用它决定"多久之后可以停 invalidate"。
 */
export function assemblyDuration(count: number, options?: SpringPoseOptions): number {
  const lastDelay = staggerDelay(Math.max(0, (Number.isFinite(count) ? Math.floor(count) : 0) - 1));
  const settle = springSettleTime(options?.omega ?? DEFAULT_ASSEMBLY_SPRING.omega, options?.zeta ?? DEFAULT_ASSEMBLY_SPRING.zeta, options?.epsilon ?? DEFAULT_ASSEMBLY_SPRING.epsilon);
  return lastDelay + settle;
}
