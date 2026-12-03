/**
 * 我的 · 工具与设置组的路由清单。
 *
 * OWNER: Lead（工具/设置/AI 这几页由 Lead 自己搬，因为队友名额已满）
 *
 * 覆盖：
 *   /tools                    计算工具
 *   /tools/bmi-calculator     BMI 计算器
 *   /tools/calorie-calculator 热量计算器
 *   /settings                 设置
 *   /settings/ai              AI 接入
 *
 * ⚠️ 具体路径排在 `/tools` 前面：`/tools` 的模式最短，放前面会吃掉子路径。
 *
 * ⚠️ 刻意**没有** `/console`：它是 PC 专用后台（内含手机模拟器 + h-dvh 双栏布局），
 * 搬到手机上只会是一个挤坏的页面。见 `pages/me-tools/settings.tsx` 的说明。
 */

import { BmiPage } from '../pages/me-tools/bmi';
import { CaloriePage } from '../pages/me-tools/calorie';
import { SettingsPage } from '../pages/me-tools/settings';
import { SettingsAiPage } from '../pages/me-tools/settings-ai';
import { ToolsPage } from '../pages/me-tools/tools';
import type { RouteEntry } from './types';

export const meToolsRoutes: RouteEntry[] = [
  { pattern: '/tools/bmi-calculator', Page: BmiPage, sub: true },
  { pattern: '/tools/calorie-calculator', Page: CaloriePage, sub: true },
  { pattern: '/settings/ai', Page: SettingsAiPage, sub: true },
  { pattern: '/tools', Page: ToolsPage },
  { pattern: '/settings', Page: SettingsPage },
];