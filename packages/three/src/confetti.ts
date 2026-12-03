/**
 * B2 · S8「PR 破纪录庆祝」纯逻辑（规格 §19.3 S8、§19.5 B2）
 *
 * 规格原文：
 *  「哑铃**缓慢挥动一次**（旋转补间 + Trail 残影拉长）→ **定格瞬间爆 confetti**
 *   + **数字滚动到新纪录**。全程 **≤2.5s**、**可跳过**」
 *  验收：① ≤2.5s 且可跳过；② 同帧 rAF ≤1；③ reduced-motion 下全部跳过；
 *        ④ **庆祝不打断页面操作（pointer-events 不挡）**
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：运动详情 / 纪录页（事件触发：本次训练打破某项个人纪录）
 *  数据语义：`from` = 旧纪录、`to` = 新纪录（例如深蹲 100kg → 107.5kg）。
 *            **数字滚动的终点严格等于 `to`** —— 庆祝动画不许把数字"约等于"
 *  代价    ：confetti 走 **2D canvas** 而不是 WebGL 粒子：这是一次 ≤1.4s 的瞬时效果，
 *            为它再开一次 GPU 资源生命周期不划算，而 2D canvas 在中端安卓上一样稳
 *  降级替身：calm 档 / reduced-motion → **不放彩纸**，只把数字从 from 直接写成 to
 *            （规格 §16.1「降级不是少看一个信息」：纪录破了这件事仍要被看见）
 *
 * ── 为什么分四个相位 ─────────────────────────────────────────────────
 *  挥动一次 → 定格 → 爆炸 → 滚数字。用户的注意力必须**先被抬手吸引，
 *  再被爆点释放**，两件事同时发生就变成一坨噪音。
 *  timing 占比参考人类反应窗口：期待期 ~0.8s（够读出"这是要干什么"），
 *  释放期瞬间发生，滚数字在注意力最集中时开始。
 *
 * 不 import three / React —— `node --test` 可直跑全部时间轴与粒子逻辑。
 */

import { confettiBudget, type RichnessTier } from './richness.ts';

export const DEFAULT_CONFETTI_COLORS: readonly string[] = [
  '#3B82F6',
  '#F59E0B',
  '#22D3EE',
  '#F472B6',
  '#A78BFA',
  '#34D399',
];

/** 相位：与规格「挥动 → 定格 → 爆 → 滚」一一对应 */
export type CelebrationPhase = 'idle' | 'swing' | 'freeze' | 'burst' | 'rolling' | 'done';

export interface CelebrationTimeline {
  /** 举手：0 → 顶，缓慢 */
  swingMs: number;
  /** 定格：给"要爆了"的那一瞬 anticipation */
  freezeMs: number;
  /** 彩纸爆炸 + 飞行 */
  burstMs: number;
  /** 数字滚动到新纪录 */
  rollMs: number;
  /** 全程（= 前四项之和），规格硬指标 ≤2500 */
  totalMs: number;
}

/** 默认档：2420ms，给 ≤2.5s 留 80ms 余量 */
export const DEFAULT_TIMELINE: CelebrationTimeline = {
  swingMs: 780,
  freezeMs: 120,
  burstMs: 900,
  rollMs: 620,
  totalMs: 2420,
};

export const MAX_CELEBRATION_MS = 2500;

/**
 * 构造时间轴并**强制守 ≤2.5s**。
 *
 * 为什么在这里硬夹而不是"提醒调用方注意"：
 * 这是规格的验收项①（≤2.5s）。只要有一条路径能超，就一定会有人在上线前
 * 把 rollMs 调到 1200 然后忘记总量。夹到这里，超时的输入会被压缩而不是超标。
 */
