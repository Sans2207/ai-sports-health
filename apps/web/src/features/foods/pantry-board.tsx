'use client';

/**
 * 冰箱库存 · 模板 B
 *
 *  - 顶部分段控件 `食材库 / 冰箱库存`（与 `/foods` 共用 `FoodSegmented`）
 *  - 汇总 3 数：在库 / 3 天内 / 已过期
 *  - 行式列表：名称 · 数量 · 到期日 + 行内入库 / 出库
 *  - 过期日一律说成「已过期 N 天」/「N 天后到期」，不再出现负天数
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChefHat, Loader2, Minus, Plus, Refrigerator } from 'lucide-react';
import { diffDays, relativeDayLabel } from '@ash/core/format/index';
import { Button, Card, EmptyState, InlineNote, NumberInput, NumberStat, cn } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { FoodSegmented } from './food-segmented';

export interface PantryRow {
  foodId: number;
  name: string;
  quantity: number;
  unit: string | null;
  expireAt: string | null;
  daysToExpire: number | null;
}

/** 到期状态：负数不再直接展示（原来会渲染成「剩 -13 天」） */
function expiryInfo(days: number | null): { label: string; tone: 'danger' | 'kcal' | 'neutral' } {
  if (days == null) return { label: '未设保质期', tone: 'neutral' };
  if (days < 0) return { label: `已过期 ${Math.abs(days)} 天`, tone: 'danger' };
  if (days === 0) return { label: '今天到期', tone: 'danger' };
  if (days <= 3) return { label: `${days} 天后到期`, tone: 'danger' };
  if (days <= 7) return { label: `${days} 天后到期`, tone: 'kcal' };
  return { label: `${days} 天后到期`, tone: 'neutral' };
}

const TONE_TEXT: Record<'danger' | 'kcal' | 'neutral', string> = {
  danger: 'text-danger',
  kcal: 'text-kcal',
  neutral: 'text-ink-3',
};

