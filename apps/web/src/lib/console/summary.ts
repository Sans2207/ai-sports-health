/**
 * PC 控制台的数据聚合（**只读**，设计见 docs/console-design.html）
 *
 * 两块内容：
 *  ① `counts`：全部 49 张表的行数（一次 Promise.all 并发查完），按业务域分组
 *  ② `tables`：各业务域的"最近记录"明细，已拍平成 表头 + 字符串单元格，
 *     页面只负责渲染，不认识任何模型字段
 *
 * 约束：
 *  - **不写任何表**（控制台定位是"看"，写数据的唯一入口仍是 App 与 AI 确认流）
 *  - 不返回密码哈希、Key 密文等敏感原文；只给"已配置/未配置"
 *  - BigInt / Date 一律在这里转成字符串，避免跨 Server→Client 序列化踩坑
 */

import type { PrismaClient } from '@ash/db';
import { currentDataSource } from '@/lib/data';

/* ----------------------------- 类型 ----------------------------- */

export interface ConsoleCount {
  label: string;
  table: string;
  rows: number;
}

export interface ConsoleCountGroup {
  domain: string;
  items: ConsoleCount[];
}

export interface ConsoleTable {
  id: string;
  title: string;
  description?: string;
  columns: string[];
  rows: Array<Array<string | number | null>>;
  /** 隐私域默认折叠（与项目里 cycle 默认 private 的约定保持一致） */
  collapsible?: boolean;
  /** 需要被高亮成徽标的列下标（如食材库的「可信度」，用来一眼认出 AI 补录的条目） */
  highlightColumn?: number;
}

export interface ConsoleEnv {
  dataSource: string;
  loginRequired: boolean;
  nodeEnv: string;
  nodeVersion: string;
  dbReachable: boolean;
  tableCount: number;
  totalRows: number;
  /** 是否已配好可用的 AI 服务商（enabled + 有 Key）。只给布尔值，不下发任何 Key 信息 */
  aiConfigured: boolean;
}

export interface ConsoleSummary {
  generatedAt: string;
  env: ConsoleEnv;
  counts: ConsoleCountGroup[];
  tables: ConsoleTable[];
}

