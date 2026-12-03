/**
 * 手环页的**服务端数据组装**：一次查库，产出两端共用的 props。
 *
 * ## 为什么是"一次查库"而不是每格各自查
 *
 * 页面要显示 8 个数字（步数 / 热量 / 心率 / 睡眠 / 电量 / 血氧 / 压力 / 昨日步数），
 * 若每个数字一个查询，一次首屏就是 8 次往返。这里用
 * `Promise.all` 并发 + `$queryRawUnsafe` 单表多列，把往返压到 4 次以内。
 *
 * ## 为什么桌面端和手机端都调它
 *
 * 两端的数据通路不同（服务端直查 vs `/api/mobile/*`），但只要都调这个函数，
 * 数字就不可能不一致。手机端那份 API 路由只是把它包一层 JSON。
 *
 * ## 失败一律降级，不抛
 *
 * 手环是**可选外设**：没连过手环的用户看到的应该是"今天还没有手环数据"，
 * 而不是整页 500。所以每个查询都允许失败并降级为 null。
 */

import { currentDataSource } from '@/lib/data';
import {
  estimateActiveKcal,
  flatSleepStructure,
  foldSleepSegments,
  type SleepStageCode,
  type SleepStructure,
} from './band-derive';

/** 与 `fn_materialize_daily_summary` 的默认时区保持一致 */
const TIMEZONE = 'Asia/Shanghai';

/** 心率样本的时效窗口：与 `getPrismaLatestHeartRate` 默认值一致（24 小时） */
const HR_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface BandViewData {
  /** 数据源：demo 模式下整页走演示数据，这里只标出来供页面判断 */
  dataSource: string;
  /** 今日日期（ISO，Asia/Shanghai） */
  today: string;
  /** 「11 月 4 日 周三」 */
  todayLabel: string;

  /* ── 今日活动 ── */
  steps: number | null;
  stepsGoal: number;
  /** 活动热量（千卡，**估算值**——手环不推送热量，见 band-derive.ts 注释） */
  activeKcal: number | null;
  /** 热量估算时没有体重、用了兜底值 */
  kcalWeightFallback: boolean;
  /** 昨日步数（对比用） */
  yesterdaySteps: number | null;

  /* ── 当前心率 ── */
  heartRate: number | null;
  /** 「手环直连」/「设备桥」/「手机中继」 */
  heartRateSource: string | null;
  /** 心率样本距今多少分钟 */
  heartRateAgeMin: number | null;

  /* ── 睡眠 ── */
  sleep: SleepStructure;
  /** 睡眠总时长（分钟）。优先取分段合计，其次 daily_summary.sleep_min */
  sleepMinutes: number | null;
  /**
   * 设备实际上报过哪些睡眠阶段。
   *
   * 实测 2026-11-04：手环直连只上报 `deep` 与 `light` 两种
   * （deep 753 条 / light 607 条，**没有 rem、没有 awake**）。
   * 所以页面不能写死四格，否则 REM 和清醒永远显示 0 ——
   * 那不是"睡了 0 分钟 REM"，而是"设备没测"。这两种含义在医学上是两回事，
   * 混为一谈会让用户误以为自己的 REM 睡眠为零。
   */
  sleepStagesReported: SleepStageCode[];

  /* ── 其他体征 ── */
  restingHr: number | null;
  spo2: number | null;
  stress: number | null;
  battery: number | null;

  /* ── 设备 ── */
  /** 最近一次任何手环样本的入库时刻（epoch ms） */
  lastIngestAt: number | null;
  /** 最近一次入库距今多少分钟 */
  lastIngestAgeMin: number | null;
  /** 设备名（拿不到时 null，页面显示"手环"） */
  deviceName: string | null;

  /* ── 实时连接状态（客户端会覆盖） ── */
  /** 当前是否有活的 BLE 链路（服务端恒为 false，客户端 store 会覆盖） */
  connected: boolean;
}

/** 默认步数目标。与首页三环的口径一致 */
const DEFAULT_STEPS_GOAL = 8000;

interface DailyRow {
  date: Date | string | null;
  steps: number | null;
  resting_hr: number | null;
  sleep_min: number | null;
  spo2: number | null;
  stress: number | null;
}

