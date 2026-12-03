/**
 * /api/workouts/[id] —— 运动详情 / 编辑 / 软删除（规格 §3.1 A1–A2 / §8.7）
 *
 * GET    详情：会话字段 + 动作 → 组嵌套 + 每动作容量与 1RM 估算
 * PUT    编辑：会话字段可改；传 entries 时整体替换（先删后建，保持组序号连续）
 * DELETE 软删除（写 deleted_at，历史统计不受影响，规格 §7.3）
 */

import { z } from 'zod';
import { bestOneRmFromSets, setVolume } from '@ash/core/training/index';
import { Prisma } from '@ash/db';
import type { Prisma as PrismaTypes } from '@ash/db';
import {
  checkIdempotency,
  fail,
  guarded,
  ok,
  readJson,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';
import { normalizeRoute } from '@/features/map/route-geo';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

/* ----------------------------- GET ----------------------------- */

export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('not_found', '演示模式下没有这条运动记录', 404);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const sessionId = await parseId(context);
    if (sessionId == null) return fail('invalid_args', '运动记录编号不合法', 400);

    const { prisma } = await import('@ash/db');
    const row = await prisma.workoutSession.findFirst({
      where: { id: BigInt(sessionId), userId: BigInt(auth.userId), deletedAt: null },
      include: { entries: { include: { sets: true } } },
    });
    if (!row) return fail('not_found', '找不到这条运动记录，可能已被删除', 404);

    const nameMap = await lookupNames(row.entries.map((e) => e.exerciseId));
    return ok(mapDetail(row, nameMap));
  });
}

/* ----------------------------- PUT ----------------------------- */

const setSchema = z.object({
  weightKg: z.number().min(0).max(1000).nullable().optional(),
  reps: z.number().int().min(0).max(1000).nullable().optional(),
  rir: z.number().int().min(0).max(20).nullable().optional(),
  restS: z.number().int().min(0).max(3600).nullable().optional(),
  isWarmup: z.boolean().optional(),
  setType: z.enum(['normal', 'superset', 'dropset', 'failure']).optional(),
});

const entrySchema = z.object({
  exerciseId: z.number().int().positive().nullable().optional(),
  exerciseName: z.string().trim().min(1).max(80).optional(),
  order: z.number().int().min(1).max(100).optional(),
  notes: z.string().trim().max(200).nullable().optional(),
  sets: z.array(setSchema).min(1).max(60),
});

