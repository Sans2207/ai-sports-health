/**
 * 未匹配食材的自动入库（规格 §3.4 D1 食材库 / §3.5 AI 营养估算）
 *
 * 用在「保存菜谱」这条链路上：菜谱里出现食材库里没有的食材时，不再只是标黄了事，
 * 而是自动补全，让菜谱保存完就能算准营养、比例列也不至于空着：
 *
 *   ① 先查食材库：精确名 → 别名 → pg_trgm 模糊（沿用「鸡胸西蓝」能命中「鸡胸肉」的那套）
 *   ② 查不到且用户配了大模型 → 让模型给每 100g 营养
 *   ③ 用 core 的 nutritionSanityCheck 校验估算值，离谱的直接丢弃
 *   ④ 通过校验就以 source/confidence = 'ai_estimated' 入库（**明确标来源**，可在食材库里修正）
 *   ⑤ 没配模型 / 模型失败 / 数值离谱 → 不阻断保存，把这行记为「未补录」交给界面标黄
 *
 * ⚠️ 与 §8.2 护栏①的关系：护栏管的是 **AI 工具自身的写操作**（必须预览 → 确认 → audit_log）。
 *    这里是用户自己点「保存菜谱」时顺带补数据，属于用户发起的写入，因此不弹预览卡片；
 *    但每个新建食材都打上 `ai_estimated` 标记并回执给界面，保持"AI 算的必须可识别、可修正"。
 *    AI 调用失败或超时一律静默降级，绝不让保存失败。
 */

import type { PrismaClient } from '@ash/db';
import { nutritionSanityCheck } from '@ash/core/nutrition/index';
import { cleanFoodName } from '@/lib/recipes/persist';

/**
 * AI 运行时（含数据层）按需动态加载。
 *
 * 若改成静态 import，就会形成 `auto-ingest → ai/runtime → lib/data → data/prisma → auto-ingest`
 * 的静态循环（prisma.ts 的 AI 落库路径也要用本模块），模块初始化顺序会变得不可控。
 */
async function loadAi(): Promise<{
  loadProviderConfig: typeof import('@/lib/ai/runtime').loadProviderConfig;
  noProviderMessage: string;
}> {
  const mod = await import('@/lib/ai/runtime');
  return { loadProviderConfig: mod.loadProviderConfig, noProviderMessage: mod.NO_PROVIDER_MESSAGE };
}

/** 一次保存最多自动补录几样，避免模型调用失控 */
const MAX_AI_INGEST = 10;
const AI_TIMEOUT_MS = 20_000;

export interface AutoIngestLinked {
  name: string;
  foodId: number;
  /** 命中的库内名称（可能与提交名不同，如「鸡胸西蓝」→「鸡胸肉」） */
  matchedName: string;
}

export interface AutoIngestCreated {
  name: string;
  foodId: number;
  kcal100g: number | null;
  note: string | null;
}

export interface AutoIngestSkipped {
  name: string;
  reason: 'no_provider' | 'ai_failed' | 'implausible' | 'limit';
  message: string;
}

export interface AutoIngestResult {
  linked: AutoIngestLinked[];
  created: AutoIngestCreated[];
  skipped: AutoIngestSkipped[];
}

/** 只用到这几个字段；结构化声明可以避免静态引入 AiProviderConfig 类型 */
interface AiProviderLike {
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  maxTokens: number;
}

