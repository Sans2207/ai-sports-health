/**
 * /api/recipes/import/photo —— 拍照识别（规格 §8.7 / §3.5 拍照识别与 AI 营养估算）
 *
 * 流水线（不可跳步）：
 *   ① 菜品识别（多模态大模型，读 ai_provider_config 里 purpose='vision' 的配置）
 *   ② 匹配自有食材库
 *   ③ 未命中 → 联网检索（Open Food Facts，尽力而为）
 *   ④ 仍未命中 → AI 估算，标记 confidence='ai_estimated'
 *   ⑤ 份量估算（克重区间）
 *   ⑥ 返回结果卡片数据（**不落库**，由前端确认后再调 meal-logs）
 *
 * 安全：API Key 只从库里解密到服务端内存，绝不硬编码、绝不下发前端。
 */

import { NO_PROVIDER_MESSAGE, type AiProviderConfig } from '@ash/ai';
import { loadProviderConfig } from '@/lib/ai/runtime';
import type { PrismaClient } from '@ash/db';
import { nutritionForGrams } from '@ash/core/nutrition/index';
import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB
const VISION_TIMEOUT_MS = 60_000;
const OFF_TIMEOUT_MS = 6000;

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法进行拍照识别', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    // ---- 取图片（multipart） ----
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail('invalid_args', '请用 multipart/form-data 上传图片', 400);
    }

    const entry = form.get('image') ?? form.get('file');
    if (!(entry instanceof Blob)) {
      return fail('invalid_args', '缺少图片文件（字段名 image 或 file）', 400);
    }
    if (entry.size === 0) return fail('invalid_args', '上传的图片为空', 400);
    if (entry.size > MAX_IMAGE_BYTES) return fail('invalid_args', '图片过大，请压缩到 8MB 以内', 400);

    const mime = entry.type && entry.type.startsWith('image/') ? entry.type : 'image/jpeg';
    const base64 = Buffer.from(await entry.arrayBuffer()).toString('base64');
    const dataUrl = `data:${mime};base64,${base64}`;

    // ---- ① 视觉模型配置 ----
    const provider = await loadVisionProvider();
    if (!provider) {
      return fail('upstream_failed', `尚未配置视觉识别用的大模型。${NO_PROVIDER_MESSAGE}`, 400);
    }

    // ---- ① 调用多模态模型做菜品识别 ----
    // 带上用户已录入的「常用容器」尺寸/容量，帮助模型按体积校准克重
    const containerNote = await loadContainerNote(auth.userId);
    let recognized: RecognizedDish[];
    try {
      recognized = await recognizeDishes(provider, dataUrl, containerNote);
    } catch (error) {
      return fail(
        'upstream_failed',
        `视觉识别失败：${error instanceof Error ? error.message : '模型调用异常'}`,
        502,
      );
    }

    if (recognized.length === 0) {
      return fail('not_found', '没能从这张照片里识别出菜品，请换一张更清晰、光线更好的照片重试', 404);
    }

    // ---- ②③④⑤ 匹配自有库 → 联网检索 → AI 估算 → 份量 ----
    const { prisma } = await import('@ash/db');
    const dishes = [];

    for (const dish of recognized) {
      // ② 自有食材库（保证长期准确性）
      const matched = await matchLocalFood(prisma, dish.name);
      if (matched && matched.kcal100g != null) {
        const grams = dish.estimatedGrams ?? matched.defaultGrams;
        const per100g = {
          calories: matched.kcal100g,
          proteinContent: matched.protein100g,
          fatContent: matched.fat100g,
          carbohydrateContent: matched.carbs100g,
          fiberContent: matched.fiber100g,
        };
        const n = nutritionForGrams(per100g, grams);
        dishes.push({
          name: matched.name,
          matchedFoodId: Number(matched.id),
          matchedFrom: 'local' as const,
          confidence: matched.confidence,
          estimatedGrams: grams,
          nutrition: {
            kcal: Math.round(n.calories),
            protein: round1(n.proteinContent),
            fat: round1(n.fatContent),
            carbs: round1(n.carbohydrateContent),
          },
          portionNote: dish.portionNote ?? null,
        });
        continue;
      }

      // ③ 联网检索（Open Food Facts，尽力而为，失败不影响主流程）
      const remote = await searchOpenFoodFacts(dish.name);
      if (remote && remote.kcal100g != null) {
        const grams = dish.estimatedGrams ?? 100;
        const per100g = {
          calories: remote.kcal100g,
          proteinContent: remote.protein100g,
          fatContent: remote.fat100g,
          carbohydrateContent: remote.carbs100g,
        };
        const n = nutritionForGrams(per100g, grams);
        dishes.push({
          name: remote.name,
          matchedFoodId: null,
          matchedFrom: 'off' as const,
          confidence: 'confirmed' as const,
          estimatedGrams: grams,
          nutrition: {
            kcal: Math.round(n.calories),
            protein: round1(n.proteinContent),
            fat: round1(n.fatContent),
            carbs: round1(n.carbohydrateContent),
          },
          portionNote: dish.portionNote ?? null,
        });
        continue;
      }

      // ④ AI 估算，明确标记待确认（不假装精确）
      dishes.push({
        name: dish.name,
        matchedFoodId: null,
        matchedFrom: 'ai' as const,
        confidence: 'ai_estimated' as const,
        estimatedGrams: dish.estimatedGrams ?? null,
        nutrition: {
          kcal: dish.kcal,
          protein: dish.protein,
          fat: dish.fat,
          carbs: dish.carbs,
        },
        portionNote: dish.portionNote ?? null,
      });
    }

    const estimated = dishes.some((d) => d.confidence === 'ai_estimated');
    return ok({
      source: 'photo',
      saved: false,
      notice: estimated
        ? '部分菜品未匹配到自有食材库，已用 AI 估算并标记「AI估算，待确认」，可在结果卡片里修正后记入饮食日志。'
        : '全部菜品已匹配到自有食材库。结果卡片确认后再记入饮食日志。',
      dishes,
    });
  });
}

