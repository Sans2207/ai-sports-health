/**
 * /api/health/stream —— 设备桥实时样本入库（写进 health_sample 时序表）。
 *
 * 与拍照识别/菜谱导入不同，这条链路**不经过浏览器**：
 *   手环 → services/device-bridge（本机 :8790）→ 本路由 → health_sample
 *
 * 鉴权：请求头 x-bridge-token 必须等于 .env 的 BRIDGE_INGEST_TOKEN。
 * 桥是本地进程，但 Next dev 监听 0.0.0.0 时局域网可达，所以必须校验这道共享密钥。
 *
 * 幂等：health_sample 的唯一键 (user_id, device_id, metric, ts) 让同一批样本
 * 重放不会产生重复（设备桥断网重传是安全行为）。
 */
import { z } from 'zod';
import type { Prisma } from '@ash/db';
import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const METRICS = [
  'heart_rate',
  'steps',
  'calories',
  'distance',
  'intensity',
  'valid_stand',
  'exercise_minutes',
  'spo2',
  'stress',
  'battery',
  /**
   * 睡眠分期（字符串值，不是数字）。
   * 手环 7 直连链路（`packages/band-protocol` 的 huami-convert）会写它。
   * 它不能塞进上面的数值通道，所以单独列在这里、走 `valueText` 通道。
   */
  'sleep_stage',
] as const;

/** 文本型 metric（value 是短字符串，存进 value.stage） */
const TEXT_METRICS = ['sleep_stage'] as const;

/**
 * 样本输入支持**两种形状**，因为有两个调用方：
 *
 * 1. `{ value: 66, ts: 1729... }` —— 老通道（services/device-bridge 的实时桥），
 *    数字值 + epoch 毫秒。
 * 2. `{ value: { bpm: 66 }, ts: 1729... }` —— 手环直连通道（`convertSamples` 直接
 *    产出 `{ bpm }` / `{ count }` / `{ stage }`，键名就是数据库里的约定键）。
 *
 * 统一收进来后由 `toValue` 归一到数据库的 JSONB 形状。放宽输入形状是必要的：
 * 直连链路手里拿到的就是按 metric 命名好的对象，硬拆成数字再拼回去只会多一层易错转换。
 */
/**
 * 每个 metric 允许的取值键。
 *
 * `v` / `value` 是所有 metric 的通用兜底（老桥把数字包成 `{ v: N }`）。
 *
 * ## 为什么必须按 metric 分键
 *
 * 只要求"对象里含某个有限数字"是不够的：`{ metric: 'spo2', value: { bpm: 66 } }`
 * 会通过校验并入库，但聚合时读的是 `value->>'spo2'` → NULL，
 * **数据静默消失**（入库成功条数也 +1，看不出问题）。
 * 分键校验能在入口就把这种错配挡掉。
 */
const METRIC_KEYS: Record<string, readonly string[]> = {
  heart_rate: ['bpm'],
  steps: ['count', 'steps'],
  spo2: ['spo2'],
  stress: ['stress'],
  battery: [],
  calories: [],
  distance: [],
  intensity: [],
  valid_stand: [],
  exercise_minutes: [],
};

/** 所有 metric 都认的通用键 */
const UNIVERSAL_KEYS = ['v', 'value'] as const;

/**
 * 这个 value 是否真的能取出该 metric 期望的有限数字。
 *
 * ## 为什么必须在入口拦掉
 *
 * 原来的校验只检查 `value !== undefined`，于是 `{ spo2: 'high' }` 这种
 * 脏值会被**放行并入库**。而 `fn_materialize_daily_summary` 里会执行
 * `(value->>'spo2')::numeric` —— 遇到 `'high'` 直接抛
 * `22P02 invalid input syntax for type numeric`，**导致那一天整日的汇总算不出来**。
 *
 * 这个后果在本路由加入"写库后自动物化"之后变得更严重：
 * 一条脏数据就能让整天的日报缺失，而错误会被物化的 try/catch 吞掉，
 * 表现只是"首页今天没数据" —— 极难定位。
 *
 * 所以宁可在这里 400 拒掉，也不让脏值进库。
 */