interface SampleRow {
  metric: string;
  ts: Date;
  value: Record<string, unknown> | null;
  source?: string;
}

interface SleepRow {
  ts: Date;
  value: Record<string, unknown> | null;
}

/** 「11 月 4 日 周三」 */
function formatDayLabel(iso: string): string {
  const parts = iso.split('-').map(Number);
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  const dt = new Date(Date.UTC(y, m - 1, d));
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = WEEKDAYS[dt.getUTCDay()] ?? '';
  return `${m} 月 ${d} 日 ${wd}`;
}

/** 今天的 ISO 日期（Asia/Shanghai） */
function todayIso(): string {
  const now = new Date();
  const sh = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return sh.toISOString().slice(0, 10);
}

/**
 * 读**最近一条**代谢快照（而不是"今天那条"）。
 *
 * ## 为什么不复用 `readMetabolicSnapshot(userId, today)`
 *
 * 那个函数按 `@@unique([userId, date])` 精确查。快照只在代谢引擎跑过的
 * 那几天存在（实测本机只有 11-02 / 10-31 / 10-16 三条），所以按"今天"
 * 查几乎必然查不到，然后静默退回步数估算 —— 表现为"活动消耗永远是 50"，
 * 而引擎其实算出了 1,349（2026-11-05 实测踩到）。
 *
 * 快照描述的是"这个人的代谢水平"，几天前的依然有效：每天重算只是为了让
 * 它跟上体重变化，不是让它隔天作废。
 *
 * 这里直接查表取 `ORDER BY date DESC LIMIT 1`。读失败返回 null，
 * 调用方退回步数估算。
 */
async function readLatestMetabolicSnapshot(userId: number) {
  const { prisma } = await import('@ash/db');
  const row = await prisma.metabolicSnapshot.findFirst({
    where: { userId: BigInt(userId) },
    orderBy: { date: 'desc' },
  });
  if (!row) return null;

  /*
   * 优先用 payload（引擎把完整结论存进去了）；旧版本 payload 结构不全时
   * 按列重建 —— 宁可用列里的数，也不要把错值扔给上层。
   */
  const payload = row.payload as
    | { adaptedBmrKcal?: number; formulaBmrKcal?: number; activityFactor?: number; avgExerciseNetKcal?: number }
    | null;
  if (payload && typeof payload === 'object' && typeof payload.adaptedBmrKcal === 'number') {
    return {
      adaptedBmrKcal: payload.adaptedBmrKcal,
      formulaBmrKcal: payload.formulaBmrKcal ?? row.formulaBmrKcal,
      activityFactor: payload.activityFactor ?? row.activityFactor,
      avgExerciseNetKcal: payload.avgExerciseNetKcal ?? 0,
    };
  }

  return {
    adaptedBmrKcal: row.adaptedBmrKcal,
    formulaBmrKcal: row.formulaBmrKcal,
    activityFactor: row.activityFactor,
    avgExerciseNetKcal: 0,
  };
}