/* --------------------------- 视觉模型 --------------------------- */

interface RecognizedDish {
  name: string;
  estimatedGrams: number | null;
  kcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  portionNote: string | null;
}

/**
 * 读「视觉识别」用的配置。
 *
 * 统一走 `loadProviderConfig('vision')`，与对话共用同一套解析与**同一条回退规则**：
 * 没有单独的 vision 配置时，会自动复用多模态的对话配置（见 lib/ai/runtime.ts）。
 * 这样这里就不必再维护一份平行的查找逻辑。
 */
async function loadVisionProvider(): Promise<AiProviderConfig | null> {
  return loadProviderConfig('vision');
}

/**
 * 读用户档案里已录入的「常用容器」描述（aiMemory.containers），
 * 例如"方形玻璃饭盒 20.3×14.7×6.2cm、1040ml、二隔"。
 * 它只作为识别提示的参考，用来把画面目测的份量校准到已知容积。
 */
async function loadContainerNote(userId: number): Promise<string | null> {
  const { prisma } = await import('@ash/db');
  const profile = await prisma.profile.findFirst({ where: { userId: BigInt(userId) } });
  const memory = profile?.aiMemory as Record<string, unknown> | null | undefined;
  const containers = memory?.containers;
  return typeof containers === 'string' && containers.trim() ? containers.trim() : null;
}

const VISION_PROMPT = `你是营养与菜品识别助手。请识别照片里的每一种食物（支持一餐多菜），
严格只输出一个 JSON 对象，不要输出任何解释文字或 Markdown 代码块，格式如下：
{
  "dishes": [
    {
      "name": "菜名（中文，尽量具体，如 红烧鸡腿）",
      "estimatedGrams": 150,
      "kcal": 320,
      "protein": 24,
      "fat": 18,
      "carbs": 10,
      "portionNote": "约 1 个鸡腿，参照物说明"
    }
  ]
}
要求：
- estimatedGrams 为可食用部分克重的最佳估计（整数）。
- kcal/protein/fat/carbs 为该克重下的营养估算（kcal 取整数，其余保留一位小数）。
- 不确定时给出合理区间的中值，不要留空；完全无法识别时返回 { "dishes": [] }。`;

/**
 * 是否支持用 `thinking:{type:'disabled'}` 关闭"思考"。
 *
 * DeepSeek-V4.1-Flash 这类会思考的模型默认要花掉数千 reasoning token：
 * 既白烧额度，又可能把 max_tokens 吃光、把最终的菜品 JSON 截断
 * （表现为 502「模型没有返回可解析的菜品 JSON」）。实测关闭后，
 * 同一次识别从 3611 降到 378 个输出 token，识别结果不受影响。
 * 其它 OpenAI 兼容端点不认该参数会被 400 拒绝，所以只对 DeepSeek 系下发。
 */