export function celebrationTimeline(partial: Partial<CelebrationTimeline> = {}): CelebrationTimeline {
  const pick = (value: number | undefined, fallback: number): number =>
    Number.isFinite(value) ? Math.max(0, value as number) : fallback;

  let swingMs = pick(partial.swingMs, DEFAULT_TIMELINE.swingMs);
  let freezeMs = pick(partial.freezeMs, DEFAULT_TIMELINE.freezeMs);
  let burstMs = pick(partial.burstMs, DEFAULT_TIMELINE.burstMs);
  let rollMs = pick(partial.rollMs, DEFAULT_TIMELINE.rollMs);

  let total = swingMs + freezeMs + burstMs + rollMs;
  if (total > MAX_CELEBRATION_MS) {
    // 整段等比压缩：相位之间的节奏关系不能改（改了就不是这个设计了）
    const ratio = MAX_CELEBRATION_MS / (total || 1);
    swingMs = Math.round(swingMs * ratio);
    freezeMs = Math.round(freezeMs * ratio);
    burstMs = Math.round(burstMs * ratio);
    rollMs = Math.max(0, MAX_CELEBRATION_MS - swingMs - freezeMs - burstMs);
    total = MAX_CELEBRATION_MS;
  }

  return { swingMs, freezeMs, burstMs, rollMs, totalMs: total };
}

/* ------------------------------------------------------------------ */
/* 时间轴采样                                                          */
/* ------------------------------------------------------------------ */

export interface CelebrationSample {
  phase: CelebrationPhase;
  /** 挥动角度（弧度，绕 Z 轴负向抬高） */
  angle: number;
  /** 残影强度 0~1：只有真正在动的时候才该 >0 */
  trailGain: number;
  /** 当前应该显示的纪录数值（单调不减） */
  numberValue: number;
  /** 彩纸是否已经开始飞（true 之后宿主才需要画 confetti） */
  burstStarted: boolean;
  /** 彩纸这一时刻的不透明度（收尾淡出） */
  burstOpacity: number;
  /** 全程进度 0~1 */
  progress: number;
  finished: boolean;
}

/** 挥动的峰值角度与定格角度（弧度） */
export const SWING_PEAK = -0.92;
export const FREEZE_ANGLE = -0.62;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** easeInOutCubic：举起来要有"沉"，不能匀速 */
export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** easeOutQuint：数字滚动的收尾必须"刹得住"，否则读不出最终值 */
export function easeOutQuint(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 5);
}

/** 数字滚动：严格单调、**落点精确等于 to**（不许约等于） */
export function rollNumber(from: number, to: number, t: number): number {
  const start = Number.isFinite(from) ? from : 0;
  const end = Number.isFinite(to) ? to : start;
  const x = clamp01(t);
  if (x >= 1) return end;
  return start + (end - start) * easeOutQuint(x);
}

/**
 * 采样整段庆祝。
 *
 * @param elapsedMs 已播放毫秒；<0 或 NaN → 起点
 */
export function sampleCelebration(timeline: CelebrationTimeline, elapsedMs: number, record: { from: number; to: number }): CelebrationSample {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const { swingMs, freezeMs, burstMs, rollMs, totalMs } = timeline;
  const { from, to } = record;

  const progress = totalMs > 0 ? clamp01(ms / totalMs) : 1;
  const finished = ms >= totalMs;

  // 相位边界（闭左开右），累加防止浮点误差造成"同一时刻落在两个相位"
  const freezeStart = swingMs;
  const burstStart = swingMs + freezeMs;
  const rollStart = burstStart + burstMs;

  if (ms < freezeStart) {
    const k = swingMs > 0 ? ms / swingMs : 1;
    const eased = easeInOutCubic(k);
    return {
      phase: 'swing',
      angle: SWING_PEAK * eased,
      // 残影强度跟着速度走：出手瞬间最强，接近顶点时收住
      trailGain: Math.sin(Math.PI * clamp01(k)) * 0.9,
      numberValue: rollNumber(from, to, 0),
      burstStarted: false,
      burstOpacity: 0,
      progress,
      finished: false,
    };
  }

  if (ms < burstStart) {
    // 定格：保持顶点附近，微微回落一点制造"憋住"的感觉
    const k = freezeMs > 0 ? (ms - freezeStart) / freezeMs : 1;
    return {
      phase: 'freeze',
      angle: SWING_PEAK + (FREEZE_ANGLE - SWING_PEAK) * clamp01(k),
      trailGain: 0.25,
      numberValue: rollNumber(from, to, 0),
      burstStarted: false,
      burstOpacity: 0,
      progress,
      finished: false,
    };
  }

  if (ms < rollStart) {
    const k = burstMs > 0 ? (ms - burstStart) / burstMs : 1;
    return {
      phase: 'burst',
      angle: FREEZE_ANGLE,
      trailGain: 0,
      numberValue: rollNumber(from, to, 0),
      burstStarted: true,
      // 前 15% 猛亮、后 30% 淡出：confetti 必须自己收干净，不能等组件卸载
      burstOpacity: clamp01(Math.min(1, k / 0.15) * (1 - clamp01((k - 0.7) / 0.3))),
      progress,
      finished: false,
    };
  }

  // 滚动相位：数字上山，手臂缓慢放回，彩纸淡出
  const rollElapsed = ms - rollStart;
  const rollProgress = rollMs > 0 ? rollElapsed / rollMs : 1;
  const settle = easeInOutCubic(clamp01(rollProgress));

  return {
    phase: 'rolling',
    angle: FREEZE_ANGLE * (1 - settle),
    trailGain: 0,
    numberValue: rollNumber(from, to, rollProgress),
    burstStarted: true,
    burstOpacity: clamp01(1 - clamp01(rollProgress) * 1.15),
    progress,
    finished,
  };
}

