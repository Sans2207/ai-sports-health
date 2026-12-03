/**
 * API Key 加密存储（规格 §8.6）
 *
 * - 算法：AES-256-GCM（带认证标签，防篡改）
 * - 主密钥：环境变量 `APP_ENCRYPTION_KEY`（64 位 hex = 32 字节），不入库、不进 Git
 * - 存储格式：`v1:<iv_b64>:<tag_b64>:<cipher_b64>`，前缀便于将来无痛换算法
 * - 前端永远只拿到掩码，真实 Key 只在服务端使用
 */

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // GCM 推荐 12 字节
const KEY_LENGTH = 32; // AES-256

/** 读取并校验主密钥 */
export function getEncryptionKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const raw = env.APP_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      '缺少 APP_ENCRYPTION_KEY 环境变量。请生成 32 字节 hex，例如：openssl rand -hex 32',
    );
  }
  const key = /^[0-9a-fA-F]{64}$/.test(raw.trim())
    ? Buffer.from(raw.trim(), 'hex')
    : Buffer.from(raw, 'base64');

  if (key.length !== KEY_LENGTH) {
    throw new Error(`APP_ENCRYPTION_KEY 长度不合法：期望 ${KEY_LENGTH} 字节，实际 ${key.length} 字节`);
  }
  return key;
}

/** 加密明文 Key */
export function encryptSecret(plain: string, key?: Buffer): string {
  const masterKey = key ?? getEncryptionKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv);

  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [VERSION, iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

/** 解密；密文被篡改或密钥不匹配会抛错（GCM 认证失败） */
export function decryptSecret(payload: string, key?: Buffer): string {
  const masterKey = key ?? getEncryptionKey();
  const parts = payload.split(':');

  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error('密文格式不正确，期望 v1:<iv>:<tag>:<cipher>');
  }

  const [, ivB64, tagB64, cipherB64] = parts;
  const iv = Buffer.from(ivB64!, 'base64');
  const tag = Buffer.from(tagB64!, 'base64');
  const cipherText = Buffer.from(cipherB64!, 'base64');

  if (iv.length !== IV_LENGTH) throw new Error('密文 IV 长度不合法');

  const decipher = createDecipheriv(ALGORITHM, masterKey, iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8');
}

/**
 * 生成给前端展示的掩码（规格 §8.6：保存后只显示后四位）。
 * 例：`sk-1234567890abcd` → `sk-****abcd`
 */
export function maskSecret(plain: string | null | undefined): string {
  if (!plain) return '';
  const trimmed = plain.trim();
  if (trimmed.length <= 8) return '****';

  const prefix = trimmed.includes('-') ? `${trimmed.split('-')[0]}-` : '';
  const tail = trimmed.slice(-4);
  return `${prefix}****${tail}`;
}

/**
 * 常量时间比较（测试连接时校验用户回填的 Key 是否与库中一致，
 * 避免用 `===` 泄露长度信息）。
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** 生成一个新的主密钥（供安装向导/脚本提示用户写入 .env） */
export function generateEncryptionKey(): string {
  return randomBytes(KEY_LENGTH).toString('hex');
}