export function PantryBoard({ initialItems, dataSource }: { initialItems: PantryRow[]; dataSource: string }) {
  const router = useRouter();
  const [items, setItems] = React.useState<PantryRow[]>(initialItems);
  const [amounts, setAmounts] = React.useState<Record<number, number>>({});
  const [busyId, setBusyId] = React.useState<number | null>(null);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  // 演示模式下接口返回空数组，这里保留服务端带来的演示数据；
  // 数据库模式下用接口结果替换（名称解析更完整）。
  const [loadedOnce, setLoadedOnce] = React.useState(dataSource === 'demo');
  const refresh = React.useCallback(async () => {
    const result = await fetchJson<{
      data: {
        items: Array<{
          foodId: number;
          foodName: string;
          quantity: number;
          unitId: number | null;
          expireAt: string | null;
          daysToExpire: number | null;
        }>;
      };
    }>('/api/pantry');
    if ('error' in result) {
      setLoadedOnce(true);
      return;
    }
    setItems(
      result.data.items.map((row) => ({
        foodId: row.foodId,
        name: row.foodName,
        quantity: row.quantity,
        unit: null,
        expireAt: row.expireAt,
        daysToExpire: row.expireAt ? diffDays(new Date(), new Date(`${row.expireAt}T00:00:00`)) : null,
      })),
    );
    setLoadedOnce(true);
  }, []);

  React.useEffect(() => {
    if (!loadedOnce) void refresh();
  }, [loadedOnce, refresh]);

  async function changeQuantity(row: PantryRow, action: 'add' | 'consume') {
    const amount = amounts[row.foodId] ?? 1;
    if (!(amount > 0)) {
      setFeedback('请填写大于 0 的数量');
      return;
    }
    setBusyId(row.foodId);
    const result = await fetchJson<{ data: { quantity: number } }>('/api/pantry', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ foodId: row.foodId, quantity: amount, action }),
    });
    setBusyId(null);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setItems((prev) =>
      prev.map((item) => (item.foodId === row.foodId ? { ...item, quantity: result.data.quantity } : item)),
    );
    setFeedback(null);
    router.refresh();
  }

  const expired = items.filter((item) => item.daysToExpire != null && item.daysToExpire < 0);
  const expiringSoon = items.filter((item) => item.daysToExpire != null && item.daysToExpire >= 0 && item.daysToExpire <= 3);
  const withinWeek = items.filter((item) => item.daysToExpire != null && item.daysToExpire > 3 && item.daysToExpire <= 7);

  const sorted = [...items].sort((a, b) => (a.daysToExpire ?? 9999) - (b.daysToExpire ?? 9999));
  const suggest = [...expired, ...expiringSoon, ...withinWeek];

  return (
    <div className="space-y-3 lg:space-y-4">
      <FoodSegmented active="pantry" />

      {/* ---------- 汇总 3 数 ---------- */}
      <Card>
        <div className="grid grid-cols-3 gap-3">
          <NumberStat label="在库" value={items.length} unit="种" size="sm" />
          <NumberStat
            label="3 天内"
            dot="var(--c-kcal)"
            tone={expiringSoon.length > 0 ? 'kcal' : 'ink'}
            value={expiringSoon.length}
            unit="种"
            size="sm"
          />
          <NumberStat
            label="已过期"
            dot="var(--c-danger)"
            tone={expired.length > 0 ? 'danger' : 'ink'}
            value={expired.length}
            unit="种"
            size="sm"
          />
        </div>
        {feedback ? <InlineNote className="mt-3" tone="danger">{feedback}</InlineNote> : null}
      </Card>

      {/* ---------- 列表 ---------- */}
      {sorted.length === 0 ? (
        <EmptyState
          icon={<Refrigerator className="h-7 w-7" strokeWidth={1.5} />}
          title="冰箱还是空的"
          description="库存里的食材可以手动加，也可以在采购时把买到的条目存进来。"
          actionLabel="去食材库"
          actionHref="/foods"
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-line-soft">
            {sorted.map((item, index) => {
              const info = expiryInfo(item.daysToExpire);
              return (
                <li key={`${item.foodId}-${item.expireAt ?? 'na'}-${index}`} className="px-4 py-2">
                  <div className="flex min-h-14 items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <span className="truncate text-200 font-medium text-ink">{item.name}</span>
                        <span className="tnum shrink-0 text-100 text-ink-3">
                          {item.quantity}
                          {item.unit ?? ''}
                        </span>
                      </span>
                      <span className={cn('mt-0.5 block truncate text-100', TONE_TEXT[info.tone])}>
                        {info.label}
                        {item.expireAt ? <span className="text-ink-3"> · {item.expireAt}</span> : null}
                      </span>
                    </span>

                    <span className="flex shrink-0 items-center gap-1">
                      <NumberInput
                        className="w-12 px-1 text-center"
                        value={amounts[item.foodId] ?? 1}
                        min={0}
                        onChange={(e) => setAmounts((prev) => ({ ...prev, [item.foodId]: Number(e.target.value) }))}
                        aria-label={`${item.name} 数量`}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        className="px-2"
                        disabled={busyId === item.foodId}
                        onClick={() => void changeQuantity(item, 'consume')}
                        aria-label={`${item.name} 出库`}
                      >
                        {busyId === item.foodId ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                        ) : (
                          <Minus className="h-3.5 w-3.5" aria-hidden />
                        )}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="px-2"
                        disabled={busyId === item.foodId}
                        onClick={() => void changeQuantity(item, 'add')}
                        aria-label={`${item.name} 入库`}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {/* ---------- 临期 → 去菜谱库找做法 ---------- */}
      {suggest.length > 0 ? (
        <Card>
          <p className="text-200 font-semibold text-ink">临期可做</p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {suggest.map((item, index) => (
              // key 不能只用 foodId：同一种食材可能有两条不同保质期的库存记录
              <li key={`${item.foodId}-${item.expireAt ?? 'na'}-${index}`}>
                <Link
                  href={`/recipes?q=${encodeURIComponent(item.name)}`}
                  className="flex min-h-9 items-center gap-1.5 rounded-pill bg-canvas px-3 text-100 font-medium text-ink-2 hover:bg-line"
                >
                  <ChefHat className="h-3.5 w-3.5 text-accent" strokeWidth={1.5} aria-hidden />
                  {item.name}
                  {item.daysToExpire != null && item.daysToExpire < 0 ? (
                    <span className="text-danger">已过期</span>
                  ) : item.expireAt ? (
                    <span className="text-ink-3">{relativeDayLabel(item.expireAt)}</span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}