/**
 * AI 护栏测试（规格 §8.2 三条硬规则）
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { executeTool, previewWrite, confirmToolCall, undoLastAiChange } from '../src/guardrail.ts';
import { TOOL_COUNTS, isWriteTool, getTool } from '../src/tools/index.ts';
import { createContext, createFakeRepo } from './fake-repo.ts';

test('工具数量与规格一致：读 10 + 写 11 + 生成 3 = 24，外加 AME 代谢 4 个', () => {
  assert.deepEqual(TOOL_COUNTS, {
    read: 10,
    write: 11,
    generate: 3,
    metabolism: 4,
    total: 28,
  });
});

test('写工具被正确标记', () => {
  for (const name of [
    'log_workout',
    'log_exercise_sets',
    'log_meal',
    'add_food_to_library',
    'create_recipe',
    'add_to_shopping_list',
    'update_pantry',
    'create_dish_request',
    'log_cycle',
    'set_goal',
    'update_plan',
  ]) {
    assert.equal(isWriteTool(name), true, `${name} 应为写工具`);
  }
  for (const name of ['get_profile', 'query_workouts', 'search_foods', 'analyze_trend']) {
    assert.equal(isWriteTool(name), false, `${name} 应为读工具`);
  }
});

test('护栏①：写工具只产出预览卡片，不落库', async () => {
  const writeLog: Array<{ method: string; actor: string }> = [];
  const ctx = createContext({ repo: createFakeRepo({ writeLog: writeLog as never }) });

  const result = await previewWrite(
    'log_meal',
    {
      mealType: 'lunch',
      items: [{ foodName: '番茄炒蛋', servings: 1, kcal: 210, foodId: 1 }],
    },
    ctx,
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.data.tool, 'log_meal');
  assert.equal(result.data.title, '记录一餐');
  assert.match(result.data.summary, /番茄炒蛋/);
  assert.equal(writeLog.length, 0, '预览阶段绝不能调用任何写方法');
});

test('护栏①：读工具不能走预览通道', async () => {
  const result = await previewWrite('get_profile', {}, createContext());
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'not_write_tool');
});

test('护栏①：写工具禁止直接执行（必须走确认）', async () => {
  const result = await executeTool(
    'log_meal',
    { mealType: 'lunch', items: [{ foodName: '米饭', grams: 150 }] },
    createContext(),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'write_requires_confirm');
  assert.match(result.error.message, /必须.*确认/);
});

test('护栏：预览阶段参数非法会被拦下', async () => {
  const result = await previewWrite('log_meal', { mealType: 'brunch', items: [] }, createContext());
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'invalid_args');
});

test('护栏②：确认后落库，且 actor 记为 ai', async () => {
  const writeLog: Array<{ method: string; actor: string; payload: Record<string, unknown> }> = [];
  const ctx = createContext({ repo: createFakeRepo({ writeLog }) });

  const args = {
    mealType: 'lunch',
    date: '2026-10-14',
    items: [{ foodName: '米饭', grams: 150, foodId: 5, kcal: 174 }],
  };

  const result = await confirmToolCall(ctx, 'log_meal', args);
  assert.equal(result.ok, true);
  assert.equal(writeLog.length, 1);
  assert.equal(writeLog[0]!.method, 'insertMeal');
  assert.equal(writeLog[0]!.actor, 'ai', 'AI 写入必须标记 actor=ai，才能被审计与回滚');
});

test('护栏②：确认接口会二次校验被篡改的参数', async () => {
  const writeLog: Array<{ method: string; actor: string }> = [];
  const ctx = createContext({ repo: createFakeRepo({ writeLog: writeLog as never }) });

  // 前端回传的 args 缺少必填的 mealType
  const result = await confirmToolCall(ctx, 'log_meal', { items: [{ foodName: '米饭' }] });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'invalid_args');
  assert.equal(writeLog.length, 0, '校验不通过绝不能写库');
});

test('护栏②：撤销上一步', async () => {
  const result = await undoLastAiChange(createContext());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.table, 'meal_log');
});

test('护栏③：读不到对方私有数据时明确拒绝，不编造', async () => {
  const ctx = createContext();

  const cycle = await executeTool('get_cycle_info', { target: 'partner' }, ctx);
  assert.equal(cycle.ok, true);
  if (!cycle.ok) return;
  const data = cycle.data as { ok: boolean; denied?: boolean; message: string };
  assert.equal(data.ok, false);
  assert.equal(data.denied, true);
  assert.match(data.message, /私密|未开放/);

  const workouts = await executeTool('query_workouts', { from: '2026-10-01', to: '2026-10-14', target: 'partner' }, ctx);
  assert.equal(workouts.ok, true);
  if (!workouts.ok) return;
  const w = workouts.data as { ok: boolean; denied?: boolean };
  assert.equal(w.denied, true);
});

test('护栏③：本人数据始终可读', async () => {
  const ctx = createContext();
  const result = await executeTool('get_profile', { target: 'self' }, ctx);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const data = result.data as { ok: boolean; data: { heightCm: number; tdee: number | null } };
  assert.equal(data.ok, true);
  assert.equal(data.data.heightCm, 175);
  assert.ok(data.data.tdee && data.data.tdee > 1500);
});

test('未知工具报错清晰', async () => {
  const result = await previewWrite('not_a_tool', {}, createContext());
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.code, 'unknown_tool');
});

test('日志工具能算出配速并提示估算项', async () => {
  const preview = await previewWrite(
    'log_workout',
    { sportType: 'outdoor_running', durationS: 1650, distanceKm: 5 },
    createContext(),
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  const paceField = preview.data.fields.find((f) => f.label === '平均配速');
  assert.ok(paceField, '应自动算出平均配速');
  assert.equal(paceField!.value, '330');
  assert.ok(preview.data.warnings.some((w) => w.includes('估算')), '缺少热量时应提示将估算');
});

test('记录饮食时未匹配的条目会被标注', async () => {
  const preview = await previewWrite(
    'log_meal',
    {
      mealType: 'dinner',
      items: [
        { foodName: '番茄炒蛋', servings: 1, foodId: 1, kcal: 210 },
        { foodName: '某个神秘酱', grams: 20, estimated: true, kcal: 60 },
      ],
    },
    createContext(),
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;

  assert.ok(preview.data.warnings.some((w) => w.includes('AI 估算值')));
  assert.ok(preview.data.fields.some((f) => f.needsAttention || f.estimated));

  const tool = getTool('log_meal');
  assert.ok(tool?.description.includes('午饭'), '工具描述要写清触发场景，便于模型判断');
});
