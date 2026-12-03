/**
 * /api/exercises —— 动作库检索（规格 §8.7 / §4.10.3）
 *
 * GET ?q&category&muscles&equipment&page
 *  - q：优先用 pg_trgm 的 similarity() 排序，扩展未安装时退化为 contains
 *  - muscles / equipment：逗号分隔，按数组包含匹配（hasSome）
 */

import type { Prisma, PrismaClient } from '@ash/db';
import { guarded, okList, readPagination, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') ?? '').trim();
    const category = url.searchParams.get('category')?.trim() || null;
    const muscles = splitList(url.searchParams.get('muscles'));
    const equipment = splitList(url.searchParams.get('equipment'));
    const { page, pageSize, skip } = readPagination(url);

    if (currentDataSource() === 'demo') {
      return okList([], { total: 0, page, pageSize });
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const { prisma } = await import('@ash/db');

    // q 优先走 pg_trgm 相关度排序；失败则返回 null 走 contains 兜底
    const rankedIds = q ? await rankedExerciseIds(prisma, q) : null;

    const and: Prisma.ExerciseWhereInput[] = [];
    if (category) and.push({ category });
    if (muscles.length) and.push({ primaryMuscles: { hasSome: muscles } });
    if (equipment.length) and.push({ equipment: { hasSome: equipment } });
    if (rankedIds && rankedIds.length > 0) {
      and.push({ id: { in: rankedIds.map((id) => BigInt(id)) } });
    } else if (q) {
      and.push({
        OR: [
          { name: { contains: q } },
          { nameEn: { contains: q } },
          { aliases: { some: { alias: { contains: q } } } },
        ],
      });
    }

    const where = and.length ? { AND: and } : {};

    const total = await prisma.exercise.count({ where });
    const rows = await prisma.exercise.findMany({
      where,
      include: { aliases: true },
      orderBy: { name: 'asc' },
      skip,
      take: pageSize,
    });

    const items =
      rankedIds && rankedIds.length > 0
        ? rankedIds
            .map((id) => rows.find((row) => Number(row.id) === id))
            .filter((row): row is (typeof rows)[number] => Boolean(row))
        : rows;

    return okList(
      items.map((row) => ({
        id: Number(row.id),
        uuid: row.uuid,
        name: row.name,
        nameEn: row.nameEn,
        category: row.category,
        primaryMuscles: row.primaryMuscles,
        secondaryMuscles: row.secondaryMuscles,
        equipment: row.equipment,
        mechanics: row.mechanics,
        videoUrl: row.videoUrl,
        imageUrl: row.imageUrl,
        aliases: row.aliases.map((a) => a.alias),
      })),
      { total, page, pageSize },
    );
  });
}

/* ----------------------------- 工具 ----------------------------- */

function splitList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** pg_trgm 相关度检索；扩展未安装时返回 null 交由上层退化到 contains */
async function rankedExerciseIds(prisma: PrismaClient, q: string): Promise<number[] | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
      SELECT id
      FROM exercise
      WHERE (
        name % ${q}
        OR name ILIKE ${'%' + q + '%'}
        OR COALESCE(name_en, '') ILIKE ${'%' + q + '%'}
        OR EXISTS (
          SELECT 1 FROM exercise_alias ea
          WHERE ea.exercise_id = exercise.id AND (ea.alias % ${q} OR ea.alias ILIKE ${'%' + q + '%'})
        )
      )
      ORDER BY GREATEST(
        similarity(name, ${q}),
        similarity(COALESCE(name_en, ''), ${q}),
        COALESCE((SELECT MAX(similarity(alias, ${q})) FROM exercise_alias ea WHERE ea.exercise_id = exercise.id), 0)
      ) DESC
      LIMIT 300
    `;
    return rows.map((r) => Number(r.id));
  } catch {
    return null;
  }
}
