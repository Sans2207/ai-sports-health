'use client';

/**
 * 手环今日数据（`/band` 页面）。
 *
 * ## 为什么需要这张卡
 *
 * 之前 App 里能"同步"手环数据，但**没有任何地方能把结果读出来看** ——
 * 数据进了 `health_sample` / `daily_summary`，界面却只有连接状态和实时心率。
 * 用户会合理地以为"同步没成功"。
 *
 * 这张卡把今天的数据摊开：步数 / 静息心率 / 睡眠 / 血氧 / 压力 / 电量。
 *
 * ## 数据来源分两层（这点很重要）
 *
 * 1. `daily_summary` 今天的汇总行 —— 步数、静息心率、睡眠这类**连续**数据
 * 2. `health_sample` 里各指标的**最新一条样本** —— 血氧/压力是**稀疏事件**，
 *    用户可能三天才测一次，那今天的汇总行里就是空的；
 *    只看汇总会让人误以为"数据丢了"。
 *
 * 所以界面上血氧/压力优先取当天汇总，当天没有就退回最新样本并标注日期。
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Badge, Card, CardHeader, NumberStat } from '@ash/ui';

import { getServerBase } from '@/lib/band/server-base';
import { directStatusStore } from '@/lib/band/direct-status';
import { formatKcal } from '@/lib/utils';

/** `/api/health/today` 的返回形状 */
interface TodayPayload {
  dataSource: 'db' | 'demo' | 'error';
  timezone?: string;
  error?: string;
  daily: {
    day: string;
    steps: number | null;
    resting_hr: number | null;
    sleep_min: number | null;
    spo2: number | null;
    stress: number | null;
    stand_count: number | null;
  } | null;
  latest: Record<string, { value: number | string | null; ts: number | null }>;
  /**
   * 睡眠兜底：`daily.sleep_min` 只从 Mi Fitness 的 `daily.sleep` 汇总，
   * 不看直连写入的 `sleep_stage`。当天汇总没有睡眠时用这条。
   */
  sleepFallback: { day: string; minutes: number } | null;
  serverTime?: number;
}

/**
 * 解析后端地址。
 *
 * 三种情况都要照顾：
 *  - 网页端（同源）：返回空串，用相对路径 `/api/...`
 *  - App 里设置了通用服务器基址：用它
 *  - App 里只配了「手环直连」的地址：退回用它
 *    （用户往往只填了这一处，不该因为没配另一处就看不到数据）
 */
function resolveApiBase(): string {
  const fromSettings = getServerBase();
  if (fromSettings) return fromSettings;
  try {
    const direct = window.localStorage.getItem('ash.band.direct.server');
    const v = (direct ?? '').trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(v)) return v;
  } catch {
    /* localStorage 不可用（隐私模式）：退回同源相对路径 */
  }
  return '';
}

/** 「几分钟前」的人话，超过一天就给日期 */
function agoText(ts: number | null): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 0) return '刚刚';
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = new Date(ts);
  return `${day.getMonth() + 1}/${day.getDate()}`;
}

