/**
 * 会话管理（DB 会话 + HttpOnly Cookie）
 *
 * 设计要点：
 *  - Cookie 里只放随机 token，数据库只存它的 SHA-256 哈希 → 数据库泄露也无法直接登录
 *  - HttpOnly + SameSite=Lax + Secure（生产）→ 防 XSS 读取、防 CSRF
 *  - 会话表有 expiresAt，getCurrentUser 时顺带清理过期行
 *
 * 为什么不用 better-auth：见 docs/DEVIATIONS.md #5（BigInt 主键不兼容 + 两人私用场景）。
 */

import { createHash, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { isLoginRequired } from './mode.ts';

const COOKIE_NAME = process.env.AUTH_COOKIE_NAME || 'ash_session';
const SESSION_TTL_DAYS = 30;

/** 生成 32 字节随机 token */
function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256（token 是高熵随机串，不需要慢哈希） */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface SessionUser {
  id: number;
  email: string;
  name: string;
  avatarUrl: string | null;
  householdId: number | null;
}

/* ------------------------------------------------------------------ */
/* 服务端操作（只在 Route Handler / Server Component 里调用）            */
/* ------------------------------------------------------------------ */

/** 登录/注册后建立会话，并写 Cookie */
export async function createSession(
  userId: number,
  meta: { userAgent?: string | null; ip?: string | null } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const { prisma } = await import('@ash/db');

  const token = generateToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400_000);

  await prisma.session.create({
    data: {
      userId: BigInt(userId),
      tokenHash: hashToken(token),
      expiresAt,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      ip: meta.ip ?? null,
    },
  });

  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    expires: expiresAt,
  });

  return { token, expiresAt };
}

/** 读取当前登录用户；未登录返回 null */
export async function getCurrentUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (!token) return null;

  const { prisma } = await import('@ash/db');

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: true },
  });

  if (!session) return null;

  if (session.expiresAt.getTime() < Date.now()) {
    // 过期即清（顺手回收，避免会话表无限增长）
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }

  const user = session.user;
  if (user.deletedAt) return null;

  return {
    id: Number(user.id),
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    householdId: user.householdId ? Number(user.householdId) : null,
  };
}

/**
 * 免登录模式下自动创建的本地账号（密码哈希是占位值，无法用密码登录）。
 * 可用 `DEFAULT_USER_EMAIL` 指定免登录时"以谁的身份"浏览，
 * 例如跑验收时设成 test-owner@ash.local，页面就会显示那套种子数据。
 */
export const BOOTSTRAP_EMAIL = process.env.DEFAULT_USER_EMAIL || 'local@local';
const BOOTSTRAP_PASSWORD_HASH = 'BOOTSTRAP_NO_LOGIN';

/** 进程内缓存，避免每次请求都查一次"默认账号是谁" */
let bootstrapUserId: number | null = null;

/** 演示开关只警告一次，避免每个请求刷满日志把真正的告警淹掉 */
let warnedAnonFallback = false;
/** 「危险配置」也只报一次（这条判定在每个请求上都会走到） */
let warnedDangerousConfig = false;

