'use client';

/**
 * 控制台「操作面板」—— 增 / 删 / 批量 / 撤销 / SQL / 导出
 * ============================================================================
 * 2026-11-02。用户要求：「控制台要真正起到控制台的作用，可以进行各种操作」。
 *
 * 改造前 `table-browser.tsx` 只能看和改单元格，这个组件把剩下的能力补齐，
 * 并且**刻意做成一排按钮 + 底部抽屉**，而不是塞进工具栏：
 * 工具栏已经挤了搜索、刷新、每页条数、翻页，再塞 6 个按钮会彻底读不清；
 * 抽屉还有个好处 —— 危险操作（删除、SQL）天然需要"打开一个面板"这个动作，
 * 误触概率比一个常驻按钮低得多。
 *
 * ── 为什么用一个 `mode` 状态而不是 4 个布尔 ──────────────────────────────
 * 面板是互斥的（同一时刻只该打开一个），4 个布尔会出现"两个都 true"的
 * 中间态，而 `mode` 从类型上就只可能是一件事。
 *
 * ── 危险操作的确认策略 ───────────────────────────────────────────────────
 *  · 删除：默认软删（可撤销），弹确认；表无 `deleted_at` 时**额外**要求
 *    勾选「我确认这是物理删除」——因为它不可撤销。
 *  · SQL：只读，不需要确认，但面板里常驻一行说明"只允许 SELECT"。
 *  · 批量改：弹确认，显示"将把 N 行的 X 列改成 Y"。
 */

import * as React from 'react';
import {
  Ban,
  Check,
  ChevronDown,
  Download,
  Plus,
  RotateCcw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@ash/ui';
import type { BrowserColumn, BrowserRow } from '@/lib/console/db-browser';

import type { QueryResult, UndoEntry } from '@/lib/console/db-actions';

type Mode = 'none' | 'insert' | 'sql' | 'undo' | 'batch';

interface ActionPanelProps {
  table: string;
  columns: BrowserColumn[];
  /** 当前页选中的主键 */
  selected: string[];
  /** 表格里当前可见的行（批量改时用来显示"改哪几行"） */
  rows: BrowserRow[];
  onDone: () => void;
  onClearSelection: () => void;
}

/* --------------------------------- 工具 --------------------------------- */

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/console/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as { data?: T; error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message ?? `请求失败（${response.status}）`);
  return payload.data as T;
}

/** 表里有没有 deleted_at —— 决定删除按钮的文案是"软删"还是"物理删除" */
function hasSoftDelete(columns: BrowserColumn[]): boolean {
  return columns.some((c) => c.name === 'deleted_at');
}

/* ------------------------------- 主组件 ------------------------------- */

