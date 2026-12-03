/**
 * 安全护栏（规格 §8.2，强制）
 *
 * ① 写操作两步走：工具 execute 只出预览 → /api/ai/confirm 才落库
 * ② 所有写入带 actor='ai' 落 audit_log（before/after 快照由 repo 负责）
 * ③ 撤销上一步：读 audit_log 回放（fn_audit_rollback）
 */

import type { AiRepository, ToolContext, ToolPreview } from './tools/types.ts';
import { getTool, isWriteTool } from './tools/index.ts';
import { err, okResult, type GuardResult } from './result.ts';

/**
 * 校验一次写操作请求。
 * 返回的 `preview` 应当原样回传给前端渲染确认卡片。
 */
export async function previewWrite(
  toolName: string,
  args: unknown,
  ctx: ToolContext,
): Promise<GuardResult<ToolPreview>> {
  const tool = getTool(toolName);
  if (!tool) return err('unknown_tool', `未注册的工具：${toolName}`);
  if (!isWriteTool(toolName)) {
    return err('not_write_tool', `${toolName} 不是写操作，可直接执行，无需确认`);
  }

  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) {
    return err('invalid_args', '参数校验失败', parsed.error.flatten());
  }

  const preview = (await tool.execute(parsed.data, ctx)) as ToolPreview;
  return okResult(preview);
}

/**
 * 确认并落库（护栏①）。
 *
 * ⚠️ 这里会**再次**用 zod 校验参数：前端回传的 args 不可信，
 * 必须重新过一遍 schema，防止确认接口被绕过。
 */
export async function confirmToolCall(
  ctx: ToolContext,
  toolName: string,
  rawArgs: Record<string, unknown>,
): Promise<GuardResult<{ recordId: number; message: string }>> {
  const tool = getTool(toolName);
  if (!tool) return err('unknown_tool', `未注册的工具：${toolName}`);
  if (!isWriteTool(toolName)) return err('not_write_tool', `${toolName} 不是写操作`);

  const parsed = tool.schema.safeParse(rawArgs);
  if (!parsed.success) {
    return err('invalid_args', '确认参数校验失败，可能被篡改', parsed.error.flatten());
  }

  const args = parsed.data as Record<string, unknown>;
  const repo: AiRepository = ctx.repo;

  try {
    const recordId = await dispatchWrite(repo, ctx, toolName, args);
    return okResult({ recordId, message: `已写入（记录 id ${recordId}），可在「撤销上一步」中回滚` });
  } catch (e) {
    return err('write_failed', e instanceof Error ? e.message : '写入失败');
  }
}

/** 写操作分发：每个工具对应 repo 的一个方法，且一律带 actor='ai' */
async function dispatchWrite(
  repo: AiRepository,
  ctx: ToolContext,
  toolName: string,
  args: Record<string, unknown>,
): Promise<number> {
  switch (toolName) {
    case 'log_workout':
      return repo.insertWorkout(ctx.userId, args, 'ai');
    case 'log_exercise_sets':
      return repo.insertExerciseSets(ctx.userId, args, 'ai');
    case 'log_meal':
      return repo.insertMeal(ctx.userId, args, 'ai');
    case 'add_food_to_library':
      return repo.insertFood(ctx.userId, args, 'ai');
    case 'create_recipe':
      return repo.insertRecipe(ctx.userId, args, 'ai');
    case 'add_to_shopping_list':
      return repo.insertShoppingItems(ctx.userId, ctx.householdId ?? 0, args, 'ai');
    case 'update_pantry':
      return repo.updatePantry(ctx.userId, args, 'ai');
    case 'create_dish_request':
      return repo.insertDishRequest(ctx.userId, args, 'ai');
    case 'log_cycle':
      return repo.insertCycleLog(ctx.userId, args, 'ai');
    case 'set_goal':
      return repo.upsertGoal(ctx.userId, args, 'ai');
    case 'update_plan':
      return repo.updatePlan(ctx.userId, args, 'ai');
    default:
      throw new Error(`写工具 ${toolName} 还没有对接数据层`);
  }
}

/**
 * 撤销上一步（护栏②）。
 * 只允许撤销**最近一次未被撤销**的 AI 变更，避免用户误删半年前的记录。
 */
export async function undoLastAiChange(
  ctx: ToolContext,
): Promise<GuardResult<{ table: string | null; message: string }>> {
  const result = await ctx.repo.undoLast(ctx.userId);
  if (!result.ok) return err('undo_failed', result.message);
  return okResult({ table: result.table, message: result.message });
}

/**
 * 统一的"执行只读/生成工具"入口。
 * 写工具走到这里会被拒绝——防止模型绕过确认直接落库。
 */
export async function executeTool(
  toolName: string,
  args: unknown,
  ctx: ToolContext,
): Promise<GuardResult<unknown>> {
  const tool = getTool(toolName);
  if (!tool) return err('unknown_tool', `未注册的工具：${toolName}`);

  if (tool.kind === 'write') {
    return err(
      'write_requires_confirm',
      `${toolName} 是写操作，必须先返回预览卡片并由用户确认，不能直接执行`,
    );
  }

  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) return err('invalid_args', '参数校验失败', parsed.error.flatten());

  const data = await tool.execute(parsed.data, ctx);
  return okResult(data);
}
