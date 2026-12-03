/**
 * 菜谱筛选面板（九个维度）—— 移动端底部抽屉 + 桌面端左侧固定栏
 *
 * ## 为什么两个形态写在同一个文件里
 *
 * 九组约 150 个选项的渲染、chip、计数、可折叠分组，两端必须**一字不差**；
 * 拆成两个文件后，改一处分组标题或计数样式就会漂一半（"手机上是 12，桌面是 13"）。
 * 所以：数据与交互只有一份（`useFilterState` + `FilterPanel`），
 * 差异只在"容器长什么样"：抽屉（`fixed` + 上拉全屏）与栏（`sticky`）。
 *
 * ## 状态仍然全在 URL（不引入客户端全局状态）
 *
 * 勾一个选项 = `router.replace` 一条新 URL（`startTransition` 包住）。
 * 服务端重算 total / facets，抽屉保持打开 —— 用户看到的是"计数跟着变"，
 * 而浏览器历史里每次勾选都是一步（可后退）。
 *
 * **乐观 UI**：`router.replace` 到新 RSC 到达之间有一段等待（本地 ~100ms，
 * 慢网络更久）。这段里如果复选框不动，用户会以为没点上而连点。
 * 所以本地先按"预期的新选择"渲染（`optimistic`），URL 一到就交还给服务端数据。
 *
 * ## 无障碍
 *
 * · 内层滚动**不接管**（只在 scrollTop === 0 时才能下拉关闭）；
 * · 面板上有 9 组选项、行数多，所以必须有内层滚动 + 外层滚动锁；
 * · 计数为 0 的选项**置灰但保留**（`aria-disabled`，不进 Tab 序会丢信息，所以仍可聚焦、只是点了不生效）。
 */

'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';
import { cn, useSheetDrag } from '@ash/ui';
import { formatCount } from '@/lib/utils';
import {
  RECIPE_FILTER_DEFS,
  type RecipeFilterDef,
} from '@/lib/recipes/filter-defs';
import type { RecipeFacetCount, RecipeFacets } from '@/lib/data/recipes';

/* ------------------------------------------------------------------ */
/* 公共类型                                                            */
/* ------------------------------------------------------------------ */

export interface RecipeFilterProps {
  /** 九个维度的分面（服务端算好，含 0 计数的选项） */
  facets: RecipeFacets;
  /** 当前生效的筛选：URL 参数名 → 值 */
  selected: Record<string, string>;
  /** 当前结果总数（「查看 X 道」用） */
  total: number;
}

/** 稠密的 "param → value"（URL 参数名是筛选面板的对外协议） */
type Selection = Record<string, string>;

/* ------------------------------------------------------------------ */
/* URL 状态                                                            */
/* ------------------------------------------------------------------ */

/**
 * 筛选状态的**唯一**读写口。
 *
 * · 读：以服务端传来的 `selected` 为准（URL 是唯一真相）；
 * · 写：本地乐观值先顶上，同时 `router.replace` 出新 URL；
 * · 粘性参数（`q` / `sort`）原样保留：换筛选不该把搜索词和排序清掉；
 * · `page` 必须清掉：换了筛选还停在第 5 屏，用户会看到一屏"零散结果"。
 */
function useFilterState(serverSelection: Selection) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [optimistic, setOptimistic] = React.useState<Selection | null>(null);
  const [isPending, startTransition] = React.useTransition();

  /**
   * URL 变了 → 服务端数据已经到位 → 撤掉乐观值。
   * `searchParams` 的对象身份随 URL 变化而变，所以这是可靠的"到位信号"。
   */
  React.useEffect(() => {
    setOptimistic(null);
  }, [searchParams]);

  const current = optimistic ?? serverSelection;

  const commit = React.useCallback(
    (next: Selection) => {
      setOptimistic(next);

      const params = new URLSearchParams(searchParams.toString());
      for (const def of RECIPE_FILTER_DEFS) {
        const value = next[def.param];
        if (value) params.set(def.param, value);
        else params.delete(def.param);
      }
      params.delete('page');

      const queryString = params.toString();
      startTransition(() => {
        router.replace(queryString ? `${pathname}?${queryString}` : pathname, { scroll: false });
      });
    },
    [pathname, router, searchParams],
  );

  const toggle = React.useCallback(
    (param: string, value: string) => {
      const next: Selection = { ...current };
      if (next[param] === value) delete next[param];
      else next[param] = value;
      commit(next);
    },
    [commit, current],
  );

  const clear = React.useCallback(() => commit({}), [commit]);

  const remove = React.useCallback(
    (param: string) => {
      const next: Selection = { ...current };
      delete next[param];
      commit(next);
    },
    [commit, current],
  );

  return { current, toggle, remove, clear, isPending };
}

