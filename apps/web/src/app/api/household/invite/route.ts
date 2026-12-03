/**
 * /api/household/invite —— 邀请码状态与「第二个人怎么加入」（规格 §3.6 F1）
 *
 * 邀请码来自环境变量 `HOUSEHOLD_INVITE_CODE`，注册接口
 * (`/api/auth/[...all]`) 已经用它做校验：设置后，非首个注册者必须带对邀请码才能加入。
 *
 * GET  返回邀请码是否已设置、当前家庭成员数、加入说明
 * POST 重置邀请码 —— **需要写回服务器 .env 并重启**，运行时改不了。
 *      做不到就不假装成功：明确返回「当前不支持在线重置」。
 */

import { guarded, fail, ok, requireUser } from '@/lib/api';
import { currentDataSource } from '@/lib/data';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 读取服务器 .env 里的邀请码（进程启动时由 Next.js 注入到 process.env） */
function inviteCode(): string {
  return (process.env.HOUSEHOLD_INVITE_CODE || '').trim();
}

/* ----------------------------- GET ----------------------------- */

export async function GET(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const code = inviteCode();
    let memberCount = 1;

    if (currentDataSource() === 'database') {
      const { prisma } = await import('@ash/db');
      const me = await prisma.user.findUnique({ where: { id: BigInt(auth.userId) }, select: { householdId: true } });
      if (me?.householdId) {
        memberCount = await prisma.user.count({ where: { householdId: me.householdId, deletedAt: null } });
      }
    }

    return ok({
      configured: code.length > 0,
      // 邀请码本身就是给家庭成员分享的，这里回显便于对方加入
      code: code.length > 0 ? code : null,
      memberCount,
      /** 未设置邀请码时注册无需校验，任何人都能加入；设置后需带对邀请码 */
      requiresInviteCode: code.length > 0,
      joinSteps: [
        '在手机上打开同一网址，点「注册」',
        '邮箱 + 称呼 + 密码，邀请码栏填入上面的邀请码',
        code.length > 0 ? '提交后即加入同一个家庭组' : '当前未设置邀请码：任意新账号都会直接加入本家庭组',
      ],
    });
  });
}

/* ----------------------------- POST ----------------------------- */

export async function POST(): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    // 运行时无法把新邀请码写回 .env 并让进程重新加载，这里如实说明，不做假成功
    return fail(
      'conflict',
      '当前不支持在线重置邀请码：请修改服务器 .env 里的 HOUSEHOLD_INVITE_CODE（改成新的随机串），保存后重启服务即可生效',
      501,
    );
  });
}
