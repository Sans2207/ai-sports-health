/**
 * 【写】工具 × 11（规格 §8.2）
 *
 * ⚠️ 强制护栏：本文件里所有 execute 都**不落库**，
 * 只返回 ToolPreview。真正的写入发生在 POST /api/ai/confirm
 * （见 guardrail.ts 的 confirmToolCall）。
 */

import { z } from 'zod';
import { defineTool, type ToolPreview } from './types.ts';
import { attentionField, buildPreview, estimatedField, joinItems, numField, textField } from './preview.ts';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须是 YYYY-MM-DD');
const mealTypeSchema = z.enum(['breakfast', 'lunch', 'dinner', 'snack']);

/* ------------------------------------------------------------------ */

export const logWorkout = defineTool({
  name: 'log_workout',
  kind: 'write',
  description:
    '记录一次运动（有氧、力量训练的整体记录）。用户说"我今天跑了 5 公里，配速 5 分 30""刚才练了 40 分钟力量"时调用。' +
    '力量训练的具体组数据请改用 log_exercise_sets。',
  schema: z.object({
    sportType: z
      .string()
      .describe('运动类型 code，如 outdoor_running / treadmill_running / cycling / strength_training / yoga / rope_skipping / climbing_machine'),
    date: dateSchema.describe('发生日期，默认今天').optional(),
    startTime: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .describe('开始时间 HH:mm，例 19:30；不确定时可省略')
      .optional(),
    durationS: z.number().int().positive().describe('时长（秒）'),
    distanceKm: z.number().positive().optional().describe('距离（公里）'),
    avgHr: z.number().int().positive().max(260).optional().describe('平均心率'),
    calories: z.number().positive().optional().describe('主动消耗（kcal），没说就留空由系统估算'),
    notes: z.string().optional().describe('备注'),
  }),
  async execute(args): Promise<ToolPreview> {
    // 配速由距离与时长推出，不让模型自己算（避免算错）
    const paceSecPerKm =
      args.distanceKm && args.durationS ? Math.round(args.durationS / args.distanceKm) : null;

    const warnings: string[] = [];
    if (!args.calories) warnings.push('未提供消耗热量，将按体重与时长自动估算（可能偏差 ±15%）');

    return buildPreview({
      tool: 'log_workout',
      title: '记录运动',
      summary: `${args.sportType} · 时长 ${Math.round(args.durationS / 60)} 分钟${
        args.distanceKm ? ` · 距离 ${args.distanceKm} 公里` : ''
      }`,
      fields: [
        textField('运动类型', args.sportType),
        textField('日期', args.date ?? '(今天)'),
        textField('开始时间', args.startTime ?? '未指定'),
        numField('时长', args.durationS, '秒'),
        ...(args.distanceKm ? [numField('距离', args.distanceKm, '公里')] : []),
        ...(paceSecPerKm
          ? [numField('平均配速', paceSecPerKm, '秒/公里'), textField('换算', formatPaceText(paceSecPerKm))]
          : []),
        ...(args.avgHr ? [numField('平均心率', args.avgHr, '次/分')] : []),
        args.calories
          ? numField('消耗', args.calories, '千卡')
          : estimatedField('消耗', '待估算', '千卡'),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings,
    });
  },
});

function formatPaceText(secPerKm: number): string {
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}'${String(s).padStart(2, '0')}"/公里`;
}

/* ------------------------------------------------------------------ */

