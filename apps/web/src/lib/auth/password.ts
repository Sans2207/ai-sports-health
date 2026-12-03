/**
 * 密码哈希（scrypt）
 *
 * 为什么不用 bcrypt/argon2：Node 内置 crypto 就带 scrypt，零原生依赖，
 * 在 2C2G 的服务器上装原生模块是没必要的风险（规格 §10.1 的约束精神）。
 *
 * 存储格式：`scrypt$N$r$p$<salt_b64>$<hash_b64>`
 * 参数写在串里，将来调参不会让老密码失效。
 */

import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * promisify 会丢掉 scrypt 带 options 的那个重载签名，
 * 这里显式断言成我们实际使用的形态，避免 TS2554「Expected 3 arguments, but got 4」。
 */
const scrypt = promisify(scryptCallback) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options?: { N?: number; r?: number; p?: number; maxmem?: number },
) => Promise<Buffer>;

/** scrypt 参数：N=16384 在 2C2G 上单次约 60–90ms，够用且不会打满 CPU */
const PARAMS = { N: 16384, r: 8, p: 1, keyLength: 64 } as const;
const SALT_LENGTH = 16;

/** 生成密码哈希 */
export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const derived = (await scrypt(plain.normalize('NFKC'), salt, PARAMS.keyLength, {
    N: PARAMS.N,
    r: PARAMS.r,
    p: PARAMS.p,
  })) as Buffer;

  return [
    'scrypt',
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/** 校验密码（常量时间比较，避免计时侧信道） */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');

  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

  const derived = (await scrypt(plain.normalize('NFKC'), salt, expected.length, { N, r, p })) as Buffer;
  if (derived.length !== expected.length) return false;

  return timingSafeEqual(derived, expected);
}

/**
 * 密码强度校验（规格 §11.4 表单校验：错误文案只描述问题，不暴露字段名）
 * 返回 null 表示通过。
 */
export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) return '密码至少 8 位';
  if (password.length > 128) return '密码过长';
  if (!/[a-zA-Z]/.test(password)) return '密码需要包含字母';
  if (!/[0-9]/.test(password)) return '密码需要包含数字';
  return null;
}

/** 邮箱格式校验 */
export function validateEmail(email: string): string | null {
  const value = email.trim();
  if (value === '') return '请填写邮箱';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return '邮箱格式不正确';
  return null;
}
