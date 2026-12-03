/**
 * 手环页的**纯数据推导**：热量估算 + 睡眠结构折叠。
 *
 * ## 为什么单独成一个模块（而不是塞进页面或 API 路由）
 *
 * 桌面端与手机端都要显示同一组数字，而两端的数据通路完全不同：
 *  · 桌面：服务端组件直接查库；
 *  · 手机：`useApi('/api/mobile/band-view')`。
 *
 * 只要有一处"各算各的"，两端就会出现不同的小数点。所以推导逻辑只能有一个实现，
 * 两端都调它。本文件因此**不带 `'use client'`、不 import Prisma**——
 * 服务端能直接调，客户端拿到 JSON 后也能在需要时兜底重算。
 *
 * ## 热量为什么是估算的（必须留档）
 *
 * 实测 2026-11-04：`band_direct` 推送过的 metric 只有
 * sleep_stage / heart_rate / steps / battery / stress / spo2 —— **没有 calories**。
 * `daily_summary.calories_burned` 与 `active_calories` 也全为 NULL。
 * 也就是说手环**根本不提供热量**，页面上那个数字只能算出来。
 *
 * 估算口径（步行代谢当量，业界通行的简化式）：
 *   距离 = 步数 × 步幅(0.72 m)
 *   时长 = 距离 ÷ 步行速度(4.8 km/h)
 *   热量 = MET(3.0) × 体重(kg) × 时长(h)
 *
 * 这是**活动热量**（不含基础代谢 BMR）。用 69.7 kg 实测试算：
 * 913 步 → 29 千卡；2054 步 → 65；3196 步 → 101，量级与手环类设备一致。
 *
 * 因为它是推算值，界面上必须标"估算"，不能让它看起来像设备读数。
 */

/** 步行平均步幅（米）。成人 0.7–0.75 m 区间，取中值 */
const STRIDE_M = 0.72;
/** 步行平均速度（km/h）。中等步速 */
const WALK_KMH = 4.8;
/** 步行的代谢当量（MET）。3.0 = 平地中等步速走路 */
const WALK_MET = 3.0;
/** 缺体重时的兜底值（kg）。没有体重也让页面有数可显示，但会标"估算" */
const FALLBACK_WEIGHT_KG = 70;

export interface CalorieEstimate {
  /** 活动热量（千卡，已取整） */
  kcal: number;
  /** 体重是否用了兜底值（true 时页面应提示"设置体重后更准"） */
  weightFallback: boolean;
}

/**
 * 由步数与体重估算活动热量。
 *
 * 步数为 0 / 负数 / 非有限值 → 返回 0（不是 null）。
 * 为什么是 0 而不是 null：页面那一格要么有数要么"—"，
 * "今天还没动"和"数据缺失"在视觉上是两件事，先者更常见。
 */
export function estimateActiveKcal(
  steps: number | null | undefined,
  weightKg: number | null | undefined,
): CalorieEstimate {
  const s = typeof steps === 'number' && Number.isFinite(steps) && steps > 0 ? steps : 0;
  const hasWeight =
    typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg > 20 && weightKg < 400;
  const kg = hasWeight ? (weightKg as number) : FALLBACK_WEIGHT_KG;

  const km = (s * STRIDE_M) / 1000;
  const hours = km / WALK_KMH;
  const kcal = WALK_MET * kg * hours;

  return {
    kcal: Math.round(kcal),
    weightFallback: !hasWeight,
  };
}

/* ------------------------------------------------------------------ */
/* 睡眠结构（hypnogram）                                               */
/* ------------------------------------------------------------------ */

/** 睡眠阶段。0 = 清醒（画在最上面），3 = 深睡（最下面） */
export type SleepStageCode = 0 | 1 | 2 | 3;

export interface SleepSegment {
  /** 阶段 */
  stage: SleepStageCode;
  /** 持续分钟数 */
  minutes: number;
}

