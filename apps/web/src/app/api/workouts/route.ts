/**
 * /api/workouts —— 运动记录列表 / 新建（规格 §3.1 A1–A2 / §8.7 端点总表）
 *
 * GET  ?from&to&sport&page：列出训练（含容量、组数、动作数）
 * POST 新建一次训练：会话字段 + （力量类）动作 → 组（重量 × 次数 × RIR）
 *
 * 容量口径与 packages/core 完全一致：Σ(重量 × 次数)，**跳过热身组**（规格 §A2）。
 * 幂等去重键：workout_session (user_id, start_at, sport_type)（规格 §9.3）。
 */

import { z } from 'zod';
import { offsetMinutesToIana } from '@ash/core/timezone/index';
import { setVolume } from '@ash/core/training/index';
import {
  checkIdempotency,
  fail,
  guarded,
  okList,
  readDateRange,
  readJson,
  readPagination,
  rememberIdempotency,
  requireUser,
  validate,
} from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

/* ----------------------------- GET ----------------------------- */

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    /* 日期参数必须校验：`new Date('abc')` 是 Invalid Date，直接进 Prisma 会 500 */
    const range = readDateRange(url, { from: addDaysIso(todayIso(), -89), to: todayIso() });
    if (!range.ok) return range.response;
    const { from, to } = range;
    const sport = url.searchParams.get('sport')?.trim() || null;
    const { page, pageSize, skip } = readPagination(url, { pageSize: 20, maxPageSize: 100 });

    if (currentDataSource() === 'demo') {
      return okList([], { total: 0, page, pageSize });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');
    const where = {
      userId: BigInt(auth.userId),
      deletedAt: null,
      startAt: { gte: new Date(from), lte: new Date(`${to}T23:59:59.999`) },
      ...(sport ? { sportType: sport } : {}),
    };

    const [total, rows] = await Promise.all([
      prisma.workoutSession.count({ where }),
      prisma.workoutSession.findMany({
        where,
        include: { entries: { include: { sets: true } } },
        orderBy: { startAt: 'desc' },
        skip,
        take: pageSize,
      }),
    ]);

    const nameMap = await lookupExerciseNames(rows);

    return okList(
      rows.map((row) => mapSession(row, nameMap)),
      { total, page, pageSize },
    );
  });
}

/* ----------------------------- POST ----------------------------- */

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

/**
 * 轨迹（规格 §3.1 A6）。
 *
 * ⚠️ 这里刻意**不校验坐标的形状**，只做「必须能 JSON 序列化 + 体积上限」：
 * 真实轨迹的形状有多种（GeoJSON FeatureCollection / LineString / 裸 Point[] /
 * GPX 解析器自己的对象数组），在校验层写死形状会把导入器堵死。
 * 形状归一交给 `features/map/route-geo.tsx` 的 `normalizeRoute()` ——
 * 认不出来的点会被丢掉，不会让接口报错。
 *
 * 体积上限 2MB：2000 个点约 100KB，足够放一次长距离轨迹又能防止误传超大文件。
 */
const MAX_ROUTE_JSON_BYTES = 2 * 1024 * 1024;

function parseRouteGeojson(value: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  if (value === null || value === undefined) return { ok: true, value: undefined };
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { ok: false, message: '轨迹数据不是合法的 JSON 结构' };
  }
  if (serialized === undefined) return { ok: true, value: undefined };
  if (serialized.length > MAX_ROUTE_JSON_BYTES) {
    return { ok: false, message: '轨迹数据太大了（超过 2MB），请先抽稀后再上传' };
  }
  // GeoJSON 规范要求顶层是对象；裸数组也接受（normalizeRoute 两种都认）
  const looksLikeGeoJson =
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string';
  if (!looksLikeGeoJson && !Array.isArray(value)) {
    return { ok: false, message: '轨迹数据需要是 GeoJSON 对象或坐标数组' };
  }
  return { ok: true, value };
}