/* --------------------------- 表行数清单 --------------------------- */
/** 域 → 条目（label / 物理表名 / 取值） —— 顺序即页面展示顺序 */
const COUNT_ITEMS: Array<{ domain: string; label: string; table: string; count: (p: PrismaClient) => Promise<number> }> = [
  { domain: '用户与家庭', label: '用户', table: 'user', count: (p) => p.user.count() },
  { domain: '用户与家庭', label: '登录会话', table: 'session', count: (p) => p.session.count() },
  { domain: '用户与家庭', label: '家庭', table: 'household', count: (p) => p.household.count() },
  { domain: '用户与家庭', label: '身体档案', table: 'profile', count: (p) => p.profile.count() },

  { domain: '身体与日常', label: '身体测量', table: 'body_measurement', count: (p) => p.bodyMeasurement.count() },
  { domain: '身体与日常', label: '日汇总', table: 'daily_summary', count: (p) => p.dailySummary.count() },
  { domain: '身体与日常', label: '健康采样', table: 'health_sample', count: (p) => p.healthSample.count() },

  { domain: '运动', label: '动作库', table: 'exercise', count: (p) => p.exercise.count() },
  { domain: '运动', label: '动作别名', table: 'exercise_alias', count: (p) => p.exerciseAlias.count() },
  { domain: '运动', label: '训练记录', table: 'workout_session', count: (p) => p.workoutSession.count() },
  { domain: '运动', label: '动作条目', table: 'exercise_entry', count: (p) => p.exerciseEntry.count() },
  { domain: '运动', label: '组记录', table: 'workout_set', count: (p) => p.workoutSet.count() },
  { domain: '运动', label: '训练计划', table: 'training_plan', count: (p) => p.trainingPlan.count() },
  { domain: '运动', label: '计划日', table: 'plan_day', count: (p) => p.planDay.count() },
  { domain: '运动', label: '计划槽位', table: 'plan_slot', count: (p) => p.planSlot.count() },
  { domain: '运动', label: '个人纪录', table: 'personal_record', count: (p) => p.personalRecord.count() },
  { domain: '运动', label: '装备', table: 'equipment_item', count: (p) => p.equipmentItem.count() },

  { domain: '食材库', label: '食材', table: 'food', count: (p) => p.food.count() },
  { domain: '食材库', label: '食材别名', table: 'food_alias', count: (p) => p.foodAlias.count() },
  { domain: '食材库', label: '单位', table: 'unit', count: (p) => p.unit.count() },
  { domain: '食材库', label: '单位换算', table: 'food_unit_conversion', count: (p) => p.foodUnitConversion.count() },

  { domain: '菜谱', label: '菜谱', table: 'recipe', count: (p) => p.recipe.count() },
  { domain: '菜谱', label: '菜谱食材', table: 'recipe_ingredient', count: (p) => p.recipeIngredient.count() },
  { domain: '菜谱', label: '菜谱步骤', table: 'recipe_step', count: (p) => p.recipeStep.count() },
  { domain: '菜谱', label: '菜谱营养', table: 'recipe_nutrition', count: (p) => p.recipeNutrition.count() },
  { domain: '菜谱', label: '菜谱分类', table: 'recipe_category', count: (p) => p.recipeCategory.count() },
  { domain: '菜谱', label: '菜谱标签', table: 'recipe_tag', count: (p) => p.recipeTag.count() },
  { domain: '菜谱', label: '厨具', table: 'recipe_tool', count: (p) => p.recipeTool.count() },

  { domain: '饮食', label: '饮食记录', table: 'meal_log', count: (p) => p.mealLog.count() },
  { domain: '饮食', label: '备餐计划', table: 'meal_plan', count: (p) => p.mealPlan.count() },
  { domain: '饮食', label: '备餐条目', table: 'meal_plan_entry', count: (p) => p.mealPlanEntry.count() },
  { domain: '饮食', label: '购物清单', table: 'shopping_list', count: (p) => p.shoppingList.count() },
  { domain: '饮食', label: '购物条目', table: 'shopping_item', count: (p) => p.shoppingItem.count() },
  { domain: '饮食', label: '库存', table: 'pantry_item', count: (p) => p.pantryItem.count() },
  { domain: '饮食', label: '饮水', table: 'water_log', count: (p) => p.waterLog.count() },

  { domain: '经期', label: '经期记录', table: 'cycle_log', count: (p) => p.cycleLog.count() },
  { domain: '经期', label: '经期预测', table: 'cycle_prediction', count: (p) => p.cyclePrediction.count() },

  { domain: '协作', label: '点菜请求', table: 'dish_request', count: (p) => p.dishRequest.count() },
  { domain: '协作', label: '互动', table: 'interaction', count: (p) => p.interaction.count() },
  { domain: '协作', label: '目标', table: 'goal', count: (p) => p.goal.count() },
  { domain: '协作', label: '连续打卡', table: 'streak', count: (p) => p.streak.count() },

  { domain: 'AI', label: '对话', table: 'ai_conversation', count: (p) => p.aiConversation.count() },
  { domain: 'AI', label: '对话消息', table: 'ai_message', count: (p) => p.aiMessage.count() },
  { domain: 'AI', label: '服务商配置', table: 'ai_provider_config', count: (p) => p.aiProviderConfig.count() },
  { domain: 'AI', label: '向量记录', table: 'embedding_record', count: (p) => p.embeddingRecord.count() },

  { domain: '系统', label: '附件', table: 'attachment', count: (p) => p.attachment.count() },
  { domain: '系统', label: '通知', table: 'notification', count: (p) => p.notification.count() },
  { domain: '系统', label: '审计日志', table: 'audit_log', count: (p) => p.auditLog.count() },
  { domain: '系统', label: '导入批次', table: 'import_batch', count: (p) => p.importBatch.count() },
];

