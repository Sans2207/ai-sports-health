/**
 * S2 · 食材拆解的纯计算（规格 §16.2 S2）
 *
 * 规格原话：「每种食材一个部件，逐件炸开 + 连线 + 中文标签；**未匹配项线框幽灵**」。
 * 以及 §16.1 的通则：「**缺失 ≠ 零**。没记录的数据画"线框幽灵"，不画成 0」。
 *
 * 因此这里最要紧的一件事是 `ghostRatio`：
 *   ghostRatio = 1 − clamp01(achieved)
 * 也就是"这一份食材还差多少"。已满足的部分是实体（`solidRatio`），
 * 没满足的部分用线框幽灵表示 —— 与 S1 的哑铃片语义完全一致。
 *
 * ⚠️ 纯函数：不 import three。位置/比例都在普通数组里算，可直接 `node --test`。
 */

import { clamp01 } from '../plate-summary.ts';

/** 食材缺口档位 */
export type GapTier = 'satisfied' | 'partial' | 'missing';

export const GAP_TIER_THRESHOLDS = { satisfied: 0.999, partial: 0.001 } as const;

/** 档位配色：满足=青绿，部分=琥珀，缺失=深灰（幽灵） */
export const GAP_TIER_COLORS: Record<GapTier, string> = {
  satisfied: '#22C55E',
  partial: '#F59E0B',
  missing: '#4A5568',
};

export function gapTier(achieved: number): GapTier {
  const value = clamp01(achieved);
  if (value >= GAP_TIER_THRESHOLDS.satisfied) return 'satisfied';
  if (value >= GAP_TIER_THRESHOLDS.partial) return 'partial';
  return 'missing';
}

/** 单份食材的缺口描述（分档 + 比例，都是给组件与文案共用的） */
export interface FoodGapSlice {
  label: string;
  /** 归一化后的已达成比例 0~1 */
  achieved: number;
  /** 实体部分占整份的比例 0~1 */
  solidRatio: number;
  /** 幽灵（线框）部分占比 0~1 = 1 − solidRatio */
  ghostRatio: number;
  tier: GapTier;
  /** 是否需要画幽灵（achieved < 1 才画，spec §16.1 缺失≠零） */
  hasGhost: boolean;
}

/**
 * 把 `VisualDataSet.foodGaps` 切成实体/幽灵两半。
 *
 * 边界：
 *  - NaN → 0（数据没算出来，当作全缺，而不是全满）
 *  - 超过 1 → 夹到 1（已满足就不要还画幽灵）
 *  - 空数组 → 空结果，调用方自己决定画什么（组件会画一个空盘子提示）
 */
export function buildFoodGapSlices(
  gaps: ReadonlyArray<{ label: string; achieved: number }> | undefined | null,
): FoodGapSlice[] {
  if (!gaps || gaps.length === 0) return [];

  return gaps.map((gap) => {
    const achieved = clamp01(gap.achieved);
    const solidRatio = achieved;
    const ghostRatio = 1 - achieved;
    const tier = gapTier(achieved);

    return {
      label: gap.label,
      achieved,
      solidRatio,
      ghostRatio,
      tier,
      hasGhost: ghostRatio > 0.001,
    };
  });
}

/** 缺口优先级：缺得越多越靠前（S2 的叙事重点是"还缺什么"） */
export function byGapUrgency(a: FoodGapSlice, b: FoodGapSlice): number {
  if (a.ghostRatio !== b.ghostRatio) return b.ghostRatio - a.ghostRatio;
  // 同等缺口时按 label 排，保证每次渲染顺序稳定（不会逐帧抖）
  return a.label.localeCompare(b.label);
}

/* ------------------------------------------------------------------ */
/* 拆解布局：部件摆位 + 炸开偏移 + 引线                                */
/* ------------------------------------------------------------------ */

export interface FoodGapNode extends FoodGapSlice {
  /** 部件序号（0 起） */
  index: number;
  /** 部件在盘子上的落位（未炸开） */
  restPosition: [number, number, number];
  /** 炸开后的位移向量（从 restPosition 沿这个方向推出） */
  explodeOffset: [number, number, number];
  /** 引线起点（盘心附近） */
  leaderStart: [number, number, number];
  /** 引线终点（部件边缘） */
  leaderEnd: [number, number, number];
  /** 部件缩放（按缺口大小给一点体积差，让"缺得多"更大更显眼） */
  scale: number;
  color: string;
}