/* ------------------------------------------------------------------ */
/* 小组件                                                              */
/* ------------------------------------------------------------------ */

/** 已选数量 = 已激活的维度数（每维度单选） */
function selectedCount(selection: Selection): number {
  return RECIPE_FILTER_DEFS.reduce((sum, def) => sum + (selection[def.param] ? 1 : 0), 0);
}

/** 顶部 chips：一个已选条件一颗，点 × 单独移除 */
function SelectedChips({
  selection,
  onRemove,
  className,
}: {
  selection: Selection;
  onRemove: (param: string) => void;
  className?: string;
}) {
  const entries = RECIPE_FILTER_DEFS.flatMap((def) => {
    const value = selection[def.param];
    return value ? [{ def, value }] : [];
  });

  if (entries.length === 0) {
    return (
      <p className={cn('text-75 text-ink-3', className)}>还没有选任何条件 · 九个维度任选</p>
    );
  }

  return (
    <ul className={cn('flex flex-wrap gap-1.5', className)}>
      {entries.map(({ def, value }) => (
        <li key={def.param}>
          <span className="inline-flex items-center gap-1 rounded-sm bg-canvas-2 py-1 pl-2 pr-1 text-75 text-ink-2">
            <span className="text-ink-3">{def.label}</span>
            <span className="max-w-[9em] truncate">{value}</span>
            <button
              type="button"
              onClick={() => onRemove(def.param)}
              aria-label={`移除${def.label}：${value}`}
              className="grid h-3.5 w-3.5 place-items-center rounded-xs text-ink-3 transition-colors duration-fast hover:bg-line hover:text-ink"
            >
              <X aria-hidden className="h-2.5 w-2.5" strokeWidth={2.5} />
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 一个选项行（复选框语义：`role="checkbox"`，内层可以放计数） */
function OptionRow({
  option,
  checked,
  onToggle,
}: {
  option: RecipeFacetCount;
  checked: boolean;
  onToggle: () => void;
}) {
  const empty = option.count === 0 && !checked;

  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-disabled={empty || undefined}
        onClick={() => {
          // 0 条的选项点了只会得到空页面；保留可见（可读屏）但不生效
          if (empty) return;
          onToggle();
        }}
        className={cn(
          'flex min-h-9 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-100',
          'transition-colors duration-fast',
          checked ? 'bg-canvas-2 text-ink' : 'text-ink-2 hover:bg-canvas-2',
          empty && 'cursor-not-allowed opacity-40',
        )}
      >
        <span
          aria-hidden
          className={cn(
            'grid h-3.5 w-3.5 shrink-0 place-items-center rounded-xs border transition-colors duration-fast',
            checked ? 'border-ink bg-ink text-canvas' : 'border-line-3',
          )}
        >
          {checked ? (
            <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none" stroke="currentColor">
              <path d="M2.5 6.2 5 8.6 9.5 3.4" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          ) : null}
        </span>
        <span className="flex-1 truncate">{option.name}</span>
        <span className="shrink-0 tabular-nums text-75 text-ink-3">{option.count}</span>
      </button>
    </li>
  );
}

/** 可折叠分组 */
function FilterGroup({
  def,
  options,
  selectedValue,
  defaultOpen,
  onToggle,
}: {
  def: RecipeFilterDef;
  options: RecipeFacetCount[];
  selectedValue: string | undefined;
  defaultOpen: boolean;
  onToggle: (param: string, value: string) => void;
}) {
  const [open, setOpen] = React.useState(defaultOpen);

  // 选中一项之后该组必须展开，否则用户看不到"我到底选了什么"
  React.useEffect(() => {
    if (selectedValue) setOpen(true);
  }, [selectedValue]);

  return (
    <section className="border-t border-line-soft">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex min-h-tap w-full items-center justify-between gap-2 py-2 text-left"
        >
          <span className="text-100 font-medium text-ink">{def.label}</span>
          <span className="flex min-w-0 items-center gap-1.5">
            {selectedValue ? (
              <span className="max-w-[8em] truncate text-75 text-accent">{selectedValue}</span>
            ) : (
              <span className="text-75 tabular-nums text-ink-3">{options.length}</span>
            )}
            <ChevronDown
              aria-hidden
              className={cn(
                'h-3 w-3 shrink-0 text-ink-3 transition-transform duration-fast',
                open && 'rotate-180',
              )}
              strokeWidth={2}
            />
          </span>
        </button>
      </h3>

      {open ? (
        options.length > 0 ? (
          <ul className="pb-2">
            {options.map((option) => (
              <OptionRow
                key={option.name}
                option={option}
                checked={selectedValue === option.name}
                onToggle={() => onToggle(def.param, option.name)}
              />
            ))}
          </ul>
        ) : (
          <p className="pb-3 text-75 text-ink-3">这个维度暂时没有可用选项</p>
        )
      ) : null}
    </section>
  );
}

/**
 * 九组选项的列表。
 *
 * 折叠策略分两处（面板是同一份，密度不同）：
 *   · **抽屉**（手机，`openFirst`）：默认展开第一组「菜型」。
 *     抽屉是用户主动点开的，进来就该看到"有东西可勾"；九行全收起会像一列空条目。
 *     其余八组收起 —— 菜型有 32 个选项，全展开会把其它组全推出去。
 *   · **左栏**（桌面）：全部收起。栏是常驻的，一屏能看到九组（每行带选项数）
 *     本身就是"九个维度"的全貌；展开菜型反而会把它撑成一长条。
 *
 * 已经有选中的组无论哪种形态都展开（否则用户看不到自己选了什么）。
 */
function FilterGroups({
  facets,
  selection,
  onToggle,
  openFirst = false,
}: {
  facets: RecipeFacets;
  selection: Selection;
  onToggle: (param: string, value: string) => void;
  openFirst?: boolean;
}) {
  return (
    <div>
      {RECIPE_FILTER_DEFS.map((def, index) => {
        const selectedValue = selection[def.param];
        return (
          <FilterGroup
            key={def.key}
            def={def}
            options={facets[def.key] ?? []}
            selectedValue={selectedValue}
            defaultOpen={Boolean(selectedValue) || (openFirst && index === 0)}
            onToggle={onToggle}
          />
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 桌面端：左侧固定栏（≥1024px）                                        */
/* ------------------------------------------------------------------ */

export function RecipeFilterRail({ facets, selected, total }: RecipeFilterProps) {
  const { current, toggle, remove, clear, isPending } = useFilterState(selected);
  const count = selectedCount(current);

  return (
    <div
      aria-busy={isPending || undefined}
      className={cn(
        'flex max-h-[calc(100dvh-8rem)] flex-col rounded-lg border border-line bg-card',
        isPending && 'opacity-70',
      )}
    >
      <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <p className="text-100 font-medium text-ink">
          筛选
          <span className="ml-1.5 tabular-nums text-75 font-normal text-ink-3">
            {count > 0 ? `已选 ${count} 项` : '未选'}
          </span>
        </p>
        {count > 0 ? (
          <button
            type="button"
            onClick={clear}
            className="text-75 text-ink-3 underline underline-offset-2 transition-colors duration-fast hover:text-ink"
          >
            清空
          </button>
        ) : null}
      </header>

      <div className="px-3 pt-3">
        <SelectedChips selection={current} onRemove={remove} />
      </div>

      <div className="mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        <FilterGroups facets={facets} selection={current} onToggle={toggle} />
      </div>

      <footer className="border-t border-line px-4 py-2.5 text-75 tabular-nums text-ink-3">
        当前 {formatCount(total)} 道
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 移动端：筛选入口按钮 + 底部抽屉（可上拉全屏）                          */
/* ------------------------------------------------------------------ */

const FOCUSABLE_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])';

/** Tab / Shift+Tab 在面板内部循环（焦点陷阱） */
function trapTab(event: KeyboardEvent, container: HTMLElement | null) {
  if (!container) return;
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (node) => node.offsetParent !== null || node === document.activeElement,
  );
  if (nodes.length === 0) {
    event.preventDefault();
    container.focus();
    return;
  }
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  const inside = active ? container.contains(active) : false;

  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault();
      last.focus();
    }
    return;
  }
  if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

export function RecipeFilterSheet({ facets, selected, total }: RecipeFilterProps) {
  const { current, toggle, remove, clear, isPending } = useFilterState(selected);
  const [open, setOpen] = React.useState(false);
  /** 上拉全屏：抽屉默认 88dvh（仍能看到背后的列表），点抓手/上拉切到满屏 */
  const [full, setFull] = React.useState(false);
  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);
  const titleId = React.useId();

  const count = selectedCount(current);

  const { handlers: dragHandlers } = useSheetDrag({
    onDismiss: () => setOpen(false),
    enabled: open,
  });

  const close = React.useCallback(() => {
    setOpen(false);
    setFull(false);
  }, []);

  /*
    上拉 / 下拉切"半屏 ↔ 全屏"。

    为什么不自己写一套拖拽：`useSheetDrag` 已经接管了向下的位移与松手判定
    （松手超过 35% 或甩得够快 = 关闭），这里只是在**同一串指针事件上多读一个坐标**：
    起点在面板顶部 120px 内（抓手/标题那一条）时，向上拉过 56px 就展开到全屏，
    向下拉过 56px 就从全屏回到半屏。列表区域的拖动不参与判定 ——
    那里是滚动的，向上拉是"看下面的选项"，不能顺手把面板撑满。
    向外层 hooks 转发事件（先转再判）保证两者不会互相吞掉。
  */
  const dragStartRef = React.useRef<{ y: number; inHeader: boolean; snapped: boolean } | null>(null);

  const composedDragHandlers = {
    ...dragHandlers,
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      const top = panelRef.current?.getBoundingClientRect().top ?? 0;
      dragStartRef.current = {
        y: event.clientY,
        inHeader: event.clientY - top <= 120,
        snapped: false,
      };
      dragHandlers.onPointerDown?.(event);
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      dragHandlers.onPointerMove?.(event);
      const start = dragStartRef.current;
      if (!start || start.snapped || !start.inHeader) return;
      const dy = event.clientY - start.y;
      if (dy <= -56 && !full) {
        start.snapped = true;
        setFull(true);
      } else if (dy >= 56 && full) {
        start.snapped = true;
        setFull(false);
      }
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      dragStartRef.current = null;
      dragHandlers.onPointerUp?.(event);
    },
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => {
      dragStartRef.current = null;
      dragHandlers.onPointerCancel?.(event);
    },
  };

  /* 打开时：记下原来的焦点、锁住背景滚动、焦点移进面板 */
  React.useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => {
      panelRef.current?.querySelector<HTMLElement>('[data-filter-close]')?.focus();
    }, 0);

    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  /* Esc 关闭 / Tab 循环 */
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === 'Tab') trapTab(event, panelRef.current);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [close, open]);

  const trigger = (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-expanded={open}
      aria-haspopup="dialog"
      className={cn(
        'inline-flex min-h-tap items-center gap-1.5 rounded-md border border-line bg-card px-3 text-100 font-medium text-ink-2',
        'transition-colors duration-fast hover:border-ink-3 hover:text-ink active:bg-card-2',
      )}
    >
      <SlidersHorizontal aria-hidden className="h-4 w-4" strokeWidth={1.75} />
      筛选
      {count > 0 ? (
        <span className="grid h-4 min-w-4 place-items-center rounded-pill bg-accent px-1 text-nano tabular-nums text-canvas">
          {count}
        </span>
      ) : null}
    </button>
  );

  const drawer =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div className="fixed inset-0 z-modal lg:hidden">
            {/* 遮罩：不可聚焦、点击关闭只是顺路便利（Esc / 关闭按钮是正式通路） */}
            <div
              aria-hidden="true"
              onClick={close}
              onMouseDown={(event) => event.preventDefault()}
              className="fx-sheet-veil absolute inset-0"
            />

            <div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              data-sheet-drag="idle"
              tabIndex={-1}
              /*
                拖拽挂在**面板本身**上：`useSheetDrag` 把位移写成 `--fx-sheet-y`，
                而 `.fx-sheet-panel` 的 transform 读的正是这个变量 ——
                两者必须在同一个元素上，否则变量落在子节点上、面板不会动。
                内层列表不在顶部时 hook 不会接管（见 use-sheet-drag 的 innerAtTop）。
              */
              {...composedDragHandlers}
              className={cn(
                'fx-sheet-panel absolute inset-x-0 bottom-0 flex flex-col rounded-t-lg border-t border-line bg-canvas',
                /*
                  高度：内容自适应，最多 88dvh（全屏态才是 h-dvh）。
                  固定 h-[88dvh] 会在只展开一组时留一大片空白 —— 面板该"长到多高算多高"。
                  列表区 `flex-1 min-h-0 overflow-y-auto`：内容超出时由它滚动，
                  头部与底部「查看 X 道」始终 fixed 在面板两头（shrink-0）。
                */
                full ? 'h-dvh' : 'max-h-[88dvh]',
              )}
            >
              {/* 抓手：点一下上拉/收起；也是一个明确的"这里可以拽"的视觉暗示 */}
              <div className="flex shrink-0 justify-center pt-2">
                <button
                  type="button"
                  onClick={() => setFull((value) => !value)}
                  aria-label={full ? '收起筛选面板' : '展开筛选面板到全屏'}
                  aria-expanded={full}
                  className="grid min-h-6 w-16 place-items-center"
                >
                  <span aria-hidden className="h-1 w-10 rounded-pill bg-line-3" />
                </button>
              </div>

              {/* 头部：已选 N 项 + 清空 + 关闭 */}
              <header className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-1">
                <h2 id={titleId} className="text-200 font-medium text-ink">
                  筛选
                  <span className="ml-2 tabular-nums text-75 font-normal text-ink-3">
                    {count > 0 ? `已选 ${count} 项` : '未选'}
                  </span>
                </h2>
                <div className="flex items-center gap-1">
                  {count > 0 ? (
                    <button
                      type="button"
                      onClick={clear}
                      className="rounded-sm px-2 py-1 text-75 text-ink-3 underline underline-offset-2 transition-colors duration-fast hover:text-ink"
                    >
                      清空
                    </button>
                  ) : null}
                  <button
                    type="button"
                    data-filter-close
                    onClick={close}
                    aria-label="关闭筛选"
                    className="grid h-9 w-9 place-items-center rounded-pill border border-line text-ink-2 transition-colors duration-fast hover:bg-card-2"
                  >
                    <X aria-hidden className="h-4 w-4" strokeWidth={2} />
                  </button>
                </div>
              </header>

              <div className="shrink-0 px-4 pb-2">
                <SelectedChips selection={current} onRemove={remove} />
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
                <FilterGroups facets={facets} selection={current} onToggle={toggle} openFirst />
              </div>

              {/* 底部固定：查看 X 道 */}
              <footer className="shrink-0 border-t border-line bg-canvas px-4 pb-[calc(12px+env(safe-area-inset-bottom,0px))] pt-3">
                <button
                  type="button"
                  onClick={close}
                  disabled={isPending}
                  className={cn(
                    'flex h-tap w-full items-center justify-center gap-2 rounded-md bg-ink text-100 font-medium text-canvas',
                    'transition-opacity duration-fast active:opacity-80 disabled:opacity-60',
                  )}
                >
                  {isPending ? '更新中…' : `查看 ${formatCount(total)} 道`}
                </button>
              </footer>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      {trigger}
      {drawer}
    </>
  );
}