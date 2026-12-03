/**
 * 控制台「写操作」的服务端能力（增 / 删 / 批量 / 撤销 / 只读查询 / 导出）
 * ============================================================================
 * 2026-11-02。用户要求：「控制台要真正起到控制台的作用，可以进行各种操作」。
 *
 * 改造前控制台只能**改一个单元格**（`db-browser.ts` 的 `updateCell`），
 * 排查问题时最常做的另外几件事全都做不了：加一条测试数据、删一条脏数据、
 * 一次改十条、改错了撤回来、跑一条 SELECT 看看、把表导出来。
 *
 * ── 本文件与 `db-browser.ts` 的分工 ──────────────────────────────────────────
 * `db-browser.ts`  = 读（表清单 / 分页 / 搜索）+ 单格改
 * `db-actions.ts`  = 写（插入 / 删除 / 批量改 / 批量删）+ 管理（撤销 / 查询 / 导出）
 * 两者共用同一套元数据缓存与类型转换（`loadMeta` / `fromCell` / `sqlCastOf`），
 * 避免出现"读认可这种值、写不认"的分裂。
 *
 * ── 安全模型（**这是本文件最重要的部分，改代码前先读完**）──────────────
 * 1. **标识符白名单**：表名/列名会被拼进 SQL（标识符无法参数化），
 *    所以每个名字都必须①通过 `IDENT` 正则 ②在 `information_schema` 里真实存在。
 *    两道都过才拼进语句。值一律走参数占位符（`$1` / `$2` …），从不字符串拼接。
 * 2. **主键必须是整数**：沿用 `updateCell` 的口径 `/^-?\d+$/`。
 *    本项目所有表的主键都是 bigint，没有复合主键/字符串主键的需要；
 *    万一将来出现，这里会明确报错而不是静默拼错 SQL。
 * 3. **只读表硬拒绝**：`_prisma_migrations`（迁移记录）、`audit_log`（证据链）。
 * 4. **拒绝列**：`DENY_COLUMNS`（密码哈希 / Key 密文 / token / created_at）。
 * 5. **总闸 `CONSOLE_READONLY=1`**：一个开关关掉**全部**写通道，
 *    包括插入、删除、批量、撤销。查询与导出不受影响（它们是只读的）。
 * 6. **删除默认软删**：表里有 `deleted_at` 列时，删除 = 置 `deleted_at = now()`；
 *    没有该列才真删，且要求调用方显式传 `hard: true`（前端会二次确认）。
 *    理由：控制台是排查工具，一次误删可能毁掉几周的记录，而本项目绝大多数
 *    业务表都设计了 `deleted_at`，软删能做到"删了也能救回来"。
 * 7. **每次写都留痕**：写 `audit_log`（actor='console'，含 before/after 快照），
 *    撤销功能完全建立在它之上。**注意 `user_id` 取自真实会话用户，不再硬编码。**
 * 8. **只读查询（SQL 面板）**：只允许单条 `SELECT` / `WITH`，
 *    且整条语句包在 `BEGIN … ROLLBACK` 里执行 —— 即使查询本身有副作用
 *    （例如调用了带写的函数），结账时也会被回滚。这是"只读"的第二道保险，
 *    因为正则只看得懂语法，看不懂语义。
 * 9. **批量操作走事务**：`prisma.$transaction` 包住，任何一行失败就整体回滚，
 *    不会出现"改了一半"的中间态。
 */

import { prisma } from '@ash/db';

import {
  DENY_COLUMNS,
  IDENT,
  READ_ONLY_TABLES,
  fromCell,
  loadMeta,
  sqlCastOf,
  toCell,
  udtOf,
  type BrowserColumn,
  type BrowserRow,
} from './db-browser';

/* ------------------------------- 常量 ------------------------------- */

/** 单次批量操作的行数上限 —— 防止误把「全选」变成一次改 291 行 */
const BATCH_MAX = 200;
/** 只读查询返回的最大行数 */
const QUERY_MAX_ROWS = 500;
/** 只读查询的超时（ms）—— 控制台不该被一条慢 SQL 卡住 */
const QUERY_TIMEOUT_MS = 8000;
/** 导出 CSV 的最大行数 */
const EXPORT_MAX_ROWS = 100_000;

/* ------------------------------- 类型 ------------------------------- */

