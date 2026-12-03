/**
 * S10 · 锅下世界·门户视口的纯计算（规格 §19.2「菜谱详情」行、§19.3 S10）
 *
 * 规格原话：「拆解台中央一口锅，锅盖掀开的瞬间是 **MeshPortalMaterial** 视口——
 * 里面是这个菜谱所有食材的微缩场景（悬浮 + 标签）。掀开/合上可反复玩。
 * full 档；standard 档 = 直接展开食材列表动画」。
 *
 * ⚠️ **drei 的 `MeshPortalMaterial` 不可用**（受限不引 drei）。
 * `PotPortal.tsx` 用 three 原生 `setScissorTest` + 第二相机做了**等价实现**，
 * 本文件算的是那套实现需要的全部几何/角度/档位参数。
 * 拆成纯函数的原因与 S2/S3/S5/S6 一致：**能脱离 WebGL 验的就必须能验**。
 *
 * ── 四要素登记（§19.1④，动工前先写）────────────────────────────────
 *  挂载点  ：菜谱详情页 S2 拆解台中央（挂在既有 Canvas 内，**不新开 WebGL 上下文**）
 *  数据语义：一份菜谱的**全部食材**（不是缺口清单）。`achieved` 缺省按 1 处理
 *            —— 这里回答的是"这锅里有什么"，"还差什么"由 S2 的幽灵层回答
 *  代价    ：主场景 draw call +2（锅体/锅盖）+ 门户**第二趟渲染**
 *            （微缩世界 ≤12 个球 = 12 draw call，可实例化后为 1）；
 *            三角面 ≤ 12 × 320 + 遮罩环 128 ≈ 3.9k
 *  降级替身：standard 档 → **不建门户**，展开食材列表动画（纯 DOM/CSS）；
 *            calm 档 / 能力不足 / 无食材 → 静态列表，**不建画布**
 * ────────────────────────────────────────────────────────────────
 *
 * 不 import three / React（纯算术与字符串），`node --test` 可直跑。
 */

import { clamp01 } from '../plate-summary.ts';
import type { EffectQuality } from './quality.ts';

/** 一份食材（与 S2 的 foodGaps 形状兼容，但语义不同，见上面的"数据语义"） */
export interface PortalIngredient {
  label: string;
  /** 备齐比例 0~1；**缺省/NaN 按 1（已备齐）**，因为这里是菜谱清单不是缺口清单 */
  achieved?: number | null;
}

/** 微缩世界里的一件食材 */
export interface MicroItem {
  label: string;
  /** 序号 0 起（布局顺序即数组顺序，稳定不抖） */
  index: number;
  /** 世界坐标（相对锅口中心） */
  position: [number, number, number];
  /** 悬浮相位 0~1（错开上下浮动，否则整锅同频呼吸很廉价） */
  floatPhase: number;
  /** 悬浮幅度（世界单位） */
  floatAmplitude: number;
  /** 球体半径（世界单位） */
  radius: number;
  color: string;
  /** DOM 标签锚点（归一化 −1~1，x 右为正、y 上为正） */
  labelAnchor: [number, number];
  /** 标签文本（与画布同源，所以永远不会说错） */
  labelText: string;
  achieved: number;
}

export interface MicroScene {
  items: MicroItem[];
  /** 被截断的份数（>0 时界面要如实说明"另有 N 样未显示"） */
  truncated: number;
  hasData: boolean;
  /** 微缩世界的半径（世界单位） */
  radius: number;
  /** 悬浮层的高度跨度（世界单位） */
  height: number;
  /** 悬浮层的底部高度 */
  baseY: number;
}

export interface MicroSceneOptions {
  /** 最多进画面几样（超出的只进文案） */
  maxItems?: number;
  /** 微缩世界半径（世界单位，约等于锅口内径的一半） */
  radius?: number;
  /** 悬浮层底部高度 */
  baseY?: number;
  /** 悬浮层高度跨度 */
  height?: number;
  /** 单件最小/最大半径 */
  minRadius?: number;
  maxRadius?: number;
}

