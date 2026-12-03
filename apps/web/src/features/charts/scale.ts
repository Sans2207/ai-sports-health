/**
 * 手绘 SVG 图表基座 · 几何与刻度（纯函数，无 React、无 DOM）
 *
 * ── 为什么要有这一层（2026-10-30 · 批次 B / 写手 D）────────────────────
 * 删 recharts 之后，"四张图看起来像一个人画的"不能靠四份手写路径去撞，
 * 只能靠**同一套几何**：同一套 nice 刻度、同一套坐标映射、同一套路径构造器。
 * 所以刻度 / 比例 / 路径全部收在这里，业务文件只描述"数据 + 语义"。
 *
 * ── 两条硬约束（方案 §9.7 / dataviz.css 头注释）────────────────────────
 * ① **绝不调用 getTotalLength()**：描线靠 `<path pathLength="1">` + CSS
 *    `stroke-dasharray: 1`（见 dataviz.css 的 `.fx-draw`）。那一次同步布局
 *    会让四张图同时描时掉帧。
 * ② **不碰坐标轴内的任何玻璃**：面积图的 `mask` / 湿印的 `filter` 都会新建
 *    backdrop root（方案 §2.2），所以数值胶囊是「实色 + hairline」而不是真 blur。
 */

/** SVG 用户坐标里的一個点（px，与 CSS px 1:1 —— 容器实测宽度，不做 viewBox 缩放） */
export interface Pt {
  x: number;
  y: number;
}

/** 一维线性映射：domain → range（range 可倒序，y 轴常用） */
export function linear(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const span = d1 - d0;
  if (!Number.isFinite(span) || span === 0) {
    const mid = (r0 + r1) / 2;
    return () => mid;
  }
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

/** 把 step 收成 1 / 2 / 5 × 10^n（刻度的"仪器感"就是从这里来的） */
export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exp = Math.floor(Math.log10(raw));
  const frac = raw / 10 ** exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * 10 ** exp;
}

/** 消掉 0.1 + 0.2 这种浮点噪声（否则刻度会印出 3.3000000000000003） */
function clean(value: number): number {
  return Number(value.toFixed(6));
}

/**
 * 自动 Y 轴域 + 刻度。
 *
 * `integer` 给体重 / 次数这类"不可能有小数"的量用：步长只许 ≥1，
 * 上下界向外取整 —— 否则会出现 72.7 / 70.7 一排小数刻度（旧版 recharts 的样子）。
 */
export function niceScale(
  values: ReadonlyArray<number | null>,
  options: { pad?: number; ticks?: number; integer?: boolean; domain?: readonly [number, number] } = {},
): { min: number; max: number; ticks: number[] } {
  const { pad = 0, ticks = 4, integer = false, domain } = options;
  const nums: number[] = [];
  for (const value of values) {
    if (value != null && Number.isFinite(value)) nums.push(value);
  }

  let lo: number;
  let hi: number;
  if (domain) {
    [lo, hi] = domain;
  } else if (nums.length === 0) {
    return { min: 0, max: 1, ticks: [0, 1] };
  } else {
    lo = Math.min(...nums) - pad;
    hi = Math.max(...nums) + pad;
  }

  if (hi <= lo) hi = lo + (integer ? 1 : 0.5);

  let step = niceStep((hi - lo) / Math.max(ticks - 1, 1));
  if (integer) step = Math.max(1, Math.round(step));

  const min = domain ? lo : Math.floor(lo / step) * step;
  const max = domain ? hi : Math.ceil(hi / step) * step;

  const out: number[] = [];
  // 用乘法而不是累加，避免误差累积；再夹一次上限防死循环
  const count = Math.min(Math.floor((max - min) / step + 1e-6) + 1, 12);
  for (let i = 0; i < count; i += 1) out.push(clean(min + i * step));
  if (out.length < 2) out.push(clean(max));

  return { min, max, ticks: out };
}

/** 折线（不平滑）：recharts 的 `type="linear"` 等价物 */
export function polylinePath(points: readonly Pt[]): string {
  if (points.length === 0) return '';
  let d = `M${f(points[0]!.x)} ${f(points[0]!.y)}`;
  for (let i = 1; i < points.length; i += 1) d += ` L${f(points[i]!.x)} ${f(points[i]!.y)}`;
  return d;
}

/**
 * 单调三次样条（recharts 的 `type="monotone"` 等价物）。
 *
 * 用 Fritsch–Carlson 限制切线，**保证不过冲** —— 普通 Catmull-Rom 会在
 * "7 个点的体重"这种数据上画出比真实最大值更高的峰，那是数据谎报。
 */
export function monotonePath(points: readonly Pt[]): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${f(points[0]!.x)} ${f(points[0]!.y)}`;
  if (n === 2) return polylinePath(points);

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    dx[i] = b.x - a.x || 1e-6;
    slope[i] = (b.y - a.y) / dx[i]!;
  }

  const tangent: number[] = new Array<number>(n);
  tangent[0] = slope[0]!;
  tangent[n - 1] = slope[n - 2]!;
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slope[i - 1]!;
    const s1 = slope[i]!;
    if (s0 * s1 <= 0) {
      tangent[i] = 0;
    } else {
      const w1 = 2 * dx[i]! + dx[i - 1]!;
      const w2 = dx[i]! + 2 * dx[i - 1]!;
      tangent[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    }
  }

  let d = `M${f(points[0]!.x)} ${f(points[0]!.y)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const h = dx[i]! / 3;
    d +=
      ` C${f(a.x + h)} ${f(a.y + tangent[i]! * h)}` +
      ` ${f(b.x - h)} ${f(b.y - tangent[i + 1]! * h)}` +
      ` ${f(b.x)} ${f(b.y)}`;
  }
  return d;
}

/** 把折线闭合到底边，得到面积路径（基线 = 图的下边界） */
export function areaPath(points: readonly Pt[], baselineY: number, smooth = true): string {
  if (points.length === 0) return '';
  const line = smooth ? monotonePath(points) : polylinePath(points);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return `${line} L${f(last.x)} ${f(baselineY)} L${f(first.x)} ${f(baselineY)} Z`;
}

/** 柱：只圆上两个角（柱底要贴住基线，圆角会露出缝） */
export function barPath(x: number, width: number, top: number, baseline: number, radius = 5): string {
  const height = baseline - top;
  if (height <= 0.2 || width <= 0.2) return '';
  const r = Math.min(radius, width / 2, height);
  const right = x + width;
  return (
    `M${f(x)} ${f(baseline)}` +
    ` L${f(x)} ${f(top + r)}` +
    ` Q${f(x)} ${f(top)} ${f(x + r)} ${f(top)}` +
    ` L${f(right - r)} ${f(top)}` +
    ` Q${f(right)} ${f(top)} ${f(right)} ${f(top + r)}` +
    ` L${f(right)} ${f(baseline)} Z`
  );
}

/** 数值 → 字符串；轴与胶囊共用一套口径，避免"轴写 72.4、胶囊写 72.40" */
export function defaultFormat(value: number): string {
  if (!Number.isFinite(value)) return '--';
  const abs = Math.abs(value);
  if (abs >= 1000) return Math.round(value).toLocaleString('zh-CN');
  if (abs >= 100) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}

/** 保留 1 位小数（坐标轴数字用，配合等宽数字看起来才"仪器"） */
function f(value: number): string {
  return String(Math.round(value * 10) / 10);
}