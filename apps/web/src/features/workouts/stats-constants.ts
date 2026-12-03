/**
 * `/stats` 的时间窗定义（中性模块）
 *
 * 为什么单独一个文件：这几个数字**服务端与客户端都要用** ——
 * 页面（RSC）按它们预先算好每档数据，`stats-panel`（client）按它们渲染分段控件
 * 并取出对应那一份。放在任一方的文件里都会让另一方"反向依赖"。
 * 这里不写 'use client'、不 import 任何东西，两边都能安全引用。
 */

export const STATS_PERIODS = [30, 90, 180] as const;

export type StatsPeriod = (typeof STATS_PERIODS)[number];

/** 默认时间窗：与改版前的默认值一致（90 天） */
export const STATS_DEFAULT_PERIOD: StatsPeriod = 90;

/** 分段控件的选项（标签与顺序只有一个来源） */
export const STATS_PERIOD_OPTIONS: Array<{ value: StatsPeriod; label: string }> = STATS_PERIODS.map(
  (period) => ({ value: period, label: `${period} 天` }),
);