function supportsThinkingToggle(provider: AiProviderConfig): boolean {
  return provider.provider === 'deepseek' || /deepseek/i.test(`${provider.baseUrl}${provider.model}`);
}

async function recognizeDishes(
  provider: AiProviderConfig,
  dataUrl: string,
  containerNote?: string | null,
): Promise<RecognizedDish[]> {
  // 已知容器尺寸/容量时拼进提示词，让模型按每格体积反推克重（否则只能靠画面目测）
  const prompt = containerNote
    ? `${VISION_PROMPT}\n\n参考容器（用户已录入，请据此估算每格体积与克重）：${containerNote}`
    : VISION_PROMPT;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VISION_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: provider.model,
        temperature: provider.temperature ?? 0.2,
        ...(provider.maxTokens > 0 ? { max_tokens: provider.maxTokens } : {}),
        ...(supportsThinkingToggle(provider) ? { thinking: { type: 'disabled' } } : {}),
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`模型返回 HTTP ${response.status}：${text.slice(0, 200) || '无内容'}`);
  }

  const payload = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
  };
  const choice = payload.choices?.[0];
  const content = choice?.message?.content ?? '';
  const parsed = parseJsonLoose(content) as {
    dishes?: Array<Partial<RecognizedDish>>;
  } | null;

  if (!parsed?.dishes || !Array.isArray(parsed.dishes)) {
    throw new Error(
      `模型没有返回可解析的菜品 JSON（finish_reason=${choice?.finish_reason ?? '未知'}，输出 ${content.length} 字符）`,
    );
  }

  return parsed.dishes
    .filter((d) => typeof d?.name === 'string' && d.name.trim())
    .map((d) => ({
      name: d.name!.trim(),
      estimatedGrams: num(d.estimatedGrams),
      kcal: num(d.kcal),
      protein: num(d.protein),
      fat: num(d.fat),
      carbs: num(d.carbs),
      portionNote: typeof d.portionNote === 'string' ? d.portionNote : null,
    }));
}

/* --------------------------- 库匹配 --------------------------- */

interface LocalFood {
  id: bigint;
  name: string;
  kcal100g: number | null;
  protein100g: number | null;
  fat100g: number | null;
  carbs100g: number | null;
  fiber100g: number | null;
  confidence: string;
  defaultGrams: number;
}

async function matchLocalFood(prisma: PrismaClient, name: string): Promise<LocalFood | null> {
  const keyword = name.trim();
  if (!keyword) return null;

  // 精确名 → 别名 → 包含（模糊）
  const row =
    (await prisma.food.findFirst({ where: { deletedAt: null, name: keyword } })) ??
    (await prisma.food.findFirst({ where: { deletedAt: null, aliases: { some: { alias: keyword } } } })) ??
    (await prisma.food.findFirst({
      where: {
        deletedAt: null,
        OR: [{ name: { contains: keyword } }, { aliases: { some: { alias: { contains: keyword } } } }],
      },
    }));

  if (!row) return null;
  return { ...row, defaultGrams: 100 };
}

interface RemoteFood {
  name: string;
  kcal100g: number | null;
  protein100g: number | null;
  fat100g: number | null;
  carbs100g: number | null;
}

/** Open Food Facts 文本检索（尽力而为，任何失败都返回 null，不打断主流程） */
async function searchOpenFoodFacts(query: string): Promise<RemoteFood | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
  try {
    const url =
      `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(query)}` +
      `&search_simple=1&action=process&json=1&page_size=1&fields=product_name,product_name_zh,nutriments`;
    const response = await fetch(url, {
      headers: { 'user-agent': 'ai-sports-health/0.1 (photo pipeline)', accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as {
      products?: Array<{
        product_name?: string;
        product_name_zh?: string;
        nutriments?: Record<string, number | string | undefined>;
      }>;
    };
    const product = payload.products?.[0];
    if (!product) return null;

    const n = product.nutriments ?? {};
    const kcal = num(n['energy-kcal_100g']) ?? (num(n['energy_100g']) != null ? (num(n['energy_100g'])! / 4.184) : null);
    if (kcal == null) return null;

    return {
      name: (product.product_name_zh || product.product_name || query).trim(),
      kcal100g: round1(kcal),
      protein100g: num(n['proteins_100g']),
      fat100g: num(n['fat_100g']),
      carbs100g: num(n['carbohydrates_100g']),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ----------------------------- 工具 ----------------------------- */

function parseJsonLoose(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function num(value: unknown): number | null {
  if (value == null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