/** 从 JSONB `value` 里稳妥地取一个数（历史写法有好几种） */
function numFrom(value: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (!value) return null;
  for (const k of keys) {
    const v = value[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

/** 空状态：任何异常都退到这里，页面渲染「今天还没有手环数据」 */
export function emptyBandView(today = todayIso()): BandViewData {
  return {
    dataSource: currentDataSource(),
    today,
    todayLabel: formatDayLabel(today),
    steps: null,
    stepsGoal: DEFAULT_STEPS_GOAL,
    activeKcal: null,
    kcalWeightFallback: false,
    yesterdaySteps: null,
    heartRate: null,
    heartRateSource: null,
    heartRateAgeMin: null,
    sleep: flatSleepStructure(0),
    sleepStagesReported: [],
    sleepMinutes: null,
    restingHr: null,
    spo2: null,
    stress: null,
    battery: null,
    lastIngestAt: null,
    lastIngestAgeMin: null,
    deviceName: null,
    connected: false,
  };
}

/**
 * 组装手环页数据。
 *
 * 演示模式返回 `emptyBandView()` —— 演示数据里没有手环这一层，
 * 与其编一份假的步数心率（会让"手环没连"这件事失去意义），不如如实显示空态。
 */
export async function loadBandView(): Promise<BandViewData> {
  const today = todayIso();

  if (currentDataSource() === 'demo') {
    return emptyBandView(today);
  }

  try {
    const { prisma } = await import('@ash/db');
    const { resolveUserId } = await import('@/lib/auth/session');
    const userId = await resolveUserId();
    if (!userId) return emptyBandView(today);

    const hrSince = new Date(Date.now() - HR_WINDOW_MS);
    /*
     * 睡眠分段的取数窗口：**3 天**。
     *
     * 看起来宽，但这是唯一稳定的口径：
     *
     *  · "最近 20 小时" —— 晚上打开 App 时昨晚 23:41 已过去 21 小时，
     *    掉出窗口，睡眠整块空白；早上打开又刚好。同一页早晚不一样。
     *  · "30 小时" —— 今天 15:49 打开时，昨晚的数据距今 31 小时，
     *    同样掉出（2026-11-05 实测踩到，库里明明有 821 条却显示「—」）。
     *
     * 放宽到 3 天不会把几晚混成一段：`foldSleepSegments` 内部按
     * `MAX_GAP_MIN`（30 分钟）切断，相邻两晚之间必然隔着十几个小时，
     * 一定切成独立分段。多取的历史分段再由下方的 `latestNight` 过滤只留最近一夜。
     */
    const sleepSince = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const uid = userId as unknown as bigint;

    const [dailyRows, yesterdayRows, hrRows, batteryRows, sleepRows, weightRows, lastRows] =
      await Promise.all([
        /*
         * 今日汇总：**今天没有就退回最近有数据的那天**。
         *
         * 为什么不能只查今天：手环不是每小时都同步。早上打开 App 时今天
         * 一条数据都没有，页面就会显示「— 步 / — 千卡」两个大破折号占满
         * 首屏 —— 读起来像页面坏了，而不是"今天还没走"。
         *
         * 退回最近一天并把日期标出来，信息是"最近一次记录"而不是谎言；
         * `todayLabel` 会带上那天的真实日期，用户看得出它不是今天。
         */
        prisma.$queryRawUnsafe<DailyRow[]>(
          `SELECT date, steps, resting_hr, sleep_min, spo2, stress
             FROM daily_summary
            WHERE user_id = $1::bigint
              AND steps IS NOT NULL
            ORDER BY date DESC
            LIMIT 1`,
          uid,
        ),
        /*
         * 昨日步数：相对**实际显示的那一天**的前一天，不是相对今天。
         *
         * 今天还没同步时页面会退回昨天显示，那时"昨日"若按今天算，
         * 取到的就是被显示的那一天本身 —— 页面上出现
         * 「1,199 步」和「昨日 1,199步」两个相同的数字，
         * 读起来像重复渲染（2026-11-05 实测踩到）。
         *
         * 用 `date < (daily 的日期)` 取紧邻的前一条，两种情形都对：
         * 数据是今天 → 取到昨天；数据是昨天 → 取到前天。
         */
        prisma.$queryRawUnsafe<DailyRow[]>(
          `SELECT date, steps FROM daily_summary
            WHERE user_id = $1::bigint
              AND steps IS NOT NULL
              AND date < (
                SELECT COALESCE(MAX(date), (now() AT TIME ZONE $2)::date)
                  FROM daily_summary
                 WHERE user_id = $1::bigint AND steps IS NOT NULL
              )
            ORDER BY date DESC
            LIMIT 1`,
          uid,
          TIMEZONE,
        ),
        /* 当前心率：三个"当前"来源里最新的那条 */
        prisma.$queryRawUnsafe<SampleRow[]>(
          `SELECT metric, ts, value, source
             FROM health_sample
            WHERE user_id = $1::bigint
              AND metric = 'heart_rate'
              AND source IN ('band_direct', 'band_live', 'phone_relay')
              AND ts >= $2
            ORDER BY ts DESC
            LIMIT 1`,
          uid,
          hrSince,
        ),
        /* 电量：只有原始样本有 */
        prisma.$queryRawUnsafe<SampleRow[]>(
          `SELECT metric, ts, value
             FROM health_sample
            WHERE user_id = $1::bigint
              AND metric = 'battery'
            ORDER BY ts DESC
            LIMIT 1`,
          uid,
        ),
        /* 睡眠分段原始样本（按时间升序交给纯函数折叠） */
        prisma.$queryRawUnsafe<SleepRow[]>(
          `SELECT ts, value
             FROM health_sample
            WHERE user_id = $1::bigint
              AND metric = 'sleep_stage'
              AND ts >= $2
            ORDER BY ts ASC
            LIMIT 2000`,
          uid,
          sleepSince,
        ),
        /* 最新体重（热量估算要用） */
        prisma.$queryRawUnsafe<{ weight_kg: number | null }[]>(
          `SELECT weight_kg FROM body_measurement
            WHERE user_id = $1::bigint AND weight_kg IS NOT NULL
            ORDER BY date DESC LIMIT 1`,
          uid,
        ),
        /* 最近一次任何手环样本（算"上次同步"） */
        prisma.$queryRawUnsafe<{ ts: Date | null; device_id: string | null }[]>(
          `SELECT ts, device_id FROM health_sample
            WHERE user_id = $1::bigint
              AND source IN ('band_direct', 'band_live', 'phone_relay')
            ORDER BY ts DESC LIMIT 1`,
          uid,
        ),
      ]);

    const daily = dailyRows[0] ?? null;
    const yesterday = yesterdayRows[0] ?? null;
    /*
     * 实际显示的是哪一天。daily 是"最近有步数的那天"（可能不是今天），
     * 日期标签要用它，否则会把昨天的步数冒充成今天的。
     * `date` 列经 $queryRawUnsafe 读回来可能是 Date（pg 驱动）也可能是字符串
     * （某些路径下按 `date` 类型原样返回），两种都要接。
     */
    const dailyDayIso = daily?.date
      ? daily.date instanceof Date
        ? daily.date.toISOString().slice(0, 10)
        : String(daily.date).slice(0, 10)
      : null;

    /* ── 心率 ── */
    const hrSample = hrRows[0] ?? null;
    const heartRate = hrSample ? numFrom(hrSample.value, 'v', 'bpm', 'value') : null;
    const heartRateAgeMin = hrSample
      ? Math.max(0, Math.round((Date.now() - hrSample.ts.getTime()) / 60_000))
      : null;

    /* ── 电量（JSONB 形状有好几种历史写法） ── */
    const rawBattery = batteryRows[0]?.value ?? null;
    const batteryNum = numFrom(rawBattery, 'v', 'level', 'value', 'battery', 'percent');
    const battery =
      batteryNum == null ? null : batteryNum <= 1 ? Math.round(batteryNum * 100) : Math.round(batteryNum);

    /* ── 血氧 / 压力：稀疏指标，不走 daily_summary（实测那里常年 NULL） ── */
    const spo2Rows = await prisma.$queryRawUnsafe<SampleRow[]>(
      `SELECT metric, ts, value FROM health_sample
        WHERE user_id = $1::bigint AND metric = 'spo2'
        ORDER BY ts DESC LIMIT 1`,
      uid,
    );
    const stressRows = await prisma.$queryRawUnsafe<SampleRow[]>(
      `SELECT metric, ts, value FROM health_sample
        WHERE user_id = $1::bigint AND metric = 'stress'
        ORDER BY ts DESC LIMIT 1`,
      uid,
    );
    const spo2 = numFrom(spo2Rows[0]?.value ?? null, 'spo2', 'v', 'value');
    const stress = numFrom(stressRows[0]?.value ?? null, 'stress', 'v', 'value');

    /* ── 睡眠 ── */
    const rawSleepSamples = sleepRows
      .map((r) => {
        const stage =
          typeof r.value?.stage === 'string'
            ? (r.value.stage as string)
            : typeof r.value?.value === 'string'
              ? (r.value.value as string)
              : null;
        return { stage, ts: r.ts.getTime() };
      })
      .filter((s) => s.stage != null);

    /*
     * 选出**要显示的那一次睡眠会话**，而不是"最近一条样本所在的那段"。
     *
     * ## 为什么要分"会话"而不是直接截取最近 N 小时
     *
     * 取数窗口 3 天里会有好几段睡眠，一起交给 `foldSleepSegments`
     * 会把几段加起来：横轴画成「20:37 ~ 14:08」跨 17 小时的怪图，
     * 时长也虚高（2026-11-05 实测显示 7h42，而那一觉只有 5h32）。
     *
     * 实测的睡眠段与段间间隔（上海时间）：
     *
     *   11-04 23:41–08:40  夜睡(440min)  ← 段内最大清醒间隔 104 分钟
     *   11-04 20:37–21:56  小睡( 79min)  ← 距上一段 717 分钟
     *   11-05 03:02–08:34  夜睡(332min)  ← 距上一段 306 分钟
     *   11-05 13:22–14:08  午睡( 46min)  ← 距上一段 288 分钟
     *
     * 所以"会话"分界取 180 分钟（3 小时）：必须大于段内最大清醒间隔
     * （104 分钟），又要小于最小段间隔（288 分钟）。踩过的错值：
     *  · 30 分钟 → 小于 104，一觉被劈成两半（364 vs 实际 440）
     *  · 90 分钟 → 仍然小于 104，整夜被切掉只剩午睡 51 分钟
     *
     * ## 为什么要跳过短会话
     *
     * 按"最近一段"取，2026-11-05 下午打开 App 时最近一段是 **46 分钟的午睡**
     * （13:22–14:08），页面标题写着「昨夜睡眠」却只显示 46 分钟 ——
     * 用户看到的就是"睡眠不对"。
     *
     * 所以从最近往前找**第一个时长 ≥ `MIN_SESSION_MINUTES` 的会话**，
     * 优先显示真正的主睡眠。短于该值的（午睡/打盹）跳过。
     * 全部都不够长时才退回最近的那段（总比空白好）。
     */
    const SLEEP_SESSION_GAP_MS = 180 * 60 * 1000;
    /**
     * 认定"主睡眠"的最短跨度：**90 分钟**。
     *
     * 实测（2026-11-05）：夜睡跨度 332 分钟，午睡跨度仅 46 分钟。
     * 90 分钟能把两者稳定分开，又不会误伤一段较短的正常小睡。
     *
     * ⚠️ 别调回 45：那次刚好让 46 分钟的午睡过线，页面「昨夜睡眠」
     * 显示成了 51 分钟 —— 用户看到的就是"睡眠不对"。
     */
    const MIN_SESSION_MINUTES = 90;

    /* 先按 3 小时间隔把样本切成若干会话（升序） */
    const allSamples = [...rawSleepSamples].sort((a, b) => a.ts - b.ts);
    const sessions: Array<typeof allSamples> = [];
    for (const sample of allSamples) {
      const cur = sessions[sessions.length - 1];
      const prevTs = cur?.[cur.length - 1]?.ts;
      if (!cur || prevTs == null || sample.ts - prevTs > SLEEP_SESSION_GAP_MS) {
        sessions.push([sample]);
      } else {
        cur.push(sample);
      }
    }

    /*
     * 从最近往前找第一个够长的会话。
     * 用 `spanMinutes`（首末样本跨度）而不是样本条数判断 —— 条数会受
     * 采样间隔影响，跨度才是用户感知的"睡了多久"。
     */
    let chosen: typeof allSamples | null = null;
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      const s = sessions[i]!;
      const spanMin = s.length >= 2 ? (s[s.length - 1]!.ts - s[0]!.ts) / 60_000 : 0;
      if (spanMin >= MIN_SESSION_MINUTES) {
        chosen = s;
        break;
      }
    }
    /* 都不够长（比如只有几个零散样本）→ 退回最近那段，别显示空白 */
    if (!chosen && sessions.length > 0) chosen = sessions[sessions.length - 1]!;

    const sleepSamples = chosen ?? [];

    const folded = foldSleepSegments(sleepSamples);

    /*
     * 设备实际上报过哪些阶段（从折叠后的分段反推）。
     * 手环直连实测只有 deep / light，所以页面只画这两格 ——
     * REM 恒为 0 不代表"没睡 REM"，而是"设备没测"，两者不能混。
     */
    const sleepStagesReported = Array.from(
      new Set(folded.segments.map((s) => s.stage)),
    ).sort((a, b) => a - b) as SleepStageCode[];
    /* 分段合计优先；攒不出分段时回退到 daily_summary.sleep_min */
    const sleepMinutes =
      folded.totalMinutes > 0 ? folded.totalMinutes : (daily?.sleep_min ?? null);
    const sleep =
      folded.totalMinutes > 0 ? folded : flatSleepStructure(sleepMinutes ?? 0);

    /* ── 两步数 / 热量 ── */
    const steps = daily?.steps ?? null;
    const weightKg = weightRows[0]?.weight_kg ?? null;
    /*
     * 活动消耗：**优先用代谢引擎的实测口径**，拿不到才退回步数估算。
     *
     * ## 为什么要用引擎，而不是"步数 × 体重 × 距离"
     *
     * 步数公式只能表达"你走了多少"，而活动消耗至少还取决于：
     *  · 基础代谢水平（年龄/性别/身高/瘦体重，同一步数下差异能有 20%）
     *  · 非步行类活动（力量训练、骑车、爬楼 —— 这些不产生步数但很耗能）
     *  · 运动记录的实测热量（`exercise.calories`，走的是手环/心率带的口径）
     *  · 你的真实代谢适应（长期热量缺口会让 TDEE 下移）
     *
     * 项目里已有 `lib/metabolism` 在做这些：它用能量守恒
     * （`实测总消耗 = 平均摄入 − 体重趋势 × 7700`）反推真实 TDEE，
     * 再用步数推出的活动系数剥离出基础代谢。
     * 那个数已经是"你自己的"，直接复用它，不再另算一套。
     *
     * ## 活动消耗 = TDEE − BMR
     *
     * `tdee` 是全天总消耗（BMR + 所有活动），减掉基础代谢剩下的
     * 就是"今天因为活动额外消耗的部分"—— 手环上「活动消耗」正是这个口径。
     *
     * 引擎的 BMR 有两个来源：标定过的 `adaptedBmrKcal`（更贴合本人）
     * 优先，否则用公式值 `formulaBmrKcal`。
     */
    let kcal = estimateActiveKcal(steps, weightKg);
    try {
      const { readMetabolicSnapshot } = await import('@/lib/metabolism/daily');
      /*
       * 用**最近一条**快照，不是"今天那条"。
       *
       * `readMetabolicSnapshot(userId, today)` 是按精确日期查的，而快照只在
       * 代谢引擎跑过的那几天存在（实测只有 11-02 / 10-31 / 10-16）。
       * 按今天查 → 查不到 → 静默退回步数估算，页面上的活动消耗永远是那个
       * 粗糙值（50 kcal），而引擎明明算出了 1,349 kcal（2026-11-05 实测踩到）。
       *
       * 快照反映的是"这个人的代谢水平"，几天前的数据依然有效 ——
       * 每天重算一次是为了跟上体重变化，不是为了让它隔天失效。
       */
      const snap = await readLatestMetabolicSnapshot(userId);
      if (snap) {
        /*
         * 全天总消耗 = 个性化 BMR × 活动系数 + 运动净消耗
         *
         * 这与引擎内部 `tdee` 的口径一致（`effectiveExpenditure`
         * = measuredExpenditure ?? adaptedBmr × activityFactor），
         * 但这里要的是**可分解的活动部分**，所以自己算：
         *
         *   活动消耗 = 总消耗 − 基础代谢
         *
         * 也就是"除了躺着不动之外，因为活动多烧掉的那部分"，
         * 正是手环上「活动消耗」的口径。
         */
        const bmr = snap.adaptedBmrKcal > 0 ? snap.adaptedBmrKcal : snap.formulaBmrKcal;
        /*
         * 活动消耗 = BMR × (**今天的**活动系数 − 1)
         *
         * ## 为什么不能直接用快照里的 activityFactor
         *
         * 那是**校准窗口内的日均**系数（等于你自填档位 1.725 或 28 天平均
         * 步数推出来的值），代表"你平时的活动水平"。拿它乘今天，
         * 就意味着"今天走了 1,199 步也算 1,349 kcal 活动消耗" ——
         * 1,199 步烧不掉 1,349 千卡，这是物理上不成立的
         * （2026-11-05 实测踩到，页面显示 1,199 步 / 1,349 千卡）。
         *
         * ## 用**当天步数**推当天的系数
         *
         * `packages/core/metabolism/constants.ts` 里已经有这条口径：
         *
         *   活动系数 = 1.2 + 0.03 × (千步)
         *   钳制区间 [1.2, 1.7]
         *
         * 1.2 = 完全久坐（除基础代谢外无额外活动），
         * 每 1000 步约 +0.03。它把"今天到底有多活跃"如实体现在数字里，
         * 而不是套用一个平均值。
         *
         * 系数来源标注为 `steps`（与引擎的 `activityFactorSource` 语义一致），
         * 便于日后对照。
         */
        const STEP_ACTIVITY_SLOPE = 0.03;
        const STEP_ACTIVITY_MIN = 1.2;
        const STEP_ACTIVITY_MAX = 1.7;
        const dayFactor =
          steps == null
            ? null
            : Math.min(
                STEP_ACTIVITY_MAX,
                Math.max(STEP_ACTIVITY_MIN, STEP_ACTIVITY_MIN + (STEP_ACTIVITY_SLOPE * steps) / 1000),
              );
        const activityKcal =
          dayFactor == null ? null : bmr * (dayFactor - 1) + (snap.avgExerciseNetKcal ?? 0);
        /*
         * 只接受合理区间：活动消耗不可能为负，也不该超过基础代谢的 3 倍
         * （那是跑马拉松的量级）。超出就说明这个数本身不可信，
         * 退回步数估算更稳妥。
         */
        if (
          activityKcal != null &&
          Number.isFinite(activityKcal) &&
          activityKcal >= 0 &&
          activityKcal <= bmr * 3
        ) {
          kcal = { kcal: Math.round(activityKcal), weightFallback: false };
        }
      }
    } catch {
      /* 引擎没跑过 → 保持步数估算，不阻断页面 */
    }

    /* ── 上次入库 ── */
    const lastRow = lastRows[0] ?? null;
    const lastIngestAt = lastRow?.ts ? lastRow.ts.getTime() : null;
    const lastIngestAgeMin =
      lastIngestAt != null ? Math.max(0, Math.round((Date.now() - lastIngestAt) / 60_000)) : null;

    /* 心率来源中文名。这里只认三个"当前"来源，与 live-source.ts 保持一致 */
    const SOURCE_LABELS: Record<string, string> = {
      band_direct: '手环直连',
      band_live: '设备桥',
      phone_relay: '手机中继',
    };
    const heartRateSource = hrSample ? (SOURCE_LABELS[hrSample.source ?? ''] ?? null) : null;

    return {
      dataSource: currentDataSource(),
      today,
      /*
       * 日期标签跟着**实际取到数据的那天**走，不是死写今天。
       *
       * 今天还没同步时页面会退回最近一天（见上面 daily 的查询），
       * 那时如果这里仍写"11 月 5 日"，就等于把昨天的 1,199 步
       * 冒充成今天的 —— 用户会以为今天走了 1,199 步。
       * 显示真实日期，一眼就能看出"这是昨天的数"。
       */
      todayLabel: formatDayLabel(dailyDayIso ?? today),
      steps,
      stepsGoal: DEFAULT_STEPS_GOAL,
      /* 热量永远是估算值；步数为 0 时给 0（"今天还没动"是有效信息） */
      activeKcal: steps == null ? null : kcal.kcal,
      kcalWeightFallback: kcal.weightFallback,
      yesterdaySteps: yesterday?.steps ?? null,
      heartRate,
      heartRateSource,
      heartRateAgeMin,
      sleep,
      sleepMinutes,
      sleepStagesReported,
      restingHr: daily?.resting_hr ?? null,
      /*
       * 血氧/压力优先用 daily_summary（若有），否则用 health_sample 最新样本。
       * 实测 daily_summary 这两列常年 NULL，所以实际总是走后者。
       */
      spo2: daily?.spo2 ?? spo2,
      stress: daily?.stress ?? stress,
      battery,
      lastIngestAt,
      lastIngestAgeMin,
      deviceName: lastRow?.device_id ?? null,
      connected: false,
    };
  } catch (err) {
    /* 手环是可选外设：任何失败都退化成空态，不让整页 500 */
    console.warn('[band] 读取手环数据失败，页面显示空态：', err);
    return emptyBandView(today);
  }
}
