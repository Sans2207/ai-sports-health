/**
 * 极简 CSV 解析器
 *
 * 小米导出的 CSV 里含引号包裹的 JSON（内含逗号），不能简单按逗号切。
 * 这里实现 RFC 4180 的核心行为：双引号包裹、`""` 转义、字段内允许换行。
 * 不引第三方依赖，保证导入脚本可离线运行。
 */

export interface CsvTable {
  headers: string[];
  rows: string[][];
}

/** 解析 CSV 文本为二维数组 */
export function parseCsv(text: string): CsvTable {
  // 去掉 BOM（Excel 导出的 UTF-8 常带）
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // 忽略，等 \n 处理
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  // 收尾（文件不以换行结束）
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const [headerRow, ...dataRows] = rows;
  const headers = (headerRow ?? []).map((h) => h.trim());

  // 丢掉全空行
  const filtered = dataRows.filter((r) => r.some((cell) => cell.trim() !== ''));

  return { headers, rows: filtered };
}

/** 解析为对象数组（列数不齐时补空串） */
export function parseCsvObjects(text: string): Array<Record<string, string>> {
  const { headers, rows } = parseCsv(text);
  return rows.map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? '';
    });
    return obj;
  });
}

/** 安全取字段：忽略大小写与下划线差异 */
export function pick(row: Record<string, string>, ...keys: string[]): string | undefined {
  const normalized = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    normalized.set(k.toLowerCase().replace(/[_\s]/g, ''), v);
  }
  for (const key of keys) {
    const hit = normalized.get(key.toLowerCase().replace(/[_\s]/g, ''));
    if (hit !== undefined && hit !== '') return hit;
  }
  return undefined;
}

/** 安全数字 */
export function toNumber(value: string | undefined | null): number | null {
  if (value == null) return null;
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

/** 安全整数 */
export function toInt(value: string | undefined | null): number | null {
  const n = toNumber(value);
  return n == null ? null : Math.round(n);
}

/** 安全 JSON 解析 */
export function toJson<T = unknown>(value: string | undefined | null): T | null {
  if (!value) return null;
  const raw = value.trim();
  if (raw === '' || raw === 'null' || raw === '{}' ) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