function hasFiniteNumber(value: unknown, metric: string): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object') return false;

  const rec = value as Record<string, unknown>;
  const allowed = [...(METRIC_KEYS[metric] ?? []), ...UNIVERSAL_KEYS];
  // 该 metric 没有专属键时（battery/calories 等），只认通用键
  const keys = allowed.length > 0 ? allowed : [...UNIVERSAL_KEYS];

  return keys.some((k) => {
    const n = rec[k];
    return typeof n === 'number' && Number.isFinite(n);
  });
}

const sampleSchema = z
  .object({
    metric: z.enum(METRICS),
    /** 数字值（老通道），或按 metric 命名的对象（直连通道） */
    value: z.union([z.number().finite(), z.record(z.string(), z.unknown())]).optional(),
    /** 兼容老字段：sleep_stage 也可以用 valueText 传 */
    valueText: z.string().min(1).max(32).optional(),
    /** 时间：epoch 毫秒数字，或 ISO 字符串 */
    ts: z.union([z.number().int().positive(), z.string().min(1)]),
  })
  .refine(
    (s) => {
      if ((TEXT_METRICS as readonly string[]).includes(s.metric)) {
        return s.valueText !== undefined || typeof s.value === 'object';
      }
      return s.value !== undefined;
    },
    { message: '数值型 metric 需要 value，sleep_stage 需要 valueText 或 value.stage' },
  )
  .refine(
    (s) => {
      if ((TEXT_METRICS as readonly string[]).includes(s.metric)) return true;
      // 数值型必须能取出该 metric 期望的有限数字，否则会毒化当天的 daily_summary 物化
      return hasFiniteNumber(s.value, s.metric);
    },
    {
      message:
        '数值型 metric 的 value 必须能取到该指标期望的有限数字（如 spo2→{ spo2: 96 }、' +
        'heart_rate→{ bpm: 66 }、steps→{ count: 12 }，或通用 { v: 数字 }）',
    },
  );

const bodySchema = z.object({
  deviceId: z.string().min(1).max(64),
  source: z.string().min(1).max(32).default('band_live'),
  samples: z.array(sampleSchema).min(1).max(1000),
});

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），实时样本无法入库', 409);
    }

    const expected = process.env.BRIDGE_INGEST_TOKEN;
    if (!expected) {
      return fail('conflict', '未配置 BRIDGE_INGEST_TOKEN，实时入库通道未开启', 409);
    }
    const got = request.headers.get('x-bridge-token');
    if (got !== expected) {
      return fail('unauthorized', '设备桥令牌不匹配', 403);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return fail('invalid_args', `样本格式不合法：${parsed.error.issues.map((i) => i.message).join('；')}`, 400);
    }

    const { prisma } = await import('@ash/db');
    const { deviceId, source, samples } = parsed.data;

    // 同一批里 (metric, ts) 可能重复（例如两秒内两次快照），先按唯一键去重
    const unique = new Map<string, (typeof samples)[number]>();
    for (const s of samples) unique.set(`${s.metric}@${s.ts}`, s);

    /**
     * value 的形状归一。
     *
     * 输入可能是：
     *   - `66`（老桥：数字）              → `{ v: 66 }`
     *   - `{ bpm: 66 }`（直连心率）        → `{ bpm: 66 }`（原样保留，reader 认这个键）
     *   - `{ count: 12 }`（直连步数）      → `{ count: 12 }`
     *   - `{ stage: 'deep' }`（直连睡眠）  → `{ stage: 'deep' }`
     *   - `undefined` + `valueText`        → `{ stage: valueText }`
     *
     * 为什么数字要包成 `{ v: N }`：这是库里既有的约定，
     * `/api/health/live` 的 `numberOf()` 优先读 `v`。而具名对象**不能再包一层** ——
     * 直连链路给的键名（bpm/count/stage）正是 SQL 汇总和 reader 期望的键，
     * 包成 `{ v: {...} }` 会让 `value->>'bpm'` 取到 null。
     */
    const toValue = (s: (typeof samples)[number]): Prisma.InputJsonObject => {
      const v = s.value;
      if (typeof v === 'number') {
        // 老通道的数字：文本型 metric 需要转成 stage
        return (TEXT_METRICS as readonly string[]).includes(s.metric)
          ? { stage: s.valueText ?? String(v) }
          : { v };
      }
      if (v && typeof v === 'object') {
        // 直连通道的具名对象：原样入库
        return v as Prisma.InputJsonObject;
      }
      // 只剩 valueText 的情况（sleep_stage）
      return { stage: s.valueText ?? '' };
    };

    /** 时间归一：epoch 毫秒数字或 ISO 字符串 */
    const toDate = (ts: number | string): Date =>
      typeof ts === 'number' ? new Date(ts) : new Date(ts);

    let written = 0;
    for (const s of unique.values()) {
      const ts = toDate(s.ts);
      await prisma.healthSample.upsert({
        where: {
          userId_deviceId_metric_ts: {
            userId: BigInt(auth.userId),
            deviceId,
            metric: s.metric,
            ts,
          },
        },
        update: { value: toValue(s) },
        create: {
          userId: BigInt(auth.userId),
          deviceId,
          source,
          metric: s.metric,
          ts,
          value: toValue(s),
        },
      });
      written++;
    }

    return ok({ received: samples.length, written, materializedDays: await materializeDays(prisma, auth.userId, unique) });
  });
}