export interface SleepStructure {
  /** 按时间顺序的分段 */
  segments: SleepSegment[];
  /** 总时长（分钟） */
  totalMinutes: number;
  /** 各阶段合计（分钟） */
  byStage: Record<SleepStageCode, number>;
  /** 入睡 / 起床的钟点（HH:mm），拿不到 raw 时间时为 null */
  startLabel: string | null;
  endLabel: string | null;
  /** 是否只是"总时长"而没有分段（此时不该画结构图） */
  isFlat: boolean;
}

/** 数据库里 sleep_stage 的取值 → 阶段码。取值来自 `SELECT DISTINCT` 实测 */
const STAGE_MAP: Record<string, SleepStageCode> = {
  awake: 0,
  wake: 0,
  rem: 1,
  light: 2,
  deep: 3,
};

/** 相邻两个样本的间隔上限（分钟）。超过它视为"中间没采"，不连成一段 */
const MAX_GAP_MIN = 30;

/**
 * 画图时合并的短片段阈值（分钟）。
 *
 * ## 为什么必须合并
 *
 * 手环的 `sleep_stage` 是**按事件上报**的，一夜能有几十条样本。
 * 直接按样本折叠会得到 47 段、其中大量是 1～2 分钟的碎台阶，
 * 画出来是一条锯齿噪声 —— 看不出"深睡集中在几点"，反而比不画更糟。
 *
 * 3 分钟以下的片段在肉眼与临床意义上都无信息量（一个睡眠周期的
 * 最短稳定段也在 5 分钟以上），把它们并入相邻段是通行做法。
 */
const MIN_SEGMENT_MIN = 3;

/**
 * 把过短的片段并入前一段，减少锯齿。
 *
 * 只在**画图**时用。`foldSleepSegments` 的原始输出保留完整信息，
 * 阶段合计也从原始数据算 —— 合并只影响视觉，不影响统计口径。
 */
export function smoothSegments(
  segments: ReadonlyArray<SleepSegment>,
  minMinutes = MIN_SEGMENT_MIN,
): SleepSegment[] {
  const out: SleepSegment[] = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && seg.minutes < minMinutes) {
      /* 太短：并进上一段，不单独成台阶 */
      last.minutes += seg.minutes;
    } else {
      out.push({ stage: seg.stage, minutes: seg.minutes });
    }
  }
  return out;
}

/**
 * 把原始 `sleep_stage` 采样点折叠成连续分段。
 *
 * 输入按时间升序（服务端 SQL 已 `ORDER BY ts`）。一个样本本身只是一个"瞬时标签"，
 * 要画出横轴为时间的结构图，必须把"标签相同且相邻"的样本并成一段，
 * 段长 = 到下一个样本的间隔。
 *
 * 三个必须处理的现实情况：
 *  · 阶段值不认识（历史导入里有 `unspecified` 之类）→ 跳过，不要猜；
 *  · 相邻样本间隔过大（用户摘了手环）→ 断开，不能用一段长横线糊过去；
 *  · 只有一条样本 → 无法成段，`isFlat` 置 true，页面就不画图。
 */
