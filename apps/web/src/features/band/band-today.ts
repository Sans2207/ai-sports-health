/**
 * 手环「今天」的三个数字：静息心率 / 睡眠 / 电量。
 *
 * ## 为什么单独抽一个数据函数，而不是让页面去 fetch `/api/health/today`
 *
 * 那个接口是给客户端组件（`BandTodayCard`）用的，返回的是**完整**快照：
 * daily 汇总全部字段 + 六种指标的最新原始样本 + 睡眠兜底 + 服务端时间。
 * 运动概览只需要其中三个数，如果服务端组件去 fetch 自己家的接口，会：
 *   · 多一次 HTTP 自调用与 JSON 序列化（首屏多一个 RTT）；
 *   · 需要把整个 payload 塞进 props 传给客户端组件（多几十 KB 的 RSC 载荷）；
 *   · 免登录环境下 cookie 不在 fetch 里，还得手动透传 —— 自调用最容易在这里出错。
 *
 * 所以这里**复用同一条 SQL 口径**，只取三列。接口那边不动（它有自己的读者）。
 *
 * ## 为什么电量要单独取
 *
 * 电量不是采样趋势，只有"最近一次连接的读数"（`health_sample.battery`）。
 * `daily_summary` 里没有这一列，所以必须从原始样本里 DISTINCT ON 取最新一条。
 *
 * ## 失败时返回 null 而不是抛
 *
 * 手环是**可选**外设：没连过手环的用户看到的应该是"去连接"，
 * 而不是整页 500。所以任何异常都静默降级成 null。
 */

import { currentDataSource } from '@/lib/data';

/** 与 `fn_materialize_daily_summary` 的默认时区保持一致 */
const TIMEZONE = 'Asia/Shanghai';

export interface BandTodaySnapshot {
  restingHr: number | null;
  sleepMinutes: number | null;
  battery: number | null;
}

interface DailyRow {
  resting_hr: number | null;
  sleep_min: number | null;
}

interface BatteryRow {
  value: Record<string, unknown> | null;
}

export async function getBandToday(): Promise<BandTodaySnapshot | null> {
  if (currentDataSource() === 'demo') return null;

  try {
    const { prisma } = await import('@ash/db');
    const { resolveUserId } = await import('@/lib/auth/session');
    const userId = await resolveUserId();
    if (!userId) return null;

    const [dailyRows, batteryRows] = await Promise.all([
      prisma.$queryRawUnsafe<DailyRow[]>(
        `SELECT resting_hr, sleep_min
           FROM daily_summary
          WHERE user_id = $1::bigint
            AND date = (now() AT TIME ZONE $2)::date
          LIMIT 1`,
        userId,
        TIMEZONE,
      ),
      prisma.$queryRawUnsafe<BatteryRow[]>(
        `SELECT value
           FROM health_sample
          WHERE user_id = $1::bigint
            AND metric = 'battery'
          ORDER BY ts DESC
          LIMIT 1`,
        userId,
      ),
    ]);

    const daily = dailyRows[0] ?? null;
    const rawBattery = batteryRows[0]?.value ?? null;
    /* battery 的 JSONB 形状有好几种历史写法，稳妥地逐个试 */
    const batteryCandidate =
      rawBattery == null
        ? null
        : typeof rawBattery.level === 'number'
          ? rawBattery.level
          : typeof rawBattery.value === 'number'
            ? rawBattery.value
            : typeof rawBattery.battery === 'number'
              ? rawBattery.battery
              : null;

    return {
      restingHr: daily?.resting_hr ?? null,
      sleepMinutes: daily?.sleep_min ?? null,
      /* 电量有时按 0–1 存，按 <1 判断换算成百分比 */
      battery:
        batteryCandidate == null
          ? null
          : batteryCandidate <= 1
            ? Math.round(batteryCandidate * 100)
            : Math.round(batteryCandidate),
    };
  } catch {
    return null;
  }
}