const workoutSchema = z
  .object({
    sportType: z.string().trim().min(1).max(50),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式应为 YYYY-MM-DD').optional(),
    startTime: z.string().regex(/^\d{1,2}:\d{2}$/, '时间格式应为 HH:mm').optional(),
    startAt: z.string().trim().optional(),
    durationS: z.number().int().min(0).max(86400).optional(),
    distanceKm: z.number().min(0).max(1000).nullable().optional(),
    avgHr: z.number().int().min(30).max(250).nullable().optional(),
    maxHr: z.number().int().min(30).max(250).nullable().optional(),
    calories: z.number().min(0).max(20000).nullable().optional(),
    trainLoad: z.number().min(0).max(100000).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    /** 轨迹（规格 §3.1 A6）；形状由 normalizeRoute 归一，这里只查体积与可序列化性 */
    routeGeojson: z.unknown().optional(),
    entries: z.array(entrySchema).max(40).optional(),
  })
  .refine(
    (v) => v.durationS != null || v.distanceKm != null || (v.entries?.length ?? 0) > 0,
    { message: '请至少填写时长、距离，或添加一个动作' },
  );

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法记录运动', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(workoutSchema, json.body);
    if (!parsed.ok) return parsed.response;
    const input = parsed.data;

    const route = parseRouteGeojson(input.routeGeojson);
    if (!route.ok) return fail('invalid_args', route.message, 400);

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const startAt = buildStartAt(input.startAt, input.date, input.startTime);
    if (Number.isNaN(startAt.getTime())) return fail('invalid_args', '开始时间不是一个有效时间', 400);

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);
    const timezone = offsetMinutesToIana(-new Date().getTimezoneOffset());

    // 先把动作 id 解析出来（允许只给名字：查不到就建一个自定义动作）
    const entries = [];
    for (const [index, entry] of (input.entries ?? []).entries()) {
      const exerciseId = await resolveExerciseId(prisma, entry.exerciseId ?? null, entry.exerciseName ?? null);
      entries.push({ entry, exerciseId, order: entry.order ?? index + 1 });
    }

    const session = await prisma.workoutSession.create({
      data: {
        userId,
        sportType: input.sportType,
        startAt,
        endAt: input.durationS != null ? new Date(startAt.getTime() + input.durationS * 1000) : null,
        timezone,
        durationS: input.durationS ?? null,
        distanceKm: input.distanceKm ?? null,
        avgHr: input.avgHr ?? null,
        maxHr: input.maxHr ?? null,
        calories: input.calories ?? null,
        trainLoad: input.trainLoad ?? null,
        notes: input.notes ?? null,
        ...routeFields(route.value),
        source: 'manual',
        entries: entries.length
          ? {
              create: entries.map(({ entry, exerciseId, order }) => ({
                exerciseId,
                order,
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
              })),
            }
          : undefined,
      },
      include: { entries: { include: { sets: true } } },
    });

    const volumeKg = Math.round(
      session.entries.reduce(
        (sum, entry) =>
          sum +
          entry.sets.reduce(
            (inner, set) => inner + setVolume({
              setIndex: set.setIndex,
              weightKg: set.weightKg,
              reps: set.reps,
              isWarmup: set.isWarmup,
            }),
            0,
          ),
        0,
      ),
    );

    const nameMap = await lookupExerciseNames([session]);
    const data = mapSession(session, nameMap, volumeKg);

    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 201);
    return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}

/* ----------------------------- 工具 ----------------------------- */

/** 轨迹字段里是否真的有坐标点（空 FeatureCollection 不算"有轨迹"） */
function elevationsOrPointsPresent(value: unknown): boolean {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.coordinates)) return obj.coordinates.length > 0;
    if (Array.isArray(obj.points)) return obj.points.length > 0;
    if (Array.isArray(obj.features)) {
      return obj.features.some((feature) => {
        if (!feature || typeof feature !== 'object') return false;
        const geometry = (feature as { geometry?: { coordinates?: unknown } }).geometry;
        return Array.isArray(geometry?.coordinates) && geometry.coordinates.length > 0;
      });
    }
  }
  return false;
}

/**
 * 把轨迹写进 create/update 的 data（规格 §3.1 A6）。
 *
 * `elevationGain` 一并落库：爬升是运动详情的常用指标，
 * 页面读它就行，不必每次都从几百个轨迹点重算。
 */
function routeFields(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  return {
    routeGeojson: value,
    ...(hasElevation(value) ? { elevationGain: elevationGainOf(value) } : {}),
  };
}

/** 轨迹里是否至少有两个点带海拔（判断依据与页面一致：两个点才画得出剖面） */
function hasElevation(value: unknown): boolean {
  let count = 0;
  for (const ele of elevationsOf(value)) {
    if (ele != null) count += 1;
    if (count >= 2) return true;
  }
  return false;
}

/** 相邻点海拔差为正的部分求和 */
function elevationGainOf(value: unknown): number {
  let gain = 0;
  let prev: number | null = null;
  for (const ele of elevationsOf(value)) {
    if (ele == null) continue;
    if (prev != null && ele > prev) gain += ele - prev;
    prev = ele;
  }
  return Math.round(gain);
}

/**
 * 从两种轨迹形状里抽出海拔序列：
 *   GeoJSON —— 沿用规范：`[lng, lat, ele]`
 *   裸数组  —— 同上；对象数组看 ele / elevation / alt
 * 解析不出来就返回空数组（拿不到海拔就不写 elevation_gain，别写 0 冒充数据）。
 */