/* ----------------------------- 主函数 ----------------------------- */

export async function getConsoleSummary(): Promise<ConsoleSummary> {
  const { prisma } = await import('@ash/db');

  let dbReachable = true;
  let counts: ConsoleCount[] = [];
  try {
    const numbers = await Promise.all(COUNT_ITEMS.map((item) => item.count(prisma)));
    counts = COUNT_ITEMS.map((item, index) => ({ label: item.label, table: item.table, rows: numbers[index] ?? 0 }));
  } catch {
    // 数据库不可达：计数全 0，但页面仍要能打开（控制台本身不该因为库挂了而白屏）
    dbReachable = false;
    counts = COUNT_ITEMS.map((item) => ({ label: item.label, table: item.table, rows: 0 }));
  }

  const groups: ConsoleCountGroup[] = [];
  for (const item of counts) {
    const source = COUNT_ITEMS.find((c) => c.table === item.table);
    const domain = source?.domain ?? '其它';
    const last = groups[groups.length - 1];
    if (last && last.domain === domain) last.items.push(item);
    else groups.push({ domain, items: [item] });
  }

  const tables = dbReachable ? await buildDetailTables(prisma) : [];

  // AI 是否已配置：只回一个布尔（顶栏状态芯片用），Key 密文绝不外发
  let aiConfigured = false;
  if (dbReachable) {
    try {
      // ⚠️ 不要写 apiKeyEnc: { not: null } —— 它在 schema 里是**必填字段**，
      //    Prisma 会直接抛 PrismaClientValidationError（"Argument `not` must not be null"），
      //    结果每次加载都往日志里塞一条 prisma:error，而且 aiConfigured 永远是 false。
      //    「配没配」看的应该是"有没有启用中的服务商配置"。
      aiConfigured = (await prisma.aiProviderConfig.count({ where: { enabled: true } })) > 0;
    } catch {
      aiConfigured = false;
    }
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const configured = process.env.REQUIRE_LOGIN;
  const loginRequired = configured ? configured === '1' || configured === 'true' || configured === 'TRUE' : isProduction;

  return {
    generatedAt: isoDateTime(new Date()),
    env: {
      dataSource: currentDataSource(),
      loginRequired,
      nodeEnv: process.env.NODE_ENV ?? 'unknown',
      nodeVersion: process.version,
      dbReachable,
      tableCount: counts.length,
      totalRows: counts.reduce((sum, item) => sum + item.rows, 0),
      aiConfigured,
    },
    counts: groups,
    tables,
  };
}

/* --------------------------- 明细表 --------------------------- */

async function buildDetailTables(prisma: PrismaClient): Promise<ConsoleTable[]> {
  const tables: ConsoleTable[] = [];

  /* --- 用户与家庭 --- */
  try {
    const [users, households] = await Promise.all([
      prisma.user.findMany({ orderBy: { id: 'asc' }, take: 20 }),
      prisma.household.findMany({ orderBy: { id: 'asc' }, take: 20, include: { _count: { select: { members: true } } } }),
    ]);
    tables.push({
      id: 'users',
      title: '用户与家庭',
      description: '密码哈希不展示；软删除的账号会在「状态」里标出来',
      columns: ['id', '姓名', '邮箱', '家庭', '创建时间', '状态'],
      rows: users.map((u) => [
        Number(u.id),
        u.name,
        u.email,
        u.householdId != null ? Number(u.householdId) : null,
        isoDateTime(u.createdAt),
        u.deletedAt ? '已删除' : '正常',
      ]),
    });
    tables.push({
      id: 'households',
      title: '家庭组',
      columns: ['id', '名称', '成员数', '创建时间'],
      rows: households.map((h) => [Number(h.id), h.name, h._count.members, isoDateTime(h.createdAt)]),
    });
  } catch {
    /* 单张明细挂了不该拖垮整页 */
  }

  /* --- 运动 --- */
  try {
    const sessions = await prisma.workoutSession.findMany({
      where: { deletedAt: null },
      orderBy: { startAt: 'desc' },
      take: 15,
    });
    tables.push({
      id: 'workouts',
      title: '运动 · 最近训练',
      columns: ['类型', '开始', '时长', '距离', '主动千卡', '平均心率', '来源'],
      rows: sessions.map((s) => [
        s.sportType,
        isoDateTime(s.startAt),
        s.durationS != null ? `${Math.round(s.durationS / 60)} 分` : null,
        s.distanceKm != null ? `${round(s.distanceKm, 2)} km` : null,
        s.calories != null ? Math.round(s.calories) : null,
        s.avgHr,
        s.source,
      ]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 饮食 --- */
  try {
    const logs = await prisma.mealLog.findMany({ where: { deletedAt: null }, orderBy: { date: 'desc' }, take: 15 });

    // 裸外键（recipe_id / food_id）→ 批量取名，避免每行一查；
    // 取不到才退回「菜谱 #id / 食材 #id」（那只是兜底，不是常态显示）。
    const logRecipeIds = [
      ...new Set(logs.map((m) => m.recipeId).filter((id): id is bigint => id != null)),
    ];
    const logFoodIds = [
      ...new Set(logs.map((m) => m.foodId).filter((id): id is bigint => id != null)),
    ];
    const [logRecipes, logFoods] = await Promise.all([
      logRecipeIds.length > 0
        ? prisma.recipe.findMany({ where: { id: { in: logRecipeIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
      logFoodIds.length > 0
        ? prisma.food.findMany({ where: { id: { in: logFoodIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const logRecipeName = new Map(logRecipes.map((r) => [Number(r.id), r.name]));
    const logFoodName = new Map(logFoods.map((f) => [Number(f.id), f.name]));

    tables.push({
      id: 'meals',
      title: '饮食 · 最近记录',
      columns: ['日期', '餐次', '来源', '菜谱/食材', '份量', '热量', '蛋白', '脂肪', '碳水'],
      rows: logs.map((m) => [
        isoDate(m.date),
        mealTypeLabel(m.mealType),
        m.source,
        m.recipeId != null
          ? (logRecipeName.get(Number(m.recipeId)) ?? `菜谱 #${Number(m.recipeId)}`)
          : m.foodId != null
            ? (logFoodName.get(Number(m.foodId)) ?? `食材 #${Number(m.foodId)}`)
            : '手工条目',
        m.servings != null ? `${round(m.servings, 2)} 份` : m.grams != null ? `${round(m.grams, 0)} 克` : null,
        m.kcal != null ? Math.round(m.kcal) : null,
        m.protein != null ? round(m.protein, 1) : null,
        m.fat != null ? round(m.fat, 1) : null,
        m.carbs != null ? round(m.carbs, 1) : null,
      ]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 菜谱 --- */
  try {
    const recipes = await prisma.recipe.findMany({
      where: { deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: 12,
      include: { _count: { select: { ingredients: true, steps: true } }, nutrition: true },
    });
    tables.push({
      id: 'recipes',
      title: '菜谱',
      columns: ['名称', '份数', '原料', '步骤', '每份千卡', '成品总重', '来源', '更新时间'],
      rows: recipes.map((r) => [
        r.name,
        r.servings,
        r._count.ingredients,
        r._count.steps,
        r.nutrition?.perServingKcal != null ? Math.round(r.nutrition.perServingKcal) : null,
        r.nutrition?.totalWeightG != null ? `${Math.round(r.nutrition.totalWeightG)} 克` : null,
        r.source,
        isoDateTime(r.updatedAt),
      ]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 食材库（高亮 AI 补录） --- */
  try {
    const foods = await prisma.food.findMany({
      where: { deletedAt: null },
      orderBy: { id: 'desc' },
      take: 18,
      include: { _count: { select: { aliases: true, conversions: true } } },
    });
    tables.push({
      id: 'foods',
      title: '食材库 · 最近的条目',
      description: '来源为 ai_estimated 的是保存菜谱时自动补录的，数值属于 AI 估算、可在食材库里修正',
      columns: ['名称', '分类', '每100g千卡', '蛋白', '脂肪', '碳水', '来源', '可信度', '别名', '换算'],
      highlightColumn: 7, // 「可信度」列：ai_estimated 一眼可见
      rows: foods.map((f) => [
        f.name,
        f.category,
        f.kcal100g != null ? Math.round(f.kcal100g) : null,
        f.protein100g != null ? round(f.protein100g, 1) : null,
        f.fat100g != null ? round(f.fat100g, 1) : null,
        f.carbs100g != null ? round(f.carbs100g, 1) : null,
        f.source,
        f.confidence,
        f._count.aliases,
        f._count.conversions,
      ]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 身体 --- */
  try {
    const body = await prisma.bodyMeasurement.findMany({ orderBy: { date: 'desc' }, take: 12 });
    tables.push({
      id: 'body',
      title: '身体 · 最近测量',
      columns: ['日期', '体重(kg)', '体脂(%)'],
      rows: body.map((b) => [isoDate(b.date), b.weightKg != null ? round(b.weightKg, 1) : null, b.bodyFatPct != null ? round(b.bodyFatPct, 1) : null]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 经期 · 健康采样（隐私：默认折叠） --- */
  try {
    const [cycle, healthGroups] = await Promise.all([
      prisma.cycleLog.findMany({ orderBy: { startDate: 'desc' }, take: 6 }),
      prisma.healthSample.groupBy({ by: ['metric'], _count: { _all: true }, orderBy: { metric: 'asc' } }),
    ]);
    tables.push({
      id: 'cycle',
      title: '经期 · 健康采样',
      description: '这两类数据在项目里默认可见性是「私有」，这里默认折叠',
      collapsible: true,
      columns: ['项目', '值'],
      rows: [
        ...cycle.map((c) => [
          `经期 ${isoDate(c.startDate)}${c.endDate ? ` → ${isoDate(c.endDate)}` : '（未结束）'}`,
          (c.flow ?? c.mood ?? c.symptoms.join('、')) || '—',
        ]),
        ...healthGroups.map((g) => [`健康采样 · ${g.metric}`, `${g._count._all} 条`]),
      ],
    });
  } catch {
    /* 忽略 */
  }

  /* --- 备餐 · 购物 · 库存 --- */
  try {
    const [pantry, shopping] = await Promise.all([
      prisma.pantryItem.findMany({ orderBy: { expireAt: 'asc' }, take: 12 }),
      prisma.shoppingItem.findMany({ orderBy: { id: 'desc' }, take: 12 }),
    ]);

    // 库存同样只有裸 food_id → 批量取名（与上面饮食表同一套做法）
    const pantryFoodIds = [...new Set(pantry.map((p) => p.foodId))];
    const pantryFoods =
      pantryFoodIds.length > 0
        ? await prisma.food.findMany({
            where: { id: { in: pantryFoodIds } },
            select: { id: true, name: true },
          })
        : [];
    const pantryFoodName = new Map(pantryFoods.map((f) => [Number(f.id), f.name]));

    tables.push({
      id: 'pantry-shopping',
      title: '库存 · 购物清单',
      columns: ['类型', '内容', '数量', '备注'],
      rows: [
        ...pantry.map((p) => ['库存', pantryFoodName.get(Number(p.foodId)) ?? `食材 #${Number(p.foodId)}`, round(p.quantity, 2), p.expireAt ? `保质期 ${isoDate(p.expireAt)}${p.location ? ` · ${p.location}` : ''}` : (p.location ?? '—')]),
        ...shopping.map((s) => ['购物', s.label, s.quantity != null ? `${round(s.quantity, 2)}` : null, s.checked ? '已买' : '待买']),
      ],
    });
  } catch {
    /* 忽略 */
  }

  /* --- AI · 审计 --- */
  try {
    const [configs, audits, imports] = await Promise.all([
      prisma.aiProviderConfig.findMany({ orderBy: [{ purpose: 'asc' }, { id: 'asc' }] }),
      prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 20 }),
      prisma.importBatch.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }),
    ]);

    tables.push({
      id: 'ai-config',
      title: 'AI 服务商配置',
      description: 'Key 只显示是否已配置，绝不下发密文',
      columns: ['用途', '服务商', '模型', '地址', '启用', '默认', 'Key'],
      rows: configs.map((c) => [
        c.purpose,
        c.provider,
        c.model,
        c.baseUrl,
        c.enabled ? '是' : '否',
        c.isDefault ? '是' : '否',
        c.apiKeyEnc ? '已配置' : '未配置',
      ]),
    });

    tables.push({
      id: 'audit',
      title: '审计日志（AI 写操作可回溯、可撤销）',
      columns: ['时间', '操作者', '表', '动作', '记录 id', '已撤销'],
      rows: audits.map((a) => [isoDateTime(a.createdAt), a.actor, a.tableName, a.action, Number(a.recordId), a.undone ? '是' : '否']),
    });

    tables.push({
      id: 'imports',
      title: '导入批次',
      columns: ['时间', '文件', '适配器', '总行', '新增', '跳过', '耗时'],
      rows: imports.map((i) => [isoDateTime(i.createdAt), i.filename, i.adapter, i.totalRows, i.inserted, i.skipped, `${i.durationMs} ms`]),
    });
  } catch {
    /* 忽略 */
  }

  /* --- 通知 · 点菜 --- */
  try {
    const [notifications, dishes] = await Promise.all([
      prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 12 }),
      prisma.dishRequest.findMany({ orderBy: { id: 'desc' }, take: 12 }),
    ]);

    // 点菜没写描述时回落到菜谱名，而不是「菜谱 #id」（同一套批量取名）
    const dishRecipeIds = [
      ...new Set(dishes.map((d) => d.recipeId).filter((id): id is bigint => id != null)),
    ];
    const dishRecipes =
      dishRecipeIds.length > 0
        ? await prisma.recipe.findMany({
            where: { id: { in: dishRecipeIds } },
            select: { id: true, name: true },
          })
        : [];
    const dishRecipeName = new Map(dishRecipes.map((r) => [Number(r.id), r.name]));

    tables.push({
      id: 'notify',
      title: '通知 · 点菜',
      columns: ['时间', '类型', '内容'],
      rows: [
        ...notifications.map((n) => [isoDateTime(n.createdAt), `通知 · ${n.type}`, n.readAt ? '已读' : '未读']),
        ...dishes.map((d) => [
          isoDateTime(d.createdAt),
          '点菜',
          `${d.description ?? (d.recipeId != null ? (dishRecipeName.get(Number(d.recipeId)) ?? `菜谱 #${Number(d.recipeId)}`) : '（无描述）')} · ${d.status}`,
        ]),
      ],
    });
  } catch {
    /* 忽略 */
  }

  return tables;
}

/* ----------------------------- 工具 ----------------------------- */

function isoDate(value: Date): string {
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoDateTime(value: Date): string {
  const hh = String(value.getHours()).padStart(2, '0');
  const mm = String(value.getMinutes()).padStart(2, '0');
  return `${isoDate(value)} ${hh}:${mm}`;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mealTypeLabel(type: string): string {
  return { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' }[type] ?? type;
}
