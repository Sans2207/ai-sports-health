/**
 * 种子数据（规格 §4.11 阶段 A/B/C 的起步内容）
 *
 * 包含：
 *  1. 家庭组 + 两个账号 + 档案（双人自用场景，规格 §F1）
 *  2. 单位表 + 单位换算（规格 §C3 / D1）
 *  3. 高频中式食材 30+ 条（营养值取自《中国食物成分表》第 6 版，规格 §D3「手动录入高频食材」）
 *  4. 菜谱分类 / 标签 / 厨具字典（规格 §C1）
 *  5. 常用力量动作 12 条（结构与 wger exercise-base-data 对齐，规格 §4.10.1）
 *  6. 一个示例菜谱「番茄炒蛋」（含食材与步骤，用于验证营养计算）
 *
 * 幂等：全部用 upsert / skipDuplicates，可重复执行。
 *
 * 运行：pnpm --filter @ash/db seed
 */

import { pathToFileURL } from 'node:url';
import { prisma } from './index.ts';

/* ------------------------------------------------------------------ */
/* 1. 家庭与账号                                                       */
/* ------------------------------------------------------------------ */

async function seedHousehold() {
  const household = await prisma.household.upsert({
    where: { id: 1n },
    update: {},
    create: { id: 1n, name: '我们家' },
  });

  // better-auth 负责真正的密码哈希；这里占位，首次登录请走注册流程
  const owner = await prisma.user.upsert({
    where: { email: 'owner@local' },
    update: {},
    create: {
      email: 'owner@local',
      name: '我',
      passwordHash: 'CHANGE_ME_VIA_REGISTER',
      householdId: household.id,
    },
  });

  const partner = await prisma.user.upsert({
    where: { email: 'partner@local' },
    update: {},
    create: {
      email: 'partner@local',
      name: '她',
      passwordHash: 'CHANGE_ME_VIA_REGISTER',
      householdId: household.id,
    },
  });

  await prisma.profile.upsert({
    where: { userId: owner.id },
    update: {},
    create: {
      userId: owner.id,
      heightCm: 175,
      birthdate: new Date('1996-01-01'),
      gender: 'male',
      activityLevel: 'moderate',
      goalType: 'cut',
      targetWeightKg: 70,
      unitPrefs: { weight: 'kg', length: 'cm', energy: 'kcal', distance: 'km' },
      aiMemory: { taste: ['清淡', '微辣'], avoid: [] },
      // 默认：运动/身体/饮食私有，点菜共享（规格 §F5）
      visibility: {
        workout: 'private',
        body: 'private',
        nutrition: 'partner',
        cycle: 'private',
        dishRequest: 'shared',
      },
    },
  });

  await prisma.profile.upsert({
    where: { userId: partner.id },
    update: {},
    create: {
      userId: partner.id,
      heightCm: 163,
      birthdate: new Date('1998-06-01'),
      gender: 'female',
      activityLevel: 'light',
      goalType: 'maintain',
      unitPrefs: { weight: 'kg', length: 'cm', energy: 'kcal', distance: 'km' },
      aiMemory: { taste: ['酸甜'], avoid: ['香菜'] },
      visibility: {
        workout: 'private',
        body: 'private',
        nutrition: 'partner',
        cycle: 'private',
        dishRequest: 'shared',
      },
    },
  });

  return { household, owner, partner };
}

/* ------------------------------------------------------------------ */
/* 2. 单位                                                             */
/* ------------------------------------------------------------------ */

const UNITS: Array<{ name: string; abbreviation?: string; isMetric: boolean }> = [
  { name: '克', abbreviation: 'g', isMetric: true },
  { name: '千克', abbreviation: 'kg', isMetric: true },
  { name: '毫升', abbreviation: 'ml', isMetric: true },
  { name: '碗', isMetric: false },
  { name: '勺', isMetric: false },
  { name: '茶匙', isMetric: false },
  { name: '个', isMetric: false },
  { name: '片', isMetric: false },
  { name: '杯', isMetric: false },
  { name: '份', isMetric: false },
  { name: '把', isMetric: false },
  { name: '块', isMetric: false },
  { name: '盒', isMetric: false },
];