/** 睡眠分钟数 → 「7 小时 32 分」 */
function sleepText(min: number | null): string {
  if (min == null || min <= 0) return '—';
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}小时${m}分` : `${m}分`;
}

/** `2026-10-28` → `10/28`（标签里放全日期太长） */
function shortDate(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return `${Number(m[2])}/${Number(m[3])}`;
}

export function BandTodayCard() {
  const [data, setData] = useState<TodayPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const base = resolveApiBase();
      const res = await fetch(`${base}/api/health/today`, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { data?: TodayPayload };
      setData(json.data ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // 兜底轮询：与自动同步的节奏一致（每 60 秒）
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  /*
   * 同步一结束就立刻重拉一次。
   *
   * 为什么不能只靠上面那个 60 秒轮询：用户点完「一键同步手环」，
   * 数据其实已经入库了，但卡片最多要等 60 秒才变 —— 这 60 秒里用户会怀疑
   * "到底传成功没有"，于是又点一次同步。白等一轮，还重复拉了一次手环数据。
   *
   * 订阅直连状态里"最近成功时刻"，一变就重拉，肉眼上就是"点完立刻有数"。
   */
  const lastOkAt = useSyncExternalStore(
    directStatusStore.subscribe,
    () => directStatusStore.get().lastOkAt,
    () => null,
  );

  useEffect(() => {
    if (lastOkAt === null) return;
    void load();
  }, [lastOkAt, load]);

  const daily = data?.daily ?? null;
  const latest = data?.latest ?? {};

  /** 血氧/压力：当天汇总优先，没有就退回最新一条样本 */
  const spo2 = daily?.spo2 ?? (typeof latest.spo2?.value === 'number' ? latest.spo2.value : null);
  const stress =
    daily?.stress ?? (typeof latest.stress?.value === 'number' ? latest.stress.value : null);
  const battery =
    typeof latest.battery?.value === 'number' ? latest.battery.value : null;
  const sleepStage =
    typeof latest.sleep_stage?.value === 'string' ? latest.sleep_stage.value : null;

  const nothing =
    !daily && Object.keys(latest).length === 0 && data?.dataSource !== 'error';

  return (
    <Card className="p-4">
      <CardHeader
        title="今日数据"
        badge={
          data?.dataSource === 'demo' ? (
            <Badge tone="neutral">演示模式</Badge>
          ) : error || data?.dataSource === 'error' ? (
            <Badge tone="kcal">读取失败</Badge>
          ) : (
            <Badge tone="intake">已入库</Badge>
          )
        }
      />

      {error || data?.dataSource === 'error' ? (
        <p className="mt-3 text-100 text-kcal">读取失败：{error ?? data?.error ?? '未知错误'}</p>
      ) : loading ? (
        <p className="mt-3 text-100 text-ink-3">读取中…</p>
      ) : nothing ? (
        <p className="mt-3 text-100 text-ink-3">还没有数据</p>
      ) : (
        <>
          {/* ---- 今日汇总（连续型指标）---- */}
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <NumberStat
              label="今日步数"
              /* 与 `/band` 同一个坑：`NumberStat` 内部不做千分位，
                 8000 步会渲染成裸 `8000`，和同屏其他分组数字不一致。 */
              value={daily?.steps != null ? formatKcal(daily.steps) : '—'}
              unit="步"
              size="sm"
            />
            <NumberStat
              label="静息心率"
              value={daily?.resting_hr ?? (typeof latest.heart_rate?.value === 'number' ? latest.heart_rate.value : '—')}
              unit="次/分"
              size="sm"
            />
            {/*
              睡眠优先用当天汇总（Mi Fitness 的权威值）；
              没有就退回直连 sleep_stage 数出来的最近一天，并在下面标注是哪天 ——
              不标注的话用户会以为那就是昨晚的睡眠。
            */}
            <NumberStat
              label={
                daily?.sleep_min != null
                  ? '睡眠'
                  : data?.sleepFallback
                    ? `睡眠（${shortDate(data.sleepFallback.day)}）`
                    : '睡眠'
              }
              value={sleepText(daily?.sleep_min ?? data?.sleepFallback?.minutes ?? null)}
              size="sm"
            />
            <NumberStat
              label="电量"
              value={battery ?? '—'}
              unit="%"
              size="sm"
            />
          </div>

          {/* ---- 稀疏指标（血氧/压力）---- */}
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div className="rounded-md border border-line p-3">
              <div className="text-75 text-ink-3">血氧</div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-200 font-semibold">{spo2 ?? '—'}</span>
                {spo2 != null ? <span className="text-75 text-ink-3">%</span> : null}
              </div>
              <div className="mt-0.5 text-nano text-ink-3">
                {daily?.spo2 != null
                  ? '今日汇总'
                  : latest.spo2?.ts
                    ? `最新样本 · ${agoText(latest.spo2.ts)}`
                    : '暂无记录'}
              </div>
            </div>

            <div className="rounded-md border border-line p-3">
              <div className="text-75 text-ink-3">压力</div>
              <div className="mt-1 flex items-baseline gap-1">
                <span className="text-200 font-semibold">{stress ?? '—'}</span>
                {stress != null ? <span className="text-75 text-ink-3">分</span> : null}
              </div>
              <div className="mt-0.5 text-nano text-ink-3">
                {daily?.stress != null
                  ? '今日汇总'
                  : latest.stress?.ts
                    ? `最新样本 · ${agoText(latest.stress.ts)}`
                    : '暂无记录'}
              </div>
            </div>
          </div>

          {/* ---- 睡眠分期 / 数据口径 ---- */}
          <p className="mt-3 text-nano text-ink-3">
            {sleepStage ? `睡眠分期 ${sleepStage} · ` : ''}
            {daily?.day ?? ''}
          </p>
        </>
      )}
    </Card>
  );
}