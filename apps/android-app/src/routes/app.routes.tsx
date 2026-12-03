/**
 * 不属于四个域的产品路由：AI 助手。
 *
 * 产品里 `/ai` 是从顶栏进入的全局页面（`lib/nav.ts` 的 TAB_RULES 把它归到「今日」
 * 且不给二级导航）。本地同样保留，从今日页的「问 AI」入口进来。
 */

import { AiChatPage } from '../pages/me-tools/ai-chat';
import type { RouteEntry } from './types';

export const marchAppRoutes: RouteEntry[] = [{ pattern: '/ai', Page: AiChatPage, sub: true }];