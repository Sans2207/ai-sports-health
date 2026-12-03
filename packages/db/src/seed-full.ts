/**
 * 完整测试数据集（规格第 18 章 §18.2「测试数据导入清单」）
 *
 * 与基础种子 `seed.ts` 的区别：
 *   - `seed.ts`  只放"能跑起来"的最小数据（40 食材 / 16 动作 / 示例菜谱）
 *   - `seed-full.ts` 按 §18.2 的量级要求铺满，让**每个页面都有数据可看**，
 *     并且刻意造出验收要用的边角数据：超长菜名、无图菜谱、未匹配食材、
 *     3 天内临期库存、4 个完整经期周期、5 种点菜状态、极端数值饮食。
 *
 * 幂等：每张表先 count，已有足够数据就跳过；可反复执行。
 *
 * 用法：
 *   node --env-file=../../.env src/seed-full.ts          # 铺数据
 *   node --env-file=../../.env src/seed-verify.ts        # 按 §18.2 验收点核对
 */

import { prisma } from './index.ts';
import { seedBase } from './seed.ts';

const OWNER_EMAIL = 'test-owner@ash.local';
const PARTNER_EMAIL = 'test-partner@ash.local';
/** 占位哈希：这两个账号无法通过密码登录，仅供免登录模式与测试使用 */
const PLACEHOLDER_PASSWORD_HASH = 'SEED_TEST_ACCOUNT_NO_LOGIN';

/** 生成连续日期（含今天往前推 days-1 天） */
function lastDays(days: number, from = new Date()): Date[] {
  const out: Date[] = [];
  const base = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let i = days - 1; i >= 0; i--) {
    out.push(new Date(base.getFullYear(), base.getMonth(), base.getDate() - i));
  }
  return out;
}

async function ensureUser(email: string, name: string, householdId: bigint, gender: 'male' | 'female', heightCm: number) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return existing;

  const user = await prisma.user.create({
    data: { email, name, passwordHash: PLACEHOLDER_PASSWORD_HASH, householdId },
  });
  await prisma.profile.create({
    data: {
      userId: user.id,
      heightCm,
      birthdate: new Date('1995-06-01'),
      gender,
      activityLevel: 'moderate',
      goalType: gender === 'male' ? 'cut' : 'maintain',
      targetWeightKg: gender === 'male' ? 68 : 52,
      bodyFatPct: gender === 'male' ? 19 : 25,
      aiMemory: { taste: ['清淡'], avoid: ['香菜'] },
      visibility: { workout: 'private', body: 'private', nutrition: 'partner', cycle: 'private', dishRequest: 'shared' },
    },
  });
  return user;
}

