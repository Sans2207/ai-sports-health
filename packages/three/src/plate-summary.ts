/**
 * 配重片数换算
 *
 * 单独一个文件是为了让 **服务端也能用**：`VisualProgressCard`（客户端）
 * 与页面里的无障碍文案都需要同一套换算，而 `client.ts` 带了 'use client'
 * 与 dynamic()，不适合被服务端引用。
 */

/** 每侧最大片数（真实杠铃常见 5–6 片/侧） */
export const MAX_PLATES_PER_SIDE = 6;

/**
 * 把任意完成度夹到 0~1。
 *
 * 边界语义（决定了图形会不会画坏，所以写清楚）：
 *  - `NaN`      → 0（数据没算出来，不要画东西）
 *  - `Infinity` → 1（"远远超出目标"，图形封顶，由文案承担真实数值）
 *  - 负数       → 0
 */
export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** 计算片数文案（2D、3D、无障碍标签三处共用，保证口径一致） */
export function plateSummary(completion: number): { achieved: number; total: number; label: string } {
  const achieved = Math.round(clamp01(completion) * MAX_PLATES_PER_SIDE);
  const percent = Number.isFinite(completion) ? Math.round(completion * 100) : 0;
  return {
    achieved,
    total: MAX_PLATES_PER_SIDE,
    label: `今日热量完成度 ${percent}%：${achieved} / ${MAX_PLATES_PER_SIDE} 片`,
  };
}