export interface FoodGapLayoutOptions {
  /** 盘子半径 */
  plateRadius?: number;
  /** 炸开距离 */
  explodeDistance?: number;
  /** 最多同时画几份食材（超出的不画，避免一屏塞 20 个部件） */
  maxNodes?: number;
}

const TAU = Math.PI * 2;

/**
 * 计算每份食材的摆位、炸开方向与引线。
 *
 * 布局约定（组件与单测共用）：
 *  - 食材沿**一个圆周均分**，起点在 12 点方向，顺时针排
 *  - 炸开方向 = 该份食材的径向单位向量（所以是"向外炸开"，符合"逐件炸开"）
 *  - 只有 1 份时不均分成整圈，直接放在 12 点（避免孤零零绕一整圈）
 *  - 超过 `maxNodes` 的部分不生成节点，但 `truncated` 会告诉调用方还有几份被省略
 */
export function buildFoodGapLayout(
  slices: readonly FoodGapSlice[],
  options: FoodGapLayoutOptions = {},
): { nodes: FoodGapNode[]; truncated: number } {
  const { plateRadius = 0.95, explodeDistance = 0.55, maxNodes = 12 } = options;

  const sorted = [...slices].sort(byGapUrgency);
  const visible = sorted.slice(0, maxNodes);
  const truncated = sorted.length - visible.length;

  const nodes = visible.map((slice, index) => {
    const count = visible.length;
    // 只有一份时放在 12 点方向；否则均分整圈。均分的第一份也从 12 点开始。
    const angle = count === 1 ? Math.PI / 2 : Math.PI / 2 - (index / count) * TAU;

    const x = Math.cos(angle) * plateRadius;
    const z = Math.sin(angle) * plateRadius;
    const y = 0.16;

    // 径向单位向量：缺得越多炸得越远（缺口大的先被"扒开"，视觉上先被看到）
    const radialLength = Math.hypot(x, z) || 1;
    const ux = x / radialLength;
    const uz = z / radialLength;
    const distance = explodeDistance * (0.55 + 0.45 * slice.ghostRatio);

    return {
      ...slice,
      index,
      restPosition: [x, y, z] as [number, number, number],
      explodeOffset: [ux * distance, 0.06 + 0.1 * slice.ghostRatio, uz * distance] as [number, number, number],
      // 引线：从盘心连到部件内缘（不是连到中心，否则线会穿过部件）
      leaderStart: [0, 0.05, 0] as [number, number, number],
      leaderEnd: [x * 0.42, y, z * 0.42] as [number, number, number],
      scale: 0.72 + 0.34 * slice.achieved,
      color: GAP_TIER_COLORS[slice.tier],
    };
  });

  return { nodes, truncated };
}

/* ------------------------------------------------------------------ */
/* 可访问文本摘要（3D 画布给不了读屏信息，文案必须由外层提供）           */
/* ------------------------------------------------------------------ */

/**
 * 生成 S2 的无障碍摘要。
 *
 * 与 3D 用的是同一份 `ghostRatio`，所以 2D 降级版说的是同一件事。
 */
export function foodGapSummary(gaps: ReadonlyArray<{ label: string; achieved: number }> | undefined | null): {
  label: string;
  hasData: boolean;
  missingCount: number;
  missingLabels: string[];
} {
  const slices = buildFoodGapSlices(gaps);

  if (slices.length === 0) {
    return { label: '本餐暂无需拆解的食材', hasData: false, missingCount: 0, missingLabels: [] };
  }

  const missing = slices.filter((slice) => slice.ghostRatio > 0.001).sort(byGapUrgency);

  if (missing.length === 0) {
    const names = slices.map((slice) => slice.label).join('、');
    return {
      label: `本餐 ${names} 均已满足，无食材缺口`,
      hasData: true,
      missingCount: 0,
      missingLabels: [],
    };
  }

  const detail = missing
    .slice(0, 4)
    .map((slice) => `${slice.label}还差 ${Math.round(slice.ghostRatio * 100)}%`)
    .join('，');

  const more = missing.length > 4 ? `，另有 ${missing.length - 4} 项待补` : '';

  return {
    label: `本餐还缺 ${missing.length} 项食材：${detail}${more}`,
    hasData: true,
    missingCount: missing.length,
    missingLabels: missing.map((slice) => slice.label),
  };
}

export { clamp01 };
