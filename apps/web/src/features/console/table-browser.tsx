'use client';

/**
 * 控制台「表浏览器」—— 左侧主区
 * ============================================================================
 * 2026-10-30 新增。旧的左侧只有"这张表有多少行"和十几张手写的精选明细；
 * 用户要求「内容也要显示，而且要可以直接修改」。
 *
 * 结构（三块，全部在自己的滚动容器里，页面本身不滚）：
 *   ├─ 左：54 张表的清单（可过滤，带行数）—— 这是"显示更多内容"最直接的兑现
 *   └─ 右：工具栏（搜索 / 每页条数）→ 数据网格（表头与首列 sticky）→ 分页
 *
 * 编辑交互刻意做得很轻：
 *   点单元格 → 变输入框（自动全选）→ Enter 提交 / Esc 取消 / 失焦提交
 *   只提交**这一格**，成功后用服务端回传的行就地替换，不重拉整页 ——
 *   这样翻页位置、滚动位置都不会跳。
 *
 * ⚠️ 只有 `editable` 的列能点。密码哈希、Key 密文、token、created_at 和
 *    audit_log 整表在服务端就被拒了，这里只是把"不能点"画出来，不是真正的防线。
 */

import * as React from 'react';
import { ChevronLeft, ChevronRight, Database, Loader2, RefreshCw, Search, X } from 'lucide-react';
import { cn } from '@ash/ui';

/* ----------------------------- 类型 -----------------------------
   与 `@/lib/console/db-browser` 保持同构。这里用 `import type` 引，
   编译期会被完全擦除，不会把服务端的 @ash/db 拖进客户端包。 */

import type { BrowserColumn, BrowserPage, BrowserRow, BrowserTableInfo } from '@/lib/console/db-browser';
import { ConsoleActionPanel, SelectionBar } from '@/features/console/console-actions';

interface TableBrowserProps {
  tables: BrowserTableInfo[];
  initialTable: string;
}

type CellKey = { pk: string; column: string };

const PAGE_SIZES = [20, 40, 80, 150];

/* ----------------------------- 请求 ----------------------------- */

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  const payload = (await response.json().catch(() => null)) as
    | { data?: T; error?: { message?: string } }
    | null;
  if (!response.ok) {
    throw new Error(payload?.error?.message ?? `请求失败（${response.status}）`);
  }
  return (payload?.data ?? payload) as T;
}

/* ----------------------------- 组件 ----------------------------- */

