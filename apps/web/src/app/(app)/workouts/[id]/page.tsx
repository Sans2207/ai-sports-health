/**
 * 运动详情（`/workouts/[id]` · 模板 C）
 *
 *  [摘要卡：类型 + 日期 + 时长 / 千卡 / 平均心率 / 容量]
 *  [轨迹卡]（有轨迹时）
 *  [海拔卡]（轨迹带海拔时）
 *  [组数据表]（有力量组时）
 *  [心率区间]
 *
 * 2026-10-29 改版：删掉 8 格「关键指标」（并入摘要）、ACWR 卡（/workouts 已有）、
 * 3D 轨迹飘带（与轨迹卡重复）与全部 description。
 */

import { notFound } from 'next/navigation';
import { HR_ZONE_LABELS, HR_ZONE_ORDER, findSportType, getSportLabel } from '@ash/core/domain/index';
import { bestOneRmFromSets, estimateOneRm, formatVolume, setVolume } from '@ash/core/training/index';
import { formatDuration, relativeDayLabel } from '@ash/core/format/index';
import { Badge, Card, CardHeader, MetaRow, NumberStat, Progress } from '@ash/ui';
import { Morph } from '@/lib/motion/morph';
import { WorkoutSetsPanel, type FlattenedSet } from '@/features/workouts/workout-sets-panel';
// 必须从 sport-icon.ts（无 'use client'）导入。
// 早前这里写的是 workout-row（客户端组件），服务端渲染期调用即抛
// Attempted to call sportIcon() from the server... 整页变成错误边界。
import { sportIcon } from '@/features/workouts/sport-icon';
import { normalizeRoute, paceSegments, routeStats } from '@/features/map/route-geo';
import { WorkoutRoutePanel } from '@/features/map/workout-route-panel';
import { ElevationProfile } from '@/features/map/elevation-profile';
import { resolveUserId } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export default async function WorkoutDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const sessionId = Number(id);
  if (!Number.isInteger(sessionId) || sessionId <= 0) notFound();

  const userId = await resolveUserId();
  if (userId == null) notFound();

  const { prisma } = await import('@ash/db');
  const row = await prisma.workoutSession.findFirst({
    where: { id: BigInt(sessionId), userId: BigInt(userId), deletedAt: null },
    include: { entries: { include: { sets: true } } },
  });
  if (!row) notFound();

  // 动作名（ExerciseEntry 没有声明关联，单独查一次）
  const exerciseIds = [
    ...new Set(row.entries.map((entry) => entry.exerciseId).filter((value): value is bigint => value != null)),
  ];
  const exercises = exerciseIds.length
    ? await prisma.exercise.findMany({ where: { id: { in: exerciseIds } }, select: { id: true, name: true } })
    : [];
  const nameMap = new Map(exercises.map((item) => [Number(item.id), item.name]));

  /* ---------------- 组数据整理 ---------------- */

  const entries = row.entries
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((entry) => {
      const exerciseName = entry.exerciseId ? (nameMap.get(Number(entry.exerciseId)) ?? '未知动作') : '未命名动作';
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

  const flattened: FlattenedSet[] = entries.flatMap((entry) =>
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
  const sport = findSportType(row.sportType);
  const SportIcon = sportIcon(row.sportType);

  /* ---------------- 轨迹与海拔 ---------------- */

  // 在服务端归一 + 算好：客户端只负责画，省一份重复计算
  const routePoints = normalizeRoute(row.routeGeojson);
  const hasRoute = routePoints.length >= 2;
  const routeStat = routeStats(routePoints);
  const routeSegs = paceSegments(routePoints, {
    durationS: row.durationS,
    distanceKm: row.distanceKm,
  });

  /* ---------------- 心率区间 ---------------- */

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
  const volumeText = formatVolume(volumeKg);

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 摘要 ---------- */}
      <Card>
        {/*
          E16 的另一端（共享元素）。列表行里那颗 44px 的图标瓦片会连续形变成
          这里 56px 的瓦片 —— 同一条记录被"拿起来"的连续感。
          · 两端同名（`morphName(id)`），名字不同就永远配不上；
          · **不能包整张卡**：`.glass-scope .ash-card` 带 `backdrop-filter`，
            被 `view-transition-name` 包住会新建 backdrop root，卡片玻璃立刻变平；
          · 瓦片里只放一个 svg，命名元素数量可控（React 会给第 2 个宿主元素加 `_1`）。
        */}
        <CardHeader
          leading={
            <Morph id={sessionId}>
              <span className="flex h-14 w-14 items-center justify-center rounded-md bg-canvas">
                <SportIcon className="h-6 w-6 text-accent" strokeWidth={1.5} aria-hidden />
              </span>
            </Morph>
          }
          title={getSportLabel(row.sportType)}
          action={
            row.source === 'mifitness' ? <Badge tone="neutral">导入</Badge> : <Badge tone="accent">手动</Badge>
          }
        />
        {/*
          E25 纵深视差：滚动 0→400px 之间，卡内内容再往下挪 12px
          （= 方案 §3.4 的 0.03 系数，上限 12px）。chrome（卡框、顶栏、底栏）不动。
          ⚠️ `translate` 会新建 backdrop root，所以它**只能挂在玻璃子树内部**：
            这里它是卡片的子孙（卡片的 backdrop-filter 采样不受子孙影响），
             而不是卡片的祖先（那会让整张卡的玻璃失效）。
        */}
        <div className="fx-parallax">
          <p className="tnum mb-3 text-100 text-ink-3">{timeLabel}</p>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <NumberStat label="时长" value={formatDuration(row.durationS, 'short')} size="sm" tone="burn" />
            <NumberStat
              label="主动消耗"
              value={row.calories != null ? Math.round(row.calories) : '--'}
              unit="千卡"
              size="sm"
              tone="kcal"
            />
            <NumberStat label="平均心率" value={row.avgHr ?? '--'} unit="次/分" size="sm" tone="danger" />
            <NumberStat
              label="训练容量"
              value={volumeKg > 0 ? volumeText.split(' ')[0] : '--'}
              unit={volumeKg > 0 ? volumeText.split(' ')[1] : undefined}
              size="sm"
              tone="key"
            />
          </div>

          <MetaRow
            className="mt-3"
            items={[
              row.distanceKm ? `距离 ${row.distanceKm} km` : null,
              row.trainLoad != null ? `负荷 ${Math.round(row.trainLoad)}` : null,
              row.notes ?? null,
            ]}
          />
        </div>
      </Card>

      {/* ---------- 轨迹（有 GPS 点时才出现） ---------- */}
      {hasRoute ? (
        <WorkoutRoutePanel
          points={routePoints}
          stats={routeStat}
          segments={routeSegs}
          durationS={row.durationS}
          distanceKm={row.distanceKm}
          hasTimestamps={routePoints.some((point) => point.timeMs != null)}
          sportColor={sport?.color}
        />
      ) : null}

      {/* ---------- 海拔（轨迹带 ele 时才出现） ---------- */}
      {hasRoute && routeStat.hasElevation ? <ElevationProfile points={routePoints} /> : null}

      {/* ---------- 组数据 ---------- */}
      {flattened.length > 0 ? <WorkoutSetsPanel sets={flattened} volumeKg={volumeKg} /> : null}

      {/* ---------- 心率区间 ---------- */}
      <Card>
        <CardHeader title="心率区间" />
        {zoneTotal === 0 ? (
          <p className="text-100 text-ink-3">这次记录没有心率区间数据</p>
        ) : (
          <div className="space-y-3">
            {zoneRows.map((item) => (
              <div key={item.zone} className="flex items-center gap-3">
                <span className="w-12 shrink-0 text-100 text-ink-3">{item.label}</span>
                <Progress value={item.seconds / zoneTotal} tone={zoneTone(item.zone)} className="flex-1" label={item.label} />
                <span className="tnum w-20 shrink-0 text-right text-100 text-ink-3">
                  {formatDuration(item.seconds, 'short')} · {Math.round((item.seconds / zoneTotal) * 100)}%
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ----------------------------- 工具 ----------------------------- */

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