/** 锅口内最多摆几样 —— 再多样就糊成一团，也超出三角面预算 */
export const MAX_PORTAL_INGREDIENTS = 12;

/** 微缩世界的配色（索引取模循环；不用随机，保证每次挂载同一锅长得一样） */
export const PORTAL_PALETTE = [
  '#22C55E',
  '#F59E0B',
  '#38BDF8',
  '#F472B6',
  '#A78BFA',
  '#34D399',
  '#FB923C',
  '#60A5FA',
] as const;

/** 锅盖最大掀开角（弧度，78°）：再大就看不见锅盖了，也读不出"掀开"这个动作 */
export const MAX_LID_ANGLE = (78 * Math.PI) / 180;

/** 掀/合一次的默认时长（ms） */
export const DEFAULT_LID_DURATION_MS = 900;

/** 黄金角（弧度）：向日葵排布用它，任意 n 都能在圆盘上均匀铺开且不出现同心圈 */
export const GOLDEN_ANGLE = 2.399963229728653;

/* ------------------------------------------------------------------ */
/* 输入清洗                                                             */
/* ------------------------------------------------------------------ */

/**
 * 备齐比例清洗。
 *
 * ⚠️ **缺省是 1 而不是 0**：S10 是"这锅有什么"，不是"还差什么"。
 * 后端只给了菜名没给达成度时按 0 处理，会把一锅食材全画成"缺口"，
 * 那是 S2 的活儿，在这里属于说错话。
 * 显式给的 NaN 也同样按 1（数值不可信时按"这是一道菜"来，不按"缺"来）。
 */
export function sanitizeAchieved(value: number | null | undefined): number {
  if (value == null) return 1;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return clamp01(numeric);
}

/* ------------------------------------------------------------------ */
/* 微缩场景布局                                                         */
/* ------------------------------------------------------------------ */

/**
 * 把食材排进锅口上方的一小片"微缩世界"。
 *
 * 布局约定（组件与单测共用）：
 *  - **向日葵排布**（黄金角 + `r = R·√((i+0.5)/n)`）：任意份数都铺得均匀，
 *    且不像同心圈那样读出"一圈一圈"的人工感。这是**确定性**的（无随机），
 *    所以同一道菜每次掀开长得一模一样
 *  - **三层悬浮**：`y = baseY + height × ((i mod 3)/2)`，层内由向日葵铺开，
 *    层与层错开，避免上下叠在一起互相遮挡
 *  - **缺得多的飘得更明显**：`floatAmplitude` 随 `(1 − achieved)` 增大，
 *    与 S2「缺得多的先被扒开」是同一条叙事：该补的那一样先被看见
 *  - **备齐的更大更实**：`radius` 随 `achieved` 增大
 *  - 超过 `maxItems` 的不进画面，但 `truncated` 如实告诉调用方
 */