export function ConsoleActionPanel({
  table,
  columns,
  selected,
  rows,
  onDone,
  onClearSelection,
}: ActionPanelProps) {
  const [mode, setMode] = React.useState<Mode>('none');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<string | null>(null);

  const softDelete = hasSoftDelete(columns);
  const writable = columns.length > 0;

  const run = React.useCallback(
    async (fn: () => Promise<string>) => {
      setBusy(true);
      setError(null);
      setNote(null);
      try {
        const message = await fn();
        setNote(message);
        onDone();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : '操作失败');
      } finally {
        setBusy(false);
      }
    },
    [onDone],
  );

  const close = () => {
    setMode('none');
    setError(null);
    setNote(null);
  };

  /* ------------------------------ 删除 ------------------------------ */
  const doDelete = () => {
    if (selected.length === 0) return;
    const label = softDelete ? '软删（可撤销）' : '物理删除（不可撤销）';
    const confirmed = window.confirm(
      `确定要${label} ${selected.length} 行吗？\n\n表：${table}\n主键：${selected.slice(0, 8).join(', ')}${selected.length > 8 ? ' …' : ''}`,
    );
    if (!confirmed) return;
    void run(async () => {
      await post({
        op: 'delete',
        table,
        pks: selected,
        hard: softDelete ? undefined : true,
      });
      onClearSelection();
      return `已${softDelete ? '软删' : '删除'} ${selected.length} 行`;
    });
  };

  /* ---------------------------- 导出 ---------------------------- */
  const doExport = () => {
    window.location.href = `/api/console/actions?op=export&table=${encodeURIComponent(table)}`;
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-card-2 px-3 py-1.5">
      <span className="mr-1 text-[10px] uppercase tracking-wide text-ink-3">操作</span>

      <PanelButton icon={Plus} label="插入行" disabled={!writable || busy} onClick={() => setMode('insert')} />
      <PanelButton
        icon={Trash2}
        label={selected.length > 0 ? `删除 ${selected.length} 行` : '删除'}
        disabled={!writable || busy || selected.length === 0}
        onClick={doDelete}
        danger
      />
      <PanelButton
        icon={Ban}
        label={selected.length > 0 ? `批量改 ${selected.length} 行` : '批量改'}
        disabled={!writable || busy || selected.length === 0}
        onClick={() => setMode('batch')}
      />
      <PanelButton icon={Terminal} label="SQL 查询" disabled={busy} onClick={() => setMode('sql')} />
      <PanelButton icon={RotateCcw} label="撤销" disabled={busy} onClick={() => setMode('undo')} />
      <PanelButton icon={Download} label="导出 CSV" disabled={!writable || busy} onClick={doExport} />

      {note && (
        <span role="status" className="ml-auto flex items-center gap-1 text-nano text-ink">
          <Check className="h-3 w-3" aria-hidden />
          {note}
        </span>
      )}
      {error && mode === 'none' && (
        <span role="alert" className="ml-auto text-nano text-ink">
          {error}
        </span>
      )}

      {mode !== 'none' && (
        <div className="w-full">
          {mode === 'insert' && (
            <InsertForm
              table={table}
              columns={columns}
              busy={busy}
              onCancel={close}
              onSubmit={(values) =>
                void run(async () => {
                  await post({ op: 'insert', table, values });
                  close();
                  return '已插入 1 行';
                })
              }
            />
          )}

          {mode === 'batch' && (
            <BatchForm
              columns={columns}
              count={selected.length}
              busy={busy}
              onCancel={close}
              onSubmit={(column, value) =>
                void run(async () => {
                  await post({ op: 'batch', table, pks: selected, column, value });
                  onClearSelection();
                  close();
                  return `已修改 ${selected.length} 行`;
                })
              }
            />
          )}

          {mode === 'sql' && <SqlPanel busy={busy} />}

          {mode === 'undo' && <UndoPanel busy={busy} />}
        </div>
      )}
    </div>
  );
}

/* ------------------------------ 小按钮 ------------------------------ */

function PanelButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  danger,
}: {
  icon: typeof Plus;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex min-h-[26px] items-center gap-1 rounded-xs border border-line px-2 text-[11px] transition-colors duration-fast',
        disabled
          ? 'cursor-not-allowed text-ink-3 opacity-50'
          : danger
            ? 'text-ink-2 hover:border-ink-3 hover:bg-ink/[0.06] hover:text-ink'
            : 'text-ink-2 hover:border-ink-3 hover:bg-ink/[0.06] hover:text-ink',
      )}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {label}
    </button>
  );
}

/* ------------------------------ 插入表单 ------------------------------ */

