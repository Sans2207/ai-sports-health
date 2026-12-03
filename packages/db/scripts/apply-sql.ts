/**
 * 按文件名顺序执行 packages/db/sql/*.sql
 *
 * 用途：prisma migrate deploy 之后补齐 Prisma 不擅长的部分
 * （扩展、GIN/向量索引、辅助函数）。
 * 全部脚本都是幂等的，可重复执行。
 *
 * 注意：`sql/optional/` 下的脚本**默认不执行**——它们会改变表结构语义
 * （目前只有 health_sample 按月分区，会与 Prisma 的单列自增主键冲突，
 * 见 docs/DEVIATIONS.md #2）。需要时显式执行：
 *   node --env-file=../../.env scripts/apply-sql.ts --with-optional
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgClient, formatMs } from './_lib.ts';

const here = dirname(fileURLToPath(import.meta.url));
const SQL_DIR = join(here, '..', 'sql');
const OPTIONAL_DIR = join(SQL_DIR, 'optional');

async function main(): Promise<void> {
  const withOptional = process.argv.includes('--with-optional');

  const required = readdirSync(SQL_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ file: join(SQL_DIR, f), label: f, optional: false }));

  const optional = withOptional
    ? readdirSync(OPTIONAL_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((f) => ({ file: join(OPTIONAL_DIR, f), label: `optional/${f}`, optional: true }))
    : [];

  const files = [...required, ...optional];

  if (files.length === 0) {
    console.log('没有找到可执行的 SQL 文件');
    return;
  }

  const client = createPgClient();
  await client.connect();

  console.log(`\n=== 执行 ${files.length} 个 SQL 脚本${withOptional ? '（含 optional）' : ''} ===\n`);

  for (const { file, label, optional: isOptional } of files) {
    const sql = readFileSync(file, 'utf8');
    const t0 = Date.now();
    try {
      await client.query(sql);
      console.log(`✓ ${label}  (${formatMs(Date.now() - t0)})`);
    } catch (err) {
      console.error(`✗ ${label} 失败：`, err instanceof Error ? err.message : err);
      // optional 脚本失败不阻塞后续（例如已经是分区表时会报错）
      if (!isOptional) {
        await client.end();
        process.exit(1);
      }
    }
  }

  await client.end();
  console.log('\n=== 完成 ===\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