export function buildMicroScene(
  ingredients: ReadonlyArray<PortalIngredient> | undefined | null,
  options: MicroSceneOptions = {},
): MicroScene {
  const {
    maxItems = MAX_PORTAL_INGREDIENTS,
    radius = 0.62,
    baseY = 0.06,
    height = 0.34,
    minRadius = 0.045,
    maxRadius = 0.085,
  } = options;

  const all = (ingredients ?? []).filter((item) => item != null && typeof item.label === 'string' && item.label.trim() !== '');
  const visible = all.slice(0, Math.max(0, Math.floor(maxItems)));
  const truncated = all.length - visible.length;
  const count = visible.length;

  const items = visible.map((ingredient, index) => {
    const achieved = sanitizeAchieved(ingredient.achieved);

    // 向日葵排布：面积均匀的圆盘分布（√ 保证内圈不挤、外圈不空）
    const r = count > 0 ? radius * Math.sqrt((index + 0.5) / count) : 0;
    const angle = index * GOLDEN_ANGLE;
    const x = Math.cos(angle) * r;
    const z = Math.sin(angle) * r;
    const y = baseY + height * ((index % 3) / 2);

    const color = PORTAL_PALETTE[index % PORTAL_PALETTE.length] ?? PORTAL_PALETTE[0];

    return {
      label: ingredient.label,
      index,
      position: [x, y, z] as [number, number, number],
      // 相位用黄金角的小数部分错开：相邻两件的相位差 ≈ 0.38，绝不同频
      floatPhase: (index * 0.381966) % 1,
      floatAmplitude: 0.018 + 0.022 * (1 - achieved),
      radius: minRadius + (maxRadius - minRadius) * achieved,
      color,
      // 标签锚点：门户相机是**固定俯视**的，正交近似误差可忽略；
      // 归一化到 −1~1 后 DOM 层直接乘半宽/半高即可定位
      labelAnchor: [radius > 0 ? x / radius : 0, height > 0 ? ((y - baseY) / height) * 2 - 1 : 0] as [number, number],
      labelText:
        achieved >= 0.999 ? ingredient.label : `${ingredient.label} 还差 ${Math.round((1 - achieved) * 100)}%`,
      achieved,
    };
  });

  return { items, truncated, hasData: items.length > 0, radius, height, baseY };
}

/* ------------------------------------------------------------------ */
/* 锅盖掀合                                                             */
/* ------------------------------------------------------------------ */

/** 掀开度 0~1 → 锅盖绕铰链转过的弧度。NaN/越界一律吸附（NaN 进矩阵会整锅消失） */
export function lidAngle(openness: number): number {
  const value = Number(openness);
  if (!Number.isFinite(value)) return 0;
  return clamp01(value) * MAX_LID_ANGLE;
}

/** 缓动：easeOutCubic —— 起手快、落位慢，像"被掀开后自己停住" */
export function lidProgress(elapsedMs: number, durationMs = DEFAULT_LID_DURATION_MS): number {
  const duration = Number(durationMs);
  const elapsed = Number(elapsedMs);
  if (!Number.isFinite(duration) || duration <= 0) return 1;
  if (!Number.isFinite(elapsed) || elapsed <= 0) return 0;
  const t = clamp01(elapsed / duration);
  return 1 - Math.pow(1 - t, 3);
}

/** 从 from 掀/合到 to 的中间开度（组件每帧用它算锅盖角度） */
export function lidOpenness(from: number, to: number, elapsedMs: number, durationMs = DEFAULT_LID_DURATION_MS): number {
  const start = Number.isFinite(from) ? clamp01(from) : 0;
  const end = Number.isFinite(to) ? clamp01(to) : 0;
  return start + (end - start) * lidProgress(elapsedMs, durationMs);
}

/* ------------------------------------------------------------------ */
/* 档位 → 呈现方式                                                      */
/* ------------------------------------------------------------------ */

export type PortalMode =
  /** full 档：门户视口（第二趟渲染） */
  | 'portal'
  /** standard 档：直接展开食材列表动画（纯 DOM/CSS，无 WebGL） */
  | 'list'
  /** calm 档 / 无食材：静态列表，不建画布 */
  | 'static';

export interface PortalModeResult {
  mode: PortalMode;
  /** 建不建 WebGL 画布（门户视口需要） */
  canvas: boolean;
  reason: string;
}

/**
 * 定呈现方式（规格 §19.3 S10 的三档原文直接落到这里）：
 *  - full → portal
 *  - standard → list（食材列表**展开动画**，纯 DOM/CSS）
 *  - calm / 能力不足 → static（静态列表，**不建画布**）
 *
 * 另外一条：一份食材都没有时不建画布 —— 空锅比空列表更难解释。
 */