/**
 * 免登录回退是否**允许**在本进程生效。
 *
 * ── 这条安全边界为什么必须存在 ──────────────────────────────────────
 * 下面 `resolveUserId()` 的「免登录回退」会在没有会话时回退到**库里 id 最小的账号**。
 * 那是给本地开发用的便利：clone 下来免登录直接看界面。
 *
 * 但它在生产环境是一个**灾难性**的降级路径：
 *   `REQUIRE_LOGIN` 只要被配成 `false`（或者空串、或者写错大小写、
 *   或者 .env 没被加载进来而代码默认值生效），`isLoginRequired()` 就返回假，
 *   于是**任何匿名访客都会被当成第一个账号**——而这个站点存的是个人健康数据
 *   （体重、经期、心率、饮食日记）。一个人配错一个环境变量，
 *   等于把整个家庭组的数据公开出去。
 *
 * 而 `mode.ts` 的默认值是「生产 → 强制登录」，看着安全；问题在于它**可以被覆盖**。
 * 安全设计的原则是：安全属性不应该依赖「某个环境变量别忘了配」。
 *
 * ── 允许条件（两选一）────────────────────────────────────────────────
 *   ① `ASH_ALLOW_ANON_FALLBACK=1` —— **显式**开关，优先于 NODE_ENV。
 *      给「本地/CI 用生产构建做验收」用：这个项目所有视觉与性能验收都必须跑
 *      `next build && next start`（静态优化 / CSS 压缩 / minify 只在生产模式成立），
 *      如果生产下一律禁止回退，验收页面会全部按"未登录"渲染成空状态。
 *      默认**关闭**，且打开时一定会 `console.warn`（见下）。
 *   ② `NODE_ENV !== 'production'` —— 开发 / 测试环境，保持原体验不变。
 *
 * 生产环境且没开 ① → 一律禁止，没有会话就返回 null。
 *
 * 为什么优先判 `ASH_ALLOW_ANON_FALLBACK` 而不是先判 NODE_ENV：
 * 因为它的用途就是"给生产构建开一个口子"，若放在 NODE_ENV 之后永远走不到。
 *
 * ⚠️ 这个开关**不可用于真实生产**：它会让匿名访客共用第一个账号。
 * 它存在的唯一理由是让"生产构建"能在受控环境里被验收。
 */
export function isAnonymousFallbackAllowed(): boolean {
  // ① 显式演示开关：优先，且必须刺眼（每次进程只喊一次，但一定喊）
  if (process.env.ASH_ALLOW_ANON_FALLBACK === '1') {
    if (!warnedAnonFallback) {
      warnedAnonFallback = true;
      console.warn(
        '[auth] ⚠️ ASH_ALLOW_ANON_FALLBACK=1 已生效：匿名请求会回退到库里第一个账号。' +
          '这仅限本地验收 / 演示环境使用，**绝不可用于真实生产**——' +
          '那会让任何访客读到该账号的全部健康数据。' +
          '真实部署请移除这个变量并把 REQUIRE_LOGIN 设为 true。',
      );
    }
    return true;
  }

  // ② 非生产环境：保持本地「打开就能看」的体验
  return process.env.NODE_ENV !== 'production';
}

/**
 * 当前用户 id。
 *
 * 四种情况：
 *  1. 有会话 Cookie      → 用会话里的用户（登录过就认这个身份）
 *  2. 免登录模式 + 库里有账号 → 用库里第一个账号（本地开发不想每次登录）
 *  3. 免登录模式 + 库是空的 → **自动建一个本地账号 + 家庭组 + 档案**，
 *     这样刚 clone 下来、还没跑 seed 时也能直接打开界面看到东西
 *  4. **生产环境且没有会话** → 一律 null（见 `isAnonymousFallbackAllowed`）
 *
 * 强制登录模式下没会话就返回 null，由调用方返回 401。
 */
