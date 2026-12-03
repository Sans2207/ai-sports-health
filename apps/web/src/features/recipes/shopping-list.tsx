'use client';

/**
 * 购物清单 · 模板 B（标题行 + 分段 + 按货架分组的行式列表）
 *
 *  - 勾选乐观更新：先改本地再落库，失败回滚
 *  - 分组固定按 SHELF_GROUPS 顺序，行内不再折叠（分段已接管"看未买的 / 看买到的"）
 *  - 「生成本周清单」是页内唯一主按钮
 */

import * as React from 'react';
import { Check, Loader2, RefreshCw, ShoppingCart } from 'lucide-react';
import { SHELF_GROUPS } from '@ash/core/domain/index';
import { isoWeekString, weekStart, toIsoDate } from '@ash/core/format/index';
import { Button, Card, CardHeader, EmptyState, ErrorState, InlineNote, MetaRow, Skeleton, cn } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

interface ShoppingItem {
  id: number;
  foodId: number | null;
  label: string;
  quantity: number | null;
  unitId: number | null;
  unitName: string | null;
  shelfGroup: string | null;
  checked: boolean;
  checkedAt: string | null;
}

interface ListResponse {
  data: { id: number; name: string; items: ShoppingItem[] };
}

/** 归一化分组名：接口可能返回 null 或非预设分组 */
function groupOf(item: ShoppingItem): string {
  const raw = item.shelfGroup?.trim();
  if (raw && (SHELF_GROUPS as readonly string[]).includes(raw)) return raw;
  return '其他';
}

const GROUP_ORDER: string[] = [...SHELF_GROUPS, '其他'];

type Segment = 'open' | 'done';

