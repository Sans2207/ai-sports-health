/**
 * Vercel AI SDK 适配器
 *
 * 之所以把 `ai` 的依赖隔离在这个文件里：
 *  1. packages/ai 的核心（工具定义、护栏、prompt、crypto）不依赖 `ai`，
 *     单测可以直接用 node 跑，不需要装 AI SDK；
 *  2. 将来换编排框架只需替换这一个文件。
 *
 * 注意：本文件只做"形状转换"，不改变任何安全语义——
 * 写工具仍会返回预览卡片，落库仍要走 /api/ai/confirm。
 */

import { tool as aiTool, type ToolSet } from 'ai';
import { ALL_TOOLS } from '../tools/index.ts';
import type { AshTool, ToolContext } from '../tools/types.ts';

/**
 * 把本项目工具转成 AI SDK 的 ToolSet。
 *
 * 读取上下文的方式：`execute(input)` 时从闭包里的 `getContext()` 取最新 context
 * （因为同一轮对话里用户身份不变，但 repo 可能是按请求构造的）。
 */
export function toAiSdkTools(getContext: () => ToolContext): ToolSet {
  const set: ToolSet = {};

  for (const ashTool of ALL_TOOLS as unknown as readonly AshTool[]) {
    set[ashTool.name] = aiTool({
      description: ashTool.description,
      parameters: ashTool.schema,
      execute: async (input: unknown) => {
        const ctx = getContext();
        const parsed = ashTool.schema.parse(input);
        // 写工具：execute 只产出预览卡片，绝不落库（护栏①）
        return ashTool.execute(parsed, ctx);
      },
    });
  }

  return set;
}

/** 只暴露读 + 生成工具（用于"只查询"的轻量场景，降低误写风险） */
export function toAiSdkReadOnlyTools(getContext: () => ToolContext): ToolSet {
  const set: ToolSet = {};
  for (const ashTool of ALL_TOOLS as unknown as readonly AshTool[]) {
    if (ashTool.kind === 'write') continue;
    set[ashTool.name] = aiTool({
      description: ashTool.description,
      parameters: ashTool.schema,
      execute: async (input: unknown) => ashTool.execute(ashTool.schema.parse(input), getContext()),
    });
  }
  return set;
}