export async function resolveUserId(): Promise<number | null> {
  const user = await getCurrentUser();
  if (user) return user.id;

  // 生产环境的硬闸：不做任何"免登录"回退（含自动建号）。
  // 放在 isLoginRequired() 之前，是为了让「配错 REQUIRE_LOGIN」也无法绕过。
  if (!isAnonymousFallbackAllowed()) {
    if (!isLoginRequired()) {
      // 走到这里 = 生产环境 + 没开演示开关 + REQUIRE_LOGIN 却不是强制登录。
      // 这是一条**必须被看见**的配置错误。不抛错（那会让整站 500），但要在日志里喊出来。
      //
      // 只喊一次：这条判定在**每个请求**上都会走到，逐请求 error 会把日志刷爆、
      // 反而淹掉其它真正需要注意的错误。
      if (!warnedDangerousConfig) {
        warnedDangerousConfig = true;
        console.error(
          '[auth] 危险配置：NODE_ENV=production 下 REQUIRE_LOGIN 不是强制登录，' +
            '但免登录回退已被硬闸禁止 —— 匿名请求一律按未登录处理（401）。' +
            (process.env.ASH_ALLOW_ANON_FALLBACK === '1'
              ? ''
              : '请把 REQUIRE_LOGIN 设为 true 以消除这条告警；' +
                '若只是本地验收生产构建，请显式设 ASH_ALLOW_ANON_FALLBACK=1。'),
        );
      }
    }
    return null;
  }

  if (isLoginRequired()) return null;

  if (bootstrapUserId != null) return bootstrapUserId;

  const { prisma } = await import('@ash/db');

  // 优先用 DEFAULT_USER_EMAIL 指定的账号（跑验收时要看到 test-owner 的数据），
  // 指定但找不到就回退到"id 最小的账号"。
  if (process.env.DEFAULT_USER_EMAIL) {
    const designated = await prisma.user.findFirst({
      where: { email: process.env.DEFAULT_USER_EMAIL, deletedAt: null },
      select: { id: true },
    });
    if (designated) {
      bootstrapUserId = Number(designated.id);
      return bootstrapUserId;
    }
    console.warn(
      `[auth] DEFAULT_USER_EMAIL=${process.env.DEFAULT_USER_EMAIL} 在库里找不到，回退到第一个账号`,
    );
  }

  const existing = await prisma.user.findFirst({
    where: { deletedAt: null },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  if (existing) {
    bootstrapUserId = Number(existing.id);
    return bootstrapUserId;
  }

  // 库里一个账号都没有：建一个本地账号，省得"必须先注册才能看界面"
  const household = await prisma.household.create({ data: { name: '我们家' } });
  const created = await prisma.user.create({
    data: {
      email: BOOTSTRAP_EMAIL,
      name: process.env.BOOTSTRAP_USER_NAME || '我',
      // 占位哈希：无法通过密码登录（要切账号请走 /register）
      passwordHash: BOOTSTRAP_PASSWORD_HASH,
      householdId: household.id,
    },
  });
  await prisma.profile.create({
    data: {
      userId: created.id,
      heightCm: 170,
      birthdate: new Date('1995-01-01'),
      gender: 'male',
      activityLevel: 'moderate',
      goalType: 'maintain',
    },
  });

  console.info(
    `[auth] 免登录模式：库里还没有账号，已自动创建本地账号 ${created.email}（id=${created.id}）。` +
      '需要切换账号请访问 /register。',
  );

  bootstrapUserId = Number(created.id);
  return bootstrapUserId;
}

/**
 * 当前用户的**完整身份**（不只是 id），与 `resolveUserId()` 遵循同一套身份优先级：
 *   1. 有会话 Cookie → 会话里的用户
 *   2. 免登录模式 → 库里指定的/第一个账号
 *   3. 强制登录模式且没会话 → null
 *
 * 为什么需要它：`/dishes`、`/cycle` 这些页面要的不只是 id（还要 name 用来显示
 * 「谁点的菜」「这是谁的记录」），但它们**直接调了 `getCurrentUser()`** ——
 * 那个函数只看 Cookie，于是免登录模式下这两页永远显示「请先登录」。
 * 这里把「身份解析」收敛成一份，页面不该自己判断登录模式。
 */
export async function resolveCurrentUser(): Promise<SessionUser | null> {
  const sessionUser = await getCurrentUser();
  if (sessionUser) return sessionUser;

  // 免登录模式：拿到 resolveUserId 解析出的 id，再补齐展示需要的字段
  const id = await resolveUserId();
  if (id == null) return null;

  const { prisma } = await import('@ash/db');
  const user = await prisma.user.findFirst({
    where: { id: BigInt(id), deletedAt: null },
    select: { id: true, email: true, name: true, avatarUrl: true, householdId: true },
  });
  if (!user) return null;

  return {
    id: Number(user.id),
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    householdId: user.householdId ? Number(user.householdId) : null,
  };
}

/** 退出登录：删除会话 + 清 Cookie */
export async function destroyCurrentSession(): Promise<void> {  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;

  if (token) {
    const { prisma } = await import('@ash/db');
    await prisma.session
      .deleteMany({ where: { tokenHash: hashToken(token) } })
      .catch(() => undefined);
  }

  store.delete(COOKIE_NAME);
}

/** 清理过期会话（可挂定时任务；登录时也会顺带清当前这一条） */
export async function cleanupExpiredSessions(): Promise<number> {
  const { prisma } = await import('@ash/db');
  const result = await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return result.count;
}
