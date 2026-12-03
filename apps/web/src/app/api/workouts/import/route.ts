/**
 * /api/workouts/import —— 文件导入（规格 §3.1 / 第 9 章 / §8.7 端点总表）
 *
 * 支持：multipart/form-data（file 字段）或 JSON `{ filename, content, dryRun }`
 *   - dryRun=1（默认）：只做**分析预览**，不写库
 *   - 否则：真实写库，按 (user_id, start_at, sport_type) 等去重键 ON CONFLICT DO NOTHING，
 *           并写一条 import_batch 记录总行数 / 新增 / 跳过 / 耗时（规格 §9.3）
 *
 * 解析复用 packages/db 的 MiFitness 适配器（parseSportRecord / parseFitnessSample /
 * parseDailyAggregate / parseProfile）与 csv 解析器；时区一律走 packages/core（规格 §9.4）。
 *
 * 支持三类文件：
 *   1. 小米 MiFitness 导出的 CSV（sport_record / fitness_data / aggregated_fitness / profile）
 *   2. 轨迹文件 GPX / TCX / KML / KMZ / FIT（规格 §3.1 A6）——
 *      解析由 packages/core 的 geo 模块完成（零依赖，自带 XML/ZIP/FIT 解码）
 *   3. 其它一律明确拒绝并说明原因，绝不假装支持
 */

import { z } from 'zod';
import { TrackParseError, TRACK_FORMAT_LABELS, isTrackFile, parseTrackFile, trackToGeoJson } from '@ash/core/geo/index';
import { normalizeMifitnessSport } from '@ash/core/domain/index';
import {
  detectAdapter,
  parseDailyAggregate,
  parseFitnessSample,
  parseProfile,
  parseSportRecord,
  type ImportedWorkout,
} from '@ash/db/src/mifitness/adapters';
import { parseCsvObjects } from '@ash/db/src/mifitness/csv';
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

export const runtime = 'nodejs';

/** 单次导入的文本上限（8 MB），防止误传大文件把内存打爆 */
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;
/** 预览最多展示的行数 */
const PREVIEW_LIMIT = 20;

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法导入运动数据', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const payload = await readImportPayload(request);
    if (!payload.ok) return payload.response;
    const { filename, content } = payload.data;
    const dryRun = payload.data.dryRun || url.searchParams.get('dryRun') === '1';

    if (content.length > MAX_CONTENT_BYTES) {
      return fail('invalid_args', '文件太大了（上限 8 MB），请拆分后再导入', 400);
    }

    const lower = filename.toLowerCase();
    const isTrack = isTrackFile(filename);
    const adapter = isTrack ? 'track' : detectAdapter(filename);

    // ---------- 轨迹文件：走 packages/core 的 geo 解析器（规格 §A6）----------
    if (isTrack) {
      const idem = dryRun ? { replay: null, key: null } : checkIdempotency(request);
      if (idem.replay) return idem.replay;

      const { prisma } = await import('@ash/db');
      return importTrackFile(
        prisma,
        BigInt(auth.userId),
        filename,
        payload.data.bytes,
        dryRun,
        idem.key,
        url.searchParams.get('sport'),
      );
    }

    if (adapter === 'unknown') {
      return ok({
        adapter: 'unknown',
        filename,
        supported: false,
        totalRows: 0,
        parsedRows: 0,
        parseErrors: 0,
        preview: [],
        willInsert: 0,
        willSkip: 0,
        message:
          '无法识别这个文件。请确认文件名包含 sport_record / fitness_data / aggregated_fitness 之一（米家导出的 CSV）',
      });
    }

    const idem = dryRun ? { replay: null, key: null } : checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const userId = BigInt(auth.userId);

    if (adapter === 'mifitness_profile') {
      const rows = parseCsvObjects(content);
      const profile = rows[0] ? parseProfile(rows[0]) : null;
      return ok({
        adapter,
        filename,
        supported: true,
        totalRows: rows.length,
        parsedRows: profile ? 1 : 0,
        parseErrors: rows.length ? 0 : 1,
        preview: profile
          ? [
              {
                label: '档案',
                detail: `最大心率 ${profile.maxHrm ?? '--'} · 每日热量目标 ${profile.dailyCalorieGoal ?? '--'} · 初始体重 ${profile.initialWeightKg ?? '--'} kg`,
              },
            ]
          : [],
        willInsert: 0,
        willSkip: rows.length,
        message: '档案文件仅作参考，本系统档案请在「个人档案」页维护',
      });
    }

    if (adapter === 'mifitness_sport') {
      return importSportRecords(prisma, userId, filename, content, dryRun, idem.key);
    }

    return importHealthSamples(prisma, userId, filename, adapter, content, dryRun, idem.key);
  });
}

