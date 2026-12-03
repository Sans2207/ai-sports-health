/**
 * /api/auth/* —— 注册 / 登录 / 登出 / 会话查询
 *
 * 为什么是 catch-all：与规格 §8.7 的 `/api/auth/*` 挂载方式保持一致，
 * 将来换成 better-auth 时只需把这个 handler 换成它的 handler，前端调用不变。
 *
 * 路由：
 *   POST /api/auth/register { email, name, password, inviteCode? }
 *   POST /api/auth/login    { email, password }
 *   POST /api/auth/logout
 *   GET  /api/auth/session
 */

import {
  hashPassword,
  validateEmail,
  validatePasswordStrength,
  verifyPassword,
} from '@/lib/auth/password';
import {
  createSession,
  destroyCurrentSession,
  getCurrentUser,
  cleanupExpiredSessions,
} from '@/lib/auth/session';
import { guardAnonymous, RATE_LIMITS } from '@/lib/security/guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 首个注册者自动建家庭组；后续注册者必须带正确的邀请码（规格 §F1 两人一户） */
const INVITE_CODE = process.env.HOUSEHOLD_INVITE_CODE || '';

export async function GET(_request: Request, ctx: { params: Promise<{ all: string[] }> }) {
  const { all } = await ctx.params;
  const action = all?.[0] ?? '';

  if (action === 'session') {
    const user = await getCurrentUser();
    return json({ data: { user } });
  }

  return json({ error: { code: 'unknown_endpoint', message: '未知的认证接口' } }, 404);
}

export async function POST(request: Request, ctx: { params: Promise<{ all: string[] }> }) {
  const { all } = await ctx.params;
  const action = all?.[0] ?? '';

  // 退出登录不需要请求体；只有 register / login 才解析 JSON
  // （否则前端发一个空 body 的 logout 会被误判成"不是合法 JSON"）
  if (action === 'logout') {
    try {
      await destroyCurrentSession();
      return json({ data: { message: '已退出登录' } });
    } catch (error) {
      console.error('[auth] 退出登录出错：', error instanceof Error ? error.message : error);
      return json({ error: { code: 'auth_failed', message: '退出登录失败，请重试' } }, 500);
    }
  }

  if (action !== 'register' && action !== 'login') {
    return json({ error: { code: 'unknown_endpoint', message: '未知的认证接口' } }, 404);
  }

  // ── 安全：登录 / 注册必须限流，否则可被用来做**密码爆破** ──────────────
  // 改之前：53 个路由全站零限流，`/api/auth/login` 可以每秒试几百个密码；
  //   虽然 verifyPassword 是慢哈希，但"慢"只降低了单次速度，
  //   并发打进来仍然能把 CPU 占满并持续猜。
  // 改之后：按 IP 每分钟 10 次。
  //
  // 为什么放在 action 判断**之后**：logout / session 不消耗这个额度，
  //   否则用户登录成功后被限流会导致"刚登录就退不出去"。
  // 为什么用 IP 而不是邮箱：此时还没有可信身份；按邮箱分桶等于给攻击者
  //   一个"换邮箱就重置额度"的后门。
  const authLimit = guardAnonymous(request, {
    route: `POST /api/auth/${action}`,
    rateLimit: RATE_LIMITS.auth,
  });
  if (!authLimit.ok) return authLimit.response;

  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: { code: 'invalid_json', message: '请求体不是合法 JSON' } }, 400);
  }

  try {
    switch (action) {
      case 'register':
        return await handleRegister(request, payload);
      case 'login':
        return await handleLogin(request, payload);
      default:
        return json({ error: { code: 'unknown_endpoint', message: '未知的认证接口' } }, 404);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '服务异常';
    console.error('[auth] 出错：', message);
    return json({ error: { code: 'auth_failed', message: '服务暂时不可用，请稍后重试' } }, 500);
  }
}

/* ----------------------------- 注册 ----------------------------- */

async function handleRegister(request: Request, payload: Record<string, unknown>): Promise<Response> {
  const email = String(payload.email ?? '').trim().toLowerCase();
  const name = String(payload.name ?? '').trim();
  const password = String(payload.password ?? '');
  const inviteCode = String(payload.inviteCode ?? '').trim();

  const emailError = validateEmail(email);
  if (emailError) return json({ error: { code: 'invalid_email', message: emailError } }, 400);

  const passwordError = validatePasswordStrength(password);
  if (passwordError) return json({ error: { code: 'weak_password', message: passwordError } }, 400);

  if (name.length === 0) return json({ error: { code: 'invalid_name', message: '请填写称呼' } }, 400);
  if (name.length > 24) return json({ error: { code: 'invalid_name', message: '称呼太长了（最多 24 字）' } }, 400);

  const { prisma } = await import('@ash/db');

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return json({ error: { code: 'email_taken', message: '这个邮箱已经注册过了' } }, 409);
  }

  // 两人一户：第一个人自动建家庭组；第二个人必须带邀请码
  const userCount = await prisma.user.count({ where: { deletedAt: null } });
  let householdId: bigint;

  if (userCount === 0) {
    const household = await prisma.household.create({ data: { name: '我们家' } });
    householdId = household.id;
  } else {
    if (INVITE_CODE && inviteCode !== INVITE_CODE) {
      return json({ error: { code: 'invalid_invite', message: '邀请码不正确' } }, 403);
    }
    const household = await prisma.household.findFirst({ orderBy: { id: 'asc' } });
    if (!household) {
      return json({ error: { code: 'no_household', message: '家庭组不存在，请用第一个账号先初始化' } }, 400);
    }
    householdId = household.id;
  }

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({
    data: { email, name, passwordHash, householdId },
  });

  // 顺手建一份空档案，避免首次进档案页要处理 null
  await prisma.profile.create({
    data: {
      userId: user.id,
      heightCm: 170,
      birthdate: new Date('1995-01-01'),
      gender: 'male',
      activityLevel: 'moderate',
      goalType: 'maintain',
    },
  });

  await createSession(Number(user.id), metaOf(request));

  return json({
    data: {
      user: { id: Number(user.id), email: user.email, name: user.name },
      message: userCount === 0 ? '已创建账号与家庭组' : '已加入家庭组',
      householdInviteCodeHint: userCount === 0 ? '把 .env 里的 HOUSEHOLD_INVITE_CODE 告诉对方，Ta 就能加入' : undefined,
    },
  });
}

/* ----------------------------- 登录 ----------------------------- */

async function handleLogin(request: Request, payload: Record<string, unknown>): Promise<Response> {
  const email = String(payload.email ?? '').trim().toLowerCase();
  const password = String(payload.password ?? '');

  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findUnique({ where: { email } });

  // 统一错误文案：不区分「邮箱不存在」与「密码错误」，避免账号枚举
  const invalid = json({ error: { code: 'invalid_credentials', message: '邮箱或密码不正确' } }, 401);
  if (!user || user.deletedAt) return invalid;

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return invalid;

  await createSession(Number(user.id), metaOf(request));
  void cleanupExpiredSessions().catch(() => undefined);

  return json({ data: { user: { id: Number(user.id), email: user.email, name: user.name } } });
}

/* ----------------------------- 工具 ----------------------------- */

function metaOf(request: Request): { userAgent: string | null; ip: string | null } {
  return {
    userAgent: request.headers.get('user-agent'),
    ip:
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      request.headers.get('x-real-ip') ??
      null,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
