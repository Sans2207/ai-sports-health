/**
 * /api/console/tables —— 控制台「表浏览器」的数据接口
 * ============================================================================
 * GET  （无 `?table=`）→ 全部表的清单（表名 + 行数估算）
 * GET  （带 `?table=`）→ 该表的一页内容（列元信息 + 行 + 总数）
 * PATCH                → 改一个单元格（并写一条 audit_log）
 *
 * 为什么放在 `/api` 下而不是用 Server Action：
 *  · 表格的翻页/排序/搜索是**高频小请求**，用 fetch + searchParams 更直观，
 *    也方便在 Network 面板里直接看每一条 SQL 的入参；
 *  · 编辑是幂等的单格 UPDATE，PATCH 语义最贴。
 *
 * 鉴权：`requireUser`，与相邻路由同一口径。REQUIRE_LOGIN=false（开发默认）时
 * 中间件全放行，`resolveUserId()` 兜底到库里第一个账号 —— 与控制台"只给自己看"
 * 的定位一致；一旦开启强制登录，中间件会先拦下未登录请求，这里再校验一次会话。
 */

import { z } from 'zod';
import { fail, guarded, ok, okList, readJson, requireUser, validate } from '@/lib/api';
import { getTableRows, listBrowserTables, updateCell } from '@/lib/console/db-browser';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const rowQuery = z.object({
  table: z.string().min(1).max(64),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
  orderBy: z.string().max(64).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  q: z.string().max(200).optional(),
});

const patchBody = z.object({
  table: z.string().min(1).max(64),
  pk: z.string().min(1).max(200),
  column: z.string().min(1).max(64),
  value: z.string().max(1_000_000),
});

export async function GET(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const table = url.searchParams.get('table');

    /* 没给表名 → 只要清单。控制台首屏走这条 */
    if (!table) {
      const tables = await listBrowserTables();
      return okList(tables, { total: tables.length, page: 1, pageSize: tables.length });
    }

    const query = validate(rowQuery, {
      table,
      page: url.searchParams.get('page') ?? undefined,
      pageSize: url.searchParams.get('pageSize') ?? undefined,
      orderBy: url.searchParams.get('orderBy') ?? undefined,
      dir: url.searchParams.get('dir') ?? undefined,
      q: url.searchParams.get('q') ?? undefined,
    });
    if (!query.ok) return query.response;

    const page = await getTableRows(query.data.table, {
      page: query.data.page,
      pageSize: query.data.pageSize,
      orderBy: query.data.orderBy,
      dir: query.data.dir,
      q: query.data.q,
    });
    return ok(page);
  });
}

export async function PATCH(request: Request): Promise<Response> {
  return guarded(async () => {
    const auth = await requireUser();
    if (!auth.ok) return auth.response;

    const body = await readJson(request);
    if (!body.ok) return body.response;

    const parsed = validate(patchBody, body.body);
    if (!parsed.ok) return parsed.response;

    try {
      const updated = await updateCell(
        parsed.data.table,
        parsed.data.pk,
        parsed.data.column,
        parsed.data.value,
      );
      return ok({ updated });
    } catch (error) {
      /* 类型转换/白名单校验失败都属于"用户填错了"，用 400 回给界面就地提示，
         不要当成 500 —— 否则界面只能弹一句"服务器错误"，用户不知道该改什么。 */
      const message = error instanceof Error ? error.message : '更新失败';
      return fail('invalid_args', message, 400);
    }
  });
}