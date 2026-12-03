/**
 * /api/health/today —— 「今天」的健康数据快照。
 *
 * ## 为什么需要这个接口
 *
 * 手环直连同步把数据写进了 `health_sample`，再由物化函数汇总进 `daily_summary`。
 * 但界面上一直没有地方能把它们**读出来展示** —— 用户能同步却看不到结果。
 *
 * 这个接口把"今天"的三类东西一次给全：
 *   1. `daily_summary` 里今天的汇总行（步数/静息心率/睡眠/血氧/压力）
 *   2. 几个关键指标的**最新一条原始样本**（血氧/压力这类稀疏数据不一定每天都进汇总）
 *   3. 电量（它不是采样数据，只有最近一次连接的读数）
 *
 * ## 时区
 *
 * "今天"必须按用户本地时区算。库跑在 `Etc/UTC`，所以用
 * `(now() AT TIME ZONE 'Asia/Shanghai')::date` 让 Postgres 算 ——
 * 跟 `fn_materialize_daily_summary` 用的是同一个口径。
 *
 * 用 JS 的 `new Date().getDate()` 会在跨时区时错位（这个坑在
 * `004_functions.sql` 里已经踩过一次）。
 */
import { guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 用户所在时区（与 `fn_materialize_daily_summary` 的默认值保持一致） */
const TIMEZONE = 'Asia/Shanghai';

/** daily_summary 里我们关心的字段 */
interface DailyRow {
  day: string;
  steps: number | null;
  resting_hr: number | null;
  sleep_min: number | null;
  spo2: number | null;
  stress: number | null;
  stand_count: number | null;
}

/** 某指标的最新一条原始样本 */
interface LatestRow {
  metric: string;
  /** JSONB 里的值对象 */
  value: Record<string, unknown>;
  /** 采集时间（epoch 毫秒） */
  ts_ms: string | number;
}

/** 最近一个有睡眠记录的自然日 + 当天睡眠分钟数 */
interface SleepDayRow {
  day: string;
  minutes: number;
}

/**
 * 睡眠时长的兜底来源。
 *
 * ## 为什么需要兜底
 *
 * `daily_summary.sleep_min` 只从 `metric = 'daily.sleep'`（Mi Fitness 导入）取，
 * **完全不看直连链路写入的 `sleep_stage`**（见 `004_functions.sql` 的
 * `MAX((value->>'sleep_min')::INT) FILTER (WHERE metric = 'daily.sleep')`）。
 * 于是直连同步把睡眠分期传上来了，界面上却永远显示"—"。
 *
 * 这里不改那个物化函数：它被 900+ 天历史汇总共用，改动的爆炸半径太大。
 * 改为在读取层补一个兜底 —— 当天汇总里没有睡眠时，
 * 就数最近一个有睡眠记录的自然日的 `sleep_stage` 条数（一条 ≈ 一分钟）。
 *
 * ## 为什么不按"今天"直接统计
 *
 * 睡眠是**跨零点**的：23:00 入睡、07:00 醒来会横跨两个自然日。
 * 硬按"今天 00:00-24:00"统计会把一夜的睡眠劈成两半，得到很奇怪的数字。
 * 所以这里给的是"最近一个有睡眠记录的那天"，并把日期一起返回，
 * 让界面能如实标注，而不是假装它就是今晚。
 */
async function querySleepFallback(
  prisma: Awaited<typeof import('@ash/db')>['prisma'],
  userId: number,
  timezone: string,
): Promise<SleepDayRow | null> {
  const rows = await prisma.$queryRawUnsafe<SleepDayRow[]>(
    `SELECT to_char(ts AT TIME ZONE $2, 'YYYY-MM-DD') AS day,
            count(*)::int                             AS minutes
       FROM health_sample
      WHERE user_id = $1::bigint
        AND metric = 'sleep_stage'
        AND ts >= now() - interval '30 days'
        -- 清醒段不算睡眠
        AND value->>'stage' NOT IN ('awake', 'wake', 'unknown')
      GROUP BY 1
      ORDER BY 1 DESC
      LIMIT 1`,
    userId,
    timezone,
  );
  return rows[0] ?? null;
}

/**
 * 从 JSONB 值对象里取数字。
 *
 * 键名与 `/api/health/live` 的 `numberOf()`、以及入库侧校验的
 * `METRIC_KEYS` 必须一致 —— 三处一旦不同步，就会出现"入库成功但读不到"。
 */
function numberOf(value: Record<string, unknown> | null): number | null {
  if (!value || typeof value !== 'object') return null;
  for (const key of ['v', 'bpm', 'count', 'value', 'steps', 'spo2', 'stress'] as const) {
    const n = value[key];
    if (typeof n === 'number' && Number.isFinite(n)) return n;
  }
  return null;
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    // 演示模式（没连库）时明确返回"无数据源"，不要把空值伪装成"今天没数据"
    if (currentDataSource() === 'demo') {
      return ok({ dataSource: 'demo' as const, daily: null, latest: {}, serverTime: Date.now() });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const userId = Number(auth.userId);

    try {
      const [dailyRows, latestRows, sleepFallback] = await Promise.all([
        prisma.$queryRawUnsafe<DailyRow[]>(
          `SELECT to_char(date, 'YYYY-MM-DD')       AS day,
                  steps, resting_hr, sleep_min, spo2, stress, stand_count
             FROM daily_summary
            WHERE user_id = $1::bigint
              AND date = (now() AT TIME ZONE $2)::date
            LIMIT 1`,
          userId,
          TIMEZONE,
        ),
        prisma.$queryRawUnsafe<LatestRow[]>(
          `SELECT DISTINCT ON (metric)
                  metric,
                  value,
                  (EXTRACT(EPOCH FROM ts) * 1000)::bigint AS ts_ms
             FROM health_sample
            WHERE user_id = $1::bigint
              AND metric IN ('spo2', 'stress', 'battery', 'heart_rate', 'sleep_stage')
            ORDER BY metric, ts DESC`,
          userId,
        ),
        querySleepFallback(prisma, userId, TIMEZONE),
      ]);

      /** 最新样本按 metric 建索引，前端直接按名字取 */
      const latest: Record<string, { value: number | string | null; ts: number | null }> = {};
      for (const row of latestRows) {
        const raw = row.value ?? null;
        // sleep_stage 是字符串，走 stage 键；其余走数字通道
        const staged = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).stage : null;
        latest[row.metric] = {
          value:
            typeof staged === 'string' && staged.length > 0 ? staged : numberOf(raw),
          ts: latestTs(row.ts_ms),
        };
      }

      return ok({
        dataSource: 'db' as const,
        timezone: TIMEZONE,
        daily: dailyRows[0] ?? null,
        latest,
        /**
         * 睡眠兜底：`daily.sleep_min` 为空时用它。
         * `day` 一并给前端，让界面能标"这是哪一天的睡眠"而不是假装是今晚。
         */
        sleepFallback,
        serverTime: Date.now(),
      });
    } catch (e) {
      /*
       * 数据库异常要说清楚，不能静默返回空对象 ——
       * 否则前端会显示"今天没有数据"，用户以为手环没同步。
       */
      return ok({
        dataSource: 'error' as const,
        error: e instanceof Error ? e.message : String(e),
        daily: null,
        latest: {},
        serverTime: Date.now(),
      });
    }
  });
}

/** bigint 字段可能以字符串形式回来（Prisma 的 bigint 序列化），统一成 number */
function latestTs(v: string | number): number | null {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}