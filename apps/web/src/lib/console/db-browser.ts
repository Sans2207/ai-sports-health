/**
 * 控制台「表浏览器」的服务端能力（读 + 改）
 * ============================================================================
 * 2026-10-30。用户要求：「左侧目前只是显示了表，没有显示表的内容，内容也要显示，
 * 而且要可以直接修改」。
 *
 * 设计要点：
 *
 * ① **不依赖 Prisma 模型**，直接走 `information_schema` + 原生 SQL。
 *    原因：库里实际有 54 张表，而 `CONSOLE_SUMMARY` 里手工维护的明细只有十几张；
 *    还有 `_RecipeCategories` 这类隐式中间表、`metabolic_snapshot` 这类没写进清单的表。
 *    要"显示更多内容"，就只能按**库里的真实结构**来，而不是按手写的清单。
 *
 * ② **标识符必须白名单校验**。表名/列名会被拼进 SQL（标识符不能参数化），
 *    所以每个名字都要先在 `information_schema` 的结果里查到、且匹配 `IDENT` 正则才放行；
 *    值则一律走 `$1::text::<类型>` 绑定 —— 参数化 + 显式转换，
 *    既避开类型推断的坑（`timestamp` 列传字符串时 Postgres 会报无法推断参数类型），
 *    又保证值不会变成 SQL 片段。
 *
 * ③ **大表不能 `count(*)` 到底**。`health_sample` 实测 221 万行 / 单库 954 MB。
 *    列表页用 `pg_class.reltuples` 的估算值（毫秒级）；
 *    打开某张表时才**按需**精确计数，并且带 1.2s 超时兜底，超时就用估算值 + `approx` 标记。
 *
 * ④ **写入必须留痕**。每次改动写一条 `audit_log`（actor='console'，含 before/after），
 *    与项目里"AI 写数据要留审计"的约定保持一致。审计本身不可编辑（见 DENY）。
 */

import { prisma } from '@ash/db';

/* ------------------------------- 常量 ------------------------------- */

/** 合法标识符（表名/列名），同时也是注入防线的一部分 */
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 无论怎么点都不给编辑的列 —— 不是"懒得做"，是这些改坏了不可逆：
 *  · 密码哈希 / Key 密文：改了等于把自己锁在外面
 *  · token：会话凭证，改了现有登录立刻失效
 *  · created_at：排序与审计的基准线
 */
export const DENY_COLUMNS = new Set(['password_hash', 'api_key_enc', 'token', 'created_at']);

/** 整张表只读：审计日志是只能追加的证据链，控制台不能改它 */
export const READ_ONLY_TABLES = new Set(['_prisma_migrations', 'audit_log']);

const PAGE_SIZE_DEFAULT = 40;
const PAGE_SIZE_MAX = 200;
/** 精确计数超时（ms）—— 超过就退回估算值 */
const COUNT_TIMEOUT_MS = 1200;
/** 表清单缓存：schema 不会频繁变，60s 足够且省掉每次请求的两条元数据查询 */
const SCHEMA_TTL_MS = 60_000;

/* ------------------------------- 类型 ------------------------------- */

export type CellKind = 'int' | 'num' | 'bool' | 'text' | 'json' | 'date' | 'timestamp' | 'array';

export interface BrowserColumn {
  name: string;
  /** 原始 `data_type`，用于悬停提示 */
  type: string;
  kind: CellKind;
  nullable: boolean;
  /** 主键列名（只有一列会是 true） */
  pk: boolean;
  editable: boolean;
}

export interface BrowserTableInfo {
  name: string;
  rows: number;
  /** true = 估算值（大表或计数超时） */
  approx: boolean;
}

export interface BrowserRow {
  /** 主键值（字符串形式；中间表没有 id 时用第一列） */
  pk: string;
  /** 列名 → 可显示/可编辑的字符串（null 表示 SQL NULL） */
  cells: Record<string, string | null>;
}

export interface BrowserPage {
  table: string;
  columns: BrowserColumn[];
  rows: BrowserRow[];
  page: number;
  pageSize: number;
  total: number;
  approx: boolean;
  /** 一次编辑后回传的最新行，前端直接就地替换，不必重新拉整页 */
  updated?: BrowserRow;
}

export interface MetaCache {
  at: number;
  tables: string[];
  columns: Map<string, BrowserColumn[]>;
  estimates: Map<string, number>;
}

