/**
 * /api/household —— 家庭组与数据可见性（规格 §3.6 F1 / F5、§8.7）
 *
 * GET  家庭成员 + 可见性（我，以及对方，用于对照展示）
 * PUT  { visibility: { 模块: 档位 } }  把三档开关写进 profile.visibility（可部分提交）
 *
 * 可见性键与取值只认 @ash/core 的 VISIBILITY_MODULES / VISIBILITY_SCOPES，
 * 与 seed 及 AI 侧的 partnerVisibility 保持同一套约定。
 */

import { z } from 'zod';
import { VISIBILITY_MODULES, VISIBILITY_SCOPES } from '@ash/core/domain/index';
import type { VisibilityModule, VisibilityScope } from '@ash/core/domain/index';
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
export const dynamic = 'force-dynamic';

/** 默认可见性（与 Prisma seed 的 profile.visibility 一致，规格 §F5） */
const DEFAULT_VISIBILITY: Record<VisibilityModule, VisibilityScope> = {
  workout: 'private',
  body: 'private',
  nutrition: 'partner',
  cycle: 'private',
  dishRequest: 'shared',
};

/** 把库里的 Json 合并成完整的五模块可见性 */
function normalizeVisibility(raw: unknown): Record<VisibilityModule, VisibilityScope> {
  const source = (raw as Record<string, unknown> | null) ?? {};
  const result = { ...DEFAULT_VISIBILITY };
  for (const module of VISIBILITY_MODULES) {
    const value = source[module];
    if (VISIBILITY_SCOPES.includes(value as VisibilityScope)) {
      result[module] = value as VisibilityScope;
    }
  }
  return result;
}

/* ----------------------------- GET ----------------------------- */

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    if (currentDataSource() === 'demo') {
      return ok({
        members: [{ id: auth.userId, name: '我', email: '', isMe: true }],
        visibility: DEFAULT_VISIBILITY,
        partnerVisibility: null,
      });
    }

    const { prisma } = await import('@ash/db');
    const me = await prisma.user.findUnique({
      where: { id: BigInt(auth.userId) },
      include: { profile: true },
    });
    if (!me) return fail('not_found', '账号不存在', 404);

    const householdId = me.householdId;
    const members = householdId
      ? await prisma.user.findMany({
          where: { householdId, deletedAt: null },
          select: { id: true, name: true, email: true },
          orderBy: { id: 'asc' },
        })
      : [];

    const partnerRow = members.find((m) => Number(m.id) !== auth.userId) ?? null;
    const partnerProfile = partnerRow
      ? await prisma.profile.findUnique({ where: { userId: partnerRow.id } })
      : null;

    return ok({
      household: { id: householdId ? Number(householdId) : null, name: '我们家' },
      members: members.map((m) => ({
        id: Number(m.id),
        name: m.name,
        email: m.email,
        isMe: Number(m.id) === auth.userId,
      })),
      visibility: normalizeVisibility(me.profile?.visibility),
      partnerVisibility: partnerRow
        ? { name: partnerRow.name, visibility: normalizeVisibility(partnerProfile?.visibility) }
        : null,
    });
  });
}

/* ----------------------------- PUT ----------------------------- */

const putSchema = z.object({
  visibility: z.record(z.enum(VISIBILITY_MODULES), z.enum(VISIBILITY_SCOPES)),
});

export async function PUT(request: Request): Promise<Response> {
  return guarded(async () => {
    if (currentDataSource() === 'demo') {
      return fail('conflict', '当前为演示模式（未连接数据库），无法保存可见性', 409);
    }

    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const json = await readJson(request);
    if (!json.ok) return json.response;
    const parsed = validate(putSchema, json.body);
    if (!parsed.ok) return parsed.response;

    const idem = checkIdempotency(request);
    if (idem.replay) return idem.replay;

    const { prisma } = await import('@ash/db');
    const profile = await prisma.profile.findUnique({ where: { userId: BigInt(auth.userId) } });
    const merged = { ...normalizeVisibility(profile?.visibility), ...parsed.data.visibility };

    await prisma.profile.upsert({
      where: { userId: BigInt(auth.userId) },
      update: { visibility: merged },
      create: {
        userId: BigInt(auth.userId),
        heightCm: 170,
        birthdate: new Date('1995-01-01'),
        gender: 'male',
        activityLevel: 'moderate',
        goalType: 'maintain',
        visibility: merged,
      },
    });

    const data = { visibility: merged, message: '可见性已保存' };
    const body = JSON.stringify({ data });
    rememberIdempotency(idem.key, body, 200);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  });
}
