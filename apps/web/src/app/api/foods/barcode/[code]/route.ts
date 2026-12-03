/**
 * /api/foods/barcode/[code] —— 条码查食材（规格 §8.7 / §3.4 D2）
 *
 * 顺序：先查本地自有库 → 未命中代理 Open Food Facts → 仍未命中**明确返回 404**。
 * 本接口只读，不写入自有库（是否落库由前端确认后走 POST /api/foods）。
 */

import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ code: string }> };

const OFF_BASE = 'https://world.openfoodfacts.org';
const OFF_TIMEOUT_MS = 8000;

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    const { code } = await context.params;
    const barcode = (code ?? '').trim();
    if (!barcode) return fail('invalid_args', '缺少条码', 400);

    if (currentDataSource() === 'demo') {
      return fail('not_found', '当前为演示模式（未连接数据库），本地食材库不可用，无法按条码查询', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');

    // ① 本地优先（保证长期准确性，规格 §3.4 D2）
    const local = await prisma.food.findFirst({
      where: { barcode, deletedAt: null },
      include: { aliases: true, conversions: true },
    });
    if (local) {
      return ok({
        found: true,
        source: 'local',
        food: {
          id: Number(local.id),
          name: local.name,
          brand: local.brand,
          barcode: local.barcode,
          nutrition: {
            kcal100g: local.kcal100g,
            protein100g: local.protein100g,
            fat100g: local.fat100g,
            carbs100g: local.carbs100g,
            fiber100g: local.fiber100g,
            sugar100g: local.sugar100g,
            sodium100g: local.sodium100g,
          },
          confidence: local.confidence,
        },
      });
    }

    // ② 代理 Open Food Facts
    let off: OffProduct | null = null;
    try {
      off = await fetchOpenFoodFacts(barcode);
    } catch (error) {
      return fail(
        'upstream_failed',
        `本地没有该条码，联网查询 Open Food Facts 也失败了：${error instanceof Error ? error.message : '未知错误'}`,
        502,
      );
    }

    if (!off) {
      // ③ 都不命中：明确说明，绝不假装成功
      return fail(
        'not_found',
        '本地食材库和 Open Food Facts 都没有这个条码的商品，请手动新建食材或更换条码',
        404,
      );
    }

    return ok({
      found: true,
      source: 'off',
      saved: false,
      notice: '结果来自 Open Food Facts，尚未写入自有食材库；确认无误后可调用新建食材接口保存。',
      food: {
        id: null,
        name: off.name,
        brand: off.brand,
        barcode,
        nutrition: off.nutrition,
        confidence: 'confirmed',
        externalSource: 'off',
      },
    });
  });
}

/* ----------------------------- OFF ----------------------------- */

interface OffProduct {
  name: string;
  brand: string | null;
  nutrition: {
    kcal100g: number | null;
    protein100g: number | null;
    fat100g: number | null;
    carbs100g: number | null;
    fiber100g: number | null;
    sugar100g: number | null;
    sodium100g: number | null;
  };
}

async function fetchOpenFoodFacts(barcode: string): Promise<OffProduct | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);

  try {
    const response = await fetch(`${OFF_BASE}/api/v2/product/${encodeURIComponent(barcode)}.json`, {
      headers: {
        // OFF 要求可识别的 UA，否则可能被限流
        'user-agent': 'ai-sports-health/0.1 (barcode lookup)',
        accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Open Food Facts 返回 HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      status?: number;
      product?: {
        product_name?: string;
        product_name_zh?: string;
        brands?: string;
        nutriments?: Record<string, number | string | undefined>;
      };
    };

    if (payload.status !== 1 || !payload.product) return null;

    const p = payload.product;
    const n = p.nutriments ?? {};
    const name = (p.product_name_zh || p.product_name || '').trim();
    if (!name) return null;

    const sodiumG = num(n['sodium_100g']);
    const saltG = num(n['salt_100g']);
    // 钠优先取 sodium，其次用盐换算（盐 g / 2.5 ≈ 钠 g），统一转成 mg
    const sodium100g =
      sodiumG != null ? Math.round(sodiumG * 1000) : saltG != null ? Math.round((saltG / 2.5) * 1000) : null;

    return {
      name,
      brand: p.brands ? p.brands.split(',')[0]!.trim() : null,
      nutrition: {
        kcal100g: pickEnergyKcal(n),
        protein100g: num(n['proteins_100g']),
        fat100g: num(n['fat_100g']),
        carbs100g: num(n['carbohydrates_100g']),
        fiber100g: num(n['fiber_100g']),
        sugar100g: num(n['sugars_100g']),
        sodium100g,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

function num(value: number | string | undefined): number | null {
  if (value == null) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 能量：优先 kcal/100g，否则用 kJ/100g 除以 4.184 折算 */
function pickEnergyKcal(n: Record<string, number | string | undefined>): number | null {
  const kcal = num(n['energy-kcal_100g']);
  if (kcal != null) return kcal;
  const kj = num(n['energy_100g']);
  if (kj != null) return Math.round((kj / 4.184) * 10) / 10;
  return null;
}