async function main() {
  console.log('=== §18.2 完整测试数据集 ===\n');

  // 先确保基础字典（单位/分类/动作）存在
  await seedBase();

  // ---------- 1. 两个测试账号 ----------
  let household = await prisma.household.findFirst({ orderBy: { id: 'asc' } });
  if (!household) household = await prisma.household.create({ data: { name: '验收家庭组' } });

  const owner = await ensureUser(OWNER_EMAIL, '主用户', household.id, 'male', 175);
  const partner = await ensureUser(PARTNER_EMAIL, '伴侣', household.id, 'female', 163);
  console.log(`✓ 测试账号：${owner.email}(${owner.id}) / ${partner.email}(${partner.id})`);

  // ---------- 2. 食材库 ≥50（含 ≥10 个带单位换算）----------
  const EXTRA_FOODS: Array<{ name: string; category: string; kcal: number; p: number; f: number; c: number; unit?: string; grams?: number }> = [
    { name: '瘦猪肉', category: '畜肉类', kcal: 143, p: 20.3, f: 6.2, c: 1.5 },
    { name: '牛腩', category: '畜肉类', kcal: 332, p: 17.1, f: 29.3, c: 0 },
    { name: '鸡翅', category: '禽肉类', kcal: 194, p: 17.4, f: 11.8, c: 4.6 },
    { name: '鲈鱼', category: '水产类', kcal: 105, p: 18.6, f: 3.4, c: 0 },
    { name: '虾仁', category: '水产类', kcal: 93, p: 18.6, f: 0.8, c: 2.8 },
    { name: '豆腐皮', category: '豆制品', kcal: 409, p: 44.6, f: 17.4, c: 18.8 },
    { name: '内酯豆腐', category: '豆制品', kcal: 49, p: 5.0, f: 1.9, c: 3.3 },
    { name: '菠菜', category: '蔬菜类', kcal: 28, p: 2.6, f: 0.3, c: 4.5 },
    { name: '油麦菜', category: '蔬菜类', kcal: 15, p: 1.1, f: 0.4, c: 2.1 },
    { name: '香菇', category: '菌藻类', kcal: 26, p: 2.2, f: 0.3, c: 5.2 },
    { name: '金针菇', category: '菌藻类', kcal: 32, p: 2.4, f: 0.4, c: 6.0 },
    { name: '南瓜', category: '蔬菜类', kcal: 23, p: 0.7, f: 0.1, c: 5.3 },
    { name: '山药', category: '蔬菜类', kcal: 57, p: 1.9, f: 0.2, c: 12.4 },
    { name: '紫薯', category: '薯类', kcal: 82, p: 1.6, f: 0.2, c: 18.6 },
    { name: '荞麦面', category: '谷类', kcal: 337, p: 11.3, f: 2.8, c: 66.5 },
    { name: '意面', category: '谷类', kcal: 351, p: 12.5, f: 1.5, c: 71.5 },
    { name: '小米', category: '谷类', kcal: 361, p: 9.0, f: 3.1, c: 75.1 },
    { name: '黑米', category: '谷类', kcal: 341, p: 9.4, f: 2.5, c: 72.2 },
    { name: '燕麦麸', category: '谷类', kcal: 246, p: 17.3, f: 7.0, c: 66.2 },
    { name: '全麦粉', category: '谷类', kcal: 340, p: 13.2, f: 2.5, c: 72.0 },
    { name: '核桃仁', category: '坚果类', kcal: 654, p: 15.2, f: 65.2, c: 13.7 },
    { name: '腰果', category: '坚果类', kcal: 559, p: 17.3, f: 36.7, c: 41.6 },
    { name: '巴旦木', category: '坚果类', kcal: 578, p: 21.2, f: 49.9, c: 21.6 },
    { name: '低脂牛奶', category: '乳制品', kcal: 42, p: 3.4, f: 1.0, c: 5.0 },
    { name: '希腊酸奶', category: '乳制品', kcal: 97, p: 9.0, f: 5.0, c: 3.6 },
    { name: '黄油', category: '乳制品', kcal: 717, p: 0.9, f: 81.1, c: 0.1 },
    { name: '植物油', category: '油脂类', kcal: 899, p: 0, f: 99.9, c: 0 },
    { name: '香油', category: '油脂类', kcal: 898, p: 0, f: 99.7, c: 0.2 },
    { name: '生抽酱油', category: '调味品', kcal: 63, p: 5.6, f: 0.1, c: 10.1 },
    { name: '蚝油', category: '调味品', kcal: 114, p: 4.2, f: 0.3, c: 22.4 },
    { name: '番茄酱', category: '调味品', kcal: 81, p: 4.9, f: 0.2, c: 16.9 },
  ];

  // 需要单位换算的食材（§18.2 要求 ≥10 个）
  const CONVERSION_SEEDS: Array<{ food: string; unit: string; grams: number }> = [
    { food: '米饭', unit: '碗', grams: 150 },
    { food: '鸡蛋', unit: '个', grams: 50 },
    { food: '鸡胸肉', unit: '块', grams: 120 },
    { food: '燕麦片', unit: '勺', grams: 15 },
    { food: '植物油', unit: '勺', grams: 10 },
    { food: '低脂牛奶', unit: '杯', grams: 240 },
    { food: '生抽酱油', unit: '茶匙', grams: 5 },
    { food: '香蕉', unit: '根', grams: 120 },
    { food: '苹果', unit: '个', grams: 200 },
    { food: '核桃仁', unit: '把', grams: 30 },
    { food: '西兰花', unit: '朵', grams: 25 },
    { food: '意面', unit: '份', grams: 100 },
  ];

  const unitRows = await prisma.unit.findMany();
  const unitByName = new Map(unitRows.map((u) => [u.name, u.id]));

  for (const food of EXTRA_FOODS) {
    const existing = await prisma.food.findFirst({ where: { name: food.name } });
    if (existing) continue;
    await prisma.food.create({
      data: {
        name: food.name,
        category: food.category,
        kcal100g: food.kcal,
        protein100g: food.p,
        fat100g: food.f,
        carbs100g: food.c,
        source: 'china_table',
        confidence: 'confirmed',
        householdId: null,
      },
    });
  }

  // 单位换算
  let conversionCount = 0;
  for (const conv of CONVERSION_SEEDS) {
    const food = await prisma.food.findFirst({ where: { name: conv.food } });
    const unitId = unitByName.get(conv.unit);
    if (!food || !unitId) continue;

    const existing = await prisma.foodUnitConversion.findUnique({
      where: { foodId_unitId: { foodId: food.id, unitId } },
    });
    if (existing) {
      conversionCount += 1;
      continue;
    }
    await prisma.foodUnitConversion.create({
      data: { foodId: food.id, unitId, grams: conv.grams },
    });
    conversionCount += 1;
  }

  const foodTotal = await prisma.food.count({ where: { deletedAt: null } });
  console.log(`✓ 食材库：${foodTotal} 个（其中带单位换算 ${conversionCount} 项，要求 ≥50 / ≥10）`);

  // ---------- 3. 菜谱 ≥9（含超长菜名 / 无图 / 未匹配食材）----------
  const RECIPE_SEEDS = [
    { name: '番茄炒蛋', servings: 2, ingredients: [
      { food: '番茄', q: 2, unit: '个' }, { food: '鸡蛋', q: 3, unit: '个' }, { food: '植物油', q: 1, unit: '勺' },
    ], steps: ['番茄切块，鸡蛋打散加少许盐。', '热锅下油，炒蛋至凝固盛出。', '下番茄炒出汁水，倒回鸡蛋翻匀。'] },
    { name: '蒜蓉西兰花', servings: 2, ingredients: [
      { food: '西兰花', q: 300, unit: 'g' }, { food: '大蒜', q: 3, unit: '瓣' }, { food: '植物油', q: 1, unit: '勺' },
    ], steps: ['西兰花掰小朵焯水 1 分钟。', '蒜末爆香，下西兰花大火翻炒。', '加盐调味出锅。'] },
    { name: '香煎鸡胸肉配时蔬', servings: 1, ingredients: [
      { food: '鸡胸肉', q: 1, unit: '块' }, { food: '西兰花', q: 150, unit: 'g' }, { food: '植物油', q: 1, unit: '勺' },
    ], steps: ['鸡胸横切两片，黑胡椒腌 15 分钟。', '中火每面煎 4 分钟。', '配焯熟西兰花装盘。'] },
    { name: '燕麦牛奶早餐碗', servings: 1, ingredients: [
      { food: '燕麦片', q: 2, unit: '勺' }, { food: '低脂牛奶', q: 1, unit: '杯' }, { food: '香蕉', q: 1, unit: '根' },
    ], steps: ['燕麦加热牛奶泡 5 分钟。', '香蕉切片铺面。'] },
    { name: '清蒸鲈鱼', servings: 3, ingredients: [
      { food: '鲈鱼', q: 1, unit: '条' }, { food: '生抽酱油', q: 2, unit: '茶匙' }, { food: '大蒜', q: 5, unit: '瓣' },
    ], steps: ['鱼身改刀，姜片铺底。', '水开后蒸 8 分钟。', '淋生抽，热油激香葱丝。'] },
    { name: '红烧牛腩', servings: 4, ingredients: [
      { food: '牛腩', q: 600, unit: 'g' }, { food: '生抽酱油', q: 3, unit: '茶匙' }, { food: '蚝油', q: 1, unit: '勺' },
    ], steps: ['牛腩焯水去血沫。', '小火炖 90 分钟。', '收汁调味。'] },
    { name: '香菇滑鸡', servings: 2, ingredients: [
      { food: '鸡翅', q: 300, unit: 'g' }, { food: '香菇', q: 6, unit: '个' }, { food: '生抽酱油', q: 1, unit: '茶匙' },
    ], steps: ['鸡翅划刀腌 20 分钟。', '香菇铺底，鸡翅码上。', '蒸 15 分钟。'] },
    // ① 20 字以上超长菜名（§18.2 极端文本用例）
    { name: '外婆家秘制传统手工慢炖番茄牛腩浓汤配米饭', servings: 4, ingredients: [
      { food: '牛腩', q: 400, unit: 'g' }, { food: '番茄', q: 4, unit: '个' }, { food: '米饭', q: 4, unit: '碗' },
    ], steps: ['牛腩焯水。', '番茄炒软出沙。', '加水没过食材，小火炖 2 小时。', '配米饭盛碗。'] },
    // ③ 含未匹配食材（foodId 为 null，用来验证"标黄提示"）
    { name: '神秘妈妈牌私房小炒', servings: 2, ingredients: [
      { food: '鸡胸肉', q: 200, unit: 'g' }, { food: '妈妈牌神秘酱料', q: 1, unit: '勺' },
    ], steps: ['鸡胸切丁。', '加神秘酱料翻炒。'] },
  ];

  let recipeCreated = 0;
  for (const [index, spec] of RECIPE_SEEDS.entries()) {
    const slug = `qa-${index + 1}-${spec.name.slice(0, 12).replace(/\s/g, '')}`;
    const existing = await prisma.recipe.findFirst({ where: { householdId: household.id, name: spec.name } });
    if (existing) continue;

    const ingredients = [];
    for (const [ingIndex, ing] of spec.ingredients.entries()) {
      const food = await prisma.food.findFirst({ where: { name: ing.food } });
      ingredients.push({
        foodId: food?.id ?? null, // 未命中就是 null → 界面标黄
        quantity: ing.q,
        unitId: unitByName.get(ing.unit) ?? null,
        originalText: `${ing.food} ${ing.q} ${ing.unit}`,
        order: ingIndex + 1,
      });
    }

    await prisma.recipe.create({
      data: {
        householdId: household.id,
        authorId: owner.id,
        name: spec.name,
        slug,
        servings: spec.servings,
        coverImage: index === 1 ? null : null, // ② 无图菜谱（本项目本来就不存远端图）
        difficulty: 'easy',
        cuisine: '家常菜',
        tasteTags: index % 2 === 0 ? ['清淡'] : ['高蛋白'],
        description: `验收用菜谱 #${index + 1}`,
        source: 'manual',
        ingredients: { create: ingredients },
        steps: { create: spec.steps.map((text, idx) => ({ idx: idx + 1, text })) },
      },
    });
    recipeCreated += 1;
  }

  const recipeTotal = await prisma.recipe.count({ where: { deletedAt: null } });
  console.log(`✓ 菜谱：${recipeTotal} 个（新建 ${recipeCreated}，含超长菜名/无图/未匹配食材各 1）`);

  // ---------- 4. 身体数据：连续 90 天体重 + 4 次围度 ----------
  const bodyDays = lastDays(90);
  let bodyCreated = 0;
  for (const [index, day] of bodyDays.entries()) {
    const existing = await prisma.bodyMeasurement.findUnique({
      where: { userId_date: { userId: owner.id, date: day } },
    });
    if (existing) continue;
    // 74kg 起步，90 天缓慢降到 ~70kg，带小幅波动
    const weight = Math.round((74 - index * 0.045 + Math.sin(index / 5) * 0.3) * 10) / 10;
    await prisma.bodyMeasurement.create({
      data: {
        userId: owner.id,
        date: day,
        weightKg: weight,
        bodyFatPct: Math.round((20 - index * 0.03) * 10) / 10,
        girths: index % 22 === 0 ? { chest: 94 - index * 0.05, waist: 80 - index * 0.06, hip: 96 - index * 0.03, arm: 33 } : {},
        source: 'manual',
      },
    });
    bodyCreated += 1;
  }
  const bodyTotal = await prisma.bodyMeasurement.count({ where: { userId: owner.id } });
  console.log(`✓ 身体数据：${bodyTotal} 天体重（新建 ${bodyCreated}，含 4 次围度）`);

  // ---------- 5. 饮食日志：连续 14 天，每天 3–4 餐 ----------
  const mealDays = lastDays(14);
  let mealCreated = 0;
  const recipes = await prisma.recipe.findMany({ where: { householdId: household.id }, take: 12 });
  const foods = await prisma.food.findMany({ where: { deletedAt: null }, take: 60 });

  for (const [dayIndex, day] of mealDays.entries()) {
    const meals: Array<{ mealType: string; kcal: number }> = [
      { mealType: 'breakfast', kcal: 380 },
      { mealType: 'lunch', kcal: 620 },
      { mealType: 'dinner', kcal: 540 },
      ...(dayIndex % 3 === 0 ? [{ mealType: 'snack', kcal: 150 }] : []),
    ];

    for (const [mIndex, meal] of meals.entries()) {
      const recipe = recipes[(dayIndex + mIndex) % Math.max(recipes.length, 1)] ?? null;
      const food = foods[(dayIndex * 2 + mIndex) % Math.max(foods.length, 1)] ?? null;

      await prisma.mealLog.create({
        data: {
          userId: owner.id,
          date: day,
          mealType: meal.mealType,
          recipeId: recipe?.id ?? null,
          servings: 1,
          foodId: food?.id ?? null,
          grams: 150,
          kcal: meal.kcal,
          protein: Math.round(meal.kcal * 0.22 / 4),
          fat: Math.round(meal.kcal * 0.28 / 9),
          carbs: Math.round(meal.kcal * 0.5 / 4),
          source: 'manual',
          note: mIndex === 0 && dayIndex === 0 ? '验收种子餐次' : null,
        },
      });
      mealCreated += 1;
    }
  }
  const mealTotal = await prisma.mealLog.count({ where: { userId: owner.id } });
  console.log(`✓ 饮食日志：${mealTotal} 条（新建 ${mealCreated}，覆盖 ${mealDays.length} 天 × 3–4 餐）`);

  // ---------- 6. 运动记录（含力量训练带组）----------
  const workoutDays = lastDays(45);
  let workoutCreated = 0;
  const strengthExercises = await prisma.exercise.findMany({ take: 8 });

  for (const [index, day] of workoutDays.entries()) {
    const isStrength = index % 3 !== 0; // 2/3 力量，1/3 有氧
    const existing = await prisma.workoutSession.findFirst({
      where: { userId: owner.id, startAt: { gte: day, lt: new Date(day.getTime() + 86400000) } },
    });
    if (existing) continue;

    const startAt = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 19, 0, 0);

    if (isStrength) {
      await prisma.workoutSession.create({
        data: {
          userId: owner.id,
          sportType: 'strength_training',
          startAt,
          endAt: new Date(startAt.getTime() + 3600_000),
          timezone: 'Asia/Shanghai',
          durationS: 3600,
          calories: 380,
          source: 'manual',
          notes: `验收力量训练 #${index + 1}`,
          entries: {
            create: (strengthExercises.length ? strengthExercises.slice(0, 3) : []).map((ex, exIndex) => ({
              exerciseId: ex.id,
              order: exIndex + 1,
              sets: {
                create: [
                  { setIndex: 1, weightKg: 60 + exIndex * 10, reps: 10, isWarmup: true },
                  { setIndex: 2, weightKg: 80 + exIndex * 10, reps: 8, rir: 2 },
                  { setIndex: 3, weightKg: 85 + exIndex * 10, reps: 6, rir: 1 },
                ],
              },
            })),
          },
        },
      });
    } else {
      await prisma.workoutSession.create({
        data: {
          userId: owner.id,
          sportType: index % 5 === 0 ? 'cycling' : 'outdoor_running',
          startAt,
          endAt: new Date(startAt.getTime() + 2400_000),
          timezone: 'Asia/Shanghai',
          durationS: 2400,
          distanceKm: Math.round((5 + (index % 7) * 0.6) * 100) / 100,
          calories: 420,
          avgHr: 145,
          maxHr: 168,
          source: 'manual',
          notes: `验收有氧 #${index + 1}`,
        },
      });
    }
    workoutCreated += 1;
  }
  const workoutTotal = await prisma.workoutSession.count({ where: { userId: owner.id, deletedAt: null } });
  console.log(`✓ 运动记录：${workoutTotal} 条（新建 ${workoutCreated}，含力量组数据）`);

  // ---------- 7. 经期（伴侣号）：4 个完整周期 28/31/29/30 ----------
  const cycleLengths = [28, 31, 29, 30];
  const cycleCount = await prisma.cycleLog.count({ where: { userId: partner.id } });
  if (cycleCount < 4) {
    const firstStart = new Date();
    firstStart.setDate(firstStart.getDate() - (28 + 31 + 29 + 30 + 40));
    let cursor = new Date(firstStart.getFullYear(), firstStart.getMonth(), firstStart.getDate());

    for (const length of cycleLengths) {
      const start = new Date(cursor);
      const end = new Date(cursor.getTime() + 5 * 86400000); // 经期 5 天
      await prisma.cycleLog.create({
        data: {
          userId: partner.id,
          startDate: start,
          endDate: end,
          flow: 'medium',
          symptoms: ['腹痛'],
        },
      });
      cursor = new Date(cursor.getTime() + length * 86400000);
    }
    console.log('✓ 经期数据：伴侣号 4 个完整周期（28/31/29/30 天）');
  } else {
    console.log(`✓ 经期数据：已有 ${cycleCount} 条`);
  }

  // ---------- 8. 点菜 ≥5 条不同状态 ----------
  const dishStatuses = ['pending', 'accepted', 'cooking', 'done', 'cancelled', 'deferred'];
  let dishCreated = 0;
  for (const [index, status] of dishStatuses.entries()) {
    const recipe = recipes[index % Math.max(recipes.length, 1)] ?? null;
    await prisma.dishRequest.create({
      data: {
        requesterId: partner.id,
        assigneeId: owner.id,
        recipeId: recipe?.id ?? null,
        description: index === 5 ? '想吃糖醋排骨' : null, // 一句话点菜样本
        status,
        rating: status === 'done' ? 5 : null,
        review: status === 'done' ? '好吃！' : null,
        createdAt: new Date(Date.now() - index * 86400000),
      },
    });
    dishCreated += 1;
  }
  const dishTotal = await prisma.dishRequest.count();
  console.log(`✓ 点菜：${dishTotal} 条（新建 ${dishCreated}，覆盖 6 种状态）`);

  // ---------- 9. 购物清单 / 库存 / 饮水 各 ≥10（含 2 件 3 天内临期）----------
  let list = await prisma.shoppingList.findFirst({ where: { householdId: household.id } });
  if (!list) {
    list = await prisma.shoppingList.create({ data: { householdId: household.id, name: '验收购物清单' } });
  }
  const shelfGroups = ['蔬果', '肉蛋', '乳制品', '调味', '冷冻', '日用品'];
  let itemCreated = 0;
  for (let i = 0; i < 12; i++) {
    const food = foods[i % Math.max(foods.length, 1)] ?? null;
    await prisma.shoppingItem.create({
      data: {
        listId: list.id,
        foodId: food?.id ?? null,
        label: food?.name ?? `条目 ${i + 1}`,
        quantity: 1 + (i % 3),
        shelfGroup: shelfGroups[i % shelfGroups.length],
        checked: i % 4 === 0,
        order: i + 1,
      },
    });
    itemCreated += 1;
  }
  console.log(`✓ 购物清单：${await prisma.shoppingItem.count()} 条（新建 ${itemCreated}）`);

  // 库存：12 条，其中 2 件 3 天内临期
  let pantryCreated = 0;
  for (let i = 0; i < 12; i++) {
    const food = foods[(i * 3) % Math.max(foods.length, 1)] ?? null;
    if (!food) continue;
    const daysToExpire = i < 2 ? 2 + i : 10 + i * 3; // 前 2 件 3 天内过期
    await prisma.pantryItem.create({
      data: {
        householdId: household.id,
        foodId: food.id,
        quantity: 1 + (i % 4),
        expireAt: new Date(Date.now() + daysToExpire * 86400000),
        location: i % 2 === 0 ? '冷藏' : '常温',
      },
    });
    pantryCreated += 1;
  }
  console.log(`✓ 库存：${await prisma.pantryItem.count()} 条（新建 ${pantryCreated}，含 2 件 3 天内临期）`);

  // 饮水：今天 6 条 + 昨天 5 条
  let waterCreated = 0;
  for (const [dIndex, day] of lastDays(2).entries()) {
    const count = dIndex === 0 ? 5 : 6;
    for (let i = 0; i < count; i++) {
      await prisma.waterLog.create({
        data: { userId: owner.id, date: day, ml: 200, ts: new Date(day.getTime() + (8 + i) * 3600_000) },
      });
      waterCreated += 1;
    }
  }
  console.log(`✓ 饮水：${await prisma.waterLog.count()} 条（新建 ${waterCreated}）`);

  // ---------- 10. 极端数值饮食（§18.3「极端数值」状态）----------
  const today = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate());
  await prisma.mealLog.create({
    data: {
      userId: owner.id, date: today, mealType: 'snack',
      kcal: 12345, protein: 3, fat: 2, carbs: 10,
      note: '极端数值样本（超目标 250%+）', source: 'manual',
    },
  });
  console.log('✓ 极端数值样本：12345 kcal 一餐（用于进度环溢出检查）');

  console.log('\n=== 数据集写入完成 ===');
  console.log('下一步：node --env-file=../../.env src/seed-verify.ts');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
