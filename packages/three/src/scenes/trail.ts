/**
 * B2 · 残影（drei `<Trail>` 的原生替代，规格 §19.4「Trail 扩大使用面」）
 *
 * drei 的 Trail 自己维护一条 ribbon 几何体并在每帧重建它 —— 每帧一次
 * `BufferAttribute` 上传。`frameloop="demand"` 下我们不追求 ribbon 的连续性，
 * 只要"一串半透明副本"这个感知（规格 §19.3 S8 原话就是「残影**拉长**」），
 * 于是用**定长的历史环形缓冲 + N 个克隆副本**：历史 N 个采样点写进 N 个副本的
 * transform，一次也不用重建几何体。这是本项目里比 drei 更省的写法。
 *
 * ── 四要素登记（§19.1④）─────────────────────────────────────────────
 *  挂载点  ：`<Canvas>` 内，包在被感动的对象外层（`Trail.tsx`）
 *  数据语义：**零业务数据**。残影是"刚刚发生过运动"的证据，不含任何读数
 *  代价    ：每个副本 = **1 次 draw call**（本项目最贵的效果，所以上限只有 4~6）；
 *            每帧 N 次 matrix 复制，无几何体上传
 *  降级替身：calm 档 / `count` 为 0 → 直接渲染原对象，不加任何副本
 *
 * 不 import three / React —— 这里只有数组与算术，`node --test` 可直跑。
 */

export interface TrailPose {
  /** 世界坐标 */
  position: [number, number, number];
  /** 四元数 xyzw */
  quaternion: [number, number, number, number];
  scale: [number, number, number];
}

export interface TrailOptions {
  /** 副本数（历史采样槽位）；会被 `richness.ts` 的 TRAIL_BUDGET 压到 ≤6 */
  slots?: number;
  /** 采样间隔（秒）：间隔大 = 残影拉得长 */
  intervalSec?: number;
  /** 最近一个副本的不透明度上限 0~1 */
  fade?: number;
}

export const DEFAULT_TRAIL: Required<TrailOptions> = {
  slots: 5,
  intervalSec: 0.04,
  fade: 0.45,
};

export function resolveTrailOptions(options: TrailOptions = {}): Required<TrailOptions> {
  const slots = Number.isFinite(options.slots) ? Math.max(0, Math.floor(options.slots as number)) : DEFAULT_TRAIL.slots;
  const intervalSec = Number.isFinite(options.intervalSec) ? Math.max(0, options.intervalSec as number) : DEFAULT_TRAIL.intervalSec;
  const fade = Number.isFinite(options.fade) ? Math.min(1, Math.max(0, options.fade as number)) : DEFAULT_TRAIL.fade;
  return { slots, intervalSec, fade };
}

/* ------------------------------------------------------------------ */
/* 历史环形缓冲                                                        */
/* ------------------------------------------------------------------ */

/**
 * 预分配 slots 个历史槽位（**零 GC**：运行时不再 new对象）。
 *
 * 为什么预分配：useFrame 里 `new Vector3()` / `new Object()` 是 GC 卡顿的头号来源
 * （规格 §16.4③ 明令禁止），所以这里连 pose 对象都是一开始就造好的。
 */
export function createTrailBuffer(slots: number): TrailPose[] {
  const total = Math.max(0, Math.floor(Number.isFinite(slots) ? slots : 0));
  const buffer: TrailPose[] = [];
  for (let i = 0; i < total; i += 1) {
    buffer.push({ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: [1, 1, 1] });
  }
  return buffer;
}

/** 是否需要采样（按 interval 节流；interval ≤0 时每帧都采样） */
export function shouldSampleTrail(now: number, lastSampleAt: number, intervalSec: number): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(lastSampleAt)) return true;
  if (!Number.isFinite(intervalSec) || intervalSec <= 0) return true;
  return now - lastSampleAt >= intervalSec;
}

/**
 * 写入一个采样（环形：写满后覆盖最早的一格）。
 *
 * @param cursor 当前写入位置（0~slots-1），调用方持有；返回下一次的写入位置
 */
export function pushTrailSample(buffer: TrailPose[], cursor: number, pose: TrailPose): number {
  if (buffer.length === 0) return 0;
  const index = ((Math.floor(cursor) % buffer.length) + buffer.length) % buffer.length;
  const slot = buffer[index];
  if (slot) {
    slot.position = pose.position;
    slot.quaternion = pose.quaternion;
    slot.scale = pose.scale;
  }
  return (index + 1) % buffer.length;
}

/**
 * 第 `index` 个副本应该读哪一格历史。
 *
 * index=0 = 紧跟主体（最新采样），index 越大越旧。
 * 历史还没写满时（开场第一帧）**全部退化到最新一格** —— 于是残影是"叠在原处"
 * 而不是"飞到 (0,0,0)"，这个细节决定了开场会不会闪一下黑影。
 */
export function trailSlotIndex(index: number, cursor: number, filled: number, slots: number): number {
  const total = Math.max(0, Math.floor(slots));
  if (total === 0) return 0;
  const available = Math.max(0, Math.min(total, Math.floor(filled)));
  const age = Math.min(index, Math.max(0, available - 1));
  // 最新一格永远是 cursor 的前一格
  const latest = ((Math.floor(cursor) - 1) % total + total) % total;
  return ((latest - age) % total + total) % total;
}

/**
 * 第 index 个副本的不透明度。
 *
 * 关键：index=0（紧跟主体的那一个）**最亮**，越旧越淡 —— 这样读出来的是
 * "主体后面拖着一条越来越虚的尾巴"，方向感才对。反过来会读作预知的鬼影。
 */
export function trailOpacity(index: number, slots: number, fade: number, active = true): number {
  if (!active) return 0;
  // fade 非法时不猜：一律按 0（宁可没有残影，也不要把 NaN 写进材质的 opacity）
  const base = Number.isFinite(fade) ? Math.min(1, Math.max(0, fade)) : 0;
  const total = Math.max(1, Math.floor(slots));
  const step = Math.max(0, Math.min(total - 1, Math.floor(index)));
  const ratio = 1 - step / total;
  return base * ratio * ratio;
}

/** 索引兜底：任何越界都被折回合法槽位（负数 / NaN 都会得到 0） */
export function clampTrailIndex(index: number, slots: number): number {
  const total = Math.max(0, Math.floor(slots));
  if (total === 0) return 0;
  const value = Number.isFinite(index) ? Math.floor(index) : 0;
  return ((value % total) + total) % total;
}

/** 给文档/无障碍用的一句话 */
export function trailSummary(opts: Required<TrailOptions>): string {
  return `运动残影 ${opts.slots} 层副本（${opts.slots} 次 draw call），不含数据语义`;
}