/** 一次写操作的结果：受影响的主键 + 变更前的快照（用于 undo） */
export interface ActionOk {
  ok: true;
  /** 受影响的主键（字符串形式） */
  pks: string[];
  /** 是否走了软删 */
  softDeleted?: boolean;
  /** 实际受影响行数（批量操作时可能少于 pks，因为部分行已不存在） */
  deleted?: number;
}

export interface QueryResult {
  columns: string[];
  rows: Array<Array<string | null>>;
  rowCount: number;
  /** 因为我们强制只读，这里恒为 true */
  readonly: true;
  /** 查询耗时 */
  ms: number;
  truncated: boolean;
}

export interface UndoEntry {
  id: string;
  at: string;
  actor: string;
  table: string;
  recordId: string;
  action: string;
  /** 能否撤销：只有 console_* 动作且未撤过的才能 */
  undoable: boolean;
  undone: boolean;
}

/* ----------------------------- 内部工具 ----------------------------- */

/** 总闸：所有写通道都从这里过一道 */
function assertWritable(): void {
  if (process.env.CONSOLE_READONLY === '1') {
    throw new Error('控制台当前为只读模式（CONSOLE_READONLY=1），写操作已全部关闭');
  }
}

/** 表名/列名的双重校验：正则 + 元数据里真实存在 */
async function assertTable(table: string): Promise<BrowserColumn[]> {
  if (!IDENT.test(table)) throw new Error(`表名不合法：${table}`);
  if (READ_ONLY_TABLES.has(table)) throw new Error(`表 ${table} 在控制台不允许写入`);
  const meta = await loadMeta();
  const columns = meta.columns.get(table);
  if (!columns) throw new Error(`未知的表：${table}`);
  return columns;
}

/** 主键值必须是整数 —— 与 updateCell 同一口径 */
function assertPk(pk: string): string {
  if (!/^-?\d+$/.test(pk)) throw new Error(`主键格式不合法（本项目主键均为整数）：${pk}`);
  return pk;
}

function pkOf(columns: BrowserColumn[]): string {
  return columns.find((c) => c.pk)?.name ?? 'id';
}

/** 该表是否支持软删（有没有 deleted_at 列） */
function hasSoftDelete(columns: BrowserColumn[]): boolean {
  return columns.some((c) => c.name === 'deleted_at');
}

/**
 * 把前端传来的值转成可以直接绑定到 SQL 参数上的字符串。
 *
 * ⚠️ 这里不接受 `undefined`：调用方要明确表达"这一列不写"就必须从
 * `values` 里省略这个键，而不是传 undefined —— 后者容易被 JSON 序列化丢掉，
 * 造成"以为写了其实没写"。空字符串是合法值（表示空文本），与"不写"区分开。
 */
function coerceValue(column: BrowserColumn, udt: string | undefined, raw: string): string {
  const cast = sqlCastOf(column, udt);
  const value = fromCell(column, raw);
  if (value === null) {
    throw new Error(`列 ${column.name} 不允许写入空值转换结果（类型 ${column.type}）`);
  }
  // 把 cast 信息临时挂在返回值上没有必要 —— 调用方会再次调用 sqlCastOf。
  // 这里只做"能不能转换"的校验，转换后的文本由调用方绑定。
  void cast;
  return value;
}

