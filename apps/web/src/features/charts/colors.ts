/**
 * 图表取色（全部走 CSS 变量，深色主题自动适配）
 *
 * 为什么单独一个文件：`features/workouts/charts.tsx` 历史上是取色 + recharts 封装的混合体；
 * 删掉 recharts 后取色要同时被「基座」和「业务图表」引用，放这里才不会形成循环依赖。
 */

export const CHART = {
  grid: 'var(--c-line)',
  axis: 'var(--c-ink-3)',
  ink: 'var(--c-ink)',
  ink2: 'var(--c-ink-2)',
  burn: 'var(--c-burn)',
  intake: 'var(--c-intake)',
  key: 'var(--c-key)',
  kcal: 'var(--c-kcal)',
  danger: 'var(--c-danger)',
  accent: 'var(--c-accent)',
  brand1: 'var(--c-brand-1)',
  brand2: 'var(--c-brand-2)',
  brand3: 'var(--c-brand-3)',
} as const;

/**
 * 多序列取色。
 *
 * ── 为什么前两位是"墨"而不是语义色（2026-10-30 定）───────────────────
 * 全站法则：**彩色只用于语义，中性色用于主体**（方案 §1.3-2 / §2.1）。
 * 而图表的第一序列历史上取的是 `--c-burn`（蓝），于是「体重曲线」这种**没有语义含义**的
 * 数据被染成了蓝色，第二序列（MA 均线）取 `--c-key`（紫）—— 一张体重图出现蓝+紫两种色相，
 * 既违反了本仓"去蓝紫"的既有决定（旧品牌蓝 `#2A4C7D` 已全站清除），
 * 也让图表看起来像"另一个产品"。
 *
 * 现在：**单序列 = 墨**（曲线的信息在形状里，不在色相里）；**双序列 = 墨 + 次级墨**，
 * 并靠线型（实/虚）区分而不是靠色相 —— 色盲用户与灰度打印都读得出来。
 * 只有**真有语义**的序列才显式传色（摄入=绿、运动=蓝、热量=橙；见各调用点的 `color:`）。
 * 第 3 位之后才轮到语义色，用于多序列且确实需要区分的场合。
 */
export const SERIES_COLORS: readonly string[] = [
  CHART.ink,
  CHART.ink2,
  CHART.brand2,
  CHART.key,
  CHART.burn,
  CHART.intake,
];