/**
 * 把本批样本涉及的**本地日**重算进 `daily_summary`。
 *
 * ## 为什么必须在这里做
 *
 * `daily_summary` 不会自己更新：`health_sample` 上没有触发器，
 * 全仓原本只有 Mi Fitness 导入脚本调过 `fn_materialize_daily_summary`。
 * 结果是**直连同步看着成功、库里也有行、但首页/日报永远看不到今天的数据**
 * （实测库内 daily_summary 最新一行停在 2026-10-20）。
 *
 * 这种缺陷极难发现：入库条数、`/api/health/live` 都对，
 * 只有"按天看"的地方是空的 —— 因为它是另一张表。
 *
 * ## 为什么用 SQL 算日期而不是 JS
 *
 * 库跑在 `Etc/UTC`，用户在 `Asia/Shanghai`。用 JS 的 `getDate()` 取"哪一天"
 * 会在跨时区时错位（这个坑在 `004_functions.sql` 里已经踩过一次）。
 * 所以让 Postgres 用同一个时区参数算，只有一处真相。
 *
 * @returns 实际物化的天数
 */
async function materializeDays(
  prisma: Awaited<typeof import('@ash/db')>['prisma'],
  userId: number,
  unique: Map<string, { ts: number | string }>,
): Promise<number> {
  const TIMEZONE = 'Asia/Shanghai';

  /*
   * 🔴 只物化**本批样本真正涉及**的自然日。
   *
   * 最初的写法是「取本批最早时间，然后重算 `ts >= minTs` 的所有日」。
   * 这在正常同步（24 小时内）看起来没问题，但只要有一批样本带了个很早的
   * 时间戳（补历史数据、脏客户端的时钟错误），它会把从那一天到今天的
   * **每一天**都重算一遍 —— 实测一条 400 天前的样本触发了 **188 次**物化，
   * 每次都是一整天的聚合扫描，接口直接变成十几秒。
   *
   * 正确做法：把本批的时间戳作为一个数组传进 SQL，只对它们去重取日。
   */
  const timestamps: string[] = [];
  for (const s of unique.values()) {
    const t = typeof s.ts === 'number' ? s.ts : new Date(s.ts).getTime();
    if (Number.isFinite(t)) timestamps.push(new Date(t).toISOString());
  }
  if (timestamps.length === 0) return 0;

  try {
    /*
     * 用 `unnest` 把数组展开成行，再用 `AT TIME ZONE` 换算成用户本地日 ——
     * 时区口径仍然只有 Postgres 这一处真相，JS 侧不碰日期运算。
     */
    const rows = await prisma.$queryRawUnsafe<Array<{ d: string }>>(
      `WITH batch(ts) AS (SELECT unnest($2::timestamptz[]))
       SELECT DISTINCT to_char((ts AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS d
         FROM batch`,
      userId,
      timestamps,
      TIMEZONE,
    );

    let count = 0;
    for (const { d } of rows) {
      await prisma.$executeRawUnsafe(
        `SELECT fn_materialize_daily_summary($1::bigint, $2::date, $3::text)`,
        userId,
        d,
        TIMEZONE,
      );
      count++;
    }
    return count;
  } catch {
    /*
     * 物化失败**不能**让入库回滚：样本已经进 health_sample 了，
     * 而 daily_summary 只是派生表，下次同步会再补。
     * 这里静默失败是有意的 —— 但调用方会看到 materializedDays 偏小。
     */
    return 0;
  }
}