/** 先查食材库：精确名 → 别名 → 模糊（扩展没装就退化为 contains） */
export async function findExistingFood(
  prisma: PrismaClient,
  name: string,
): Promise<{ id: bigint; name: string } | null> {
  const exact = await prisma.food.findFirst({ where: { deletedAt: null, name }, select: { id: true, name: true } });
  if (exact) return exact;

  const byAlias = await prisma.food.findFirst({
    where: { deletedAt: null, aliases: { some: { alias: name } } },
    select: { id: true, name: true },
  });
  if (byAlias) return byAlias;

  try {
    // 与 /api/foods 的 rankedFoodIds 同一套口径：`%` 走 pg_trgm 相似度阈值，
    // 所以「鸡胸西蓝」这类简称也能命中「鸡胸肉」
    const rows = await prisma.$queryRaw<Array<{ id: bigint; name: string }>>`
      SELECT f.id, f.name
      FROM food f
      WHERE f.deleted_at IS NULL
        AND (
          f.name % ${name}
          OR f.name ILIKE ${'%' + name + '%'}
          OR EXISTS (
            SELECT 1 FROM food_alias fa
            WHERE fa.food_id = f.id AND (fa.alias % ${name} OR fa.alias ILIKE ${'%' + name + '%'})
          )
        )
      ORDER BY GREATEST(
        similarity(f.name, ${name}),
        COALESCE((SELECT MAX(similarity(fa.alias, ${name})) FROM food_alias fa WHERE fa.food_id = f.id), 0)
      ) DESC
      LIMIT 1
    `;
    if (rows.length > 0) return rows[0]!;
  } catch {
    // pg_trgm 没装：退化为包含匹配
    const contains = await prisma.food.findFirst({
      where: { deletedAt: null, name: { contains: name } },
      select: { id: true, name: true },
      orderBy: { id: 'asc' },
    });
    if (contains) return contains;
  }

  return null;
}

/**
 * 未匹配的食材名 → 先查库（命中即复用），查不到再让模型估算后入库。
 * 返回的 `foodId` 映射由调用方写进 RecipeIngredient。
 */
export async function autoIngestFoods(
  prisma: PrismaClient,
  rawNames: ReadonlyArray<string>,
  options: { householdId: number | null },
): Promise<AutoIngestResult> {
  const result: AutoIngestResult = { linked: [], created: [], skipped: [] };

  const names = [...new Set(rawNames.map(cleanFoodName).filter((name) => name.length > 0))];
  if (names.length === 0) return result;

  // 模型配置按需读一次（没用上就不读，省一次解密与查库）
  let provider: AiProviderLike | null | undefined;
  let noProviderMessage = '';
  let aiBudget = MAX_AI_INGEST;

  for (const name of names) {
    // ① 食材库里已经有 → 直接复用（完全不花模型调用）
    const existing = await findExistingFood(prisma, name);
    if (existing) {
      result.linked.push({ name, foodId: Number(existing.id), matchedName: existing.name });
      continue;
    }

    // ② 查不到 → 需要 AI 估算
    if (aiBudget <= 0) {
      result.skipped.push({ name, reason: 'limit', message: `一次最多自动补录 ${MAX_AI_INGEST} 样食材` });
      continue;
    }
    if (provider === undefined) {
      const ai = await loadAi();
      noProviderMessage = ai.noProviderMessage;
      provider = await ai.loadProviderConfig('chat');
    }
    if (!provider) {
      result.skipped.push({ name, reason: 'no_provider', message: noProviderMessage });
      continue;
    }

    aiBudget -= 1;
    const estimate = await estimatePer100g(provider, name);
    if (!estimate.ok) {
      result.skipped.push({ name, reason: estimate.reason, message: estimate.message });
      continue;
    }

    // ③ 校验估算值：三大营养素推出来的热量与标注热量差太多就丢弃
    const sanity = nutritionSanityCheck(estimate.nutrition);
    if (!sanity.ok) {
      result.skipped.push({
        name,
        reason: 'implausible',
        message: `AI 给的营养值自相矛盾（推算 ${sanity.computedKcal} 千卡 vs 标注 ${sanity.declaredKcal} 千卡），已丢弃`,
      });
      continue;
    }

    // ④ 入库：来源与可信度都标 ai_estimated，名字本身也写成别名便于下次命中
    try {
      const food = await prisma.food.create({
        data: {
          name,
          category: 'AI 补录',
          householdId: options.householdId != null ? BigInt(options.householdId) : null,
          source: 'ai_estimated',
          confidence: 'ai_estimated',
          kcal100g: estimate.nutrition.calories ?? null,
          protein100g: estimate.nutrition.proteinContent ?? null,
          fat100g: estimate.nutrition.fatContent ?? null,
          carbs100g: estimate.nutrition.carbohydrateContent ?? null,
          fiber100g: estimate.nutrition.fiberContent ?? null,
          sodium100g: estimate.nutrition.sodiumContent ?? null,
          aliases: { create: [{ alias: name }] },
        },
        select: { id: true },
      });
      result.created.push({ name, foodId: Number(food.id), kcal100g: estimate.nutrition.calories ?? null, note: estimate.note });
    } catch {
      result.skipped.push({ name, reason: 'ai_failed', message: '写入食材库失败，已跳过（不影响保存）' });
    }
  }

  return result;
}

