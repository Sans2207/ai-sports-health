/**
 * Gadgetbridge SQLite 读取层（零依赖，用 Node 22+ 内置的 `node:sqlite`）。
 *
 * 为什么用内置模块：
 *  - `better-sqlite3` 需要编译原生模块，Windows 上要 MSVC，成本高；
 *  - `node:sqlite` 是 Node 22.5+ 的内置模块（本项目 Node 24 已实测可用），
 *    同步 API、无额外依赖，正好适合「一次性读一个导出文件」。
 *
 * 安全边界：只读。Gadgetbridge 导出的库是用户数据快照，导入器不需要写它。
 */

import { DatabaseSync } from 'node:sqlite';

export interface GbDb {
  /** 表是否存在 */
  hasTable(name: string): boolean;
  /** 全部表名（调试/自检用） */
  tableNames(): string[];
  /** 取表的列名（用于防御性读取，缺列时能明确报错而不是静默读到 undefined） */
  columnNames(table: string): string[];
  /** 查询：返回对象数组 */
  all<T = Record<string, unknown>>(sql: string, params?: unknown[]): T[];
  /** 单值查询 */
  get<T = unknown>(sql: string, params?: unknown[]): T | undefined;
  close(): void;
}

export function openGadgetbridgeDb(path: string): GbDb {
  // readOnly：导入器绝不写用户的导出文件
  const db = new DatabaseSync(path, { readOnly: true });

  const hasTable = (name: string): boolean => {
    const row = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(name) as { name?: string } | undefined;
    return row?.name === name;
  };

  return {
    hasTable,
    tableNames(): string[] {
      const rows = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .all() as Array<{ name: string }>;
      return rows.map((r) => r.name);
    },
    columnNames(table: string): string[] {
      if (!hasTable(table)) return [];
      const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>;
      return rows.map((r) => r.name);
    },
    all<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
    get<T = unknown>(sql: string, params: unknown[] = []): T | undefined {
      return db.prepare(sql).get(...(params as never[])) as T | undefined;
    },
    close(): void {
      db.close();
    },
  };
}

/** 标识符转义（表名来自代码常量，不是用户输入；这里仍做一层防御） */
function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`非法的表名: ${name}`);
  }
  return `"${name}"`;
}
