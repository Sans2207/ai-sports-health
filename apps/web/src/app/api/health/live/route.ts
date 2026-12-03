/**
 * GET /api/health/live —— 「最新一条实时心率 + 最近一小时进了多少条」（方案 §4 M2 的最小版）
 *
 * 为什么需要它：`/api/health/stream` 只负责**写** `health_sample`，而页面原来的实时数字
 * 走的是 `localStorage('ash.band.live')`（设备桥 SSE 那一侧），服务端库里的数据前端看不见。
 * 手机中继（source=`phone_relay`）灌进来的心率如果只能落库不能回显，就没法证明
 * "手机的数据真的到了数据库"。这条路由就是那个回显口 —— 60 秒轮询级别的"准实时"，
 * 够用且不用先上 SSE（SSE 是 M2 的完整版，见方案 §7）。
 *
 * 约定：
 *  - 鉴权与相邻路由一致：`guarded` + `requireUser`（`resolveUserId()` 的免登录兜底
 *    让壳/局域网调用也能拿到"库里第一个账号"，与 stream 同一口径）。
 *  - 演示模式（没连数据库）不报错，返回 `dataSource:'demo'` + 空值，让界面显示得出来。
 *  - 只读，所以不校验 `x-bridge-token`：它返回的是你自己的数据，不是别人的写入通道。
 *
 * 查询串：`?metric=heart_rate`（默认）、`&deviceId=xiaomi-band-11`（可选，限定来源设备）、
 * `&windowMinutes=60`（计数窗口，默认 60，上限 1440）。
 */

import { z } from 'zod';
import { guarded, ok, requireUser, validate } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const querySchema = z.object({
  metric: z.string().min(1).max(32).default('heart_rate'),
  deviceId: z.string().min(1).max(64).optional(),
  windowMinutes: z.coerce.number().int().positive().max(1440).default(60),
});

/** 最新一条样本 */
interface LatestRow {
  value: unknown;
  ts: Date;
  source: string;
  deviceId: string;
}

/**
 * `health_sample.value` 是原样保留的 Value JSON（规格 §9.4 不做有损裁剪），
 * 不同来源写进来的形状不一样：
 *   - 实时入库链路 `/api/health/stream`（`band_live`）：`{ v: <number> }`
 *   - 手环直连（`band_direct`）：`{ bpm: 66 }`、`{ count: 5 }`、`{ stage: 'deep' }`
 *   - Gadgetbridge 导入（`gb_huami`）：`{ bpm: 66 }`、`{ count: 5 }`、`{ stage: 'deep' }`
 *   - Mi Fitness 导入（`mifitness`）：`{ value: <number> }`、`{ bpm }`、`{ steps }`
 * 全都试一遍；取不出来就当没有 —— 宁可显示"还没有"，也不要拿脏字段拼一个假数字。
 */
function numberOf(row: LatestRow): number | null {
  const value = row.value as Record<string, unknown> | number | null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (!value || typeof value !== 'object') return null;

  /*
   * `steps` 也要认：Mi Fitness 导出的步数用的是 `{ steps: N }`，
   * 少了这个键会让"最新步数"永远显示空。
   *
   * `spo2` / `stress` 同理：直连抓回来的血氧是 `{ spo2: 96 }`、
   * 压力是 `{ stress: 35 }`。不加这两个键的话，`?metric=spo2` 会返回
   * `hr: null` 而 `countLastHour` 明明有值 —— 看起来像"没数据"，
   * 实际只是取错了键（这个坑已经踩过一次，见 sleep_stage 的说明）。
   */
  for (const key of ['v', 'bpm', 'count', 'value', 'steps', 'spo2', 'stress'] as const) {
    const n = (value as Record<string, unknown>)[key];
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * 睡眠分期是**字符串**，不能走 `numberOf`。
 *
 * `/api/health/live` 主要是数值通道，但既然 `sleep_stage` 已经入可接受的
 * metric 列表，就应该能读出来 —— 否则前端查 sleep_stage 会永远得到 `hr: null`，
 * 看起来像"没数据"，其实是取错了通道。
 */
function stageOf(row: LatestRow): string | null {
  const value = row.value as Record<string, unknown> | null;
  if (!value || typeof value !== 'object') return null;
  const s = (value as Record<string, unknown>).stage;
  return typeof s === 'string' && s.length > 0 ? s : null;
}

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const parsed = validate(
      querySchema,
      Object.fromEntries(url.searchParams.entries()),
    );
    if (!parsed.ok) return parsed.response;
    const { metric, deviceId, windowMinutes } = parsed.data;

    // 没连库的时候别把"查不到"伪装成"没有数据"：明确告诉调用方现在是演示模式
    if (currentDataSource() === 'demo') {
      return ok({
        metric,
        dataSource: 'demo' as const,
        hr: null,
        ts: null,
        source: null,
        deviceId: null,
        countLastHour: 0,
        windowMinutes,
        serverTime: Date.now(),
      });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);
    const since = new Date(Date.now() - windowMinutes * 60_000);

    const where = { userId, metric, ...(deviceId ? { deviceId } : {}) };
    const [latest, countLastHour] = await Promise.all([
      prisma.healthSample.findFirst({
        where,
        orderBy: { ts: 'desc' },
        select: { value: true, ts: true, source: true, deviceId: true },
      }),
      prisma.healthSample.count({ where: { ...where, ts: { gte: since } } }),
    ]);

    return ok({
      metric,
      dataSource: 'database' as const,
      hr: latest ? numberOf(latest as LatestRow) : null,
      /*
       * 睡眠分期走字符串通道。
       * 数值型 metric 时它是 null —— 客户端按 metric 决定读哪个字段。
       */
      stage: latest ? stageOf(latest as LatestRow) : null,
      ts: latest ? latest.ts.getTime() : null,
      source: latest?.source ?? null,
      deviceId: latest?.deviceId ?? null,
      // 最近一小时进了多少条：手机中继在跑的话这个数字会稳定增长（5 秒一条 ≈ 一小时 720 条上限）
      countLastHour,
      windowMinutes,
      serverTime: Date.now(),
    });
  });
}