async function seedUnits() {
  for (const unit of UNITS) {
    await prisma.unit.upsert({
      where: { name: unit.name },
      update: {},
      create: unit,
    });
  }
  const units = await prisma.unit.findMany();
  return new Map(units.map((u) => [u.name, u]));
}

/* ------------------------------------------------------------------ */
/* 3. 高频食材（《中国食物成分表》第 6 版，每 100g）                      */
/* ------------------------------------------------------------------ */

interface FoodSeed {
  name: string;
  category: string;
  aliases?: string[];
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber?: number;
  sodium?: number;
  isVegetarian?: boolean;
  isVegan?: boolean;
  /** 常用份量换算：[单位名, 克数] */
  conversions?: Array<[string, number]>;
}

const FOODS: FoodSeed[] = [
  // ---- 蛋奶 ----
  { name: '鸡蛋', category: '蛋类', aliases: ['鸡子', '蛋'], kcal: 144, protein: 13.3, fat: 8.8, carbs: 2.8, sodium: 131.5, isVegetarian: true, conversions: [['个', 50]] },
  { name: '牛奶', category: '乳制品', aliases: ['全脂牛奶'], kcal: 65, protein: 3.3, fat: 3.6, carbs: 4.9, sodium: 37.2, isVegetarian: true, conversions: [['杯', 240]] },
  { name: '无糖酸奶', category: '乳制品', kcal: 72, protein: 2.5, fat: 2.7, carbs: 9.3, sodium: 39.8, isVegetarian: true, conversions: [['杯', 200]] },
  { name: '奶酪', category: '乳制品', kcal: 328, protein: 25.7, fat: 23.5, carbs: 3.5, sodium: 584, isVegetarian: true, conversions: [['片', 20]] },
  // ---- 肉蛋水产 ----
  { name: '鸡胸肉', category: '禽肉类', aliases: ['鸡脯肉'], kcal: 133, protein: 19.4, fat: 5.0, carbs: 2.5, sodium: 63.3 },
  { name: '鸡腿肉', category: '禽肉类', kcal: 181, protein: 16.0, fat: 13.0, carbs: 0, sodium: 64.0 },
  { name: '瘦牛肉', category: '畜肉类', aliases: ['牛里脊'], kcal: 106, protein: 20.2, fat: 2.3, carbs: 1.2, sodium: 53.6 },
  { name: '猪里脊', category: '畜肉类', kcal: 155, protein: 20.2, fat: 7.9, carbs: 0.7, sodium: 43.2 },
  { name: '三文鱼', category: '水产类', kcal: 139, protein: 17.2, fat: 7.8, carbs: 0, sodium: 63.3 },
  { name: '基围虾', category: '水产类', aliases: ['虾', '虾仁'], kcal: 93, protein: 18.6, fat: 0.8, carbs: 2.8, sodium: 165.2 },
  // ---- 豆制品 ----
  { name: '北豆腐', category: '豆制品', aliases: ['老豆腐', '豆腐'], kcal: 116, protein: 12.2, fat: 4.8, carbs: 3.8, fiber: 0.5, sodium: 7.3, isVegetarian: true, isVegan: true },
  { name: '豆浆', category: '豆制品', kcal: 31, protein: 3.0, fat: 1.6, carbs: 1.2, sodium: 3.0, isVegetarian: true, isVegan: true, conversions: [['杯', 250]] },
  // ---- 主食 ----
  { name: '大米', category: '谷类', aliases: ['稻米'], kcal: 346, protein: 7.4, fat: 0.8, carbs: 77.9, fiber: 0.7, sodium: 3.8, isVegetarian: true, isVegan: true },
  { name: '米饭', category: '谷类', aliases: ['白米饭', '蒸米饭'], kcal: 116, protein: 2.6, fat: 0.3, carbs: 25.9, fiber: 0.3, sodium: 2.5, isVegetarian: true, isVegan: true, conversions: [['碗', 150]] },
  { name: '面粉', category: '谷类', aliases: ['小麦粉'], kcal: 366, protein: 11.2, fat: 1.5, carbs: 73.6, fiber: 2.1, sodium: 3.1, isVegetarian: true, isVegan: true },
  { name: '燕麦片', category: '谷类', aliases: ['燕麦'], kcal: 377, protein: 15.0, fat: 6.7, carbs: 61.6, fiber: 5.3, sodium: 3.7, isVegetarian: true, isVegan: true, conversions: [['勺', 15]] },
  { name: '全麦面包', category: '谷类', kcal: 246, protein: 8.5, fat: 1.0, carbs: 50.9, fiber: 5.5, sodium: 457, isVegetarian: true, conversions: [['片', 35]] },
  { name: '红薯', category: '薯类', aliases: ['地瓜', '番薯'], kcal: 61, protein: 0.7, fat: 0.2, carbs: 15.3, fiber: 1.6, sodium: 28.5, isVegetarian: true, isVegan: true },
  { name: '土豆', category: '薯类', aliases: ['马铃薯'], kcal: 81, protein: 2.0, fat: 0.2, carbs: 17.8, fiber: 0.7, sodium: 2.7, isVegetarian: true, isVegan: true },
  { name: '玉米', category: '谷类', aliases: ['鲜玉米'], kcal: 112, protein: 4.0, fat: 1.2, carbs: 22.8, fiber: 2.9, sodium: 1.1, isVegetarian: true, isVegan: true },
  // ---- 蔬菜 ----
  { name: '西兰花', category: '蔬菜类', aliases: ['绿花菜'], kcal: 36, protein: 4.1, fat: 0.6, carbs: 4.3, fiber: 1.6, sodium: 18.8, isVegetarian: true, isVegan: true },
  { name: '番茄', category: '蔬菜类', aliases: ['西红柿'], kcal: 20, protein: 0.9, fat: 0.2, carbs: 4.0, fiber: 0.5, sodium: 5.0, isVegetarian: true, isVegan: true, conversions: [['个', 200]] },
  { name: '黄瓜', category: '蔬菜类', kcal: 16, protein: 0.8, fat: 0.2, carbs: 2.9, fiber: 0.5, sodium: 4.9, isVegetarian: true, isVegan: true },
  { name: '菠菜', category: '蔬菜类', kcal: 28, protein: 2.6, fat: 0.3, carbs: 4.5, fiber: 1.7, sodium: 85.2, isVegetarian: true, isVegan: true },
  { name: '胡萝卜', category: '蔬菜类', kcal: 39, protein: 1.0, fat: 0.2, carbs: 8.8, fiber: 1.1, sodium: 71.4, isVegetarian: true, isVegan: true },
  { name: '洋葱', category: '蔬菜类', kcal: 40, protein: 1.1, fat: 0.2, carbs: 9.0, fiber: 0.9, sodium: 4.4, isVegetarian: true, isVegan: true },
  { name: '大蒜', category: '蔬菜类', aliases: ['蒜'], kcal: 128, protein: 4.5, fat: 0.2, carbs: 27.6, fiber: 1.1, sodium: 19.6, isVegetarian: true, isVegan: true, conversions: [['瓣', 5]] },
  { name: '青椒', category: '蔬菜类', aliases: ['柿子椒'], kcal: 22, protein: 1.4, fat: 0.3, carbs: 5.4, fiber: 1.4, sodium: 3.3, isVegetarian: true, isVegan: true },
  { name: '生菜', category: '蔬菜类', aliases: ['莴苣'], kcal: 15, protein: 1.3, fat: 0.3, carbs: 2.0, fiber: 0.7, sodium: 32.8, isVegetarian: true, isVegan: true },
  { name: '白蘑菇', category: '菌藻类', aliases: ['蘑菇', '口蘑'], kcal: 24, protein: 2.7, fat: 0.1, carbs: 4.1, fiber: 2.1, sodium: 8.3, isVegetarian: true, isVegan: true },
  // ---- 水果 ----
  { name: '苹果', category: '水果类', kcal: 53, protein: 0.2, fat: 0.2, carbs: 13.5, fiber: 1.2, sodium: 1.6, isVegetarian: true, isVegan: true, conversions: [['个', 200]] },
  { name: '香蕉', category: '水果类', kcal: 93, protein: 1.4, fat: 0.2, carbs: 22.0, fiber: 1.2, sodium: 0.8, isVegetarian: true, isVegan: true, conversions: [['个', 120]] },
  { name: '蓝莓', category: '水果类', kcal: 57, protein: 0.7, fat: 0.3, carbs: 14.5, fiber: 2.4, sodium: 1.0, isVegetarian: true, isVegan: true },
  { name: '橙子', category: '水果类', aliases: ['橙'], kcal: 48, protein: 0.8, fat: 0.2, carbs: 11.1, fiber: 0.6, sodium: 1.2, isVegetarian: true, isVegan: true, conversions: [['个', 180]] },
  // ---- 坚果油脂调味 ----
  { name: '花生米', category: '坚果类', aliases: ['花生'], kcal: 574, protein: 24.8, fat: 44.3, carbs: 21.7, fiber: 5.5, sodium: 3.6, isVegetarian: true, isVegan: true, conversions: [['把', 30]] },
  { name: '核桃', category: '坚果类', kcal: 646, protein: 14.9, fat: 58.8, carbs: 19.1, fiber: 9.5, sodium: 6.4, isVegetarian: true, isVegan: true, conversions: [['个', 10]] },
  { name: '橄榄油', category: '油脂类', kcal: 899, protein: 0, fat: 99.9, carbs: 0, sodium: 0.8, isVegetarian: true, isVegan: true, conversions: [['勺', 15]] },
  { name: '白砂糖', category: '调味品', aliases: ['糖'], kcal: 400, protein: 0, fat: 0, carbs: 99.9, sodium: 0, isVegetarian: true, isVegan: true, conversions: [['勺', 12], ['茶匙', 4]] },
  { name: '生抽', category: '调味品', aliases: ['酱油'], kcal: 66, protein: 6.0, fat: 0.1, carbs: 9.9, sodium: 5757, isVegetarian: true, isVegan: true, conversions: [['勺', 15]] },
  { name: '食盐', category: '调味品', aliases: ['盐'], kcal: 0, protein: 0, fat: 0, carbs: 0, sodium: 39311, isVegetarian: true, isVegan: true, conversions: [['茶匙', 5]] },
];