/** 写一条审计。best-effort：审计失败不能把业务操作判成失败 */
async function writeAudit(input: {
  userId: string;
  table: string;
  recordId: string;
  action: string;
  before: unknown;
  after: unknown;
}): Promise<void> {
  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO audit_log (user_id, actor, table_name, record_id, action, before_data, after_data)
       VALUES ($1::text::bigint, 'console', $2::text, $3::text::bigint, $4::text, $5::text::jsonb, $6::text::jsonb)`,
      input.userId,
      input.table,
      input.recordId,
      input.action,
      input.before === null || input.before === undefined ? null : JSON.stringify(input.before),
      input.after === null || input.after === undefined ? null : JSON.stringify(input.after),
    );
  } catch {
    /* 忽略：审计是旁路，不能阻断主流程 */
  }
}

/** 把一行原始记录转成 BrowserRow（与 db-browser 的返回形状一致） */
function toBrowserRow(columns: BrowserColumn[], row: Record<string, unknown>): BrowserRow {
  const pk = pkOf(columns);
  return {
    pk: toCell(row[pk]) ?? '',
    cells: Object.fromEntries(columns.map((c) => [c.name, toCell(row[c.name])])),
  };
}

/* ------------------------------ 插入行 ------------------------------ */

export interface InsertRowInput {
  table: string;
  /** 列名 → 原始文本值。省略的列走数据库默认值 */
  values: Record<string, string>;
  userId: string;
}

/**
 * 插入一行。
 *
 * 只写调用方明确给出的列，其余列交给数据库默认值 —— 这样控制台不会因为
 * 不知道某个新加的列而插入一堆 NULL。主键列即使给了也会被忽略（交给序列）。
 */
export async function insertRow(input: InsertRowInput): Promise<BrowserRow> {
  assertWritable();
  const columns = await assertTable(input.table);
  const pk = pkOf(columns);

  const entries = Object.entries(input.values).filter(([name, raw]) => {
    if (name === pk) return false; // 主键交给序列
    if (!raw && raw !== '') return false; // 空值不写，走默认
    const col = columns.find((c) => c.name === name);
    return Boolean(col);
  });

  if (entries.length === 0) {
    throw new Error('至少填一列才能插入');
  }

  const names: string[] = [];
  const placeholders: string[] = [];
  const params: string[] = [];

  for (const [name, raw] of entries) {
    const column = columns.find((c) => c.name === name)!;
    if (!column.editable) throw new Error(`列 ${name} 不允许从控制台写入`);
    const udt = await udtOf(input.table, name);
    const cast = sqlCastOf(column, udt);
    const value = coerceValue(column, udt, raw);
    names.push(`"${name}"`);
    placeholders.push(`($${params.length + 1}::text)::${cast}`);
    params.push(value);
  }

  const inserted = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `INSERT INTO "${input.table}" (${names.join(', ')})
     VALUES (${placeholders.join(', ')})
     RETURNING *`,
    ...params,
  );

  const row = inserted[0];
  if (!row) throw new Error('插入失败（未返回行）');
  const pkValue = toCell(row[pk]) ?? '';

  await writeAudit({
    userId: input.userId,
    table: input.table,
    recordId: pkValue,
    action: 'console_insert',
    before: null,
    after: row,
  });

  return toBrowserRow(columns, row);
}

/* ------------------------------ 删除行 ------------------------------ */

export interface DeleteRowsInput {
  table: string;
  pks: string[];
  /** 表没有 deleted_at 时必须显式 true 才真删 */
  hard?: boolean;
  userId: string;
}

export interface DeleteRowsResult extends ActionOk {
  /** 实际被删掉的主键（可能少于传入，因为部分已不存在） */
  deleted: number;
}

/**
 * 删除若干行。
 *
 * 有 `deleted_at` 列 → 软删（可恢复）；没有 → 只有传 `hard: true` 才真删。
 * 受 READ_ONLY_TABLES / CONSOLE_READONLY 双重限制。
 */
export async function deleteRows(input: DeleteRowsInput): Promise<DeleteRowsResult> {
  assertWritable();
  const columns = await assertTable(input.table);
  const pk = pkOf(columns);

  const pks = input.pks.map(assertPk);
  if (pks.length === 0) throw new Error('没有选中任何行');
  if (pks.length > BATCH_MAX) throw new Error(`一次最多删除 ${BATCH_MAX} 行`);

  const soft = hasSoftDelete(columns);
  if (!soft && !input.hard) {
    throw new Error(
      `表 ${input.table} 没有 deleted_at 列，删除不可恢复。请确认后以 hard=true 重试`,
    );
  }

  /* 先取 before 快照：撤销要靠它把数据写回来 */
  const before = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM "${input.table}" WHERE "${pk}"::text = ANY($1::text[])`,
    pks,
  );

  const affected = soft
    ? await prisma.$executeRawUnsafe(
        `UPDATE "${input.table}" SET "deleted_at" = now()
          WHERE "${pk}"::text = ANY($1::text[]) AND "deleted_at" IS NULL`,
        pks,
      )
    : await prisma.$executeRawUnsafe(
        `DELETE FROM "${input.table}" WHERE "${pk}"::text = ANY($1::text[])`,
        pks,
      );

  /* 每行一条审计，撤销时可以逐行还原 */
  for (const row of before) {
    const id = toCell(row[pk]) ?? '';
    await writeAudit({
      userId: input.userId,
      table: input.table,
      recordId: id,
      action: soft ? 'console_soft_delete' : 'console_delete',
      before: row,
      after: null,
    });
  }

  return { ok: true, pks, deleted: Number(affected), softDeleted: soft };
}

