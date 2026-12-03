/**
 * GET /api/mobile/workout-records/detail/[id] —— 运动详情页（`/workouts/[id]`）的数据源
 *
 * ## 为什么这个接口比「全部记录」复杂
 *
 * `/workouts/[id]` 的产品页**不是**「取一个数 → 丢给一个客户端组件」那种形状：
 * 它是 265 行的服务端组件，自己在服务端做了四件事
 *
 *   1. 查 `workout_session`（含 entries → sets）并按 order / setIndex 排序；
 *   2. 逐组算容量（`setVolume`）、逐组估 1RM（`estimateOneRm`）、每动作最佳 1RM
 *      （`bestOneRmFromSets`），再摊平成 `FlattenedSet[]` 交给 `<WorkoutSetsPanel>`；
 *   3. 归一化轨迹（`normalizeRoute`）并算 `routeStats` / `paceSegments`
 *      → `<WorkoutRoutePanel>`；带海拔时 `<ElevationProfile>` 自己再算剖面；
 *   4. 心率五区间的行文案与百分比。
 *
 * 本地 App 拿不到服务端组件，**但绝不能在手机里重写这四步**：容量 / 1RM / ACWR
 * 这类口径一旦客户端再算一遍，就必然出现"手机上 13.2t、电脑上 12.9t"。
 * 所以这个接口把产品页的**服务端那一段原样搬过来**（同一段 Prisma 查询 + 同一批
 * `@ash/core` 函数），算完再一次性返回；本地页面退化成纯展示。
 *
 * ⚠️ 因此：**改口径只能改这里和产品页两处**，两边必须一字不差。
 *
 * ## 返回值的口径说明（与产品页逐项对应）
 *
 *   timeLabel      `${relativeDayLabel(startAt)} HH:mm`（服务端时区，与网页端同一行代码）
 *   durationLabel  `formatDuration(durationS, 'short')`
 *   volumeValue/Unit `formatVolume(volumeKg).split(' ')` 拆成「数字 + 单位」两段
 *   metaItems      距离 / 负荷 / 备注三行，null 的项在服务端就滤掉
 *   sets           摊平后的逐组数据（WorkoutSetsPanel 的入参）
 *   zones.rows     心率五区间：时长、占比、色调（色调映射与产品页 zoneTone 一字不差）
 *
 * ## 为什么色调也在服务端算
 *
 * `zoneTone()` 是产品页里那个 `switch`，只决定进度条用哪个语义色。放服务端是为了
 * 让本地页面除了"摆组件"之外没有任何业务判断，两边永远一致。
 */