async function seedFoods(householdId: bigint, unitMap: Map<string, { id: bigint }>) {
  let created = 0;

  for (const food of FOODS) {
    const existing = await prisma.food.findFirst({ where: { name: food.name, householdId: null } });
    if (existing) continue;

    const record = await prisma.food.create({
      data: {
        name: food.name,
        category: food.category,
        kcal100g: food.kcal,
        protein100g: food.protein,
        fat100g: food.fat,
        carbs100g: food.carbs,
        fiber100g: food.fiber ?? null,
        sodium100g: food.sodium ?? null,
        isVegetarian: food.isVegetarian ?? false,
        isVegan: food.isVegan ?? false,
        source: 'china_table',
        confidence: 'confirmed',
        householdId: null, // 公共库
        aliases: food.aliases
          ? { create: food.aliases.map((alias) => ({ alias })) }
          : undefined,
      },
    });
    created++;

    // 常用份量换算（1 个鸡蛋 ≈ 50g 等，规格 §C3 单位换算表）
    for (const [unitName, grams] of food.conversions ?? []) {
      const unit = unitMap.get(unitName);
      if (!unit) continue;
      await prisma.foodUnitConversion.upsert({
        where: { foodId_unitId: { foodId: record.id, unitId: unit.id } },
        update: { grams },
        create: { foodId: record.id, unitId: unit.id, grams },
      });
    }
  }

  // 前端有时会用到 householdId，这里用它做一次无副作用引用，避免未使用参数告警
  void householdId;

  return created;
}