export function ShoppingListView({ initialListId }: { initialListId: number | null }) {
  const [listId, setListId] = React.useState<number | null>(initialListId);
  const [name, setName] = React.useState<string>('');
  const [items, setItems] = React.useState<ShoppingItem[]>([]);
  const [loading, setLoading] = React.useState(Boolean(initialListId));
  const [error, setError] = React.useState<string | null>(null);
  const [segment, setSegment] = React.useState<Segment>('open');
  const [busyId, setBusyId] = React.useState<number | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const load = React.useCallback(async (id: number) => {
    setLoading(true);
    setError(null);
    const result = await fetchJson<ListResponse>(`/api/shopping-lists/${id}`);
    if ('error' in result) {
      setError(result.error.message);
      setItems([]);
    } else {
      setName(result.data.name);
      setItems(result.data.items);
    }
    setLoading(false);
  }, []);

  React.useEffect(() => {
    if (listId != null) void load(listId);
  }, [listId, load]);

  async function generate() {
    setGenerating(true);
    setFeedback(null);
    const result = await fetchJson<{ data: { listId: number; totalItems: number; notice: string } }>(
      '/api/mealplan/shopping-list',
      {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({ week: isoWeekString(weekStart(new Date())) }),
      },
    );
    setGenerating(false);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setSegment('open');
    setListId(result.data.listId);
  }

  async function toggle(item: ShoppingItem) {
    setBusyId(item.id);
    const next = !item.checked;
    // 乐观更新：勾选是高频操作，先反馈再落库
    setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, checked: next } : row)));
    const result = await fetchJson<{ data: { checked: boolean; checkedAt: string | null } }>(
      `/api/shopping-items/${item.id}`,
      {
        method: 'PATCH',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({ checked: next }),
      },
    );
    setBusyId(null);
    if ('error' in result) {
      // 回滚
      setItems((prev) => prev.map((row) => (row.id === item.id ? { ...row, checked: item.checked } : row)));
      setFeedback(result.error.message);
      return;
    }
    setItems((prev) =>
      prev.map((row) =>
        row.id === item.id ? { ...row, checked: result.data.checked, checkedAt: result.data.checkedAt } : row,
      ),
    );
  }

  const unchecked = items.filter((item) => !item.checked);
  const checked = items.filter((item) => item.checked);
  const visible = segment === 'open' ? unchecked : checked;

  // ---------- 无清单 ----------
  if (listId == null) {
    return (
      <div className="space-y-3 lg:space-y-4">
        {feedback ? <InlineNote tone="warning">{feedback}</InlineNote> : null}
        <EmptyState
          icon={<ShoppingCart className="h-7 w-7" strokeWidth={1.5} />}
          title="还没有购物清单"
          /* 2026-10-31 文案审查：原来只有标题 + 按钮（全页 51 字），
             用户不知道「清单从哪来」。补一句说清来源与可重复生成，
             不新增任何结构与 className —— EmptyState 本就支持 description。 */
          description="清单会按本周菜谱自动汇总食材；随时可以重新生成。"
          actionLabel={generating ? '生成中…' : '生成本周清单'}
          onAction={() => void generate()}
        />
        {/* 2026-10-31 空态补密度（写手 D）：一屏只有标题 + 一个按钮时，
            用户看不出这份清单"怎么来的、为什么值得点"，读起来像没做完。
            这里补的是**真实汇总口径**（按份数累加 → 同项合并 → 货架分区 → 生成前提），
            不是功能卖点；结构只用既有的 Card + 有序列表，没有引入新的视觉元素类型，
            也没有新增任何颜色。 */}
        <Card>
          <CardHeader
            headingLevel={3}
            title="这份清单怎么来的"
            description="点「生成本周清单」之后发生的三件事"
          />
          <ol className="mt-1 space-y-1.5 text-200 leading-relaxed text-ink-3">
            <li>1. 把本周备餐计划里排好的菜谱摊开，按份数把每道菜的食材用量加起来。</li>
            <li>
              2. 同一种食材合并成一条，再按货架分区排好：蔬果 → 肉蛋 → 乳制品 → 调味 → 冷冻 → 日用品。
            </li>
            <li>3. 逛的时候买一样勾一样；重新生成会新建一份清单，旧的那份不会被删。</li>
          </ol>
          <InlineNote className="mt-3">
            生成有个前提：这一周已经排过菜谱。没排过会提示「该时间段没有备餐计划」。
          </InlineNote>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ---------- 标题行：清单名 + 主按钮 ---------- */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-400 font-semibold text-ink">{name || '购物清单'}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新"
            disabled={loading}
            onClick={() => void load(listId)}
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="h-4 w-4" aria-hidden />
            )}
          </Button>
          <Button size="sm" onClick={() => void generate()} disabled={generating}>
            {generating ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <ShoppingCart className="h-4 w-4" aria-hidden />
            )}
            生成本周清单
          </Button>
        </div>
      </div>

      {/* ---------- 分段：待购 / 已买到 ---------- */}
      <div
        className="flex w-full gap-1 overflow-x-auto rounded-pill bg-card p-1 shadow-1 lg:w-fit"
        role="tablist"
        aria-label="清单分组"
      >
        {(
          [
            ['open', `待购 ${unchecked.length}`],
            ['done', `已买到 ${checked.length}`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={segment === key}
            onClick={() => setSegment(key)}
            className={cn(
              'min-h-9 flex-1 rounded-pill px-3 text-100 font-medium transition-colors duration-fast lg:flex-none lg:px-6',
              segment === key ? 'bg-canvas text-ink shadow-1' : 'text-ink-3 hover:text-ink',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {feedback ? <InlineNote tone="warning">{feedback}</InlineNote> : null}

      {/* ---------- 列表 ---------- */}
      {loading ? (
        <Card className="space-y-2 p-0">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 px-4 py-2">
              <Skeleton className="h-5 w-5 rounded-pill" />
              <Skeleton className="h-4 flex-1" />
            </div>
          ))}
        </Card>
      ) : error ? (
        <ErrorState what="购物清单打不开" detail={error} onRetry={() => void load(listId)} />
      ) : visible.length === 0 ? (
        segment === 'open' ? (
          <EmptyState
            icon={<ShoppingCart className="h-7 w-7" strokeWidth={1.5} />}
            title="都买齐了"
            description="这一份清单里的东西都勾完了；重新生成会新建一份，旧清单不会被删。"
          />
        ) : (
          <EmptyState
            icon={<ShoppingCart className="h-7 w-7" strokeWidth={1.5} />}
            title="还没有买到的条目"
            description="在「待买」里勾选买到的条目，它们就会出现在这一栏。"
          />
        )
      ) : (
        <Card className="overflow-hidden p-0">
          {GROUP_ORDER.map((group) => {
            const groupItems = visible.filter((item) => groupOf(item) === group);
            if (groupItems.length === 0) return null;
            return (
              <section key={group}>
                <h3 className="flex items-center justify-between bg-canvas px-4 pb-1.5 pt-3 text-100 font-semibold text-ink-3">
                  <span>{group}</span>
                  <span className="tnum">{groupItems.length}</span>
                </h3>
                <ul className="divide-y divide-line-soft">
                  {groupItems.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={item.checked}
                        aria-label={`勾选 ${item.label}`}
                        disabled={busyId === item.id}
                        onClick={() => void toggle(item)}
                        className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-fast hover:bg-canvas"
                      >
                        <span
                          className={cn(
                            'flex h-5 w-5 shrink-0 items-center justify-center rounded-pill border',
                            item.checked ? 'border-intake bg-intake text-white' : 'border-line bg-card',
                          )}
                        >
                          {busyId === item.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                          ) : item.checked ? (
                            <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                          ) : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              'block truncate text-200',
                              item.checked ? 'text-ink-3 line-through' : 'font-medium text-ink',
                            )}
                          >
                            {item.label}
                          </span>
                          <span className="text-100 text-ink-3">
                            {item.quantity != null ? `${item.quantity}${item.unitName ?? ''}` : '适量'}
                            {item.checkedAt ? ` · ${item.checkedAt.slice(5, 16).replace('T', ' ')}` : ''}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </Card>
      )}
    </div>
  );
}