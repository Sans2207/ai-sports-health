/**
 * 导入脚本共用工具
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Client } from 'pg';
import { parseCsv } from '../src/mifitness/csv.ts';

/** 从环境变量建连接（复用 DATABASE_URL，去掉 Prisma 专有的 schema 参数） */
export function createPgClient(): Client {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('缺少 DATABASE_URL 环境变量');
  return new Client({ connectionString: sanitizePgUrl(url) });
}

/** Prisma 的 `?schema=public` 参数 pg 不认，需要剥掉 */
export function sanitizePgUrl(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete('schema');
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * 流式读取 CSV 为对象数组，逐行 yield。
 * 221 万行的 fitness_data 不能一次性读入内存，这里做增量解析：
 * 用一个跨 chunk 的缓冲区，遇到换行且不在引号内才切行。
 */
export async function* streamCsvObjects(filePath: string): AsyncGenerator<Record<string, string>> {
  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 }),
    crlfDelay: Infinity,
  });

  let headers: string[] | null = null;
  let buffer = '';
  let inQuotes = false;
  let recordIndex = 0;

  for await (const line of rl) {
    buffer += (recordIndex === 0 && buffer === '' ? '' : '\n') + line;
    // 若引号未闭合，说明这条记录跨行，继续累积
    inQuotes = hasUnclosedQuote(buffer);
    if (inQuotes) continue;

    const parsed = parseCsv(buffer);
    const first = parsed.headers.length > 0 ? parsed.headers : [];
    if (!headers) {
      headers = first;
      buffer = '';
      recordIndex++;
      continue;
    }

    for (const row of parsed.rows) {
      const obj: Record<string, string> = {};
      headers.forEach((h, i) => {
        obj[h] = row[i] ?? '';
      });
      yield obj;
    }

    buffer = '';
    recordIndex++;
  }

  // 收尾
  if (buffer.trim() !== '' && headers) {
    const parsed = parseCsv(buffer);
    for (const row of parsed.rows) {
      const obj: Record<string, string> = {};
      headers.forEach((h, i) => {
        obj[h] = row[i] ?? '';
      });
      yield obj;
    }
  }
}

/** 判断文本中引号是否未闭合（奇数个 `"`） */
function hasUnclosedQuote(text: string): boolean {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '"') continue;
    if (text[i + 1] === '"') {
      i++;
      continue;
    }
    count++;
  }
  return count % 2 === 1;
}

/** 把数组切成固定大小的批次 */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 格式化耗时 */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}