/* ------------------------------------------------------------------ */
/* 4. 菜谱字典                                                         */
/* ------------------------------------------------------------------ */

const CATEGORIES = ['家常菜', '快手菜', '汤羹', '凉菜', '主食', '烘焙', '早餐', '减脂餐'];
const TAGS = ['辣', '清淡', '甜', '酸', '咸鲜', '低卡', '高蛋白', '一锅出'];
const TOOLS = ['炒锅', '汤锅', '蒸锅', '烤箱', '空气炸锅', '电饭煲', '料理机', '平底锅'];

async function seedRecipeDictionaries() {
  for (const name of CATEGORIES) {
    await prisma.recipeCategory.upsert({ where: { name }, update: {}, create: { name } });
  }
  for (const name of TAGS) {
    await prisma.recipeTag.upsert({ where: { name }, update: {}, create: { name } });
  }
  for (const name of TOOLS) {
    await prisma.recipeTool.upsert({ where: { name }, update: {}, create: { name } });
  }
}

/* ------------------------------------------------------------------ */
/* 5. 常用力量动作                                                     */
/* ------------------------------------------------------------------ */

interface ExerciseSeed {
  name: string;
  nameEn: string;
  category: string;
  primaryMuscles: string[];
  secondaryMuscles: string[];
  equipment: string[];
  mechanics: 'compound' | 'isolation';
  aliases?: string[];
}

