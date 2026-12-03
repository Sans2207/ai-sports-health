/**
 * 手绘 SVG 图表基座（批次 B · R1）
 *
 * 替代 recharts。对外只暴露三样东西：
 *   ① `<CartesianChart>` —— 折线 / 面积 / 柱 / 散点 / 幽灵线，一套轴、一套刻度、一套描线；
 *   ② `<ChartLegend>`     —— 线型说明（颜色之外还有文字，不能只靠颜色传达）；
 *   ③ `./scale.ts` 的纯几何函数（需要自己拼特例图形时才用）。
 *
 * 消费方：`features/workouts/{stats-charts,workout-sets-panel}.tsx`、
 * `features/body/{body-charts,deficit-chart}.tsx`。
 *
 * ⚠️ 这个目录里**不许出现任何玻璃元素**：面积图的 `mask` 与湿印的 `filter`
 * 都会新建 backdrop root（方案 §2.2），玻璃在那个子树里只会变成一块平色。
 * 数值胶囊因此是实色 tint + hairline。
 */

export {
  CartesianChart,
  ChartLegend,
  CHART,
  type CartesianChartProps,
  type ChartSeries,
  type ChartSeriesKind,
  type ChartTable,
  type ChartTargetBand,
} from './cartesian-chart.tsx';

export { SERIES_COLORS } from './colors.ts';
export { areaPath, barPath, defaultFormat, linear, monotonePath, niceScale, niceStep, polylinePath, type Pt } from './scale.ts';