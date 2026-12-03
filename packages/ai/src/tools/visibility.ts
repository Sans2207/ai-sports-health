/**
 * 数据可见性过滤（规格 §8.2 护栏③、§F5）
 *
 * 规则：
 *  - 自己的数据：总是可见
 *  - 对方的数据：只有当对方把该模块设为 `partner`（对方可见）或 `shared`（共享可编辑）时可见；
 *    设为 `private` 时，**AI 也读不到**，必须返回明确的拒绝原因，
 *    否则模型会为了"完成任务"编造数据。
 */

import { VISIBILITY_MODULES, type VisibilityModule } from '@ash/core';
import type { ToolContext, ToolResult } from './types.ts';

export interface VisibilityDecision {
  allowed: boolean;
  reason?: string;
}

/** 读取自己的数据：始终允许 */
export function canReadSelf(): VisibilityDecision {
  return { allowed: true };
}

/**
 * 读取对方（伴侣）的数据。
 * @param ctx 工具上下文
 * @param module 要读的模块
 */
export function canReadPartner(ctx: ToolContext, module: VisibilityModule): VisibilityDecision {
  if (ctx.partnerId == null) {
    return { allowed: false, reason: '当前账号还没有绑定家庭组，无法访问对方数据' };
  }

  const scope = ctx.partnerVisibility[module];
  if (scope === 'private' || scope === undefined) {
    const label = VISIBILITY_MODULES.includes(module) ? module : module;
    return { allowed: false, reason: `对方已将「${label}」设为仅自己可见，AI 无权读取该数据` };
  }

  return { allowed: true };
}

/** 生成统一风格的"拒绝"结果 */
export function denied<T>(reason: string): ToolResult<T> {
  return { ok: false, denied: true, message: reason };
}

/** 生成统一风格的"成功"结果 */
export function ok<T>(data: T, message: string): ToolResult<T> {
  return { ok: true, data, message };
}