/* ------------------------------------------------------------------ */
/* 彩纸：粒子预算与物理                                                 */
/* ------------------------------------------------------------------ */

export interface ConfettiParticle {
  /** 归一化坐标 0~1（相对画布宽高），由宿主乘实际尺寸 */
  x: number;
  y: number;
  /** 归一化速度 / 秒 */
  vx: number;
  vy: number;
  /** 当前旋转角与角速度（弧度 / 秒） */
  rot: number;
  vr: number;
  /** 归一化边长（相对画布短边） */
  size: number;
  color: string;
  /** 单粒寿命（秒），错开消亡避免"一起消失" */
  life: number;
  /** 已经存活的秒数（stepConfetti 推进） */
  age: number;
}

export interface ConfettiPlanOptions {
  count?: number;
  tier?: RichnessTier;
  /** 爆点归一化位置（0.5,0.42 ≈ 哑铃定格处偏上） */
  origin?: readonly [number, number];
  /** 初速度张角与力度 */
  power?: number;
  colors?: readonly string[];
  seed?: number;
}

/**
 * 生成彩纸。
 *
 * 数量要同时过两道限：① 华丽档位预算（§19.1③「氛围层先降级」）
 * ② 该档预算本身就是硬上限，写死的 MAX 一律不准越过。
 *
 * 统一走 `confettiBudget()` 而不是"每个效果自己定一个 MAX"：
 * 各自为政的结果是四个效果都宣称自己只有 180，合起来就超了性能红线。
 *
 * 180 这个数怎么来的：虽然是瞬时效果，但 2D canvas 上每条矩形都要
 * save / rotate / fillRect，180 条已经是中端安卓保 30fps 的舒适上限。
 */
export function planConfetti(options: ConfettiPlanOptions = {}): ConfettiParticle[] {
  const tier = options.tier ?? 'standard';
  const count = confettiBudget(options.count, tier);
  if (count <= 0) return [];

  const originX = clamp01(options.origin?.[0] ?? 0.5);
  const originY = clamp01(options.origin?.[1] ?? 0.42);
  const power = Number.isFinite(options.power) ? Math.max(0.1, options.power as number) : 0.55;
  const colors = Array.isArray(options.colors) && options.colors.length > 0 ? options.colors : DEFAULT_CONFETTI_COLORS;

  let state = (Number.isFinite(options.seed) ? (options.seed as number) : 424242) >>> 0;
  const random = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };

  const particles: ConfettiParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    // 向上扇形喷射：-150° ~ -30°（0 = 向右）
    const angle = -(Math.PI * 0.5) + (random() - 0.5) * Math.PI * 0.72;
    const speed = power * (0.45 + random() * 0.75);
    particles.push({
      x: originX + (random() - 0.5) * 0.04,
      y: originY + (random() - 0.5) * 0.04,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      rot: random() * Math.PI * 2,
      vr: (random() - 0.5) * 9,
      size: 0.012 + random() * 0.014,
      color: colors[Math.floor(random() * colors.length)] ?? DEFAULT_CONFETTI_COLORS[0]!,
      life: 0.9 + random() * 0.7,
      age: 0,
    });
  }
  return particles;
}