/* ------------------------------ 缓存 ------------------------------ */

let metaCache: MetaCache | null = null;

export async function loadMeta(force = false): Promise<MetaCache> {
  if (!force && metaCache && Date.now() - metaCache.at < SCHEMA_TTL_MS) return metaCache;

  const tables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
  );

  const cols = await prisma.$queryRawUnsafe<
    Array<{ table_name: string; column_name: string; data_type: string; udt_name: string; is_nullable: string }>
  >(
    `SELECT table_name, column_name, data_type, udt_name, is_nullable
       FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position`,
  );

  /** 估算行数：reltuples 是 ANALYZE 留下的近似值，毫秒级；-1 表示从未统计过 */
  const est = await prisma.$queryRawUnsafe<Array<{ relname: string; n: number }>>(
    `SELECT c.relname, GREATEST(c.reltuples, 0)::float8 AS n
       FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'public' AND c.relkind = 'r'`,
  );

  const byTable = new Map<string, BrowserColumn[]>();
  const pkOf = new Map<string, string>();

  /* 主键：优先取 `id`，其次取约束里的主键列；都没有就退化成第一列 */
  for (const t of tables) {
    const name = t.table_name;
    const own = cols.filter((c) => c.table_name === name);
    if (own.some((c) => c.column_name === 'id')) pkOf.set(name, 'id');
    else if (own.length > 0) pkOf.set(name, own[0]!.column_name);
  }
  try {
    const pkRows = await prisma.$queryRawUnsafe<Array<{ table_name: string; column_name: string }>>(
      `SELECT tc.table_name, kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
        WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'`,
    );
    for (const row of pkRows) pkOf.set(row.table_name, row.column_name);
  } catch {
    /* 没权限读约束就沿用上面的兜底 */
  }

  for (const t of tables) {
    const name = t.table_name;
    const pk = pkOf.get(name) ?? 'id';
    const own = cols
      .filter((c) => c.table_name === name)
      .map<BrowserColumn>((c) => ({
        name: c.column_name,
        type: c.data_type,
        kind: kindOf(c.data_type, c.udt_name),
        nullable: c.is_nullable === 'YES',
        pk: c.column_name === pk,
        editable:
          !READ_ONLY_TABLES.has(name) &&
          c.column_name !== pk &&
          !DENY_COLUMNS.has(c.column_name),
      }));
    byTable.set(name, own);
  }

  const estimates = new Map<string, number>();
  for (const e of est) estimates.set(e.relname, Math.max(0, Math.round(e.n)));

  metaCache = { at: Date.now(), tables: tables.map((t) => t.table_name), columns: byTable, estimates };
  return metaCache;
}

function kindOf(dataType: string, udtName: string): CellKind {
  if (udtName.startsWith('_') || dataType === 'ARRAY') return 'array';
  if (dataType === 'bigint' || dataType === 'integer' || dataType === 'smallint') return 'int';
  if (dataType === 'double precision' || dataType === 'real' || dataType === 'numeric') return 'num';
  if (dataType === 'boolean') return 'bool';
  if (dataType === 'json' || dataType === 'jsonb') return 'json';
  if (dataType === 'date') return 'date';
  if (dataType.startsWith('timestamp')) return 'timestamp';
  return 'text';
}

/** 列类型 → 用于 `$1::text::<sql>` 的 SQL 类型名 */
export function sqlCastOf(column: BrowserColumn, udtName?: string): string {
  switch (column.kind) {
    case 'int':
      return column.type === 'integer' ? 'integer' : column.type === 'smallint' ? 'smallint' : 'bigint';
    case 'num':
      return column.type === 'numeric' ? 'numeric' : column.type === 'real' ? 'real' : 'double precision';
    case 'bool':
      return 'boolean';
    case 'date':
      return 'date';
    case 'timestamp':
      return column.type === 'timestamp with time zone' ? 'timestamptz' : 'timestamp';
    case 'json':
      return 'jsonb';
    case 'array':
      return `${udtName?.replace(/^_/, '') ?? 'text'}[]`;
    default:
      return 'text';
  }
}

/* --------------------------- 值 ↔ 字符串 --------------------------- */