const EXERCISES: ExerciseSeed[] = [
  { name: '杠铃卧推', nameEn: 'Barbell Bench Press', category: 'Chest', primaryMuscles: ['chest'], secondaryMuscles: ['triceps', 'shoulders'], equipment: ['barbell', 'bench'], mechanics: 'compound', aliases: ['卧推', '平板卧推'] },
  { name: '上斜哑铃卧推', nameEn: 'Incline Dumbbell Press', category: 'Chest', primaryMuscles: ['chest'], secondaryMuscles: ['shoulders', 'triceps'], equipment: ['dumbbell', 'bench'], mechanics: 'compound' },
  { name: '杠铃深蹲', nameEn: 'Barbell Back Squat', category: 'Legs', primaryMuscles: ['quads', 'glutes'], secondaryMuscles: ['hamstrings', 'core'], equipment: ['barbell', 'rack'], mechanics: 'compound', aliases: ['深蹲'] },
  { name: '传统硬拉', nameEn: 'Conventional Deadlift', category: 'Back', primaryMuscles: ['hamstrings', 'glutes'], secondaryMuscles: ['back', 'core'], equipment: ['barbell'], mechanics: 'compound', aliases: ['硬拉'] },
  { name: '罗马尼亚硬拉', nameEn: 'Romanian Deadlift', category: 'Legs', primaryMuscles: ['hamstrings'], secondaryMuscles: ['glutes', 'back'], equipment: ['barbell'], mechanics: 'compound' },
  { name: '腿举', nameEn: 'Leg Press', category: 'Legs', primaryMuscles: ['quads'], secondaryMuscles: ['glutes'], equipment: ['machine'], mechanics: 'compound' },
  { name: '引体向上', nameEn: 'Pull Up', category: 'Back', primaryMuscles: ['lats'], secondaryMuscles: ['biceps', 'back'], equipment: ['bodyweight', 'bar'], mechanics: 'compound' },
  { name: '杠铃划船', nameEn: 'Barbell Row', category: 'Back', primaryMuscles: ['back'], secondaryMuscles: ['biceps', 'lats'], equipment: ['barbell'], mechanics: 'compound' },
  { name: '高位下拉', nameEn: 'Lat Pulldown', category: 'Back', primaryMuscles: ['lats'], secondaryMuscles: ['biceps'], equipment: ['machine'], mechanics: 'compound' },
  { name: '站姿杠铃推举', nameEn: 'Overhead Press', category: 'Shoulders', primaryMuscles: ['shoulders'], secondaryMuscles: ['triceps', 'core'], equipment: ['barbell'], mechanics: 'compound', aliases: ['推举', '肩推'] },
  { name: '哑铃侧平举', nameEn: 'Dumbbell Lateral Raise', category: 'Shoulders', primaryMuscles: ['shoulders'], secondaryMuscles: [], equipment: ['dumbbell'], mechanics: 'isolation', aliases: ['侧平举'] },
  { name: '哑铃弯举', nameEn: 'Dumbbell Biceps Curl', category: 'Arms', primaryMuscles: ['biceps'], secondaryMuscles: ['forearms'], equipment: ['dumbbell'], mechanics: 'isolation', aliases: ['弯举'] },
  { name: '绳索三头下压', nameEn: 'Cable Triceps Pushdown', category: 'Arms', primaryMuscles: ['triceps'], secondaryMuscles: [], equipment: ['cable'], mechanics: 'isolation' },
  { name: '卷腹', nameEn: 'Crunch', category: 'Abs', primaryMuscles: ['abs'], secondaryMuscles: [], equipment: ['bodyweight'], mechanics: 'isolation' },
  { name: '平板支撑', nameEn: 'Plank', category: 'Abs', primaryMuscles: ['abs'], secondaryMuscles: ['core', 'shoulders'], equipment: ['bodyweight'], mechanics: 'isolation' },
  { name: '站姿提踵', nameEn: 'Standing Calf Raise', category: 'Calves', primaryMuscles: ['calves'], secondaryMuscles: [], equipment: ['machine'], mechanics: 'isolation' },
];