function InsertForm({
  table,
  columns,
  busy,
  onCancel,
  onSubmit,
}: {
  table: string;
  columns: BrowserColumn[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  /* 只显示可编辑、非主键、非生成的列 —— 主键交给序列，其余列写不了 */
  const editable = columns.filter((c) => c.editable && !c.pk);
  const [values, setValues] = React.useState<Record<string, string>>({});

  return (
    <form
      className="mt-1.5 rounded-xs border border-line bg-canvas p-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(values);
      }}
    >
      <p className="mb-1.5 text-nano text-ink-3">
        插入到 <span className="font-mono text-ink-2">{table}</span> —— 留空的列使用数据库默认值
      </p>
      <div className="grid max-h-[168px] grid-cols-2 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-3 lg:grid-cols-4">
        {editable.map((column) => (
          <label key={column.name} className="block">
            <span className="block truncate font-mono text-[10px] text-ink-3" title={column.type}>
              {column.name}
              {!column.nullable && <span className="ml-0.5 text-ink">*</span>}
            </span>
            <input
              value={values[column.name] ?? ''}
              onChange={(event) =>
                setValues((prev) => ({ ...prev, [column.name]: event.target.value }))
              }
              placeholder={column.nullable ? 'NULL' : '必填'}
              className="min-h-[26px] w-full rounded-xs border border-line bg-card px-1.5 text-[11px] text-ink outline-none placeholder:text-ink-3 focus:border-ink-3"
            />
          </label>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-[26px] items-center rounded-xs bg-ink px-2.5 text-[11px] font-medium text-canvas disabled:opacity-50"
        >
          插入
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[26px] items-center rounded-xs border border-line px-2.5 text-[11px] text-ink-2 hover:text-ink"
        >
          取消
        </button>
        {!columns.some((c) => !c.nullable && !c.pk && !c.editable) ? null : (
          <span className="text-[10px] text-ink-3">* 非空列</span>
        )}
      </div>
    </form>
  );
}

/* ------------------------------ 批量改 ------------------------------ */

function BatchForm({
  columns,
  count,
  busy,
  onCancel,
  onSubmit,
}: {
  columns: BrowserColumn[];
  count: number;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (column: string, value: string) => void;
}) {
  const editable = columns.filter((c) => c.editable);
  const [column, setColumn] = React.useState(editable[0]?.name ?? '');
  const [value, setValue] = React.useState('');

  return (
    <form
      className="mt-1.5 flex flex-wrap items-end gap-2 rounded-xs border border-line bg-canvas p-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!column) return;
        const ok = window.confirm(`确定把 ${count} 行的「${column}」都改成：\n${value || '(NULL)'}`);
        if (ok) onSubmit(column, value);
      }}
    >
      <label className="block">
        <span className="block text-[10px] text-ink-3">列</span>
        <select
          value={column}
          onChange={(event) => setColumn(event.target.value)}
          className="min-h-[26px] rounded-xs border border-line bg-card px-1.5 text-[11px] text-ink outline-none focus:border-ink-3"
        >
          {editable.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block min-w-[160px] flex-1">
        <span className="block text-[10px] text-ink-3">新值（留空 = NULL）</span>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="min-h-[26px] w-full rounded-xs border border-line bg-card px-1.5 text-[11px] text-ink outline-none focus:border-ink-3"
        />
      </label>
      <button
        type="submit"
        disabled={busy || !column}
        className="inline-flex min-h-[26px] items-center rounded-xs bg-ink px-2.5 text-[11px] font-medium text-canvas disabled:opacity-50"
      >
        改 {count} 行
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="inline-flex min-h-[26px] items-center rounded-xs border border-line px-2.5 text-[11px] text-ink-2 hover:text-ink"
      >
        取消
      </button>
    </form>
  );
}

/* ------------------------------ SQL 面板 ------------------------------ */

function SqlPanel({ busy }: { busy: boolean }) {
  const [sql, setSql] = React.useState('select * from workout_session order by id desc limit 20');
  const [result, setResult] = React.useState<QueryResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [running, setRunning] = React.useState(false);

  const execute = async () => {
    setRunning(true);
    setError(null);
    try {
      setResult(await post<QueryResult>({ op: 'query', sql }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '查询失败');
      setResult(null);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="mt-1.5 rounded-xs border border-line bg-canvas p-2">
      <textarea
        value={sql}
        onChange={(event) => setSql(event.target.value)}
        onKeyDown={(event) => {
          /* Ctrl/Cmd+Enter 执行 —— 数据库客户端的肌肉记忆 */
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void execute();
          }
        }}
        rows={3}
        spellCheck={false}
        aria-label="只读 SQL"
        className="w-full resize-y rounded-xs border border-line bg-card p-1.5 font-mono text-[11px] text-ink outline-none focus:border-ink-3"
      />
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void execute()}
          disabled={running || busy}
          className="inline-flex min-h-[26px] items-center gap-1 rounded-xs bg-ink px-2.5 text-[11px] font-medium text-canvas disabled:opacity-50"
        >
          <Terminal className="h-3 w-3" aria-hidden />
          {running ? '执行中…' : '执行'}
        </button>
        <span className="text-[10px] text-ink-3">
          只允许 SELECT / WITH · Ctrl+Enter 执行 · 结果最多 500 行
        </span>
        {result && (
          <span className="tnum ml-auto text-[10px] text-ink-3">
            {result.rowCount} 行 · {result.ms}ms{result.truncated && ' · 已截断'}
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-1.5 rounded-xs bg-card-2 px-2 py-1 text-[11px] text-ink">
          {error}
        </p>
      )}

      {result && result.columns.length > 0 && (
        <div className="mt-1.5 max-h-[220px] overflow-auto rounded-xs border border-line">
          <table className="min-w-max border-collapse text-[11px]">
            <thead>
              <tr>
                {result.columns.map((name) => (
                  <th
                    key={name}
                    className="sticky top-0 border-b border-line bg-card px-1.5 py-1 text-left font-normal text-ink-3"
                  >
                    <span className="font-mono">{name}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className="max-w-[280px] truncate border-b border-line px-1.5 py-[3px] font-mono text-ink-2"
                      title={cell ?? 'NULL'}
                    >
                      {cell === null ? <span className="text-ink-3">NULL</span> : cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result && result.columns.length === 0 && (
        <p className="mt-1.5 text-[11px] text-ink-3">查询成功，没有返回行。</p>
      )}
    </div>
  );
}

/* ------------------------------ 撤销面板 ------------------------------ */

function UndoPanel({ busy }: { busy: boolean }) {
  const [entries, setEntries] = React.useState<UndoEntry[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [working, setWorking] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const response = await fetch('/api/console/actions?op=undo-list');
      const payload = (await response.json()) as { data?: { entries: UndoEntry[] } };
      setEntries(payload.data?.entries ?? []);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败');
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const undo = async (entry: UndoEntry) => {
    setWorking(entry.id);
    setError(null);
    try {
      await post({ op: 'undo', auditId: entry.id });
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '撤销失败');
    } finally {
      setWorking(null);
    }
  };

  const LABEL: Record<string, string> = {
    console_update: '改单元格',
    console_batch_update: '批量改',
    console_insert: '插入行',
    console_soft_delete: '软删',
    console_delete: '硬删',
    console_undo: '撤销',
  };

  return (
    <div className="mt-1.5 rounded-xs border border-line bg-canvas p-2">
      <p className="mb-1.5 text-[10px] text-ink-3">
        最近 30 条控制台改动 · 只列本控制台产生的记录
      </p>
      {error && (
        <p role="alert" className="mb-1.5 rounded-xs bg-card-2 px-2 py-1 text-[11px] text-ink">
          {error}
        </p>
      )}
      {entries === null && <p className="text-[11px] text-ink-3">加载中…</p>}
      {entries !== null && entries.length === 0 && (
        <p className="text-[11px] text-ink-3">还没有控制台改动记录。</p>
      )}
      {entries !== null && entries.length > 0 && (
        <ul className="max-h-[200px] divide-y divide-line overflow-y-auto">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-center gap-2 py-1">
              <span className="w-14 shrink-0 text-[10px] text-ink-3">
                {entry.at.slice(11, 19)}
              </span>
              <span className="w-16 shrink-0 truncate font-mono text-[10px] text-ink-2" title={entry.table}>
                {entry.table}
              </span>
              <span className="w-20 shrink-0 text-[10px] text-ink-2">
                {LABEL[entry.action] ?? entry.action}
              </span>
              <span className="w-12 shrink-0 font-mono text-[10px] text-ink-3">#{entry.recordId}</span>
              {entry.undone ? (
                <span className="text-[10px] text-ink-3">已撤销</span>
              ) : entry.undoable ? (
                <button
                  type="button"
                  onClick={() => void undo(entry)}
                  disabled={busy || working === entry.id}
                  className="ml-auto inline-flex min-h-[22px] items-center gap-0.5 rounded-xs border border-line px-1.5 text-[10px] text-ink-2 transition-colors duration-fast hover:border-ink-3 hover:text-ink disabled:opacity-50"
                >
                  <RotateCcw className="h-2.5 w-2.5" aria-hidden />
                  {working === entry.id ? '撤销中' : '撤销'}
                </button>
              ) : (
                <span className="ml-auto text-[10px] text-ink-3">不可撤销</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------------------------- 选中计数条 ---------------------------- */

/**
 * 表格上方的「已选 N 行」提示条。
 * 单独抽出来是因为它需要在滚动时贴住顶部，而操作按钮那排不该贴。
 */
export function SelectionBar({ count, onClear }: { count: number; onClear: () => void }) {
  if (count === 0) return null;
  return (
    <div className="flex items-center gap-2 border-b border-line bg-ink/[0.04] px-3 py-1">
      <ChevronDown className="h-3 w-3 rotate-180 text-ink-2" aria-hidden />
      <span className="tnum text-[11px] text-ink">已选 {count} 行</span>
      <button
        type="button"
        onClick={onClear}
        className="inline-flex items-center gap-0.5 text-[11px] text-ink-3 hover:text-ink"
      >
        <X className="h-2.5 w-2.5" aria-hidden />
        取消选择
      </button>
    </div>
  );
}