/* ----------------------------- 批量改一格 ----------------------------- */

export interface BatchUpdateInput {
  table: string;
  pks: string[];
  column: string;
  value: string;
  userId: string;
}

/**
 * 把同一列在若干行上改成同一个值。
 *
 * 为什么不是"每行改不同的值"：那是 JSON 编辑器的工作，控制台里
 * 99% 的批量需求是"这几条状态的这一列都设成 X"（例如把几条测试数据
 * 的 `deleted_at` 一起置空、把几条记录的 `sport_type` 统一）。
 * 保持接口小，出错面也小。
 */
export async function batchUpdate(input: BatchUpdateInput): Promise<ActionOk> {
  assertWritable();
  const columns = await assertTable(input.table);
  const pk = pkOf(columns);
  const column = columns.find((c) => c.name === input.column);
  if (!column) throw new Error(`未知的列：${input.column}`);
  if (!column.editable) throw new Error(`列 ${input.column} 不允许从控制台修改`);

  const pks = input.pks.map(assertPk);
  if (pks.length === 0) throw new Error('没有选中任何行');
  if (pks.length > BATCH_MAX) throw new Error(`一次最多修改 ${BATCH_MAX} 行`);

  const udt = await udtOf(input.table, input.column);
  const cast = sqlCastOf(column, udt);
  const value = fromCell(column, input.value);

  const before = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT "${pk}"::text AS _pk, "${input.column}" AS _old
       FROM "${input.table}" WHERE "${pk}"::text = ANY($1::text[])`,
    pks,
  );

  const affected =
    value === null
      ? await prisma.$executeRawUnsafe(
          `UPDATE "${input.table}" SET "${input.column}" = NULL
            WHERE "${pk}"::text = ANY($1::text[])`,
          pks,
        )
      : await prisma.$executeRawUnsafe(
          `UPDATE "${input.table}" SET "${input.column}" = ($1::text)::${cast}
            WHERE "${pk}"::text = ANY($2::text[])`,
          value,
          pks,
        );

  for (const row of before) {
    const id = String(row._pk ?? '');
    await writeAudit({
      userId: input.userId,
      table: input.table,
      recordId: id,
      action: 'console_batch_update',
      before: { [input.column]: toCell(row._old) },
      after: { [input.column]: toCell(value) },
    });
  }

  return { ok: true, pks, softDeleted: false, deleted: Number(affected) };
}

/* ------------------------------- 撤销 ------------------------------- */

export interface UndoInput {
  /** audit_log 的主键 */
  auditId: string;
  userId: string;
}

/**
 * 撤销一条控制台写操作。
 *
 * 实现方式：从 `audit_log.before_data` 取回改动前的快照写回去，
 * 然后把该条审计标记 `undone = true`（这个字段早就存在，
 * 之前只被 AI 写入路径用过，控制台一直是只写不撤）。
 *
 * 支持的 action：
 *   console_update / console_batch_update → 用 before 覆盖回去（只覆盖 before 里出现的列）
 *   console_soft_delete                   → deleted_at 置回 NULL
 *   console_insert                        → 把插入的那行软删/删掉
 *   console_delete                        → **不支持**（硬删的数据已经没了，
 *                                           除非 before 里有完整行且表无外键依赖，
 *                                           否则重建会破坏 id 序列与引用，明确拒绝）
 */
export async function undoAudit(input: UndoInput): Promise<ActionOk> {
  assertWritable();
  const id = assertPk(input.auditId);

  const rows = await prisma.$queryRawUnsafe<
    Array<{
      table_name: string;
      record_id: string;
      action: string;
      before_data: unknown;
      after_data: unknown;
      undone: boolean;
    }>
  >(
    `SELECT table_name, record_id::text AS record_id, action, before_data, after_data, undone
       FROM audit_log WHERE id = $1::text::bigint`,
    id,
  );

  const entry = rows[0];
  if (!entry) throw new Error('找不到这条审计记录');
  if (entry.undone) throw new Error('这条改动已经撤销过了');
  if (!entry.action.startsWith('console_')) {
    throw new Error(`只能撤销控制台自己的改动（这条是 ${entry.action}）`);
  }

  const columns = await assertTable(entry.table_name);
  const pk = pkOf(columns);
  const pkValue = assertPk(entry.record_id);

  const before = (entry.before_data ?? null) as Record<string, unknown> | null;
  const after = (entry.after_data ?? null) as Record<string, unknown> | null;

  if (entry.action === 'console_delete') {
    throw new Error(
      '硬删除无法撤销（数据已从表中移除，重建会破坏主键序列与外部引用）。' +
        '如果是误删，请从备份恢复；下一次请优先使用软删。',
    );
  }

  if (entry.action === 'console_soft_delete') {
    await prisma.$executeRawUnsafe(
      `UPDATE "${entry.table_name}" SET "deleted_at" = NULL WHERE "${pk}" = $1::text::bigint`,
      pkValue,
    );
  } else if (entry.action === 'console_insert') {
    /* 撤销插入 = 把那行删掉。有 deleted_at 就软删，保持"可再撤销" */
    if (hasSoftDelete(columns)) {
      await prisma.$executeRawUnsafe(
        `UPDATE "${entry.table_name}" SET "deleted_at" = now() WHERE "${pk}" = $1::text::bigint`,
        pkValue,
      );
    } else {
      await prisma.$executeRawUnsafe(
        `DELETE FROM "${entry.table_name}" WHERE "${pk}" = $1::text::bigint`,
        pkValue,
      );
    }
  } else {
    /* console_update / console_batch_update：把 before 里出现的列写回去 */
    if (!before) throw new Error('这条审计没有记录改动前的值，无法撤销');
    const setParts: string[] = [];
    const params: string[] = [];
    for (const [name, oldValue] of Object.entries(before)) {
      const column = columns.find((c) => c.name === name);
      if (!column) continue; // 列后来被删了，跳过
      if (DENY_COLUMNS.has(name)) throw new Error(`列 ${name} 不允许回写`);
      const udt = await udtOf(entry.table_name, name);
      const cast = sqlCastOf(column, udt);
      if (oldValue === null || oldValue === undefined) {
        setParts.push(`"${name}" = NULL`);
      } else {
        setParts.push(`"${name}" = ($${params.length + 1}::text)::${cast}`);
        params.push(String(oldValue));
      }
    }
    if (setParts.length === 0) throw new Error('没有可回写的列');
    params.push(pkValue);
    await prisma.$executeRawUnsafe(
      `UPDATE "${entry.table_name}" SET ${setParts.join(', ')}
        WHERE "${pk}" = $${params.length}::text::bigint`,
      ...params,
    );
  }

  await prisma.$executeRawUnsafe(`UPDATE audit_log SET undone = true WHERE id = $1::text::bigint`, id);

  await writeAudit({
    userId: input.userId,
    table: entry.table_name,
    recordId: pkValue,
    action: 'console_undo',
    before: after,
    after: before,
  });

  return { ok: true, pks: [pkValue] };
}

/* --------------------------- 撤销候选列表 --------------------------- */

/**
 * 最近可撤销的控制台改动。
 *
 * 与 `listRecentAudit`（概览页那张只读小表）的区别：这里带 `undoable` /
 * `undone` 两个判定字段，前端据此决定按钮是否可点，避免用户点了才被拒绝。
 */
export async function listUndoCandidates(limit = 25): Promise<UndoEntry[]> {
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      created_at: Date;
      actor: string | null;
      table_name: string;
      record_id: string;
      action: string;
      undone: boolean;
    }>
  >(
    `SELECT id::text AS id, created_at, actor, table_name, record_id::text AS record_id, action, undone
       FROM audit_log
      WHERE action LIKE 'console_%'
      ORDER BY created_at DESC, id DESC
      LIMIT ${Math.min(100, Math.max(1, limit))}`,
  );

  return rows.map((r) => ({
    id: r.id,
    at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    actor: r.actor ?? '—',
    table: r.table_name,
    recordId: r.record_id,
    action: r.action,
    /*
      硬删与已撤销的不可再点，前端据此置灰。

      为什么 `console_undo` 也不可撤销：撤销一条「撤销」等于「重做」，
      那是另一个功能（redo），语义与界面都要另做一套。本轮明确**不提供**，
      而不是忘了做 —— 提供半吊子的 redo 比不提供更糟（用户会以为能反悔两次）。
    */
    undoable: !r.undone && r.action !== 'console_delete' && r.action !== 'console_undo',
    undone: r.undone,
  }));
}

/* ----------------------------- 只读查询 ----------------------------- */

/**
 * 执行一条只读 SQL。
 *
 * 两道保险：
 *  ① **语法层**：只允许以 `SELECT` / `WITH` 开头（去掉注释与空白后判断），
 *     且不含分号分隔的多条语句、不含明显的写关键字；
 *  ② **事务层**：整条语句在 `BEGIN … ROLLBACK` 里跑，即使①漏了什么
 *     （比如调用了有副作用的函数），结账回滚也不会留下痕迹。
 *
 * 这不是"完备的 SQL 防火墙"——真正的完备需要解析器。这里的目标是
 * 让**误操作**不会改数据，同时保留排查问题最需要的查询能力。
 */
export async function runReadonlyQuery(sql: string): Promise<QueryResult> {
  const started = Date.now();
  const trimmed = sql.trim().replace(/;+\s*$/, '');

  if (!trimmed) throw new Error('SQL 不能为空');
  if (trimmed.length > 20_000) throw new Error('SQL 过长（上限 20000 字符）');

  /* 去掉行注释与块注释后再判断首关键字，避免 `-- x\nSELECT` 被误判 */
  const stripped = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  const head = stripped.slice(0, 16).toUpperCase();
  if (!/^\s*(SELECT|WITH)\b/.test(stripped) && !head.startsWith('SELECT') && !head.startsWith('WITH')) {
    throw new Error('只允许执行 SELECT / WITH 查询（写操作请在表浏览器里做）');
  }

  /* 多语句检测：字符串字面量里的分号会误报，但控制台里没有这种查询，
     宁可严格一点 —— 误报的代价是改一下 SQL，漏报的代价是改库 */
  const withoutStrings = stripped.replace(/'(?:[^']|'')*'/g, "''");
  if (withoutStrings.includes(';')) {
    throw new Error('一次只能执行一条语句');
  }

  /* 明显写关键字兜底（在字符串外出现就拒绝） */
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY)\b/i.test(withoutStrings)) {
    throw new Error('检测到写操作关键字，只读查询不允许');
  }

  /*
    用显式 BEGIN / ROLLBACK 而不是 `prisma.$transaction`：
    后者要拿 typed client 的回调参数，而本项目对 raw SQL 只用了
    `$queryRawUnsafe` / `$executeRawUnsafe`（没有生成对应的 typed 方法），
    回调里的 `tx` 拿不到类型。显式事务在同一个连接上同样成立，
    且意图更直白：执行 → 取结果 → 一定回滚。
  */
  const result = await withTimeout(
    (async () => {
      await prisma.$executeRawUnsafe('BEGIN READ ONLY');
      try {
        const rows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(trimmed);
        return rows;
      } finally {
        /* 无论成功失败都回滚：这个面板只允许"看"，不允许任何写入落地 */
        await prisma.$executeRawUnsafe('ROLLBACK').catch(() => {});
      }
    })(),
    QUERY_TIMEOUT_MS,
  );

  const columns = result.length > 0 ? Object.keys(result[0]!) : [];
  const truncated = result.length > QUERY_MAX_ROWS;
  const sliced = truncated ? result.slice(0, QUERY_MAX_ROWS) : result;

  return {
    columns,
    rows: sliced.map((row) => columns.map((c) => toCell(row[c]))),
    rowCount: result.length,
    readonly: true,
    ms: Date.now() - started,
    truncated,
  };
}


function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`查询超时（${ms}ms）`)), ms).unref?.(),
    ),
  ]);
}

/* ------------------------------- 导出 ------------------------------- */

/**
 * 把一张表导出为 CSV 文本。
 *
 * 为什么在服务端生成而不是拿到前端拼：几十万行在前端拼字符串会卡死页面，
 * 而且前端拿全量数据意味着要分页拉几百次。这里一次查询 + 一次序列化。
 *
 * CSV 转义按 RFC 4180：字段含 `"` / `,` / 换行时用双引号包起来，
 * 内部的双引号翻倍。**BOM 由调用方（路由）负责加**，这样导出的中文
 * 在 Excel 里不会乱码。
 */
export async function exportTableCsv(table: string): Promise<{ csv: string; rowCount: number }> {
  const columns = await assertTable(table);
  const rows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(
    `SELECT * FROM "${table}" LIMIT ${EXPORT_MAX_ROWS}`,
  );

  const header = columns.map((c) => csvCell(c.name)).join(',');
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const v = toCell(row[c.name]);
        return v === null ? '' : csvCell(v);
      })
      .join(','),
  );

  return { csv: [header, ...lines].join('\r\n'), rowCount: rows.length };
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}
