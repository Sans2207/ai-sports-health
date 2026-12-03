/**
 * 运动页（本地 App · 2026-11 改版 v3）
 *
 * ## 这一页现在只有 60 行 —— 这是改版的核心成果
 *
 * 改版前它是 418 行：**逐行照抄**产品 `app/(app)/workouts/page.tsx` 的 JSX，
 * 外加一整套本地派生（`sumZones` / `weekStats` / `buildLoadSeries` / `calcAcwr` /
 * `zoneTotal` / `topZones` …）。
 *
 * 那套做法有个必然会烂的结局：产品页每改一次版面，这里就要重抄一遍。
 * 事实也是如此 —— 改版后产品页从 180 行 JSX 变成「查库 → 摊平 props →
 * 渲染 `<WorkoutsOverviewView>`」三件事，而这份文件如果继续照抄，
 * 抄到的是**改版前**那一版（三环卡 / 四格 / 心率区间 / DeviceRow），
 * 与产品页已经是两个不同的界面了。
 *
 * 现在改成：产品页和这一页**渲染同一个组件**，数据从接口来。
 *
 * ```
 *   产品：  getDashboardData() ─┐
 *                              ├→ <WorkoutsOverviewView {...props} />
 *   手机：  /api/mobile/workouts-view ─┘
 * ```
 *
 * 界面、派生、文案全部只有一份。手机端剩下的差异只有三类（与 `today.tsx`
 * 同一条约定）：① 取数方式、② 加载/错误态、③ 注释。
 *
 * ## 派生在哪
 *
 * `groupMuscleLoad()` 与 `normalizeTodayPlan()` 来自
 * `features/workouts/overview-props.ts`，产品页调的是**同一个函数**。
 *
 * 这条尤其重要：改版过程中真的踩到过 —— 桌面按「组数」算肌群占比
 * （腿 80% / 背 10% / 核心 10%），而接口若按「容量」算（腿 94% / 背 6%），
 * 同一周的数据在两个屏幕上显示两个答案。所以派生必须在 web 侧唯一实现。
 *
 * ## `aside` 为什么不传
 *
 * 产品页右栏放的是 3D 肌肉人形图，在视图组件里是 `hidden lg:block`。
 * 手机上没有 `lg` 断点，本来就不显示，所以这里不传、也不需要
 * `MuscleMapCardLazy`（少一个 Three.js 依赖进包）。
 */

import { Reveal } from '@ash/ui';
import { weekStartOf } from '@ash/core/training/index';
import { WorkoutsOverviewView } from '@/features/workouts/workouts-overview-view';
import { groupMuscleLoad, normalizeTodayPlan } from '@/features/workouts/overview-props';
import type { BandLiveState } from '@/features/band/band-snapshot-data';
import type { ActivityRingSpec } from '@/features/dashboard/activity-rings';
import type { WorkoutSnapshot } from '@ash/ai';
import { apiGet } from '../lib/api';
import { useApi } from '../lib/use-api';

/* ------------------------------------------------------------------ */
/* payload 形状（本地再写一遍，不 import web 侧类型，原因见 today.tsx）    */
/* ------------------------------------------------------------------ */

/** 与 `lib/views/today.ts` 的 `RingStat` 一致 */
interface RingStat {
  label: string;
  cur: number;
  goal: number;
  unit: string;
  color: string;
}

/** 与 `lib/views/today.ts` 的 `WeightSummary` 一致 */
interface WeightSummary {
  latest: number | null;
  delta: number | null;
}

/** 与 `lib/views/today.ts` 的 `TodayView` 一致（只用到这三个字段） */
interface TodayViewSlice {
  rings: ActivityRingSpec[];
  ringStats: RingStat[];
  weight: WeightSummary;
}

/** 与 `getMuscleLoad()` 的返回元素一致 */
interface MuscleLoad {
  muscle: string;
  volumeKg: number;
  exercises?: Array<{ name: string; volumeKg: number; sets: number; primary: boolean }>;
  exerciseCount?: number;
}

interface Payload {
  view: TodayViewSlice;
  /** 已归并成 6 大区 + 已按组数算百分比（接口侧调 `groupMuscleLoad`） */
  muscle: Array<{ name: string; pct: number; sets: number; volumeKg: number }>;
  workouts: WorkoutSnapshot[];
  today: string;
  dataSource: 'database' | 'demo';
  todayPlan: {
    theme: string;
    themeLabel: string;
    exercises: Array<{ name: string; sets: number; reps: number }>;
  } | null;
  plannedDays: number[];
  band: BandLiveState | null;
}

export function WorkoutsPage() {
  const { data, loading, error } = useApi<Payload>(
    () => apiGet<Payload>('/api/mobile/workouts-view'),
    [],
  );

  /*
   * 产品页是服务端组件：数据没到时由 Next 的流式渲染顶着，所以它**没有**加载态。
   * 本地必须自己给一个：只渲染极简骨架（高度与真页面的卡片对齐），
   * 数据一到就换成真内容。
   */
  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-[224px] animate-pulse rounded-xl bg-card-2" />
        <div className="h-[85px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[110px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[131px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[480px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">运动数据没取到</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const payload = data as Payload;

  /*
   * 兜底：老版本接口没有 `muscle` 字段（返回的是原始 `muscleLoad`）。
   * 用共享的 `groupMuscleLoad()` 现场算，保证 APK 更新滞后于服务端时不会白屏。
   * 这不是"第二套实现" —— 调的是同一个函数。
   */
  const muscle = payload.muscle ?? groupMuscleLoad((payload as unknown as {
    muscleLoad?: MuscleLoad[];
  }).muscleLoad ?? []);

  return (
    <Reveal>
      <WorkoutsOverviewView
        rings={payload.view.rings}
        ringStats={payload.view.ringStats}
        weight={payload.view.weight}
        workouts={payload.workouts}
        today={payload.today}
        weekStart={weekStartOf(payload.today)}
        muscle={muscle}
        todayPlan={payload.todayPlan ?? normalizeTodayPlan(null)}
        plannedDays={payload.plannedDays ?? []}
        band={payload.band ?? null}
      />
    </Reveal>
  );
}
