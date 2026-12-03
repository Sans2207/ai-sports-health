'use client';

/**
 * 图表公共件（2026-10-30 · 批次 B：recharts 已删）
 *
 * 这个文件过去是「recharts 封装 + 取色 + 分段控件」的混合体。现在
 * **只剩两件不带图表几何的东西**：
 *   ① `CHART` / `SERIES_COLORS` —— 语义色令牌（转出 `features/charts/colors.ts`）；
 *   ② `SegmentedControl` —— 时间窗 / 指标切换。
 *
 * 真正的绘图基座搬到了 `@/features/charts`（手绘 SVG，零依赖）。
 * 为什么还要留着 `SegmentedControl` 这个名字：它被 4 处消费
 * （`stats-panel` / `body-charts` / `bmi-calculator` / `all-workouts-view`），
 * 改名就会造成导入图断裂。**导出名不变，内部实现换成 BeadSegmented。**
 */

import { CHART, SERIES_COLORS } from '@/features/charts';
import { BeadSegmented } from '@/features/controls/bead-segmented';

export { CHART, SERIES_COLORS };

/**
 * 分段切换（7/30/90/365 天、指标切换等）。
 *
 * 2026-10-30 批次 B：内部实现换成 `features/controls/bead-segmented` 的
 * `BeadSegmented` —— 选中是**珠滑过去**（E51），不是换底色。
 * **导出名与 props 签名保持不变**：它被 4 处消费（`stats-panel` /
 * `body-charts` / `bmi-calculator` / `all-workouts-view`），改名会断导入图。
 *
 * `width` 默认 `fit`（贴合内容）：4 处调用里有 2 处在 CardHeader 的 action 槽，
 * 另 2 处是独立一行 —— 两者都跟旧实现的 inline-flex 观感一致，不会突然拉伸。
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  width = 'fit',
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  width?: 'fit' | 'full';
}) {
  return (
    <BeadSegmented
      options={options}
      value={value}
      onChange={onChange}
      ariaLabel={ariaLabel}
      width={width}
      noEcho={options.length > 4}
    />
  );
}