function elevationsOf(value: unknown): Array<number | null> {
  const out: Array<number | null> = [];

  const readCoord = (coord: unknown) => {
    if (Array.isArray(coord)) {
      const ele = coord[2];
      out.push(typeof ele === 'number' && Number.isFinite(ele) ? ele : null);
      return;
    }
    if (coord && typeof coord === 'object') {
      const obj = coord as Record<string, unknown>;
      const raw = obj.ele ?? obj.elevation ?? obj.alt ?? obj.altitude;
      out.push(typeof raw === 'number' && Number.isFinite(raw) ? raw : null);
    }
  };

  const readGeometry = (geometry: unknown) => {
    if (!geometry || typeof geometry !== 'object') return;
    const g = geometry as Record<string, unknown>;
    const coords = g.coordinates;
    if (!Array.isArray(coords)) return;
    if (g.type === 'Point') readCoord(coords);
    else for (const coord of coords) readCoord(coord);
  };

  const readFeature = (feature: unknown) => {
    if (!feature || typeof feature !== 'object') return;
    const f = feature as Record<string, unknown>;
    const props = (f.properties && typeof f.properties === 'object' ? f.properties : {}) as Record<string, unknown>;
    const fallback = typeof props.ele === 'number' ? props.ele : null;
    const geometry = f.geometry as Record<string, unknown> | undefined;
    const coords = geometry?.coordinates;
    if (Array.isArray(coords) && Array.isArray(coords[0])) {
      // 坐标数组是二维 → 逐点读，海拔缺失时用 properties.ele 兜底
      for (const coord of coords) {
        readCoord(coord);
        if (out.length && out[out.length - 1] == null && fallback != null) out[out.length - 1] = fallback;
      }
    } else {
      readGeometry(geometry);
    }
  };

  if (Array.isArray(value)) {
    for (const item of value) readCoord(item);
    return out;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
      for (const feature of obj.features) readFeature(feature);
    } else if (obj.type === 'Feature' || obj.geometry) {
      readFeature(obj);
    } else if (Array.isArray(obj.coordinates)) {
      readGeometry(obj);
    } else if (Array.isArray(obj.points)) {
      for (const item of obj.points) readCoord(item);
    }
  }
  return out;
}

interface SessionRow {
  id: bigint;
  sportType: string;
  startAt: Date;
  durationS: number | null;
  distanceKm: number | null;
  calories: number | null;
  trainLoad: number | null;
  avgHr: number | null;
  maxHr: number | null;
  notes: string | null;
  source: string;
  routeGeojson?: unknown;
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

/** 按动作 id 查名字（ExerciseEntry 没有声明关联，单独查一次） */
async function lookupExerciseNames(rows: SessionRow[]): Promise<Map<number, string>> {
  const ids = [
    ...new Set(
      rows
        .flatMap((row) => row.entries.map((entry) => entry.exerciseId))
        .filter((id): id is bigint => id != null),
    ),
  ];
  if (ids.length === 0) return new Map();

  const { prisma } = await import('@ash/db');
  const exercises = await prisma.exercise.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return new Map(exercises.map((e) => [Number(e.id), e.name]));
}

function mapSession(row: SessionRow, nameMap: Map<number, string>, volumeOverride?: number) {
  const volumeKg =
    volumeOverride ??
    Math.round(
      row.entries.reduce(
        (sum, entry) =>
          sum +
          entry.sets.reduce(
            (inner, set) =>
              inner +
              (set.isWarmup ? 0 : (set.weightKg ?? 0) * (set.reps ?? 0)),
            0,
          ),
        0,
      ),
    );

  const totalSets = row.entries.reduce((sum, entry) => sum + entry.sets.length, 0);

  return {
    id: Number(row.id),
    sportType: row.sportType,
    startAt: row.startAt.toISOString(),
    durationS: row.durationS,
    distanceKm: row.distanceKm,
    calories: row.calories,
    trainLoad: row.trainLoad,
    avgHr: row.avgHr,
    maxHr: row.maxHr,
    notes: row.notes,
    source: row.source,
    /** 有轨迹（规格 §3.1 A6）：列表页据此显示"有轨迹"标记，不必把轨迹本身塞进列表响应 */
    hasRoute: elevationsOrPointsPresent(row.routeGeojson),
    volumeKg,
    entryCount: row.entries.length,
    setCount: totalSets,
    entries: row.entries.map((entry) => ({
      exerciseId: entry.exerciseId ? Number(entry.exerciseId) : null,
      exerciseName: entry.exerciseId ? (nameMap.get(Number(entry.exerciseId)) ?? null) : null,
      order: entry.order,
      notes: entry.notes,
      sets: entry.sets.map((set) => ({
        setIndex: set.setIndex,
        weightKg: set.weightKg,
        reps: set.reps,
        rir: set.rir,
        restS: set.restS,
        isWarmup: set.isWarmup,
        setType: set.setType,
      })),
    })),
  };
}

type PrismaClientLike = (typeof import('@ash/db'))['prisma'];

async function resolveExerciseId(
  prisma: PrismaClientLike,
  exerciseId: number | null,
  exerciseName: string | null,
): Promise<bigint | null> {
  if (exerciseId != null) return BigInt(exerciseId);
  if (!exerciseName) return null;

  const existing = await prisma.exercise.findFirst({ where: { name: exerciseName } });
  if (existing) return existing.id;

  const created = await prisma.exercise.create({
    data: { name: exerciseName, source: 'custom', primaryMuscles: [], secondaryMuscles: [], equipment: [] },
  });
  return created.id;
}

/** 「日期 + HH:mm」→ 本地 Date；只给日期时用当前时刻，避免同一天两次训练撞唯一键 */
function buildStartAt(startAtIso?: string, dateStr?: string, timeStr?: string): Date {
  if (startAtIso) {
    const parsed = new Date(startAtIso);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const now = new Date();
  if (!dateStr && !timeStr) return now;

  const day = dateStr ?? todayIso();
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

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
