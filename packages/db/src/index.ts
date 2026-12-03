/**
 * Prisma Client 单例
 *
 * 开发环境热更新时避免重复实例化（连接池爆炸），生产环境单进程复用。
 */

import { PrismaClient } from '../generated/client/index.js';

const globalForPrisma = globalThis as unknown as { __ashPrisma?: PrismaClient };

export const prisma: PrismaClient =
  globalForPrisma.__ashPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.__ashPrisma = prisma;
}

export * from '../generated/client/index.js';