async function seedExercises() {
  let created = 0;
  for (const ex of EXERCISES) {
    const existing = await prisma.exercise.findFirst({ where: { name: ex.name, source: 'custom' } });
    if (existing) continue;

    await prisma.exercise.create({
      data: {
        name: ex.name,
        nameEn: ex.nameEn,
        category: ex.category,
        primaryMuscles: ex.primaryMuscles,
        secondaryMuscles: ex.secondaryMuscles,
        equipment: ex.equipment,
        mechanics: ex.mechanics,
        source: 'custom',
        license: { note: '本仓库自建，无外部许可约束' },
        aliases: ex.aliases ? { create: ex.aliases.map((alias) => ({ alias })) } : undefined,
      },
    });
    created++;
  }
  return created;
}

/* ------------------------------------------------------------------ */
/* 6. 示例菜谱：番茄炒蛋                                                */
/* ------------------------------------------------------------------ */

async function seedSampleRecipe(householdId: bigint, authorId: bigint, unitMap: Map<string, { id: bigint }>) {
  const existing = await prisma.recipe.findUnique({
    where: { householdId_slug: { householdId, slug: 'fan-qie-chao-dan' } },
  });
  if (existing) return existing;

  const [egg, tomato, oil, salt, sugar] = await Promise.all([
    prisma.food.findFirst({ where: { name: '鸡蛋' } }),
    prisma.food.findFirst({ where: { name: '番茄' } }),
    prisma.food.findFirst({ where: { name: '橄榄油' } }),
    prisma.food.findFirst({ where: { name: '食盐' } }),
    prisma.food.findFirst({ where: { name: '白砂糖' } }),
  ]);

  const recipe = await prisma.recipe.create({
    data: {
      householdId,
      authorId,
      name: '番茄炒蛋',
      slug: 'fan-qie-chao-dan',
      aliases: ['西红柿炒鸡蛋'],
      servings: 2,
      prepMin: 5,
      cookMin: 10,
      difficulty: 'easy',
      cuisine: '家常菜',
      tasteTags: ['清淡', '咸鲜'],
      description: '最经典的快手家常菜，蛋白质与番茄红素兼顾。',
      source: 'manual',
      categories: { connect: [{ name: '家常菜' }, { name: '快手菜' }] },
      tags: { connect: [{ name: '清淡' }, { name: '高蛋白' }] },
      tools: { connect: [{ name: '炒锅' }] },
      ingredients: {
        create: [
          {
            foodId: egg?.id ?? null,
            unitId: unitMap.get('个')?.id ?? null,
            quantity: 3,
            originalText: '鸡蛋 3 个',
            order: 1,
          },
          {
            foodId: tomato?.id ?? null,
            unitId: unitMap.get('个')?.id ?? null,
            quantity: 2,
            originalText: '番茄 2 个',
            order: 2,
          },
          {
            foodId: oil?.id ?? null,
            unitId: unitMap.get('勺')?.id ?? null,
            quantity: 1,
            originalText: '食用油 1 勺',
            order: 3,
          },
          {
            foodId: salt?.id ?? null,
            unitId: unitMap.get('茶匙')?.id ?? null,
            quantity: 0.5,
            originalText: '盐 半茶匙',
            order: 4,
          },
          {
            foodId: sugar?.id ?? null,
            unitId: unitMap.get('茶匙')?.id ?? null,
            quantity: 0.5,
            originalText: '糖 半茶匙',
            order: 5,
          },
        ],
      },
      steps: {
        create: [
          { idx: 1, text: '番茄洗净切块，鸡蛋打散加少许盐搅匀。' },
          { idx: 2, text: '热锅下油，倒入蛋液炒至凝固后盛出。' },
          { idx: 3, text: '锅内留底油，下番茄块中火炒出汁水。' },
          { idx: 4, text: '加糖、盐调味，倒回鸡蛋翻炒均匀即可出锅。' },
        ],
      },
    },
  });

  // 营养物化结果不在这里造：RecipeNutrition 由 packages/core 的
  // computeRecipeNutrition() 在保存菜谱 / 点击「重算营养」时写入（规格 §C3）。
  return recipe;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                             */
/* ------------------------------------------------------------------ */

export async function seedBase() {
  console.log('开始写入种子数据…\n');

  const { household, owner } = await seedHousehold();
  console.log('✓ 家庭与账号');

  const unitMap = await seedUnits();
  console.log(`✓ 单位 ${UNITS.length} 条`);

  const foodCount = await seedFoods(household.id, unitMap);
  console.log(`✓ 高频食材 ${foodCount} 条（中国食物成分表，每 100g）`);

  await seedRecipeDictionaries();
  console.log(`✓ 菜谱字典：分类 ${CATEGORIES.length} / 标签 ${TAGS.length} / 厨具 ${TOOLS.length}`);

  const exerciseCount = await seedExercises();
  console.log(`✓ 常用动作 ${exerciseCount} 条`);

  const recipe = await seedSampleRecipe(household.id, owner.id, unitMap);
  console.log(`✓ 示例菜谱「${recipe.name}」`);

  console.log('\n种子数据写入完成。');
  console.log('提示：种子里的两个账号只是占位（password_hash 不可登录），');
  console.log('      请用 /register 页面注册真实账号；第二个账号注册时填 HOUSEHOLD_INVITE_CODE 即可加入同一家庭组。');
}

// 只有"直接执行本文件"时才自动跑；被 import 时不跑。
// ⚠️ 这一步很关键：seed-full.ts 会 import 本文件的 seedBase，
//    如果这里靠环境变量判断，很容易出现"import 触发一次 + 调用触发一次"，
//    Prisma 引擎并发起来会报 `Response from the Engine was empty`。
//    改成比对入口文件路径，语义确定、不依赖调用方记得设变量。
function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  seedBase()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
