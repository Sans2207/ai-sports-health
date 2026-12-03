/**
 * GET /api/mobile/me-profile/household —— 本地 App「家庭组」页（`/me/household`）的取数接口。
 *
 * ## 与页面 `app/(app)/me/household/page.tsx` 的关系
 *
 * 页面的 server block：读当前用户（含 profile）→ 有 householdId 就查同组成员 →
 * `normalizeVisibility(profile.visibility)` 合并成完整五模块。这里逐行搬过来，
 * 返回的正是 `<VisibilityEditor members initialVisibility>` 两个 props。
 *
 * 为什么不直接复用 `GET /api/household`：那个接口多给 `household / partnerVisibility`
 * （给网页的对照展示用），而且**没有成员时返回空数组**；页面则把「我自己」
 * 兜底进成员列表 —— 家庭组只有一个人时也必须能看到自己这一行。
 * 这个兜底是页面的行为，所以在服务端复刻。
 *
 * ## 写操作不走这里
 *
 * 三档开关保存走产品既有 `PUT /api/household`；邀请码走 `GET /api/household/invite`
 * （组件内部 `fetchJson`）。本文件只读。
 */

import { VISIBILITY_MODULES, VISIBILITY_SCOPES } from '@ash/core/domain/index';
import type { VisibilityModule, VisibilityScope } from '@ash/core/domain/index';
import type { MemberView } from '@/features/household/visibility-editor';
import { fail, guarded, ok } from '@/lib/api';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 默认可见性（与页面 / Prisma seed 的 profile.visibility 一致，规格 §F5） */
const DEFAULT_VISIBILITY: Record<VisibilityModule, VisibilityScope> = {
  workout: 'private',
  body: 'private',
  nutrition: 'partner',
  cycle: 'private',
  dishRequest: 'shared',
};

/** 把库里的 Json 合并成完整的五模块可见性（页面 normalizeVisibility 逐字搬） */
function normalizeVisibility(raw: unknown): Record<VisibilityModule, VisibilityScope> {
  const source = (raw as Record<string, unknown> | null) ?? {};
  const result = { ...DEFAULT_VISIBILITY };
  for (const module of VISIBILITY_MODULES) {
    const value = source[module];
    if (VISIBILITY_SCOPES.includes(value as VisibilityScope)) result[module] = value as VisibilityScope;
  }
  return result;
}

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const user = await resolveCurrentUser();
    if (!user) return fail('unauthorized', '请先登录', 401);

    /* 兜底：至少包含「我自己」—— 页面同款 */
    let members: MemberView[] = [{ id: user.id, name: user.name, email: user.email, isMe: true }];
    let visibility = { ...DEFAULT_VISIBILITY };

    if (currentDataSource() === 'database') {
      const { prisma } = await import('@ash/db');
      const me = await prisma.user.findUnique({
        where: { id: BigInt(user.id) },
        include: { profile: true },
      });

      if (me?.householdId) {
        const rows = await prisma.user.findMany({
          where: { householdId: me.householdId, deletedAt: null },
          select: { id: true, name: true, email: true },
          orderBy: { id: 'asc' },
        });
        members = rows.map((row) => ({
          id: Number(row.id),
          name: row.name,
          email: row.email,
          isMe: Number(row.id) === user.id,
        }));
      }

      visibility = normalizeVisibility(me?.profile?.visibility);
    }

    return ok({ members, visibility, dataSource: currentDataSource() });
  });
}