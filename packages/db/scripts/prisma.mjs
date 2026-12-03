/**
 * Prisma CLI 包装器：加载仓库根目录的 .env 后再执行 prisma 命令
 *
 * 为什么需要它：
 *   Prisma CLI 只会自动读 **schema 所在目录**（packages/db/）的 .env，
 *   而本项目的 .env 统一放在仓库根目录（Turborepo 单仓约定，只维护一份）。
 *   这个脚本零依赖地把根 .env 注入子进程环境，让 `pnpm db:migrate` 等命令开箱可用。
 *
 * 用法：node scripts/prisma.mjs <prisma 子命令...>
 *   例：node scripts/prisma.mjs db push
 *       node scripts/prisma.mjs migrate dev --name init
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');

/** 极简 .env 解析（支持引号、# 注释、空行） */
function parseEnvFile(path) {
  const out = {};
  const text = readFileSync(path, 'utf8');

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();

    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }

  return out;
}

const envFiles = [join(repoRoot, '.env'), join(repoRoot, '.env.local')];
let loaded = 0;

for (const file of envFiles) {
  if (!existsSync(file)) continue;
  const parsed = parseEnvFile(file);
  for (const [key, value] of Object.entries(parsed)) {
    // 已存在的真实环境变量优先（方便 CI 里覆盖）
    if (process.env[key] === undefined) process.env[key] = value;
  }
  loaded++;
  console.log(`[prisma] 已加载 ${file}`);
}

if (loaded === 0) {
  console.warn('[prisma] 未找到根目录 .env，请先 cp .env.example .env 并填写 DATABASE_URL');
}

if (!process.env.DATABASE_URL) {
  console.error('[prisma] 缺少 DATABASE_URL，无法继续');
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('用法：node scripts/prisma.mjs <prisma 子命令...>');
  process.exit(1);
}

const child = spawn('npx', ['prisma', ...args], {
  stdio: 'inherit',
  env: process.env,
  shell: process.platform === 'win32',
});

child.on('exit', (code) => process.exit(code ?? 0));
