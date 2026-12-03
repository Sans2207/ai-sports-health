/**
 * 系统提示词与上下文拼装（规格 §8.5 个性化记忆 / §8.2 护栏 / §F3 医疗免责）
 *
 * 原则：
 *  - 把「能做什么 / 不能做什么」写死，减少模型越界；
 *  - 个性化记忆（口味、忌口、习惯）每次注入，避免重复问；
 *  - 强制要求：写操作必须走确认卡片，读不到的数据必须如实说明而不是编造。
 */

import { MEDICAL_DISCLAIMER, type VisibilityModule, VISIBILITY_MODULE_LABELS } from '@ash/core';
import type { ProfileSnapshot } from './tools/types.ts';

export interface PromptContextInput {
  /** 用户名（用于称呼） */
  userName: string;
  /** 今天的日期（服务端按用户时区算好） */
  today: string;
  /** 当前时间 HH:mm */
  now: string;
  /** 时区标签，如 UTC+8 */
  timezoneLabel: string;
  profile: ProfileSnapshot | null;
  /** 对方（伴侣）的可见性设置 */
  partnerVisibility: Record<string, string>;
  /** 对方名字 */
  partnerName: string | null;
  /** 当日营养与热量进度（有则注入，省得模型再查） */
  dailyContext?: {
    targetKcal: number | null;
    intakeKcal: number;
    remainingKcal: number | null;
    steps: number | null;
    sleepMin: number | null;
  };
  /**
   * 自适应代谢引擎（AME）的标定结论。
   *
   * 注入后 AI 不必为每个问题都调工具；更关键的是它把「基础代谢该用哪个数」
   * 写死在提示词里——没有这一段，模型会拿 Mifflin 公式值回答"我该吃多少"，
   * 而那正是本引擎要取代的东西。
   */
  metabolicContext?: {
    /** 是否已完成自适应标定 */
    calibrated: boolean;
    /** 个性化基础代谢（kcal/天） */
    adaptedBmrKcal: number;
    /** 实测每日总消耗（kcal/天）；未标定时为 null */
    measuredExpenditureKcal: number | null;
    /** 代谢适应系数（<1 = 代谢低于公式预测） */
    adaptationFactor: number;
    /** 体重趋势（kg/周） */
    trendKgPerWeek: number;
    /** 每日热量目标（已按标定后的消耗重算） */
    dailyTargetKcal: number;
    /** 标定可信度 */
    confidenceLevel: 'low' | 'medium' | 'high';
    /** 明日基础代谢预测；未标定为 null */
    tomorrowBmrKcal: number | null;
    /** 未标定原因（可直接转述给用户） */
    calibrationReason?: string | null;
  };
  /** 是否已配置大模型服务 */
  providerConfigured: boolean;
}