/* --------------------------- 运动记录导入 --------------------------- */

async function importSportRecords(
  prisma: (typeof import('@ash/db'))['prisma'],
  userId: bigint,
  filename: string,
  content: string,
  dryRun: boolean,
  idemKey: string | null,
): Promise<Response> {
  const rows = parseCsvObjects(content);
  const parsed: ImportedWorkout[] = [];
  let parseErrors = 0;

  for (const row of rows) {
    const workout = parseSportRecord(row);
    if (!workout) {
      parseErrors += 1;
      continue;
    }
    parsed.push(workout);
  }

  const preview = parsed.slice(0, PREVIEW_LIMIT).map((w, index) => {
    const normalized = normalizeMifitnessSport(w.sportType);
    return {
      index: index + 1,
      sportType: normalized.code,
      rawSportType: w.rawSportType,
      known: normalized.known,
      date: w.startAt.toISOString().slice(0, 10),
      timezone: w.timezone,
      durationS: w.durationS,
      distanceKm: w.distanceKm,
      calories: w.calories,
      avgHr: w.avgHr,
      trainLoad: w.trainLoad,
    };
  });

  const unknownTypes = [
    ...new Set(
      parsed
        .map((w) => w.rawSportType)
        .filter((raw) => !normalizeMifitnessSport(raw).known),
    ),
  ];

  if (dryRun) {
    return ok({
      adapter: 'mifitness_sport',
      filename,
      supported: true,
      totalRows: rows.length,
      parsedRows: parsed.length,
      parseErrors,
      preview,
      willInsert: parsed.length,
      willSkip: parseErrors,
      unknownTypes,
      message: `识别到 ${parsed.length} 条运动记录，可直接导入`,
    });
  }

  const startedAt = Date.now();
  const data = parsed.map((w) => {
    const normalized = normalizeMifitnessSport(w.sportType);
    return {
      userId,
      sportType: normalized.code,
      startAt: w.startAt,
      endAt: w.endAt,
      timezone: w.timezone,
      durationS: w.durationS,
      distanceKm: w.distanceKm,
      calories: w.calories,
      totalCalories: w.totalCalories,
      avgHr: w.avgHr,
      maxHr: w.maxHr,
      minHr: w.minHr,
      ...(w.hrZones ? { hrZones: w.hrZones } : {}),
      trainEffect: w.trainEffect,
      aerobicEffectLevel: w.aerobicEffectLevel,
      anaerobicEffectLevel: w.anaerobicEffectLevel,
      trainLoad: w.trainLoad,
      trainLoadLevel: w.trainLoadLevel,
      recoverHours: w.recoverHours,
      source: 'mifitness',
    };
  });

  // 幂等：同一 (user_id, start_at, sport_type) 只入一次（规格 §9.3）
  const result = await prisma.workoutSession.createMany({ data, skipDuplicates: true });
  const inserted = result.count;
  const skipped = parsed.length - inserted;

  const batch = await prisma.importBatch.create({
    data: {
      userId,
      filename,
      adapter: 'mifitness_sport',
      totalRows: rows.length,
      inserted,
      skipped: skipped + parseErrors,
      durationMs: Date.now() - startedAt,
    },
  });

  const data2 = {
    adapter: 'mifitness_sport',
    filename,
    supported: true,
    totalRows: rows.length,
    parsedRows: parsed.length,
    parseErrors,
    preview,
    willInsert: inserted,
    willSkip: skipped,
    imported: { inserted, skipped, parseErrors, batchId: Number(batch.id) },
    unknownTypes,
    message: `已导入 ${inserted} 条，跳过 ${skipped + parseErrors} 条（重复或无法解析）`,
  };

  const body = JSON.stringify({ data: data2 });
  rememberIdempotency(idemKey, body, 201);
  return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

/* --------------------------- 原始/日聚合导入 --------------------------- */

async function importHealthSamples(
  prisma: (typeof import('@ash/db'))['prisma'],
  userId: bigint,
  filename: string,
  adapter: string,
  content: string,
  dryRun: boolean,
  idemKey: string | null,
): Promise<Response> {
  const rows = parseCsvObjects(content);
  const isAggregated = adapter === 'mifitness_aggregated';

  const samples: Array<{ deviceId: string; metric: string; ts: Date; value: Record<string, unknown> }> = [];
  let parseErrors = 0;

  for (const row of rows) {
    if (isAggregated) {
      const agg = parseDailyAggregate(row);
      if (!agg) {
        parseErrors += 1;
        continue;
      }
      samples.push({ deviceId: agg.deviceId, metric: agg.metric, ts: agg.ts, value: agg.value });
    } else {
      const sample = parseFitnessSample(row);
      if (!sample) {
        parseErrors += 1;
        continue;
      }
      samples.push({ deviceId: sample.deviceId, metric: sample.metric, ts: sample.ts, value: sample.value });
    }
  }

  const preview = samples.slice(0, PREVIEW_LIMIT).map((s, index) => ({
    index: index + 1,
    deviceId: s.deviceId,
    metric: s.metric,
    ts: s.ts.toISOString(),
  }));

  if (dryRun) {
    return ok({
      adapter,
      filename,
      supported: true,
      totalRows: rows.length,
      parsedRows: samples.length,
      parseErrors,
      preview,
      willInsert: samples.length,
      willSkip: parseErrors,
      message: `识别到 ${samples.length} 条原始采样（${isAggregated ? '日聚合' : '5 分钟粒度'}），可直接导入`,
    });
  }

  const startedAt = Date.now();
  const result = await prisma.healthSample.createMany({
    data: samples.map((s) => ({
      userId,
      source: 'mifitness',
      deviceId: s.deviceId,
      metric: s.metric,
      ts: s.ts,
      value: s.value as never,
    })),
    skipDuplicates: true,
  });

  const inserted = result.count;
  const skipped = samples.length - inserted;

  const batch = await prisma.importBatch.create({
    data: {
      userId,
      filename,
      adapter,
      totalRows: rows.length,
      inserted,
      skipped: skipped + parseErrors,
      durationMs: Date.now() - startedAt,
    },
  });

  const data = {
    adapter,
    filename,
    supported: true,
    totalRows: rows.length,
    parsedRows: samples.length,
    parseErrors,
    preview,
    willInsert: inserted,
    willSkip: skipped,
    imported: { inserted, skipped, parseErrors, batchId: Number(batch.id) },
    message: `已导入 ${inserted} 条采样，跳过 ${skipped + parseErrors} 条（重复或无法解析）`,
  };

  const body = JSON.stringify({ data });
  rememberIdempotency(idemKey, body, 201);
  return new Response(body, { status: 201, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

/* ----------------------------- 入参解析 ----------------------------- */

const jsonImportZod = z.object({
  filename: z.string().trim().min(1).max(200),
  content: z.string().min(1),
  dryRun: z.boolean().optional(),
});

interface ImportPayload {
  filename: string;
  /** 文本内容（CSV 路径用；轨迹文件走 bytes） */
  content: string;
  /** 原始字节（FIT / KMZ 是二进制，必须保留原始字节） */
  bytes: Uint8Array;
  dryRun: boolean;
}

async function readImportPayload(
  request: Request,
): Promise<{ ok: true; data: ImportPayload } | { ok: false; response: Response }> {
  const contentType = request.headers.get('content-type') ?? '';

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file');
    if (typeof file === 'string' || file == null) {
      return { ok: false, response: fail('invalid_args', '请选择要导入的文件', 400) };
    }
    // ⚠️ 必须先取原始字节再解码：FIT / KMZ 是二进制，
    //    直接 file.text() 会把字节破坏成乱码，解析必然失败。
    const bytes = new Uint8Array(await file.arrayBuffer());
    const dryRunField = form.get('dryRun');
    return {
      ok: true,
      data: {
        filename: file.name || 'upload.csv',
        content: new TextDecoder('utf-8').decode(bytes),
        bytes,
        dryRun: typeof dryRunField === 'string' && dryRunField === '1',
      },
    };
  }

  const json = await readJson(request);
  if (!json.ok) return { ok: false, response: json.response };
  const parsed = validate(jsonImportZod, json.body);
  if (!parsed.ok) return { ok: false, response: parsed.response };
  return {
    ok: true,
    data: {
      filename: parsed.data.filename,
      content: parsed.data.content,
      bytes: new TextEncoder().encode(parsed.data.content),
      dryRun: parsed.data.dryRun ?? false,
    },
  };
}

/* --------------------------- 轨迹文件导入 --------------------------- */

/**
 * 导入 GPX / TCX / KML / KMZ / FIT（规格 §3.1 A6）
 *
 * 处理要点：
 *  - 解析交给 packages/core（零依赖，XML/ZIP/FIT 都是自己实现的）
 *  - 运动类型按平均速度推断：>21 km/h（≈5.8 m/s，跑步与骑行的分界）视为骑行，
 *    其余按跑步；推断只是猜测，可用 ?sport=outdoor_running 之类显式覆盖
 *  - 轨迹点存进 route_geojson（GeoJSON LineString），地图与海拔剖面直接消费
 *  - 累计爬升由解析器算出（已过滤 GPS 高程噪声）
 *  - 去重键沿用 (user_id, start_at, sport_type)，与 CSV 导入一致 → 重复导入 0 新增
 */
async function importTrackFile(
  prisma: (typeof import('@ash/db'))['prisma'],
  userId: bigint,
  filename: string,
  bytes: Uint8Array,
  dryRun: boolean,
  idemKey: string | null,
  sportOverride: string | null,
): Promise<Response> {
  const startedAt = Date.now();

  let track;
  try {
    track = parseTrackFile(filename, bytes);
  } catch (error) {
    const reason = error instanceof TrackParseError ? error.reason : 'bad_format';
    const message = error instanceof Error ? error.message : '轨迹文件解析失败';

    // 解析失败**不入库**，并明确告诉用户下一步怎么办
    return ok({
      adapter: 'track',
      filename,
      supported: true,
      parsed: false,
      reason,
      totalRows: 0,
      parsedRows: 0,
      parseErrors: 1,
      preview: [],
      willInsert: 0,
      willSkip: 0,
      message:
        reason === 'unsupported_extension'
          ? message
          : `这个轨迹文件没能解析出来：${message}。如果是小米手环导出的数据，请改用 MiFitness 的 sport_record CSV。`,
    });
  }

  const avgSpeedKmh =
    track.durationS != null && track.distanceKm > 0
      ? track.distanceKm / (track.durationS / 3600)
      : null;

  // 运动类型推断：>21 km/h 视为骑行，其余按跑步。
  // 这是**猜测**，预览里会显示推断结果，用户可用 ?sport=xxx 覆盖。
  const sportType =
    sportOverride ?? (avgSpeedKmh != null && avgSpeedKmh > 21 ? 'cycling' : 'outdoor_running');

  const startAt = track.points.find((p) => p.timeMs != null)?.timeMs ?? Date.now();
  const summary = {
    adapter: 'track',
    filename,
    supported: true,
    parsed: true,
    format: track.format,
    formatLabel: TRACK_FORMAT_LABELS[track.format],
    name: track.name,
    sportType,
    startAt: new Date(startAt).toISOString(),
    distanceKm: track.distanceKm,
    durationS: track.durationS,
    avgPaceSecPerKm: track.avgPaceSecPerKm,
    maxSpeedKmh: track.maxSpeedKmh,
    avgHr: track.avgHr,
    maxHr: track.maxHr,
    elevationGainM: track.elevationGainM,
    elevationLossM: track.elevationLossM,
    pointCount: track.points.length,
    warnings: track.warnings,
  };

  if (dryRun) {
    return ok({
      ...summary,
      totalRows: track.points.length,
      parsedRows: 1,
      parseErrors: 0,
      preview: [
        {
          label: '轨迹',
          detail:
            `${track.points.length} 个轨迹点 · ${track.distanceKm} km · ` +
            `爬升 ${track.elevationGainM} m · 平均配速 ${track.avgPaceSecPerKm ?? '--'} 秒/公里`,
        },
        {
          label: '类型推断',
          detail:
            `${sportType}（平均速度 ${avgSpeedKmh?.toFixed(1) ?? '--'} km/h）` +
            (sportOverride ? ' · 已由 sport 参数指定' : ' · 如不对可用 ?sport=xxx 覆盖'),
        },
        ...track.warnings.map((w) => ({ label: '提示', detail: w })),
      ],
      willInsert: 1,
      willSkip: 0,
      message: '解析完成，确认无误后去掉 dryRun 即可写入',
    });
  }

  const startDate = new Date(startAt);

  // ---------- 幂等：同一份轨迹重复导入不算错误 ----------
  // 去重键与 CSV 导入一致：(user_id, start_at, sport_type)。
  // 先查一次给出友好提示；再兜一层唯一约束异常，应对并发导入。
  const existing = await prisma.workoutSession.findFirst({
    where: { userId, startAt: startDate, sportType },
    select: { id: true },
  });

  if (existing) {
    const response = {
      ...summary,
      workoutId: Number(existing.id),
      totalRows: track.points.length,
      parsedRows: 1,
      parseErrors: 0,
      willInsert: 0,
      willSkip: 1,
      duplicated: true,
      message: `这次运动已经导入过了（记录 ${Number(existing.id)}），没有重复写入`,
    };
    if (idemKey) rememberIdempotency(idemKey, JSON.stringify({ data: response }), 200);
    return ok(response);
  }

  let row;
  try {
    row = await prisma.workoutSession.create({
      data: {
        userId,
        sportType,
        startAt: startDate,
        endAt: track.durationS ? new Date(startAt + track.durationS * 1000) : null,
        timezone: 'Asia/Shanghai',
        durationS: track.durationS,
        distanceKm: track.distanceKm || null,
        elevationGain: track.elevationGainM || null,
        avgHr: track.avgHr,
        maxHr: track.maxHr,
        routeGeojson: trackToGeoJson(track.points) as never,
        source: 'gpx',
        tags: ['轨迹导入'],
        notes: track.name
          ? `${TRACK_FORMAT_LABELS[track.format]}：${track.name}`
          : `${TRACK_FORMAT_LABELS[track.format]} 导入`,
      },
    });
  } catch (error) {
    // 并发导入撞上唯一约束：当成"已存在"处理，而不是 500
    const isUniqueViolation =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002';

    if (isUniqueViolation) {
      return ok({
        ...summary,
        workoutId: null,
        totalRows: track.points.length,
        parsedRows: 1,
        parseErrors: 0,
        willInsert: 0,
        willSkip: 1,
        duplicated: true,
        message: '这次运动已经导入过了，没有重复写入',
      });
    }
    throw error;
  }

  await prisma.importBatch.create({
    data: {
      userId,
      filename,
      adapter: 'track',
      totalRows: track.points.length,
      inserted: 1,
      skipped: 0,
      durationMs: Date.now() - startedAt,
    },
  });

  if (idemKey) {
    rememberIdempotency(
      idemKey,
      JSON.stringify({ data: { ...summary, workoutId: Number(row.id), willInsert: 1 } }),
      201,
    );
  }

  return ok(
    {
      ...summary,
      workoutId: Number(row.id),
      totalRows: track.points.length,
      parsedRows: 1,
      parseErrors: 0,
      willInsert: 1,
      willSkip: 0,
      message: `已导入轨迹（${TRACK_FORMAT_LABELS[track.format]}，${track.points.length} 个点）`,
    },
    201,
  );
}