const updateSchema = z.object({
  sportType: z.string().trim().min(1).max(50).optional(),
  startAt: z.string().trim().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  startTime: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
  durationS: z.number().int().min(0).max(86400).nullable().optional(),
  distanceKm: z.number().min(0).max(1000).nullable().optional(),
  avgHr: z.number().int().min(30).max(250).nullable().optional(),
  maxHr: z.number().int().min(30).max(250).nullable().optional(),
  calories: z.number().min(0).max(20000).nullable().optional(),
  trainLoad: z.number().min(0).max(100000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  /** 轨迹（规格 §3.1 A6）；传 null 清除，传对象覆盖 */
  routeGeojson: z.unknown().optional(),
  entries: z.array(entrySchema).max(40).optional(),
});

export async function PUT(request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法修改运动记录', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const sessionId = await parseId(context);
    if (sessionId == null) return fail('invalid_args', '运动记录编号不合法', 400);

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(updateSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);

    const existing = await prisma.workoutSession.findFirst({
      where: { id: BigInt(sessionId), userId, deletedAt: null },
    });
    if (!existing) return fail('not_found', '找不到这条运动记录，可能已被删除', 404);

    const startAt =
      input.startAt || input.date || input.startTime
        ? buildStartAt(input.startAt ?? null, input.date ?? null, input.startTime ?? null)
        : null;

    const durationS = input.durationS !== undefined ? input.durationS : existing.durationS;
    const nextStart = startAt ?? existing.startAt;

    await prisma.$transaction(async (tx) => {
      await tx.workoutSession.update({
        where: { id: BigInt(sessionId) },
        data: {
          ...(input.sportType !== undefined ? { sportType: input.sportType } : {}),
          ...(startAt ? { startAt } : {}),
          ...(durationS != null ? { endAt: new Date(nextStart.getTime() + durationS * 1000) } : {}),
          ...(input.durationS !== undefined ? { durationS: input.durationS } : {}),
          ...(input.distanceKm !== undefined ? { distanceKm: input.distanceKm } : {}),
          ...(input.avgHr !== undefined ? { avgHr: input.avgHr } : {}),
          ...(input.maxHr !== undefined ? { maxHr: input.maxHr } : {}),
          ...(input.calories !== undefined ? { calories: input.calories } : {}),
          ...(input.trainLoad !== undefined ? { trainLoad: input.trainLoad } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          // 轨迹：显式传 null 就清掉，不传就保持原样
          ...(input.routeGeojson !== undefined
            ? {
                routeGeojson:
                  input.routeGeojson === null
                    ? Prisma.DbNull
                    : (input.routeGeojson as Prisma.InputJsonValue),
              }
            : {}),
        },
      });

      if (input.entries !== undefined) {
        // 整体替换：先删旧动作（级联删组），再建新的
        await tx.exerciseEntry.deleteMany({ where: { sessionId: BigInt(sessionId) } });

        for (const [index, entry] of input.entries.entries()) {
          const exerciseId = await resolveExerciseId(tx, entry.exerciseId ?? null, entry.exerciseName ?? null);
          await tx.exerciseEntry.create({
            data: {
              sessionId: BigInt(sessionId),
              exerciseId,
              order: entry.order ?? index + 1,
              notes: entry.notes ?? null,
              sets: {
                create: entry.sets.map((set, setIndex) => ({
                  setIndex: setIndex + 1,
                  weightKg: set.weightKg ?? null,
                  reps: set.reps ?? null,
                  rir: set.rir ?? null,
                  restS: set.restS ?? null,
                  isWarmup: set.isWarmup ?? false,
                  setType: set.setType ?? 'normal',
                })),
              },
            },
          });
        }
      }
    });

    const row = await prisma.workoutSession.findUniqueOrThrow({
      where: { id: BigInt(sessionId) },
      include: { entries: { include: { sets: true } } },
    });
    const nameMap = await lookupNames(row.entries.map((e) => e.exerciseId));
    const data = mapDetail(row, nameMap);

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ---------------------------- DELETE ---------------------------- */

export async function DELETE(_request: Request, context: Ctx): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法删除运动记录', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const sessionId = await parseId(context);
    if (sessionId == null) return fail('invalid_args', '运动记录编号不合法', 400);

    const { prisma } = await import('@ash/db');
    const existing = await prisma.workoutSession.findFirst({
      where: { id: BigInt(sessionId), userId: BigInt(auth.userId), deletedAt: null },
    });
    if (!existing) return fail('not_found', '找不到这条运动记录，可能已被删除', 404);

    await prisma.workoutSession.update({
      where: { id: BigInt(sessionId) },
      data: { deletedAt: new Date() },
    });

    return ok({ id: sessionId, message: '已删除（软删除，统计与纪录不受影响）' });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** 轨迹里是否有可用坐标点（空 FeatureCollection 不算有轨迹） */
function routeHasPoints(value: unknown): boolean {
  return normalizeRoute(value).length >= 2;
}

async function parseId(context: Ctx): Promise<number | null> {
  const { id } = await context.params;
  const numeric = Number(id);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

interface DetailRow {
  id: bigint;
  sportType: string;
  startAt: Date;
  endAt: Date | null;
  timezone: string | null;
  durationS: number | null;
  distanceKm: number | null;
  avgPaceSecKm: number | null;
  bestPaceSecKm: number | null;
  avgHr: number | null;
  maxHr: number | null;
  minHr: number | null;
  hrZones: unknown;
  calories: number | null;
  totalCalories: number | null;
  trainLoad: number | null;
  trainEffect: number | null;
  recoverHours: number | null;
  notes: string | null;
  source: string;
  routeGeojson: unknown;
  elevationGain: number | null;
  altitude: number | null;
  entries: Array<{
    exerciseId: bigint | null;
    order: number;
    notes: string | null;
    sets: Array<{
      setIndex: number;
      weightKg: number | null;
      reps: number | null;
      rir: number | null;
      restS: number | null;
      isWarmup: boolean;
      setType: string;
    }>;
  }>;
}

function mapDetail(row: DetailRow, nameMap: Map<number, string>) {
  const entries = row.entries
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((entry) => {
      const sets = entry.sets
        .slice()
        .sort((a, b) => a.setIndex - b.setIndex)
        .map((set) => ({
          setIndex: set.setIndex,
          weightKg: set.weightKg,
          reps: set.reps,
          rir: set.rir,
          restS: set.restS,
          isWarmup: set.isWarmup,
          setType: set.setType,
          volumeKg: setVolume({
            setIndex: set.setIndex,
            weightKg: set.weightKg,
            reps: set.reps,
            isWarmup: set.isWarmup,
          }),
        }));

      const oneRm = bestOneRmFromSets(sets, 'average');
      return {
        exerciseId: entry.exerciseId ? Number(entry.exerciseId) : null,
        exerciseName: entry.exerciseId ? (nameMap.get(Number(entry.exerciseId)) ?? null) : null,
        order: entry.order,
        notes: entry.notes,
        sets,
        volumeKg: Math.round(sets.reduce((sum, set) => sum + set.volumeKg, 0)),
        oneRm: oneRm ? oneRm.oneRm : null,
      };
    });

  const volumeKg = entries.reduce((sum, entry) => sum + entry.volumeKg, 0);

  return {
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt.toISOString(),
    endAt: row.endAt ? row.endAt.toISOString() : null,
    timezone: row.timezone,
    durationS: row.durationS,
    distanceKm: row.distanceKm,
    avgPaceSecKm: row.avgPaceSecKm,
    bestPaceSecKm: row.bestPaceSecKm,
    avgHr: row.avgHr,
    maxHr: row.maxHr,
    minHr: row.minHr,
    hrZones: (row.hrZones as Record<string, number> | null) ?? null,
    calories: row.calories,
    totalCalories: row.totalCalories,
    trainLoad: row.trainLoad,
    trainEffect: row.trainEffect,
    recoverHours: row.recoverHours,
    notes: row.notes,
    source: row.source,
    volumeKg,
    entries,
    // ---- 轨迹（规格 §3.1 A6）----
    // 两个字段并存是为了兼容不同消费方：
    //   routeGeojson —— 原始形状（GeoJSON 或 Point[]），页面用 normalizeRoute 归一
    //   route        —— 已归一的 Point[]，直接就是 [{lat,lng,ele,timeMs}]，省得客户端再解析
    routeGeojson: row.routeGeojson ?? null,
    route: normalizeRoute(row.routeGeojson),
    hasRoute: routeHasPoints(row.routeGeojson),
    elevationGain: row.elevationGain,
    altitude: row.altitude,
  };
}

async function lookupNames(ids: Array<bigint | null>): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((id): id is bigint => id != null))];
  if (unique.length === 0) return new Map();
  const { prisma } = await import('@ash/db');
  const rows = await prisma.exercise.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [Number(r.id), r.name]));
}

type Tx = PrismaTypes.TransactionClient;

async function resolveExerciseId(tx: Tx, exerciseId: number | null, exerciseName: string | null): Promise<bigint | null> {
  if (exerciseId != null) return BigInt(exerciseId);
  if (!exerciseName) return null;

  const existing = await tx.exercise.findFirst({ where: { name: exerciseName } });
  if (existing) return existing.id;

  const created = await tx.exercise.create({
    data: { name: exerciseName, source: 'custom', primaryMuscles: [], secondaryMuscles: [], equipment: [] },
  });
  return created.id;
}

function buildStartAt(startAtIso: string | null, dateStr: string | null, timeStr: string | null): Date {
  if (startAtIso) {
    const parsed = new Date(startAtIso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const now = new Date();
  if (!dateStr && !timeStr) return now;

  const day = dateStr ?? `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const [y, m, d] = day.split('-').map(Number);
  let hour = now.getHours();
  let minute = now.getMinutes();
  if (timeStr) {
    const [hh, mm] = timeStr.split(':').map(Number);
    if (hh != null) hour = hh;
    minute = mm ?? 0;
  }
  return new Date(y ?? now.getFullYear(), (m ?? 1) - 1, d ?? 1, hour, minute, 0, 0);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
