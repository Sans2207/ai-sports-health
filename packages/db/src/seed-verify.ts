/**
 * 种子数据验收（规格 §18.2「种子数据验收」）
 *
 * 打印各表行数 + 抽样校验结果，全绿才允许开始页面自测。
 * 用法：node --env-file=../../.env src/seed-verify.ts
 */

import { prisma } from './index.ts';

interface Check {
  item: string;
  actual: string;
  requirement: string;
  ok: boolean;
  note?: string;
}

const checks: Check[] = [];

function record(item: string, actual: string | number, requirement: string, ok: boolean, note?: string) {
  checks.push({ item, actual: String(actual), requirement, ok, note });
}

async function main() {
  console.log('=== §18.2 种子数据验收 ===\n');

  // ---- 食材库 ----
  const foodCount = await prisma.food.count({ where: { deletedAt: null } });
  const conversionCount = await prisma.foodUnitConversion.count();
  record('食材数量', foodCount, '≥50', foodCount >= 50);
  record('带单位换算的食材', conversionCount, '≥10', conversionCount >= 10);

  // ---- 菜谱 ----
  const recipeCount = await prisma.recipe.count({ where: { deletedAt: null } });
  record('菜谱数量', recipeCount, '≥9', recipeCount >= 9);

  // 边角样本
  const longName = await prisma.recipe.findFirst({ where: { deletedAt: null, name: { contains: '外婆家秘制' } } });
  record('超长菜名样本（20 字+）', longName ? longName.name.length + ' 字' : '缺失', '存在 1 个', Boolean(longName));

  const unmatched = await prisma.recipeIngredient.count({ where: { foodId: null } });
  record('含未匹配食材的菜谱项', unmatched, '≥1', unmatched >= 1, '用于验证界面标黄提示');

  // ---- 身体数据 ----
  const bodyCount = await prisma.bodyMeasurement.count();
  const girthCount = await prisma.bodyMeasurement.count({ where: { NOT: { girths: {} } } });
  record('体重记录天数', bodyCount, '≥90', bodyCount >= 90);
  record('含围度的记录', girthCount, '≥4', girthCount >= 4);

  // ---- 饮食日志 ----
  const mealCount = await prisma.mealLog.count({ where: { deletedAt: null } });
  const mealDates = await prisma.mealLog.findMany({
    where: { deletedAt: null },
    distinct: ['date'],
    select: { date: true },
  });
  record('饮食日志条数', mealCount, '≥42（14 天 × 3 餐）', mealCount >= 42);
  record('覆盖天数', mealDates.length, '≥14', mealDates.length >= 14);

  // ---- 运动记录 ----
  const workoutCount = await prisma.workoutSession.count({ where: { deletedAt: null } });
  const strengthCount = await prisma.workoutSession.count({
    where: { deletedAt: null, sportType: 'strength_training' },
  });
  const setCount = await prisma.workoutSet.count();
  record('运动记录条数', workoutCount, '≥30', workoutCount >= 30);
  record('力量训练条数', strengthCount, '≥20', strengthCount >= 20);
  record('训练组数据', setCount, '≥60', setCount >= 60);

  // ---- 动作库 ----
  const exerciseCount = await prisma.exercise.count();
  const cnExercise = await prisma.exercise.count({ where: { name: { contains: '卧推' } } });
  record('动作库数量', exerciseCount, '≥16（wger 全量 872 需自备 fixtures）', exerciseCount >= 16,
    'wger 872 条需自备 fixture 文件，见 §18.2 说明');
  record('中文动作名可用', cnExercise, '≥1', cnExercise >= 1);

  // ---- 经期（伴侣号）----
  const partner = await prisma.user.findUnique({ where: { email: 'test-partner@ash.local' } });
  const cycleCount = partner
    ? await prisma.cycleLog.count({ where: { userId: partner.id } })
    : 0;
  record('经期周期数（伴侣号）', cycleCount, '≥4', cycleCount >= 4);

  // ---- 点菜 ----
  const dishCount = await prisma.dishRequest.count();
  const dishStatuses = await prisma.dishRequest.findMany({ distinct: ['status'], select: { status: true } });
  record('点菜条数', dishCount, '≥5', dishCount >= 5);
  record('点菜状态种类', dishStatuses.length, '≥5', dishStatuses.length >= 5);

  // ---- 购物 / 库存 / 饮水 ----
  const shoppingCount = await prisma.shoppingItem.count();
  const pantryCount = await prisma.pantryItem.count();
  const waterCount = await prisma.waterLog.count();
  record('购物清单条目', shoppingCount, '≥10', shoppingCount >= 10);
  record('库存条目', pantryCount, '≥10', pantryCount >= 10);
  record('饮水条目', waterCount, '≥10', waterCount >= 10);

  // 临期（3 天内）
  const expiring = await prisma.pantryItem.count({
    where: { expireAt: { lte: new Date(Date.now() + 3 * 86400000) } },
  });
  record('3 天内临期库存', expiring, '≥2', expiring >= 2);

  // ---- 测试账号 ----
  const owner = await prisma.user.findUnique({ where: { email: 'test-owner@ash.local' } });
  record('主测试账号', owner ? `#${owner.id}` : '缺失', '存在', Boolean(owner));
  record('伴侣测试账号', partner ? `#${partner.id}` : '缺失', '存在', Boolean(partner));

  // ---- 输出 ----
  const pad = (s: string, n: number) => {
    // 中文按 2 宽度估算，保证终端对齐
    const width = [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 2 : 1), 0);
    return s + ' '.repeat(Math.max(0, n - width));
  };

  console.log(pad('检查项', 34), pad('实际', 16), pad('要求', 22), '结果');
  console.log('-'.repeat(92));
  for (const c of checks) {
    console.log(pad(c.item, 34), pad(c.actual, 16), pad(c.requirement, 22), c.ok ? '✅' : '❌');
    if (c.note) console.log(pad('', 34), `↳ ${c.note}`);
  }

  const failed = checks.filter((c) => !c.ok);
  console.log('\n' + '='.repeat(92));
  console.log(`合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length > 0) {
    console.log('\n未通过项：');
    for (const f of failed) console.log(`  - ${f.item}：实际 ${f.actual}，要求 ${f.requirement}`);
    console.log('\n结论：❌ 不通过，请先补齐种子数据');
    process.exitCode = 1;
  } else {
    console.log('结论：✅ 种子数据验收通过，可以开始页面自测');
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