import { HR_ZONE_LABELS, HR_ZONE_ORDER, findSportType, getSportLabel } from '@ash/core/domain/index';
import { formatDuration, relativeDayLabel } from '@ash/core/format/index';
import { bestOneRmFromSets, estimateOneRm, formatVolume, setVolume } from '@ash/core/training/index';
import { fail, guarded, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';
import { normalizeRoute, paceSegments, routeStats } from '@/features/map/route-geo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    /*
     * 产品页在演示模式下也会直接查库（拿不到 row 就 notFound）。
     * 本地这边明确回 404，让 App 显示"这条记录不见了 / 可能已被删除"，
     * 而不是一个 500 让用户以为是网络问题。
     */
    if (currentDataSource() === 'demo') {
      return fail('not_found', '演示模式下没有这条运动记录', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { id } = await context.params;
    const sessionId = Number(id);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      /* 产品页这里是 notFound()：编号不合法时整页 404，不做"尽量渲染" */
      return fail('not_found', '运动记录编号不合法', 404);
    }

    const { prisma } = await import('@ash/db');

    /* ── 1. 会话 + 动作 → 组（与产品页同一条查询、同一个 include） ── */
    const row = await prisma.workoutSession.findFirst({
      where: { id: BigInt(sessionId), userId: BigInt(auth.userId), deletedAt: null },
      include: { entries: { include: { sets: true } } },
    });
    if (!row) return fail('not_found', '找不到这条运动记录，可能已被删除', 404);

    /* 动作名（ExerciseEntry 没有声明关联，单独查一次 —— 产品页同款） */
    const exerciseIds = [
      ...new Set(
        row.entries
          .map((entry) => entry.exerciseId)
          .filter((value): value is bigint => value != null),
      ),
    ];
    const exercises = exerciseIds.length
      ? await prisma.exercise.findMany({ where: { id: { in: exerciseIds } }, select: { id: true, name: true } })
      : [];
    const nameMap = new Map(exercises.map((item) => [Number(item.id), item.name]));

    /* ── 2. 组数据整理（口径全部来自 @ash/core，与产品页逐行相同） ── */
    const entries = row.entries
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((entry) => {
        const exerciseName = entry.exerciseId
          ? (nameMap.get(Number(entry.exerciseId)) ?? '未知动作')
          : '未命名动作';
        const sets = entry.sets
          .slice()
          .sort((a, b) => a.setIndex - b.setIndex)
          .map((set) => {
            const volume = setVolume({
              setIndex: set.setIndex,
              weightKg: set.weightKg,
              reps: set.reps,
              isWarmup: set.isWarmup,
            });
            const oneRm = set.isWarmup ? null : estimateOneRm(set.weightKg ?? 0, set.reps ?? 0, 'average');
            return {
              exerciseName,
              setIndex: set.setIndex,
              weightKg: set.weightKg,
              reps: set.reps,
              rir: set.rir,
              restS: set.restS,
              isWarmup: set.isWarmup,
              setType: set.setType,
              volumeKg: Math.round(volume),
              oneRm,
            };
          });
        const oneRm = bestOneRmFromSets(sets, 'average');
        return {
          exerciseName,
          notes: entry.notes,
          sets,
          volumeKg: Math.round(sets.reduce((sum, set) => sum + set.volumeKg, 0)),
          oneRm: oneRm ? oneRm.oneRm : null,
        };
      });

    const flattened = entries.flatMap((entry) =>
      entry.sets.map((set) => ({
        label: `${entry.exerciseName} #${set.setIndex}`,
        exerciseName: entry.exerciseName,
        setIndex: set.setIndex,
        weightKg: set.weightKg,
        reps: set.reps,
        rir: set.rir,
        isWarmup: set.isWarmup,
        volumeKg: set.volumeKg,
        oneRm: set.oneRm,
      })),
    );

    const volumeKg = entries.reduce((sum, entry) => sum + entry.volumeKg, 0);
    const volumeText = formatVolume(volumeKg);
    const sport = findSportType(row.sportType);

    /* ── 3. 轨迹与海拔（服务端归一 + 算好，客户端只负责画） ── */
    const routePoints = normalizeRoute(row.routeGeojson);
    const hasRoute = routePoints.length >= 2;
    const routeStat = routeStats(routePoints);
    const routeSegs = paceSegments(routePoints, {
      durationS: row.durationS,
      distanceKm: row.distanceKm,
    });

    /* ── 4. 心率区间 ── */
    const hrZones = (row.hrZones as Record<string, number> | null) ?? null;
    const zoneRows = hrZones
      ? HR_ZONE_ORDER.map((zone) => ({
          zone,
          label: HR_ZONE_LABELS[zone],
          seconds: hrZones[zone] ?? 0,
        }))
      : [];
    const zoneTotal = zoneRows.reduce((sum, item) => sum + item.seconds, 0);

    const startDate = new Date(row.startAt);
    const timeLabel = `${relativeDayLabel(startDate)} ${pad(startDate.getHours())}:${pad(startDate.getMinutes())}`;

    return ok({
      id: sessionId,
      sportType: row.sportType,
      sportLabel: getSportLabel(row.sportType),
      /** 轨迹/图标的主色（产品页把 findSportType(code)?.color 直接传给轨迹卡） */
      sportColor: sport?.color ?? null,
      /** 产品页：`row.source === 'mifitness' ? 导入 : 手动` */
      isImported: row.source === 'mifitness',
      source: row.source,

      /* ---- 摘要卡 ---- */
      timeLabel,
      /**
       * 会话级的时长 / 距离：轨迹卡（WorkoutRoutePanel）要它们来算"平均配速"，
       * 产品页传的也是这两个字段（`durationS={row.durationS}`）。
       */
      durationS: row.durationS,
      distanceKm: row.distanceKm,
      durationLabel: formatDuration(row.durationS, 'short'),
      /** 产品页：calories != null ? Math.round(calories) : '--' */
      calories: row.calories != null ? Math.round(row.calories) : null,
      avgHr: row.avgHr,
      volumeKg,
      /** 产品页把 formatVolume 的结果 split(' ') 成数字 + 单位两段给 NumberStat */
      volumeValue: volumeKg > 0 ? (volumeText.split(' ')[0] ?? null) : null,
      volumeUnit: volumeKg > 0 ? (volumeText.split(' ')[1] ?? null) : null,
      /** MetaRow 三项（null 在服务端滤掉，与产品页 items 里写 null 等价） */
      metaItems: [
        row.distanceKm ? `距离 ${row.distanceKm} km` : null,
        row.trainLoad != null ? `负荷 ${Math.round(row.trainLoad)}` : null,
        row.notes ?? null,
      ].filter((item): item is string => item != null),

      /* ---- 组数据（WorkoutSetsPanel 入参） ---- */
      sets: flattened,

      /* ---- 轨迹（WorkoutRoutePanel / ElevationProfile 入参） ---- */
      hasRoute,
      route: {
        points: routePoints,
        stats: routeStat,
        segments: routeSegs,
        hasTimestamps: routePoints.some((point) => point.timeMs != null),
      },

      /* ---- 心率区间 ---- */
      zones: {
        total: zoneTotal,
        rows: zoneRows.map((item) => ({
          zone: item.zone,
          label: item.label,
          seconds: item.seconds,
          /** 进度条比例（0~1，已除以总时长；总时长为 0 时上面整块走空态） */
          share: zoneTotal > 0 ? item.seconds / zoneTotal : 0,
          /** 产品页：`Math.round((item.seconds / zoneTotal) * 100)` */
          pct: zoneTotal > 0 ? Math.round((item.seconds / zoneTotal) * 100) : 0,
          /** 产品页：`formatDuration(item.seconds, 'short')` */
          durationLabel: formatDuration(item.seconds, 'short'),
          tone: zoneTone(item.zone),
        })),
      },
    });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** 与产品页 `zoneTone()` 一字不差：区间 → 进度条的语义色 */
function zoneTone(zone: string): 'accent' | 'intake' | 'burn' | 'kcal' | 'danger' {
  switch (zone) {
    case 'warmup':
      return 'accent';
    case 'fat_burn':
      return 'intake';
    case 'aerobic':
      return 'burn';
    case 'anaerobic':
      return 'kcal';
    default:
      return 'danger';
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}