export function foldSleepSegments(
  samples: ReadonlyArray<{ stage: string | null; ts: number }>,
): SleepStructure {
  const byStage: Record<SleepStageCode, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  const segments: SleepSegment[] = [];

  if (samples.length === 0) {
    return { segments, totalMinutes: 0, byStage, startLabel: null, endLabel: null, isFlat: true };
  }

  let prevStage: SleepStageCode | null = null;

  for (let i = 0; i < samples.length; i += 1) {
    const cur = samples[i];
    if (!cur) continue;
    const next = samples[i + 1];

    const code = cur.stage ? STAGE_MAP[cur.stage.trim().toLowerCase()] : undefined;
    if (code == null) continue;

    // 段长 = 到下一个样本的间隔；最后一个样本按 5 分钟算（采样间隔量级）
    let minutes = 0;
    if (next) {
      const gap = (next.ts - cur.ts) / 60_000;
      if (gap > 0 && gap <= MAX_GAP_MIN) minutes = gap;
    } else if (prevStage != null) {
      minutes = 5;
    }

    if (minutes <= 0) {
      prevStage = code;
      continue;
    }

    // 与上一段同阶段 → 合并（避免图上一堆碎台阶）
    const last = segments[segments.length - 1];
    if (last && last.stage === code) {
      last.minutes += minutes;
    } else {
      segments.push({ stage: code, minutes });
    }
    byStage[code] += minutes;
    prevStage = code;
  }

  const totalMinutes = segments.reduce((sum, s) => sum + s.minutes, 0);

  /* 钟点标签只在有足够分段时给，避免"只有一条样本"时显示一个假的入睡时间 */
  const firstSample = samples[0];
  const lastSample = samples[samples.length - 1];
  const firstTs = firstSample?.ts ?? 0;
  const lastTs = lastSample?.ts ?? 0;
  const hasRange = lastTs - firstTs > 60 * 60_000;
  const fmt = (t: number) => {
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  return {
    segments,
    totalMinutes: Math.round(totalMinutes),
    byStage,
    startLabel: hasRange ? fmt(firstTs) : null,
    endLabel: hasRange ? fmt(lastTs) : null,
    isFlat: segments.length < 4,
  };
}

/**
 * 只有总时长、没有分段时的兜底结构。
 *
 * 用途：`daily_summary.sleep_min` 有值但 `health_sample.sleep_stage` 没有分段
 * （实测今天就是这样：sleep_min 兜底 376 分钟，却攒不出有意义的阶段序列）。
 * 此时页面显示"6 小时 16 分"，但**不画结构图** —— 宁可少画，不可画假的。
 */
export function flatSleepStructure(totalMinutes: number): SleepStructure {
  return {
    segments: [],
    totalMinutes: Math.round(totalMinutes),
    byStage: { 0: 0, 1: 0, 2: 0, 3: 0 },
    startLabel: null,
    endLabel: null,
    isFlat: true,
  };
}

/* ------------------------------------------------------------------ */
/* 展示用的格式化                                                      */
/* ------------------------------------------------------------------ */

/**
 * 分钟数 → 「6h16」/「46m」。
 *
 * 为什么不做成「6 小时 16 分」：主卡上的数字要能和 52、15 这些两位数字并排，
 * 带空格和中文单位会撑宽到换行。中文完整写法留给副标题。
 */
export function shortDuration(totalMinutes: number | null | undefined): string | null {
  if (typeof totalMinutes !== 'number' || !Number.isFinite(totalMinutes) || totalMinutes <= 0) {
    return null;
  }
  const m = Math.round(totalMinutes);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h}h` : `${h}h${rest}`;
}

/** 分钟数 → 「6 小时 16 分」（副标题用） */
export function longDuration(totalMinutes: number | null | undefined): string | null {
  if (typeof totalMinutes !== 'number' || !Number.isFinite(totalMinutes) || totalMinutes <= 0) {
    return null;
  }
  const m = Math.round(totalMinutes);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} 分`;
  return rest === 0 ? `${h} 小时` : `${h} 小时 ${rest} 分`;
}

/**
 * 睡眠是否偏低（给主卡的"偏低/正常"标签）。
 *
 * 口径：成人推荐 7–9 小时（18 岁以上的通行区间）。
 * 返回 null 表示"没有数据"，返回 'low' / 'ok' / 'high' 供界面选措辞。
 */
export function sleepVerdict(totalMinutes: number | null | undefined): 'low' | 'ok' | 'high' | null {
  if (typeof totalMinutes !== 'number' || !Number.isFinite(totalMinutes) || totalMinutes <= 0) {
    return null;
  }
  if (totalMinutes < 7 * 60) return 'low';
  if (totalMinutes > 9 * 60) return 'high';
  return 'ok';
}