export function resolvePortalMode(quality: EffectQuality, ingredientCount: number): PortalModeResult {
  const count = Number.isFinite(ingredientCount) ? Math.max(0, Math.floor(ingredientCount)) : 0;

  if (count === 0) {
    return { mode: 'static', canvas: false, reason: '这道菜还没有食材数据，门户不建画布' };
  }
  if (quality === 'full') {
    return { mode: 'portal', canvas: true, reason: 'full 档：锅盖掀开处渲染门户视口' };
  }
  if (quality === 'standard') {
    return { mode: 'list', canvas: false, reason: 'standard 档：直接展开食材列表动画，不渲染门户' };
  }
  return { mode: 'static', canvas: false, reason: 'calm 档：静态食材列表，不建画布' };
}

/* ------------------------------------------------------------------ */
/* 门户视口的裁剪矩形（MeshPortalMaterial 等价实现的核心参数）            */
/* ------------------------------------------------------------------ */

/**
 * 门户的裁剪矩形（CSS 像素，**左下原点**，与 `WebGLRenderer.setScissor` 一致）。
 *
 * 为什么是正方形：`setScissorTest` 只能裁矩形，而锅口是圆的。
 * 做法是"裁一个外接正方形 → 门户场景画进去 → 再用一个**环形遮罩**把四个角盖掉"，
 * 于是得到圆形视口。遮罩在 `PotPortal.tsx` 里画（一个 RingGeometry，1 个 draw call）。
 */
export interface PortalScissorRect {
  x: number;
  y: number;
  /** 边长（正方形） */
  size: number;
}

/**
 * 由"锅口中心的屏幕坐标 + 屏幕半径"算裁剪矩形。
 *
 * 入参 `centerX/centerY` 是**左上原点**的 CSS 像素（从相机投影直接换算出来的习惯坐标），
 * 返回值翻成 WebGL 的左下原点 —— 这个 y 翻转是最容易写错的一处，单独拎出来测。
 * 正方形越界时整体夹回画布内（否则 scissor 越界在部分驱动上是未定义行为）。
 */
export function portalScissorRect(input: {
  canvasWidth: number;
  canvasHeight: number;
  centerX: number;
  centerY: number;
  radiusPx: number;
}): PortalScissorRect {
  const width = Number.isFinite(input.canvasWidth) ? Math.max(0, input.canvasWidth) : 0;
  const height = Number.isFinite(input.canvasHeight) ? Math.max(0, input.canvasHeight) : 0;

  // 半径至少 1px；上限是"能塞进画布的最大内切圆半径"
  const maxRadius = Math.min(width, height) / 2;
  const rawRadius = Number.isFinite(input.radiusPx) ? Math.max(1, input.radiusPx) : 1;
  const radius = Math.min(rawRadius, Math.max(1, maxRadius));
  const size = radius * 2;

  const centerX = Number.isFinite(input.centerX) ? input.centerX : width / 2;
  const centerY = Number.isFinite(input.centerY) ? input.centerY : height / 2;

  // 夹住圆心，保证正方形完整落在画布内；画布比正方形还小时退化成居中
  const clampedX = width <= size ? width / 2 : Math.min(Math.max(centerX, radius), width - radius);
  const clampedY = height <= size ? height / 2 : Math.min(Math.max(centerY, radius), height - radius);

  return {
    x: clampedX - radius,
    // WebGL 的 y 从下往上
    y: height - clampedY - radius,
    size,
  };
}

/* ------------------------------------------------------------------ */
/* 无障碍文案                                                           */
/* ------------------------------------------------------------------ */

/** 门户的无障碍摘要（3D 画布给不了读屏信息，文案必须由外层提供） */
export function portalSummary(ingredients: ReadonlyArray<PortalIngredient> | undefined | null): {
  label: string;
  hasData: boolean;
  count: number;
} {
  const scene = buildMicroScene(ingredients);

  if (!scene.hasData) {
    return { label: '这道菜还没有录入食材', hasData: false, count: 0 };
  }

  const names = scene.items.slice(0, 4).map((item) => item.label).join('、');
  const more = scene.items.length > 4 ? ` 等 ${scene.items.length} 样` : '';
  return {
    label: `锅里有 ${scene.items.length} 样食材：${names}${more}`,
    hasData: true,
    count: scene.items.length,
  };
}