export const logExerciseSets = defineTool({
  name: 'log_exercise_sets',
  kind: 'write',
  description:
    '给一次力量训练记录具体的动作与组数据（重量、次数、RIR、休息）。用户说"卧推 100 公斤做了 3 组 5 次"时调用。' +
    '需要先有 sessionId（可用 log_workout 创建，或用 query_workouts 查最近一次力量训练）。',
  schema: z.object({
    sessionId: z.number().int().positive().describe('所属训练记录 id'),
    exerciseId: z.number().int().positive().optional().describe('动作 id（来自动作库）'),
    exerciseName: z.string().describe('动作名，用于在库里匹配；匹配不到会提示先创建动作'),
    sets: z
      .array(
        z.object({
          weightKg: z.number().nonnegative().optional(),
          reps: z.number().int().positive().optional(),
          rir: z.number().int().min(0).max(10).optional().describe('力竭前还能做的次数'),
          restS: z.number().int().nonnegative().optional(),
          isWarmup: z.boolean().optional(),
          setType: z.enum(['normal', 'superset', 'dropset', 'failure']).optional(),
        }),
      )
      .min(1),
  }),
  async execute(args): Promise<ToolPreview> {
    const volume = args.sets.reduce(
      (sum, s) => sum + (s.isWarmup ? 0 : (s.weightKg ?? 0) * (s.reps ?? 0)),
      0,
    );

    const warnings: string[] = [];
    if (!args.exerciseId) {
      warnings.push(`动作「${args.exerciseName}」需要在动作库中匹配；如果不存在，确认后会一并创建`);
    }

    return buildPreview({
      tool: 'log_exercise_sets',
      title: '记录力量训练组数',
      summary: `${args.exerciseName} · ${args.sets.length} 组 · 容量 ${Math.round(volume)} kg`,
      fields: [
        numField('训练记录 id', args.sessionId),
        textField('动作', args.exerciseName),
        numField('组数', args.sets.length, '组'),
        ...args.sets.slice(0, 6).map((s, i) =>
          textField(
            `第 ${i + 1} 组`,
            `${s.weightKg ?? '--'} kg × ${s.reps ?? '--'} 次` +
              (s.rir != null ? ` · RIR ${s.rir}` : '') +
              (s.isWarmup ? ' （热身）' : '') +
              (s.setType && s.setType !== 'normal' ? ` · ${s.setType}` : ''),
          ),
        ),
        numField('训练容量', volume, 'kg'),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings,
    });
  },
});

/* ------------------------------------------------------------------ */

export const logMeal = defineTool({
  name: 'log_meal',
  kind: 'write',
  description:
    '记录一餐。用户说"我午饭吃了番茄炒蛋和一碗米饭"时调用。每个条目先判断是菜谱（recipeId）还是食材（foodName + grams/servings）。',
  schema: z.object({
    date: dateSchema.describe('日期，默认今天').optional(),
    mealType: mealTypeSchema,
    items: z
      .array(
        z.object({
          foodName: z.string().describe('食材或菜名，先 search_foods / search_recipes 匹配'),
          grams: z.number().positive().optional().describe('按克录入时填'),
          servings: z.number().positive().optional().describe('按份录入时填'),
          recipeId: z.number().int().positive().optional(),
          /** 由模型从 search_foods 结果里回填，避免二次查询 */
          foodId: z.number().int().positive().optional(),
          kcal: z.number().nonnegative().optional().describe('已知热量时填，用于估算兜底'),
          estimated: z.boolean().optional().describe('是否为 AI 估算值'),
        }),
      )
      .min(1),
  }),
  async execute(args): Promise<ToolPreview> {
    const warnings: string[] = [];
    const estimatedCount = args.items.filter((i) => i.estimated).length;
    if (estimatedCount > 0) {
      warnings.push(`有 ${estimatedCount} 项为 AI 估算值，确认后会标记为「AI估算，待确认」，可在食材库中修正`);
    }
    const unmatched = args.items.filter((i) => !i.foodId && !i.recipeId);
    if (unmatched.length > 0) {
      warnings.push(
        `以下条目未匹配到食材库或菜谱：${unmatched.map((i) => i.foodName).join('、')}。确认后将按 AI 估算录入`,
      );
    }

    const totalKcal = args.items.reduce((s, i) => s + (i.kcal ?? 0), 0);

    return buildPreview({
      tool: 'log_meal',
      title: '记录一餐',
      summary: `${mealLabel(args.mealType)} · ${joinItems(args.items.map((i) => ({
        label: i.foodName,
        quantity: i.servings ?? i.grams,
        unit: i.servings ? '份' : i.grams ? 'g' : null,
      })))}`,
      fields: [
        textField('日期', args.date ?? '(今天)'),
        textField('餐次', mealLabel(args.mealType)),
        ...args.items.map((item) =>
          item.estimated
            ? estimatedField(item.foodName, String(item.kcal ?? '--'), '千卡')
            : item.foodId || item.recipeId
              ? numField(item.foodName, item.kcal ?? null, '千卡')
              : attentionField(item.foodName, item.kcal ? `${item.kcal} 千卡（估算）` : '待补录'),
        ),
        numField('合计', totalKcal, '千卡'),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings,
    });
  },
});

function mealLabel(mealType: string): string {
  const map: Record<string, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };
  return map[mealType] ?? mealType;
}

/* ------------------------------------------------------------------ */

export const addFoodToLibrary = defineTool({
  name: 'add_food_to_library',
  kind: 'write',
  description:
    '把新食材补录进自有食材库（每 100g 营养值）。当 search_foods 匹配不到、但用户确认了这个食材的营养时调用。',
  schema: z.object({
    name: z.string().min(1),
    aliases: z.array(z.string()).optional().describe('别名，如"西红柿"是"番茄"的别名'),
    category: z.string().optional(),
    brand: z.string().optional(),
    barcode: z.string().optional(),
    kcal100g: z.number().nonnegative(),
    protein100g: z.number().nonnegative(),
    fat100g: z.number().nonnegative(),
    carbs100g: z.number().nonnegative(),
    fiber100g: z.number().nonnegative().optional(),
    sodium100g: z.number().nonnegative().optional().describe('毫克'),
    isEstimated: z.boolean().default(false).describe('营养值是否为 AI 估算'),
  }),
  async execute(args): Promise<ToolPreview> {
    const warnings: string[] = [];
    if (args.isEstimated) {
      warnings.push('营养值为 AI 估算，将标记为「待确认」，建议后续用包装营养成分表核对');
    }

    return buildPreview({
      tool: 'add_food_to_library',
      title: '补录食材到食材库',
      summary: `${args.name} · ${args.kcal100g} 千卡/100g`,
      fields: [
        textField('名称', args.name),
        textField('别名', args.aliases?.join('、') ?? '—'),
        textField('分类', args.category ?? '未分类'),
        args.isEstimated
          ? estimatedField('能量', String(args.kcal100g), '千卡/100g')
          : numField('能量', args.kcal100g, '千卡/100g'),
        numField('蛋白质', args.protein100g, 'g/100g'),
        numField('脂肪', args.fat100g, 'g/100g'),
        numField('碳水', args.carbs100g, 'g/100g'),
        ...(args.fiber100g != null ? [numField('膳食纤维', args.fiber100g, 'g/100g')] : []),
        ...(args.sodium100g != null ? [numField('钠', args.sodium100g, 'mg/100g')] : []),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings,
    });
  },
});

/* ------------------------------------------------------------------ */

export const createRecipe = defineTool({
  name: 'create_recipe',
  kind: 'write',
  description: '新建菜谱（名称、份数、食材清单、步骤）。用户口述一道菜或要求"按现有食材生成菜谱"并确认后调用。',
  schema: z.object({
    name: z.string().min(1),
    servings: z.number().positive().default(2),
    prepMin: z.number().int().nonnegative().optional(),
    cookMin: z.number().int().nonnegative().optional(),
    difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
    cuisine: z.string().optional(),
    tasteTags: z.array(z.string()).optional(),
    description: z.string().optional(),
    /** 灵感来源（菜谱表头「灵感源自…」） */
    attribution: z.string().optional(),
    /** 成品量（克）——与配料总重可以不同（炖煮蒸发、滤渣丢弃） */
    yieldWeightG: z.number().positive().optional(),
    /** 版本历史（「初版：2009年；改编版：2010年」） */
    edition: z.string().optional(),
    /** 表尾脚注，如 { marker: '⑨', text: '表示占…总重量的百分比' } */
    footnotes: z.array(z.object({ marker: z.string().min(1), text: z.string().min(1) })).optional(),
    ingredients: z
      .array(
        z.object({
          foodName: z.string(),
          foodId: z.number().int().positive().optional(),
          quantity: z.number().positive().optional(),
          unit: z.string().optional().describe('单位名，如 克/个/碗/勺；不存在时按无换算处理'),
          /** 自由用量文本（「依需要」「依口味」），quantity 为空时用 */
          amountText: z.string().optional(),
          note: z.string().optional().describe('准备说明，跟在原料名后面，如「去皮并去芯」'),
          section: z.string().optional().describe('分区标题：菜谱表里用横线隔开的一个食材组'),
          isRatioBase: z.boolean().optional().describe('比例基准：这行 = 100%，其余行按它的克数取百分比'),
        }),
      )
      .min(1),
    steps: z
      .array(
        z.union([
          z.string().min(1),
          z.object({
            text: z.string().min(1),
            title: z.string().optional(),
            /** 关联食材（按 ingredients 数组序号，从 1 起）；步骤会显示在这一行右侧 */
            linkedIngredientOrders: z.array(z.number().int().positive()).optional(),
          }),
        ]),
      )
      .min(1),
    /** 来源：一句口述 / 网页抓取 / 拍照识别 */
    source: z.enum(['manual', 'url', 'photo', 'ai']).default('ai'),
  }),
  async execute(args): Promise<ToolPreview> {
    const missing = args.ingredients.filter((i) => !i.foodId);
    const warnings: string[] = [];
    if (missing.length > 0) {
      warnings.push(
        `以下食材未匹配到食材库，营养计算会缺失：${missing.map((i) => i.foodName).join('、')}。可在菜谱详情页补齐。`,
      );
    }
    const freeAmounts = args.ingredients.filter((i) => !i.quantity && i.amountText);
    if (freeAmounts.length > 0) {
      warnings.push(
        `以下食材是自由用量（${freeAmounts.map((i) => `${i.foodName}「${i.amountText}」`).join('、')}），不计入总重，比例列会留空。`,
      );
    }

    return buildPreview({
      tool: 'create_recipe',
      title: '新建菜谱',
      summary: `${args.name} · ${args.servings} 份 · ${args.ingredients.length} 种食材 · ${args.steps.length} 步`,
      fields: [
        textField('菜名', args.name),
        numField('份数', args.servings, '份'),
        textField('时间', `准备 ${args.prepMin ?? 0} 分 · 烹饪 ${args.cookMin ?? 0} 分`),
        textField('难度', args.difficulty ?? '未标注'),
        ...(args.attribution ? [textField('灵感来源', args.attribution)] : []),
        ...(args.yieldWeightG ? [numField('成品量', args.yieldWeightG, '克')] : []),
        ...args.ingredients.map((i) =>
          i.foodId
            ? textField(i.foodName, `${i.quantity ?? i.amountText ?? '适量'} ${i.unit ?? ''}`)
            : attentionField(i.foodName, '未匹配到食材库'),
        ),
        textField('步骤', `${args.steps.length} 步（确认后可编辑）`),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings,
    });
  },
});

/* ------------------------------------------------------------------ */

export const addToShoppingList = defineTool({
  name: 'add_to_shopping_list',
  kind: 'write',
  description: '往购物清单里加条目（通常来自菜谱配料或缺货提醒）。用户说"把这道菜的食材加到清单"时调用。',
  schema: z.object({
    listName: z.string().optional().describe('清单名，默认加入当前默认清单'),
    items: z
      .array(
        z.object({
          label: z.string().min(1),
          quantity: z.number().positive().optional(),
          unit: z.string().optional(),
          shelfGroup: z.enum(['蔬果', '肉蛋', '乳制品', '调味', '冷冻', '日用品']).optional(),
          foodId: z.number().int().positive().optional(),
        }),
      )
      .min(1),
  }),
  async execute(args): Promise<ToolPreview> {
    return buildPreview({
      tool: 'add_to_shopping_list',
      title: '加入购物清单',
      summary: `共 ${args.items.length} 项`,
      fields: args.items.map((i) =>
        textField(i.label, `${i.quantity ?? ''} ${i.unit ?? ''}`.trim() || '适量'),
      ),
      args: args as unknown as Record<string, unknown>,
      warnings: [],
    });
  },
});

/* ------------------------------------------------------------------ */

export const updatePantry = defineTool({
  name: 'update_pantry',
  kind: 'write',
  description: '增加或扣减库存。做完菜可以按用量扣减，买了菜可以增加。用户说"冰箱里加了 2 斤鸡胸肉""刚用掉一半"时调用。',
  schema: z.object({
    foodId: z.number().int().positive(),
    foodName: z.string().describe('食材名，便于在预览卡片上展示'),
    quantity: z.number().positive().describe('数量（克或指定单位）'),
    unit: z.string().optional().describe('单位名，默认克'),
    action: z.enum(['add', 'consume']).describe('add=增加，consume=消耗'),
    expireAt: dateSchema.optional().describe('保质期（增加时可选）'),
    location: z.string().optional().describe('冷藏 / 冷冻 / 常温'),
  }),
  async execute(args): Promise<ToolPreview> {
    return buildPreview({
      tool: 'update_pantry',
      title: args.action === 'add' ? '增加库存' : '扣减库存',
      summary: `${args.foodName} ${args.action === 'add' ? '+' : '−'}${args.quantity} ${args.unit ?? '克'}`,
      fields: [
        textField('食材', args.foodName),
        numField('数量', args.quantity, args.unit ?? '克'),
        textField('操作', args.action === 'add' ? '入库' : '出库（消耗）'),
        ...(args.expireAt ? [textField('保质期', args.expireAt)] : []),
        ...(args.location ? [textField('存放位置', args.location)] : []),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings: [],
    });
  },
});

/* ------------------------------------------------------------------ */

export const createDishRequest = defineTool({
  name: 'create_dish_request',
  kind: 'write',
  description:
    '发起点菜（规格 §F2）。伴侣说"我想吃番茄炒蛋"时调用，生成一条待接单请求通知对方。',
  schema: z.object({
    recipeId: z.number().int().positive().optional().describe('从菜谱库点菜时给 id'),
    dishName: z.string().optional().describe('菜名，便于预览展示'),
    description: z.string().optional().describe('一句话描述（AI 帮找/生成菜谱时使用）'),
  }),
  async execute(args): Promise<ToolPreview> {
    if (!args.recipeId && !args.description) {
      return buildPreview({
        tool: 'create_dish_request',
        title: '点菜',
        summary: '缺少菜名或描述',
        fields: [],
        args: args as unknown as Record<string, unknown>,
        warnings: ['既没有指定菜谱，也没有描述想吃什么，无法发起点菜'],
      });
    }

    return buildPreview({
      tool: 'create_dish_request',
      title: '点菜',
      summary: args.dishName ?? args.description ?? '（未命名）',
      fields: [
        textField('菜品', args.dishName ?? '由描述生成'),
        ...(args.recipeId ? [numField('菜谱 id', args.recipeId)] : []),
        ...(args.description ? [textField('描述', args.description)] : []),
        textField('状态', '待接单'),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings: [],
    });
  },
});

/* ------------------------------------------------------------------ */

export const logCycle = defineTool({
  name: 'log_cycle',
  kind: 'write',
  description:
    '记录经期（开始/结束、流量、症状）。⚠️ 属于私密数据，只在用户本人明确要求记录时调用，绝不主动推断。',
  schema: z.object({
    startDate: dateSchema.describe('经期开始日期'),
    endDate: dateSchema.optional().describe('结束日期，尚未结束可留空'),
    flow: z.enum(['light', 'medium', 'heavy']).optional(),
    symptoms: z.array(z.string()).optional().describe('如 腹痛 / 头痛 / 情绪波动'),
    temperature: z.number().min(34).max(42).optional().describe('基础体温 ℃'),
    mood: z.string().optional(),
  }),
  async execute(args): Promise<ToolPreview> {
    return buildPreview({
      tool: 'log_cycle',
      title: '记录经期',
      summary: `${args.startDate}${args.endDate ? ` ~ ${args.endDate}` : '（进行中）'}`,
      fields: [
        textField('开始', args.startDate),
        textField('结束', args.endDate ?? '尚未结束'),
        ...(args.flow ? [textField('流量', args.flow)] : []),
        ...(args.symptoms?.length ? [textField('症状', args.symptoms.join('、'))] : []),
        ...(args.temperature != null ? [numField('体温', args.temperature, '℃')] : []),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings: ['经期数据属于私密信息，仅你本人可见（除非你在设置中开放给对方）'],
    });
  },
});

/* ------------------------------------------------------------------ */

export const setGoal = defineTool({
  name: 'set_goal',
  kind: 'write',
  description: '设置目标（周/月训练次数、连续打卡、目标体重等），userId 留空表示两人共同目标（规格 §F4）。',
  schema: z.object({
    type: z.enum(['workout_count', 'streak', 'weight', 'volume', 'steps']),
    target: z.union([z.number(), z.record(z.string(), z.unknown())]).describe('目标值或结构化目标'),
    period: z.enum(['weekly', 'monthly']),
    shared: z.boolean().default(false).describe('是否设为两人共同目标'),
    label: z.string().optional(),
  }),
  async execute(args): Promise<ToolPreview> {
    return buildPreview({
      tool: 'set_goal',
      title: args.shared ? '设置共同目标' : '设置目标',
      summary: `${args.label ?? args.type} · ${args.period === 'weekly' ? '每周' : '每月'} ${JSON.stringify(args.target)}`,
      fields: [
        textField('目标类型', args.type),
        textField('周期', args.period === 'weekly' ? '每周' : '每月'),
        textField('目标值', JSON.stringify(args.target)),
        textField('范围', args.shared ? '两人共同' : '仅自己'),
      ],
      args: args as unknown as Record<string, unknown>,
      warnings: [],
    });
  },
});

/* ------------------------------------------------------------------ */

export const updatePlan = defineTool({
  name: 'update_plan',
  kind: 'write',
  description: '修改训练计划（增删动作、调整组数或递进方式）。用户说"把周二深蹲加到 5 组""下周换成减载"时调用。',
  schema: z.object({
    planId: z.number().int().positive(),
    planName: z.string().optional(),
    changes: z
      .array(
        z.object({
          op: z.enum(['add_slot', 'remove_slot', 'update_slot']),
          weekday: z.number().int().min(1).max(7),
          exerciseName: z.string().optional(),
          targetSets: z.number().int().positive().optional(),
          progression: z
            .object({
              type: z.enum(['weight', 'reps', 'rir']),
              step: z.number().positive(),
              maxReps: z.number().int().positive().optional(),
              minReps: z.number().int().positive().optional(),
            })
            .optional(),
        }),
      )
      .min(1),
  }),
  async execute(args): Promise<ToolPreview> {
    return buildPreview({
      tool: 'update_plan',
      title: '修改训练计划',
      summary: `${args.planName ?? `计划 ${args.planId}`} · ${args.changes.length} 项变更`,
      fields: args.changes.map((c) =>
        textField(
          `周${c.weekday}`,
          `${c.op === 'add_slot' ? '新增' : c.op === 'remove_slot' ? '删除' : '修改'} ${c.exerciseName ?? ''} ` +
            `${c.targetSets ? `${c.targetSets} 组` : ''}`.trim(),
        ),
      ),
      args: args as unknown as Record<string, unknown>,
      warnings: [],
    });
  },
});

/* ------------------------------------------------------------------ */

export const WRITE_TOOLS = [
  logWorkout,
  logExerciseSets,
  logMeal,
  addFoodToLibrary,
  createRecipe,
  addToShoppingList,
  updatePantry,
  createDishRequest,
  logCycle,
  setGoal,
  updatePlan,
] as const;