/** 重力与空气阻力（单位：归一化画布 / 秒²）—— 数值调过手感，别随手改 */
export const CONFETTI_GRAVITY = 0.85;
export const CONFETTI_DRAG = 0.86;

/**
 * 推进一步（原地修改，零分配 —— 每帧给 GC 制造垃圾是掉帧的常见来源）。
 *
 * @param dt 秒；非法值按 0 处理（不清空、不推进）
 * @returns 仍然存活的粒子数
 */
export function stepConfetti(particles: ConfettiParticle[], dt: number): number {
  const delta = Number.isFinite(dt) ? Math.max(0, Math.min(0.05, dt)) : 0;
  if (delta <= 0) return countAlive(particles);

  const drag = Math.pow(CONFETTI_DRAG, delta * 60);

  let alive = 0;
  for (const p of particles) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      p.x = 0;
      p.y = 0;
    }
    if (!Number.isFinite(p.age)) p.age = 0;
    p.age += delta;
    if (p.age > p.life) continue;

    p.vx *= drag;
    p.vy = p.vy * drag + CONFETTI_GRAVITY * delta;
    p.x += p.vx * delta;
    p.y += p.vy * delta;
    p.rot += p.vr * delta;
    alive += 1;
  }
  return alive;
}

/** 当前存活数（判断是否该销毁 canvas 绘制循环） */
export function countAlive(particles: ConfettiParticle[]): number {
  let alive = 0;
  for (const p of particles) if (p.age <= p.life) alive += 1;
  return alive;
}

/** 单粒当前不透明度 ∈[0,1]：尾部 30% 寿命里淡出 */
export function confettiParticleOpacity(p: ConfettiParticle): number {
  const remaining = 1 - p.age / (p.life || 1);
  if (remaining <= 0) return 0;
  return remaining > 0.3 ? 1 : remaining / 0.3;
}

/** 颜色合法性粗校验（非法值会让 `ctx.fillStyle` 静默失效，画成黑块） */
export function isValidCssColor(color: string): boolean {
  return typeof color === 'string' && (color.startsWith('#') || color.startsWith('rgb') || /^[a-z]+$/i.test(color));
}

/**
 * 把粒子画到 2D 画布上。
 *
 * 为什么在这个纯 .ts 文件里而不是 PrCelebration.tsx：/dishes 点菜页
 * 按规格是「数据页，不加 3D」，但它要一个同款彩纸喷发 —— 放在这里，
 * 那一页就能**只引纯函数**（不碰 three / R3F）拿到同一套绘制逻辑。
 *
 * 归一化坐标由调用方乘实际尺寸；DPR 上限 2（再高只是白烧填充率）。
 */
export function drawConfetti(canvas: HTMLCanvasElement, particles: ConfettiParticle[], globalOpacity: number): void {
  if (globalOpacity <= 0) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  const width = canvas.clientWidth || canvas.width;
  const height = canvas.clientHeight || canvas.height;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const shortSide = Math.min(width, height) || 1;

  for (const p of particles) {
    const alpha = confettiParticleOpacity(p) * globalOpacity;
    if (alpha <= 0.01) continue;
    const size = p.size * shortSide;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(p.x * width, p.y * height);
    ctx.rotate(p.rot);
    ctx.fillStyle = p.color;
    // 细长矩形旋转起来才像纸片；正方形会被读成"像素点"
    ctx.fillRect(-size / 2, -size / 6, size, size / 3);
    ctx.restore();
  }
}

/** 文档/无障碍用的一句话 */
export function celebrationSummary(from: number, to: number, unit = 'kg'): string {
  const previous = Number.isFinite(from) ? from : 0;
  const next = Number.isFinite(to) ? to : previous;
  const delta = next - previous;
  return `打破个人纪录：${previous}${unit} → ${next}${unit}（+${Math.round(delta * 100) / 100}${unit}）`;
}