/* --------------------------- 模型估算 --------------------------- */

const ESTIMATE_PROMPT = (name: string) => `你是营养数据库助手。请给出「${name}」每 100 克可食部分的主要营养值。
严格只输出一个 JSON 对象，不要输出任何解释文字或 Markdown 代码块：
{"kcal100g":0,"protein100g":0,"fat100g":0,"carbs100g":0,"fiber100g":0,"sodium100g":0,"note":""}
要求：
- 单位：kcal100g 为千卡；protein/fat/carbs/fiber 为克；sodium100g 为毫克。
- 口径参照中国食物成分表，取生重（除非该食材通常只以熟重计量）。
- 不确定时给常见值的中值，不要留空。
- note 用一句话说明依据，例如「参照生胡萝卜」。
- 完全无法确定是哪种食材时返回 {"unknown":true}。`;

type EstimateResult =
  | { ok: true; nutrition: Record<string, number>; note: string | null }
  | { ok: false; reason: 'ai_failed' | 'implausible'; message: string };

async function estimatePer100g(provider: AiProviderLike, name: string): Promise<EstimateResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  try {
    const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.1,
        ...(provider.maxTokens > 0 ? { max_tokens: provider.maxTokens } : {}),
        messages: [{ role: 'user', content: ESTIMATE_PROMPT(name) }],
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return { ok: false, reason: 'ai_failed', message: `模型返回 HTTP ${response.status}：${text.slice(0, 120) || '无内容'}` };
    }

    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
    const parsed = parseJsonLoose(payload.choices?.[0]?.message?.content ?? '');
    if (!parsed || parsed.unknown === true) {
      return { ok: false, reason: 'ai_failed', message: '模型没能给出可用的营养值' };
    }

    const nutrition = {
      calories: num(parsed.kcal100g),
      proteinContent: num(parsed.protein100g),
      fatContent: num(parsed.fat100g),
      carbohydrateContent: num(parsed.carbs100g),
      fiberContent: num(parsed.fiber100g),
      sodiumContent: num(parsed.sodium100g),
    };
    if (nutrition.calories == null) {
      return { ok: false, reason: 'ai_failed', message: '模型返回里缺少热量（kcal100g）' };
    }

    return {
      ok: true,
      nutrition: nutrition as Record<string, number>,
      note: typeof parsed.note === 'string' && parsed.note.trim() ? parsed.note.trim() : null,
    };
  } catch (error) {
    return {
      ok: false,
      reason: 'ai_failed',
      message: error instanceof Error && error.name === 'AbortError' ? '模型调用超时' : '模型调用异常',
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------- 工具 ----------------------------- */

function parseJsonLoose(text: string): Record<string, unknown> | null {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parse = (candidate: string): Record<string, unknown> | null => {
    try {
      const value = JSON.parse(candidate) as unknown;
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  return parse(trimmed) ?? (() => {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    return start >= 0 && end > start ? parse(trimmed.slice(start, end + 1)) : null;
  })();
}

function num(value: unknown): number | null {
  if (value == null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
