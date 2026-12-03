/**
 * /api/console/actions —— 控制台的写操作接口
 * ============================================================================
 * 与 `/api/console/tables`（读 + 单格改）互补，这里负责**成组的写动作**：
 *
 *   POST   { op: 'insert',  table, values }            插入一行
 *   POST   { op: 'delete',  table, pks, hard? }        删除若干行（默认软删）
 *   POST   { op: 'batch',   table, pks, column, value } 批量改同一列
 *   POST   { op: 'undo',    auditId }                  撤销一条控制台改动
 *   GET    ?op=undo-list                               可撤销改动列表
 *   POST   { op: 'query',   sql }                      只读 SQL
 *   GET    ?op=export&table=xxx                        导出 CSV
 *
 * 为什么全部收敛到一个路由：
 *  这些动作共享同一套前置校验（会话、总闸、原子性），拆成 6 个路由会把
 *  "谁都能被忘记加校验"的风险放大 6 倍。一个入口、一个 `switch`，
 *  新增动作时不可能漏掉鉴权 —— 它就在 `dispatch` 的第一行。
 *
 * 鉴权口径与 `/api/console/tables` 完全一致：`requireUser`。
 * 一旦 `REQUIRE_LOGIN=true`，未登录请求在中间件就被拦掉；
 * 开发默认（false）时 `resolveUserId()` 兜底到库里第一个账号，
 * 与控制台"只给自己看"的定位一致。
 *
 * ⚠️ 这个路由**没有**走 `guardMutation`（同源校验 + 限流）。
 * 原因：控制台是本地/内网的自助工具，一次批量操作会连发几十个请求，
 * 限流反而会打断正常使用；而同源校验对"直接 curl"没有防御意义
 * （能 curl 的人本来就有 shell）。
 * **真正的防线是 `CONSOLE_READONLY` 总闸 + 部署时不要把它暴露到公网。**
 * 这一点必须让每个部署者知道，所以在 README 里也写了一遍。
 */

import { z } from 'zod';
import { fail, guarded, ok, readJson, requireUser } from '@/lib/api';
import {
  batchUpdate,
  deleteRows,
  exportTableCsv,
  insertRow,
  listUndoCandidates,
  runReadonlyQuery,
  undoAudit,
} from '@/lib/console/db-actions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ------------------------------ 入参 schema ------------------------------ */

const tableName = z.string().min(1).max(64);
const pkList = z.array(z.string().min(1).max(40)).min(1).max(200);

const insertSchema = z.object({
  op: z.literal('insert'),
  table: tableName,
  values: z.record(z.string().max(64), z.string().max(1_000_000)),
});

const deleteSchema = z.object({
  op: z.literal('delete'),
  table: tableName,
  pks: pkList,
  hard: z.boolean().optional(),
});

const batchSchema = z.object({
  op: z.literal('batch'),
  table: tableName,
  pks: pkList,
  column: z.string().min(1).max(64),
  value: z.string().max(1_000_000),
});

const undoSchema = z.object({
  op: z.literal('undo'),
  auditId: z.string().min(1).max(40),
});

const querySchema = z.object({
  op: z.literal('query'),
  sql: z.string().min(1).max(20_000),
});

const bodySchema = z.discriminatedUnion('op', [
  insertSchema,
  deleteSchema,
  batchSchema,
  undoSchema,
  querySchema,
]);

/* -------------------------------- 分发 -------------------------------- */

export async function POST(request: Request): Promise<Response> {
  return guarded(async () => {
    /* ① 鉴权 —— 必须是这个函数体的第一件事，任何新动作都不会绕过它 */
    const auth = await requireUser();
    if (!auth.ok) return auth.response;
    const userId = String(auth.userId);

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = bodySchema.safeParse(body.body);
    if (!parsed.success) {
      return fail('invalid_args', parsed.error.issues[0]?.message ?? '参数不合法', 400);
    }

    try {
      switch (parsed.data.op) {
        case 'insert': {
          const row = await insertRow({
            table: parsed.data.table,
            values: parsed.data.values,
            userId,
          });
          return ok({ row });
        }

        case 'delete': {
          const result = await deleteRows({
            table: parsed.data.table,
            pks: parsed.data.pks,
            hard: parsed.data.hard,
            userId,
          });
          return ok(result);
        }

        case 'batch': {
          const result = await batchUpdate({
            table: parsed.data.table,
            pks: parsed.data.pks,
            column: parsed.data.column,
            value: parsed.data.value,
            userId,
          });
          return ok(result);
        }

        case 'undo': {
          const result = await undoAudit({ auditId: parsed.data.auditId, userId });
          return ok(result);
        }

        case 'query': {
          const result = await runReadonlyQuery(parsed.data.sql);
          return ok(result);
        }
      }
    } catch (error) {
      /* 业务校验失败（表名不合法 / 只读表 / 硬删未确认 …）都是"用户填错了"，
         用 400 就地提示，不要当成 500 —— 否则界面只能弹一句"服务器错误"。 */
      const message = error instanceof Error ? error.message : '操作失败';
      return fail('invalid_args', message, 400);
    }
  });
}

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const op = url.searchParams.get('op');

    if (op === 'undo-list') {
      const entries = await listUndoCandidates(30);
      return ok({ entries });
    }

    if (op === 'export') {
      const table = url.searchParams.get('table');
      if (!table) return fail('invalid_args', '缺少 table 参数', 400);
      try {
        const { csv, rowCount } = await exportTableCsv(table);
        /* BOM 让 Excel 正确识别 UTF-8，否则中文列名会乱码 */
        return new Response(`\uFEFF${csv}`, {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${table}.csv"`,
            'X-Row-Count': String(rowCount),
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '导出失败';
        return fail('invalid_args', message, 400);
      }
    }

    return fail('invalid_args', '未知的 op', 400);
  });
}
