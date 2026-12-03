/**
 * 类名合并（shadcn 约定）
 *
 * ⚠️ 这里必须用 `extendTailwindMerge` 而不是裸 `twMerge`：
 *
 * 本项目的字号是**自定义令牌**（`text-75 / text-100 / text-200 / text-300 / text-400 / text-500 /
 * text-num / text-hero`），tailwind-merge 不认识这些键，会把 `text-100` 归到**文字颜色**组。
 * 于是 `bg-ink text-white ... text-100` 里，`text-white` 与 `text-100` 被当成同一组冲突，
 * 只保留排在后面的 `text-100` —— **`text-white` 被删掉**。
 *
 * 后果不是"字号错了"，而是：主按钮（`bg-ink text-white`）与危险按钮（`bg-danger text-white`）
 * 的文字色回落成继承来的 `--c-ink`，深底深字 —— **按钮文字直接看不见**；
 * `text-ink` / `text-ink-2` 这类颜色也会被静默吞掉。
 *
 * 把自定义字号登记进 `font-size` 组后，颜色与字号各归各组，互不吞并。
 */

import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** 与 tailwind.config.ts 的 `theme.extend.fontSize` 保持一致 */
const FONT_SIZE_TOKENS = ['75', '100', '200', '300', '400', '500', 'num', 'hero'];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: FONT_SIZE_TOKENS }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