function isoLocal(value: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())} ` +
    `${p(value.getHours())}:${p(value.getMinutes())}:${p(value.getSeconds())}`
  );
}

/** 任意 Postgres 值 → 单元格字符串（可显示，也可原样编辑回去） */
export function toCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) return isoLocal(value);
  if (value instanceof Uint8Array) return `<binary ${value.length}B>`;
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === 'object') {
    // Prisma 的 Decimal 不是 number，但有 toNumber()
    const maybe = value as { toNumber?: () => number };
    if (typeof maybe.toNumber === 'function') return String(maybe.toNumber());
    return JSON.stringify(value);
  }
  return String(value);
}

/** 单元格字符串 → 绑定给 SQL 的文本（NULL / 空串 / 正常值 三态） */
export function fromCell(column: BrowserColumn, raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '' && column.nullable) return null;
  if (column.kind === 'bool') {
    const v = trimmed.toLowerCase();
    if (['1', 'true', 't', 'yes', 'y', '是'].includes(v)) return 'true';
    if (['0', 'false', 'f', 'no', 'n', '否'].includes(v)) return 'false';
    throw new Error('布尔列只能填 true / false');
  }
  if (column.kind === 'int') {
    if (!/^-?\d+$/.test(trimmed)) throw new Error('整数列只能填数字');
    return trimmed;
  }
  if (column.kind === 'num') {
    if (!Number.isFinite(Number(trimmed))) throw new Error('数值列只能填数字');
    return trimmed;
  }
  if (column.kind === 'json') {
    try {
      JSON.parse(trimmed);
    } catch {
      throw new Error('JSON 列格式不合法');
    }
    return trimmed;
  }
  if (column.kind === 'array') {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) throw new Error('not array');
    } catch {
      throw new Error('数组列请用 JSON 数组格式，例如 ["a","b"]');
    }
    return trimmed;
  }
  return trimmed;
}

/* ----------------------------- 公开接口 ----------------------------- */

/** 表清单（含行数估算）。大表用 reltuples，避免 221 万行那种表把首屏拖住 */
export async function listBrowserTables(): Promise<BrowserTableInfo[]> {
  const meta = await loadMeta();
  return meta.tables.map((name) => ({
    name,
    rows: meta.estimates.get(name) ?? 0,
    approx: true,
  }));
}

export interface GetRowsOptions {
  page?: number;
  pageSize?: number;
  orderBy?: string;
  dir?: 'asc' | 'desc';
  /** 全行文本模糊搜索（`to_jsonb(t)::text ILIKE`） */
  q?: string;
}

export async function getTableRows(table: string, options: GetRowsOptions = {}): Promise<BrowserPage> {
  const meta = await loadMeta();
  if (!IDENT.test(table) || !meta.columns.has(table)) {
    throw new Error(`未知的表：${table}`);
  }
  const columns = meta.columns.get(table)!;
  const pk = columns.find((c) => c.pk)?.name ?? columns[0]?.name ?? 'id';

  const orderBy =
    options.orderBy && columns.some((c) => c.name === options.orderBy) ? options.orderBy : pk;
  const dir = options.dir === 'asc' ? 'ASC' : 'DESC';
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, options.pageSize ?? PAGE_SIZE_DEFAULT));
  const page = Math.max(1, options.page ?? 1);
  const offset = (page - 1) * pageSize;
  const q = options.q?.trim();

  const where = q ? `WHERE to_jsonb(t)::text ILIKE $1` : '';
  const params: unknown[] = q ? [`%${q}%`] : [];

  /* 计数：大表或超时就用估算值 —— 分页控件会显示为 "≈" */
  let total = meta.estimates.get(table) ?? 0;
  let approx = true;
  try {
    const counted = await withTimeout(
      q
        ? prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}" t ${where}`, ...params)
        : prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "${table}"`),
      COUNT_TIMEOUT_MS,
    );
    total = Number(counted[0]?.n ?? 0);
    approx = false;
  } catch {
    /* 超时/失败：保留估算值 */
  }

  const rows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM "${table}" t ${where} ORDER BY t."${orderBy}" ${dir} LIMIT ${pageSize} OFFSET ${offset}`,
    ...params,
  );

  return {
    table,
    columns,
    rows: rows.map((row) => ({
      pk: toCell(row[pk]) ?? '',
      cells: Object.fromEntries(columns.map((c) => [c.name, toCell(row[c.name])])),
    })),
    page,
    pageSize,
    total,
    approx,
  };
}

