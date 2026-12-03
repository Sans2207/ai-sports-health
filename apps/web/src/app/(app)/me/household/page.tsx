/**
 * 家庭组与数据可见性页（总纲 §2.3 / T-ME）
 *
 * 服务端取家庭成员与我的可见性，客户端组件负责三档编辑与保存。
 * 页面不再有「说明卡」——标题由顶栏负责。
 */

import { VISIBILITY_MODULES, VISIBILITY_SCOPES } from '@ash/core/domain/index';
import type { VisibilityModule, VisibilityScope } from '@ash/core/domain/index';
import { ErrorState } from '@ash/ui';
import { VisibilityEditor, type MemberView } from '@/features/household/visibility-editor';
import { resolveCurrentUser } from '@/lib/auth/session';
import { currentDataSource } from '@/lib/data';

export const dynamic = 'force-dynamic';

const DEFAULT_VISIBILITY: Record<VisibilityModule, VisibilityScope> = {
  workout: 'private',
  body: 'private',
  nutrition: 'partner',
  cycle: 'private',
  dishRequest: 'shared',
};

function normalizeVisibility(raw: unknown): Record<VisibilityModule, VisibilityScope> {
  const source = (raw as Record<string, unknown> | null) ?? {};
  const result = { ...DEFAULT_VISIBILITY };
  for (const module of VISIBILITY_MODULES) {
    const value = source[module];
    if (VISIBILITY_SCOPES.includes(value as VisibilityScope)) result[module] = value as VisibilityScope;
  }
  return result;
}

export default async function HouseholdPage() {
  const user = await resolveCurrentUser();
  if (!user) {
    return <ErrorState what="请先登录" />;
  }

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

  return <VisibilityEditor members={members} initialVisibility={visibility} />;
}