export function TableBrowser({ tables, initialTable }: TableBrowserProps) {
  const [filter, setFilter] = React.useState('');
  const [table, setTable] = React.useState(initialTable || tables[0]?.name || '');
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(40);
  const [search, setSearch] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [orderBy, setOrderBy] = React.useState<string | null>(null);
  const [dir, setDir] = React.useState<'asc' | 'desc'>('desc');

  const [data, setData] = React.useState<BrowserPage | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [cell, setCell] = React.useState<CellKey | null>(null);
  const [draft, setDraft] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [cellError, setCellError] = React.useState<string | null>(null);

  /* 行选中：删除 / 批量改都以它为准。清空时机见 selectTable / load 后的 reset */
  const [selected, setSelected] = React.useState<string[]>([]);

  /* 搜索防抖：敲字时不要每个字符都打一次库 */
  React.useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = React.useCallback(
    async (signal?: AbortSignal) => {
      if (!table) return;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          table,
          page: String(page),
          pageSize: String(pageSize),
          dir,
          ...(query ? { q: query } : {}),
          ...(orderBy ? { orderBy } : {}),
        });
        const result = await requestJson<BrowserPage>(`/api/console/tables?${params.toString()}`, { signal });
        setData(result);
      } catch (cause) {
        if ((cause as Error)?.name === 'AbortError') return;
        setError(cause instanceof Error ? cause.message : '加载失败');
      } finally {
        setLoading(false);
      }
    },
    [table, page, pageSize, dir, query, orderBy],
  );

  React.useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const columns = data?.columns ?? [];
  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  /*
    有 deleted_at 的表，	otal 是**含软删**的全表行数（控制台必须看得见软删的行，
    否则排查"这条数据到底还在不在"就成了瞎子摸象）。
    但用户心里记的是"1410 个食材"，看到 1422 会以为多了 12 条 ——
    所以文案上要标一句「含软删」，把差异说清楚，而不是让人自己猜。
  */
  const hasDeletedColumn = columns.some((column) => column.name === 'deleted_at');

  /** 切表：重置翻页与排序，但保留搜索词（跨表查同一段文本很常用） */
  function selectTable(name: string) {
    setTable(name);
    setPage(1);
    setOrderBy(null);
    setCell(null);
    setCellError(null);
    setSelected([]);
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    setQuery(search.trim());
    setPage(1);
  }

  function toggleOrder(column: string) {
    if (orderBy === column) {
      setDir((current) => (current === 'asc' ? 'desc' : 'asc'));
    } else {
      setOrderBy(column);
      setDir('desc');
    }
    setPage(1);
  }

  function beginEdit(row: BrowserRow, column: BrowserColumn) {
    if (!column.editable) return;
    setCell({ pk: row.pk, column: column.name });
    setDraft(row.cells[column.name] ?? '');
    setCellError(null);
  }

  async function commit(column: BrowserColumn) {
    if (!cell || saving) return;
    /* 没改动就当取消 —— 点进点出不该产生一次 UPDATE */
    const current = rows.find((row) => row.pk === cell.pk)?.cells[cell.column] ?? '';
    if (draft === current) {
      setCell(null);
      return;
    }
    setSaving(true);
    setCellError(null);
    try {
      const result = await requestJson<{ updated: BrowserRow }>('/api/console/tables', {
        method: 'PATCH',
        body: JSON.stringify({ table, pk: cell.pk, column: column.name, value: draft }),
      });
      setData((previous) =>
        previous
          ? { ...previous, rows: previous.rows.map((row) => (row.pk === cell.pk ? result.updated : row)) }
          : previous,
      );
      setCell(null);
    } catch (cause) {
      setCellError(cause instanceof Error ? cause.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const visibleTables = React.useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return tables;
    return tables.filter((item) => item.name.toLowerCase().includes(needle));
  }, [tables, filter]);

  return (
    <div className="flex h-full min-h-0">
      {/* -------- 表清单 --------
          `aria-label` 让它在无障碍树里有名字：页面里还有手机栏那个 aside，
          两个无名 aside 会触发 axe 的 landmark-unique。 */}
      <aside aria-label="表清单" className="flex w-[188px] shrink-0 flex-col border-r border-line">
        <div className="border-b border-line px-2 py-2">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="筛选表名"
              aria-label="筛选表名"
              className="min-h-[30px] w-full rounded-xs border border-line bg-canvas pl-7 pr-2 text-nano text-ink outline-none placeholder:text-ink-3 focus:border-ink-3"
            />
          </label>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto py-1">
          {visibleTables.map((item) => {
            const active = item.name === table;
            return (
              <li key={item.name}>
                <button
                  type="button"
                  onClick={() => selectTable(item.name)}
                  aria-current={active ? 'true' : undefined}
                  className={cn(
                    'flex w-full items-center justify-between gap-1 px-2 py-[5px] text-left text-nano transition-colors duration-fast',
                    active ? 'bg-ink text-canvas' : 'text-ink-2 hover:bg-ink/[0.04] hover:text-ink',
                  )}
                  title={item.name}
                >
                  <span className="truncate font-mono">{item.name}</span>
                  <span className={cn('tnum shrink-0 text-[10px]', active ? 'text-canvas/70' : 'text-ink-3')}>
                    {item.rows >= 100_000 ? `${Math.round(item.rows / 1000)}k` : item.rows}
                  </span>
                </button>
              </li>
            );
          })}
          {visibleTables.length === 0 && <li className="px-2 py-3 text-nano text-ink-3">没有匹配的表</li>}
        </ul>
      </aside>

      {/* -------- 数据网格 -------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 工具栏 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <span className="flex items-center gap-1.5 text-100 font-semibold text-ink">
            <Database className="h-3.5 w-3.5 text-ink-3" aria-hidden />
            <span className="font-mono">{table || '—'}</span>
          </span>
          <span className="tnum text-nano text-ink-3">
            {loading && !data
              ? '加载中…'
              : `${data?.approx ? '≈' : ''}${total.toLocaleString('zh-CN')} 行${hasDeletedColumn ? '（含软删）' : ''}`}
            {columns.length > 0 && ` · ${columns.length} 列`}
          </span>

          <form onSubmit={submitSearch} className="ml-auto flex items-center gap-1">
            <label className="relative block">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="全行搜索…"
                aria-label="全行搜索"
                className="min-h-[30px] w-[168px] rounded-xs border border-line bg-canvas pl-7 pr-6 text-nano text-ink outline-none placeholder:text-ink-3 focus:border-ink-3"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="清除搜索"
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded-xs p-0.5 text-ink-3 hover:text-ink"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              )}
            </label>
            <button
              type="button"
              onClick={() => void load()}
              aria-label="重新加载"
              className="rounded-xs border border-line p-[6px] text-ink-3 transition-colors duration-fast hover:text-ink"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden />
            </button>
          </form>

          <label className="flex items-center gap-1 text-nano text-ink-3">
            每页
            <select
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPage(1);
              }}
              className="rounded-xs border border-line bg-canvas px-1 py-[5px] text-nano text-ink outline-none focus:border-ink-3"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* 选中提示条 + 操作面板 —— 放在网格之上、错误条之下：
            这三个都是"针对当前表"的上下文，视线顺序 = 表信息 → 操作 → 结果 */}
        <SelectionBar count={selected.length} onClear={() => setSelected([])} />
        <ConsoleActionPanel
          table={table}
          columns={columns}
          selected={selected}
          rows={rows}
          onDone={() => void load()}
          onClearSelection={() => setSelected([])}
        />

        {/* 错误条 */}
        {error && (
          <div role="alert" className="border-b border-line bg-card-2 px-3 py-2 text-nano text-ink">
            加载失败：{error}
          </div>
        )}

        {/* 网格 */}
        <div className="min-h-0 flex-1 overflow-auto">
          {columns.length === 0 ? (
            <p className="px-3 py-6 text-100 text-ink-3">{loading ? '加载中…' : '选择左侧的一张表'}</p>
          ) : (
            <table className="min-w-max border-collapse text-nano">
              <thead>
                <tr>
                  {/*
                    全选复选框。`indeterminate` 只能通过 ref 设置（HTML 没有这个属性），
                    所以下面用一个小 effect 同步 —— 三态（全选/部分/无）对批量操作很重要，
                    少了"部分选中"用户就不知道再点一下会全选还是全清。
                  */}
                  <th
                    scope="col"
                    className="sticky left-0 top-0 z-20 w-[30px] border-b border-l border-line bg-card pl-2 pr-1 py-1.5 text-left font-normal text-ink-3"
                  >
                    <SelectAllBox
                      rows={rows}
                      selected={selected}
                      onChange={setSelected}
                    />
                  </th>
                  <th
                    scope="col"
                    className="sticky left-[30px] top-0 z-20 w-[46px] border-b border-r border-line bg-card px-2 py-1.5 text-left font-normal text-ink-3"
                  >
                    #
                  </th>
                  {columns.map((column) => (
                    <th
                      key={column.name}
                      scope="col"
                      className={cn(
                        'sticky top-0 z-10 border-b border-line bg-card px-2 py-1.5 text-left font-normal',
                        column.pk ? 'text-ink' : 'text-ink-3',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggleOrder(column.name)}
                        className="flex min-h-[24px] items-center gap-1 hover:text-ink"
                        title={`按 ${column.name} 排序（${column.type}）`}
                      >
                        <span className="font-mono">{column.name}</span>
                        {column.pk && <span className="text-[9px] text-ink-3">PK</span>}
                        {orderBy === column.name && (
                          <span className="text-[9px] text-ink">{dir === 'asc' ? '↑' : '↓'}</span>
                        )}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={row.pk} className={cn('group', selected.includes(row.pk) && 'bg-ink/[0.05]')}>
                    {/*
                      行选择框。点击整格都能选中（label 包住 checkbox），
                      单元格本身只有 13px，靠 <label> 提供更大的命中区域。
                      选中行整行加淡底 —— 批量操作前必须能一眼看出选了哪几行。
                    */}
                    <td className="sticky left-0 z-10 border-b border-l border-line bg-card pl-2 pr-1 py-[5px]">
                      <label className="-m-1 flex min-h-[24px] min-w-[24px] cursor-pointer items-center justify-center p-1">
                        <input
                          type="checkbox"
                          checked={selected.includes(row.pk)}
                          onChange={(event) =>
                            setSelected((previous) =>
                              event.target.checked
                                ? [...previous, row.pk]
                                : previous.filter((pk) => pk !== row.pk),
                            )
                          }
                          aria-label={`选择第 ${(page - 1) * pageSize + index + 1} 行（主键 ${row.pk}）`}
                          className="h-3 w-3 cursor-pointer accent-[var(--c-ink)]"
                        />
                      </label>
                    </td>
                    <td className="sticky left-[30px] z-10 border-b border-r border-line bg-card px-2 py-[5px] text-right text-ink-3">
                      <span className="tnum">{(page - 1) * pageSize + index + 1}</span>
                    </td>
                    {columns.map((column) => {
                      const value = row.cells[column.name];
                      const editing = cell?.pk === row.pk && cell.column === column.name;
                      return (
                        <td
                          key={column.name}
                          className={cn(
                            'border-b border-line align-top',
                            editing && 'p-0',
                          )}
                          style={editing ? undefined : { padding: '2px 0' }}
                        >
                          {editing ? (
                            <input
                              autoFocus
                              value={draft}
                              onChange={(event) => setDraft(event.target.value)}
                              onFocus={(event) => event.currentTarget.select()}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault();
                                  void commit(column);
                                } else if (event.key === 'Escape') {
                                  event.preventDefault();
                                  setCell(null);
                                  setCellError(null);
                                }
                              }}
                              onBlur={() => void commit(column)}
                              aria-label={`编辑 ${column.name}`}
                              aria-invalid={cellError ? true : undefined}
                              className="min-h-[24px] w-full min-w-[140px] border border-ink-3 bg-canvas px-1.5 py-0.5 font-mono text-nano text-ink outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => beginEdit(row, column)}
                              disabled={!column.editable}
                              title={
                                column.editable
                                  ? `${column.name} · ${column.type}\n点击修改`
                                  : `${column.name} · ${column.type}\n此列受保护，不可修改`
                              }
                              className={cn(
                                'block max-w-[360px] truncate rounded-xs px-2 py-0.5 text-left transition-colors duration-fast',
                                column.editable
                                  ? 'font-mono text-ink hover:bg-ink/[0.06]'
                                  : 'font-mono text-ink-3',
                                value === null && 'italic text-ink-3',
                              )}
                            >
                              {value === null ? 'NULL' : value}
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {rows.length === 0 && !loading && (
                  <tr>
                    <td colSpan={columns.length + 1} className="px-3 py-6 text-100 text-ink-3">
                      {query ? `没有匹配「${query}」的行` : '这张表是空的'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* 状态行：单元格错误 / 分页 */}
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-1.5">
          {saving && (
            <span className="flex items-center gap-1 text-nano text-ink-3">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              保存中…
            </span>
          )}
          {cellError && (
            <span role="alert" className="text-nano text-ink">
              {cellError}
            </span>
          )}
          {!saving && !cellError && (
            <span className="text-nano text-ink-3">
              点任意单元格可直接修改（Enter 保存 / Esc 取消）
            </span>
          )}

          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1 || loading}
              className="rounded-xs border border-line p-1 text-ink-3 transition-colors duration-fast hover:text-ink disabled:opacity-40"
              aria-label="上一页"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
            </button>
            <span className="tnum min-w-[64px] text-center text-nano text-ink-3">
              {page} / {pageCount}
            </span>
            <button
              type="button"
              onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
              disabled={page >= pageCount || loading}
              className="rounded-xs border border-line p-1 text-ink-3 transition-colors duration-fast hover:text-ink disabled:opacity-40"
              aria-label="下一页"
            >
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
/**
 * 表头全选复选框（三态）。
 *
 * indeterminate 在 HTML 里不是属性而是 DOM 属性，React 无法通过 JSX 直接设，
 * 必须拿 ref 手动改 —— 这是唯一一个需要这么做的常见表单状态，
 * 所以单独抽成组件，让主表格代码不用挂 ref。
 *
 * 只影响**当前页**：跨页全选意味着要先知道全表主键，那需要额外一次查询，
 * 而控制台的批量操作上限是 200 行，当前页（默认 40 行）已远超实际需要。
 * 这个限制写在 aria-label 里，读屏用户也能知道。
 */
function SelectAllBox({
  rows,
  selected,
  onChange,
}: {
  rows: BrowserRow[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  const allPks = rows.map((row) => row.pk);
  const chosen = allPks.filter((pk) => selected.includes(pk));
  const allSelected = allPks.length > 0 && chosen.length === allPks.length;
  const someSelected = chosen.length > 0 && !allSelected;

  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = someSelected;
  }, [someSelected]);

  return (
    <label className="-m-1 flex min-h-[24px] min-w-[24px] cursor-pointer items-center justify-center p-1">
      <input
        ref={ref}
        type="checkbox"
        checked={allSelected}
        disabled={allPks.length === 0}
        onChange={(event) => onChange(event.target.checked ? allPks : [])}
        aria-label={allSelected ? '取消选择当前页全部行' : '选择当前页全部行'}
        className="h-3 w-3 cursor-pointer accent-[var(--c-ink)]"
      />
    </label>
  );
}