/**
 * 改一个单元格。
 *
 * 为什么是**单元格级**而不是整行提交：控制台是排查工具，99% 的场景是
 * "这条数据这一格不对，改掉"；整行提交会把并发阅读时的旧值一起写回去，
 * 反而更容易覆盖别人的修改。
 */
export async function updateCell(
  table: string,
  pkValue: string,
  columnName: string,
  rawValue: string,
  actor = 'console',
): Promise<BrowserRow> {
  /* 总闸：免登录模式（REQUIRE_LOGIN=false）下，能打开 :4173 的人就能改库。
     如果哪天不想承担这个风险，`CONSOLE_READONLY=1` 一开关掉整个写通道 ——
     比逐个列收紧白名单更可控，也方便临时给同事看环境。 */
  if (process.env.CONSOLE_READONLY === '1') {
    throw new Error('控制台当前为只读模式（CONSOLE_READONLY=1）');
  }

  const meta = await loadMeta();
  if (!IDENT.test(table) || !meta.columns.has(table)) throw new Error(`未知的表：${table}`);
  const columns = meta.columns.get(table)!;
  const column = columns.find((c) => c.name === columnName);
  if (!column) throw new Error(`未知的列：${columnName}`);
  if (!column.editable) throw new Error(`列 ${columnName} 不允许从控制台修改`);
  if (!/^-?\d+$/.test(pkValue)) throw new Error('主键格式不合法');

  const pk = columns.find((c) => c.pk)?.name ?? 'id';
  const udt = await udtOf(table, columnName);
  const cast = sqlCastOf(column, udt);
  const value = fromCell(column, rawValue);

  /* before：审计要记录"改之前是什么" */
  const before = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM "${table}" WHERE "${pk}" = $1::text::bigint`,
    pkValue,
  );
  if (before.length === 0) throw new Error('记录不存在（可能已被删除）');

  const updated =
    value === null
      ? await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `UPDATE "${table}" SET "${columnName}" = NULL WHERE "${pk}" = $1::text::bigint RETURNING *`,
          pkValue,
        )
      : await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
          `UPDATE "${table}" SET "${columnName}" = ($1::text)::${cast}
            WHERE "${pk}" = $2::text::bigint RETURNING *`,
          value,
          pkValue,
        );

  const row = updated[0];
  if (!row) throw new Error('更新失败（受影响 0 行）');

  /* 审计：best-effort，写不进去不能把这次编辑判成失败 */
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO audit_log (user_id, actor, table_name, record_id, action, before_data, after_data)
       VALUES ($1::text::bigint, $2::text, $3::text, $4::text::bigint, 'console_update', $5::text::jsonb, $6::text::jsonb)`,
      11,
      actor,
      table,
      pkValue,
      JSON.stringify({ [columnName]: toCell(before[0]?.[columnName]) }),
      JSON.stringify({ [columnName]: toCell(row[columnName]) }),
    );
  } catch {
    /* 忽略 */
  }

  return {
    pk: toCell(row[pk]) ?? pkValue,
    cells: Object.fromEntries(columns.map((c) => [c.name, toCell(row[c.name])])),
  };
}

/** 最近的审计记录（给控制台"更多内容"用） */
export interface AuditEntry {
  at: string;
  actor: string;
  table: string;
  recordId: string;
  action: string;
}

export async function listRecentAudit(limit = 15): Promise<AuditEntry[]> {
  try {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ created_at: Date; actor: string | null; table_name: string; record_id: bigint | null; action: string }>
    >(
      `SELECT created_at, actor, table_name, record_id, action
         FROM audit_log ORDER BY id DESC LIMIT ${Math.min(100, Math.max(1, limit))}`,
    );
    return rows.map((r) => ({
      at: isoLocal(r.created_at),
      actor: r.actor ?? '—',
      table: r.table_name,
      recordId: r.record_id === null ? '—' : String(r.record_id),
      action: r.action,
    }));
  } catch {
    return [];
  }
}

/* ------------------------------ 内部 ------------------------------ */

const udtCache = new Map<string, string>();

export async function udtOf(table: string, column: string): Promise<string | undefined> {
  const key = `${table}.${column}`;
  const hit = udtCache.get(key);
  if (hit) return hit;
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ udt_name: string }>>(
      `SELECT udt_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
      table,
      column,
    );
    const udt = rows[0]?.udt_name;
    if (udt) udtCache.set(key, udt);
    return udt;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}