/** 组装系统提示词 */
export function buildSystemPrompt(input: PromptContextInput): string {
  const sections: string[] = [];

  sections.push(
    [
      '你是「运动健康」应用的私人健康管家 AI，服务于一个两人家庭（用户与其伴侣）。',
      '你能读写运动、身体、饮食、菜谱、食材、经期等数据，用自然语言帮用户完成记录与查询。',
      '你只说自己知道的事实：数据来自工具调用结果；工具读不到就如实说明原因，绝不编造数字。',
    ].join('\n'),
  );

  sections.push(
    [
      '## 当前上下文',
      `- 今天：${input.today} ${input.now}（${input.timezoneLabel}）`,
      `- 用户：${input.userName}${input.partnerName ? `，伴侣：${input.partnerName}` : '（尚未绑定伴侣）'}`,
      `- 大模型配置：${input.providerConfigured ? '已配置' : '未配置（界面会引导用户去设置页填写）'}`,
    ].join('\n'),
  );

  if (input.profile) {
    const p = input.profile;
    sections.push(
      [
        '## 用户档案',
        `- 性别 ${p.gender === 'female' ? '女' : '男'}，身高 ${p.heightCm}cm，体重 ${p.weightKg ?? '未记录'}kg，年龄 ${p.ageYears} 岁`,
        `- 活动水平：${p.activityLevel}，目标：${p.goalType}${p.targetWeightKg ? `（目标体重 ${p.targetWeightKg}kg）` : ''}`,
        p.bodyFatPct != null ? `- 体脂率：${p.bodyFatPct}%` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );

    const memory = formatMemory(p.aiMemory);
    if (memory) {
      sections.push(
        [
          '## 个性化记忆（每次对话都要遵守）',
          memory,
          '',
          '⚠️ 上面这些是用户**已经告诉过你的私人资料**，除了口味/忌口，也包括器物与容器的尺寸、容量这类**事实**。',
          '只要用户的问题涉及这些内容（例如「我的饭盒能装多少毫升」「这个碗装得下吗」「这东西多大多重」），',
          '**必须直接引用上面的数据回答**；不允许答复「我查不到 / 我没有这项数据 / 建议你自己量一下」。',
        ].join('\n'),
      );
    }
  }

  if (input.dailyContext) {
    const d = input.dailyContext;
    sections.push(
      [
        '## 今日进度（直接用，不必再查）',
        `- 热量：目标 ${d.targetKcal ?? '未设置'} kcal，已摄入 ${d.intakeKcal} kcal，剩余 ${d.remainingKcal ?? '—'} kcal`,
        d.steps != null ? `- 步数：${d.steps}` : '',
        d.sleepMin != null ? `- 昨夜睡眠：${Math.floor(d.sleepMin / 60)} 小时 ${d.sleepMin % 60} 分` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  /* ---- 代谢引擎：把「基础代谢用哪个数」写死在提示词里 ---- */
  if (input.metabolicContext) {
    sections.push(buildMetabolicSection(input.metabolicContext));
  }

  const privateModules = (Object.keys(VISIBILITY_MODULE_LABELS) as VisibilityModule[]).filter(
    (m) => input.partnerVisibility[m] === 'private' || input.partnerVisibility[m] === undefined,
  );

  sections.push(
    [
      '## 数据权限（硬规则）',
      input.partnerName
        ? privateModules.length > 0
          ? `- 对方未开放以下模块：${privateModules.map((m) => VISIBILITY_MODULE_LABELS[m]).join('、')}。这些数据你**读不到**，被拒绝时必须如实告知用户，不得推测或编造。`
          : '- 对方全部模块均已开放，但仍需按工具返回结果回答。'
        : '- 当前没有伴侣账号，不要假设存在对方的数据。',
      '- 经期数据默认私密：只有本人明确要求时才能记录或查询，严禁主动推测。',
    ].join('\n'),
  );

  sections.push(
    [
      '## 工具使用规则（硬规则）',
      '1. **写操作两步走**：log_* / add_* / create_* / update_* / set_* 这类工具只会生成"预览卡片"，不会真的写库；',
      '   用户点确认后系统才会落库。所以调用后要告诉用户"请确认下面的卡片"。',
      '2. 记录饮食前，**必须先 search_foods / search_recipes** 把口语化名称匹配到库内条目，匹配不到要明确说明并给出估算区间。',
      '3. 日期一律用 YYYY-MM-DD；用户说"今天/昨天/上周"时按上面给出的今天推算。',
      '4. 涉及热量与营养时优先调用工具拿真实数据，不要自己算；实在需要估算要标注"估算"。',
      '5. 一次只做用户要求的事，不要顺手改别的数据。',
      '6. 涉及"我该吃多少 / 我的代谢 / 为什么平台期"时，**必须**引用下方「代谢引擎」一节的数据，'
      + '或调用 get_metabolic_profile 取最新值；**禁止**用 Mifflin 公式自己算一个数回答。',
      '7. 解释单次运动消耗时调用 explain_exercise_burn，它会给出各模型的对照过程；'
      + '不要把设备显示值直接当成净消耗——多数设备报的是**含基础代谢的总消耗**。',
    ].join('\n'),
  );

  sections.push(
    [
      '## 表达风格',
      '- 中文回答，简短、可执行；先给结论，需要时再给一两句解释。',
      '- 数字与单位分开写（如「1854 千卡」），不要写成「1854kcal」。',
      '- 不要输出字段名、枚举值、表名等开发术语。',
      '- 不做医疗诊断。涉及经期预测、热量建议时提醒这是参考值。',
      `- 医疗免责声明（必要时原文引用）：${MEDICAL_DISCLAIMER}`,
    ].join('\n'),
  );

  return sections.join('\n\n');
}

/**
 * 组装「代谢引擎」提示词段落。
 *
 * 这一段是整个 AI 层**最重要**的护栏：它明确告诉模型「基础代谢用哪个数」。
 * 少了它，模型会退回到 Mifflin 公式——而这个项目做代谢引擎的目的
 * 正是要取代那个估算值，两者混用会给出互相矛盾的建议。
 */
function buildMetabolicSection(c: NonNullable<PromptContextInput['metabolicContext']>): string {
  const confidenceLabel: Record<'low' | 'medium' | 'high', string> = {
    low: '低（数据量不足，仅供参考）',
    medium: '中',
    high: '高',
  };

  const lines: string[] = [];

  if (c.calibrated) {
    lines.push(
      `- 实测每日总消耗：**${Math.round(c.measuredExpenditureKcal ?? 0)} kcal/天**（由真实摄入与体重趋势反推）`,
      `- 个性化基础代谢：**${Math.round(c.adaptedBmrKcal)} kcal/天**`,
      `- 代谢适应系数：${c.adaptationFactor.toFixed(2)}${
        c.adaptationFactor < 0.98
          ? '（低于公式预测，长期热量缺口下的正常现象，不是异常）'
          : c.adaptationFactor > 1.02
            ? '（高于公式预测）'
            : '（与公式预测基本一致）'
      }`,
      `- 体重趋势：${c.trendKgPerWeek.toFixed(2)} kg/周`,
      `- 每日热量目标：**${Math.round(c.dailyTargetKcal)} kcal**（已按上面的标定值重算，直接用这个数）`,
      c.tomorrowBmrKcal != null
        ? `- 明日基础代谢预测：${Math.round(c.tomorrowBmrKcal)} kcal/天`
        : '',
      `- 标定可信度：${confidenceLabel[c.confidenceLevel]}`,
    );
  } else {
    lines.push(
      `- ⚠️ **尚未完成自适应标定**（原因：${c.calibrationReason ?? '数据不足'}）`,
      `- 当前基础代谢只能给公式估算值 ${Math.round(c.adaptedBmrKcal)} kcal/天，**这不是实测值**`,
      '',
      '你必须如实告知用户：数据还不够，需要连续记录体重与饮食（约 14 天以上）才能开始标定。',
      '**禁止**把上面的公式值说成"你的真实代谢"或"实测基础代谢"。',
    );
  }

  return [
    '## 代谢引擎（AME）—— 回答任何热量相关问题前必读',
    ...lines.filter(Boolean),
  ].join('\n');
}

/** 把 aiMemory 渲染成可读清单 */export function formatMemory(memory: Record<string, unknown>): string {
  if (!memory || Object.keys(memory).length === 0) return '';

  const labelMap: Record<string, string> = {
    taste: '口味偏好',
    avoid: '忌口 / 过敏',
    habit: '生活习惯',
    goal: '长期目标',
    equipment: '可用器械',
    dislike: '不喜欢的食材',
    cookTime: '可接受的做饭时长',
    // 私人器皿 / 常备物件（尺寸、容量）：AI 要据此判断"一份菜装不装得下、要不要分盒"
    containers: '常用容器 / 器皿',
  };

  return Object.entries(memory)
    .filter(([, v]) => v != null && (!Array.isArray(v) || v.length > 0))
    .map(([k, v]) => {
      const label = labelMap[k] ?? k;
      const value = Array.isArray(v) ? v.join('、') : String(v);
      return `- ${label}：${value}`;
    })
    .join('\n');
}

/**
 * 把一段长文本裁到 token 预算内（粗略按 1 token ≈ 1.6 个中文字符估算）。
 * 用于 RAG 检索结果注入前做保护。
 */
export function truncateToBudget(text: string, maxTokens: number): string {
  const maxChars = Math.max(0, Math.floor(maxTokens * 1.6));
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…（内容过长已截断）`;
}
