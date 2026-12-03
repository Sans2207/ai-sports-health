'use client';

/**
 * 训练计划与递进（`/workouts/plans` · 模板 B/D 混合）
 *
 *  - 周计划：周一到周日 7 行，每行可放动作槽位（组数 / 递进方式 / 步长）
 *  - 自动递进：调用 packages/core 的 suggestProgression，给出「本次建议 x kg × y 次」
 *  - 日历投影：已完成 / 已跳过 / 待完成
 *
 * 保存走 `/api/plans`（新建）或 `/api/plans/[id]`（更新），全量替换式写入，
 * 保存后 router.refresh() 重新拉服务端数据。
 *
 * ══ 2026-11-03 改版（用户：「这两个界面太丑了，操作太不美观优雅」）══════
 *
 * 旧版是"数据库表单搬上屏幕"，四个问题：
 *
 *  ① **七行长得一模一样**：每行一个白底描边输入框 + 一个裸 `+` + 一行「休息日」。
 *     输入框的边框让整页读作 Excel，而不是「我这周怎么练」。
 *     → 主题改成**无边框内联可编辑文字**（只有聚焦时才出现一条细下划线），
 *       读起来是排版，点下去才是输入；日徽换成方块（有动作=墨底，休息=浅底）。
 *
 *  ② **动作选择是原生 `<select>`**：手机上点开是系统滚轮，20~300 个动作
 *     逐个转 —— 这是全页最难受的一步。
 *     → 换成**底部抽屉 + 搜索框**（Radix Dialog，已有依赖、APK 里已在用），
 *       带「上次 100kg×8」的旁证，选动作从"转轮子"变成"打两个字"。
 *
 *  ③ **动作槽永远展开**：每个动作直接铺出「组数 / 递进 / 步长 / 次数上限」
 *     四件控件，一屏放不下两天。
 *     → **默认收起成一行**（动作名 + `4 组 · 加重量 2.5kg` + 建议值），
 *       点开才展开控件与「移除」。
 *
 *  ④ **保存按钮是一根黑长条**，只在页面中段；改完周日要滚回中部才能保存。
 *     → 卡片底部保留正式保存（带脏状态说明），移动端另有**浮动保存胶囊**
 *       （`bottom-24`，与 SyncBadge 同一档，浮在底栏之上）。
 *
 * 另外补一个「周概览」卡：`训练日 / 7` 是这一页唯一的大字（旧页整页没有
 * 任何 >24px 的数字，`docs/品味评审-独立.md` 判据 #2 判为"无锚点"），
 * 下面挂一条七日点带，一眼看出这周哪儿有安排。
 *
 * ⚠️ 口径一个字都没动：`initialDays / exercises / lastPerformance / projection`
 * 的 props 形状、`/api/plans` 的 payload、`suggestProgression` 的调用方式全部照旧，
 * 所以电脑端与手机端（`apps/android-app` 原样渲染本组件）行为仍逐字一致。
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Badge, Button, Card, CardHeader, Input, NumberInput, toast, cn } from '@ash/ui';
import { useDragReorder } from '@ash/ui';
import { CalendarDays, Check, ChevronDown, Dumbbell, Loader2, Plus, Trash2, X } from 'lucide-react';
import { suggestProgression } from '@ash/core/training/index';
import type { ProgressionConfig } from '@ash/core/domain/index';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
/** 日徽里用的单字（周计划每行左侧那颗方块） */
const DAY_CHARS = ['一', '二', '三', '四', '五', '六', '日'];

export interface PlanSlotView {
  key: string;
  exerciseId: number | null;
  exerciseName: string;
  targetSets: number;
  progression: ProgressionConfig;
}

export interface PlanDayView {
  weekday: number;
  name: string;
  slots: PlanSlotView[];
}

export interface LastPerformanceView {
  weightKg: number;
  reps: number;
  rir: number | null;
  completedSets: number | null;
}

export interface ProjectionDayView {
  date: string;
  weekday: number;
  dayName: string | null;
  status: 'done' | 'skipped' | 'pending';
  workoutId: number | null;
}

/* ------------------------------------------------------------------ */
/* 纯函数小件                                                          */
/* ------------------------------------------------------------------ */

/**
 * 递进配置的一句话摘要（收起态显示在动作名下面）。
 * 单位跟着递进方式走：加重量 → kg，加次数 → 次，减 RIR → RIR。
 */
function progressionLabel(config: ProgressionConfig): string {
  if (config.type === 'reps') {
    const cap = config.maxReps ? `，到 ${config.maxReps} 次后加重量` : '';
    return `加次数 ${config.step} 次${cap}`;
  }
  if (config.type === 'rir') return `减 RIR ${config.step}`;
  return `加重量 ${config.step}kg`;
}

/** JS getDay()（0=周日）→ ISO 周编号（1=周一 … 7=周日） */
function isoWeekday(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

/**
 * 计划的"内容签名"，用来判断有没有未保存的改动。
 *
 * 为什么不直接 `JSON.stringify(days)`：`days` 里同时装着
 * 用户敲进去但还没选动作的空槽位、以及每个槽位的随机 key。
 * 这些都不进 payload（`buildPayload` 会过滤掉），如果算进签名，
 * 加一个空槽位立刻变"脏"，一点保存又"干净"，脏状态会来回抖。
 * 所以签名只取**真正会被写进数据库的那部分**。
 */
function contentSignature(days: PlanDayView[]): string {
  return JSON.stringify(
    days.map((day) => [
      day.weekday,
      day.name.trim(),
      day.slots
        .filter((slot) => slot.exerciseId != null)
        .map((slot) => [
          slot.exerciseId,
          slot.targetSets,
          slot.progression.type,
          slot.progression.step,
          slot.progression.maxReps ?? null,
          slot.progression.minReps ?? null,
        ]),
    ]),
  );
}

/* ------------------------------------------------------------------ */
/* 主组件                                                             */
/* ------------------------------------------------------------------ */

export function PlanBoard({
  initialDays,
  exercises,
  lastPerformance,
  projection,
  hasPlan,
  planId = null,
}: {
  initialDays: PlanDayView[];
  exercises: Array<{ id: number; name: string }>;
  lastPerformance: Record<number, LastPerformanceView>;
  projection: ProjectionDayView[];
  hasPlan: boolean;
  /** 已有计划的 id；为空时保存动作会新建一个计划 */
  planId?: number | null;
}) {
  /*
    ⚠️ `days` 只在**首次挂载**时吃 `initialDays`，之后不同步。
    原因：保存成功会 `router.refresh()`，服务端把新的 `initialDays`（新数组、
    新对象）推回来 —— 如果写成 `useEffect(..., [initialDays])` 去同步，
    那就等于"每次刷新都清空用户正在敲的内容"。而刷新回来的内容本来就和
    用户手上的一致（我们刚刚就是把这份提交上去的），所以不需要同步。
  */
  const [days, setDays] = React.useState<PlanDayView[]>(initialDays);
  const [saving, setSaving] = React.useState(false);
  /**
   * 库里到底有没有这份计划。
   *
   * 初始值取服务端的 `hasPlan`，但**保存成功后立刻置真**：
   * `hasPlan` 要等 `router.refresh()` 回来才变，中间那 200~500ms 里
   * 页脚会从「有未保存的修改」跳回「排好动作后记得保存」——刚存完就说
   * "记得保存"，是最容易让人以为没存上的那种文案。
   */
  const [savedOnce, setSavedOnce] = React.useState(hasPlan);
  /** 已保存内容的签名：dirty = 当前签名 !== 它 */
  const [savedSignature, setSavedSignature] = React.useState(() => contentSignature(initialDays));
  /** 展开中的动作槽 key（同一时间只展开一个，避免一屏铺满控件） */
  const [openSlot, setOpenSlot] = React.useState<string | null>(null);
  /** 动作选择抽屉：null=关闭；给 slotKey 就是"换动作"，不给就是"新增" */
  const [picker, setPicker] = React.useState<{ weekday: number; slotKey: string | null } | null>(
    null,
  );
  /** 今天是周几。挂载后再算 —— 服务端与客户端的本地日期可能跨零点不同，直接渲染会 hydration 不一致 */
  const [todayWeekday, setTodayWeekday] = React.useState<number | null>(null);
  /**
   * 卡片底部那颗「保存计划」当前是否在视口里。
   *
   * 移动端的浮动保存胶囊只在**底部按钮看不见时**才出现：一直显示的话，
   * 滚到页面底部会正好压在「保存计划」上面，两颗按钮叠在一起。
   * 用 IntersectionObserver 而不是"滚动距离 > X"这类魔法数 —— 卡片高度随
   * 动作数量变化，写死阈值迟早错。
   */
  const footerRef = React.useRef<HTMLDivElement | null>(null);
  const [footerVisible, setFooterVisible] = React.useState(false);
  const router = useRouter();

  React.useEffect(() => {
    setTodayWeekday(isoWeekday(new Date()));
  }, []);

  React.useEffect(() => {
    const element = footerRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setFooterVisible(entries[0]?.isIntersecting ?? false),
      // 底边内缩 88px：悬浮底栏（约 72px）盖住的那一段不算"看得见"
      { rootMargin: '0px 0px -88px 0px', threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const dirty = React.useMemo(
    () => contentSignature(days) !== savedSignature,
    [days, savedSignature],
  );

  /** 真正会写进库的槽位（选了动作才算） */
  const realSlots = React.useCallback(
    (day: PlanDayView) => day.slots.filter((slot) => slot.exerciseId != null),
    [],
  );

  const trainingDays = days.filter((day) => realSlots(day).length > 0).length;
  const totalSlots = days.reduce((sum, day) => sum + realSlots(day).length, 0);
  const totalSets = days.reduce(
    (sum, day) => sum + realSlots(day).reduce((inner, slot) => inner + slot.targetSets, 0),
    0,
  );

  /** 把界面上的 days 组装成接口要的形状（去掉 key 这类前端专用字段） */
  function buildPayload() {
    const usable = days.filter((day) => realSlots(day).length > 0);
    return {
      name: '我的训练计划',
      cycleType: 'hypertrophy',
      days: usable.map((day) => ({
        weekday: day.weekday,
        name: day.name || `周${day.weekday}`,
        slots: realSlots(day).map((slot, index) => ({
          exerciseId: slot.exerciseId as number,
          order: index + 1,
          targetSets: slot.targetSets,
          progression: slot.progression,
        })),
      })),
    };
  }

  async function save() {
    const payload = buildPayload();

    if (payload.days.length === 0) {
      toast.error('至少给某一天排一个动作再保存');
      return;
    }

    setSaving(true);
    const result = planId
      ? await fetchJson<{ data: { message: string } }>(`/api/plans/${planId}`, {
          method: 'PUT',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify(payload),
        })
      : await fetchJson<{ data: { id: number; message: string } }>('/api/plans', {
          method: 'POST',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify(payload),
        });

    setSaving(false);

    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }

    toast.success('message' in result.data ? result.data.message : '计划已保存');
    // 先把基线推到当前内容：刷新回来的 props 与我们刚提交的一致，
    // dirty 应当立刻变 false，而不是等下一次服务端渲染。
    setSavedSignature(contentSignature(days));
    // 立刻承认"库里有计划了"，不等 router.refresh() 回来改 hasPlan（见 savedOnce 的注释）
    setSavedOnce(true);
    // 重新拉服务端数据，让日历投影与「上次表现」同步更新
    router.refresh();
  }

  function updateDay(weekday: number, patch: Partial<PlanDayView>) {
    setDays((prev) => prev.map((day) => (day.weekday === weekday ? { ...day, ...patch } : day)));
  }

  function updateSlot(weekday: number, key: string, patch: Partial<PlanSlotView>) {
    setDays((prev) =>
      prev.map((day) =>
        day.weekday === weekday
          ? {
              ...day,
              slots: day.slots.map((slot) => (slot.key === key ? { ...slot, ...patch } : slot)),
            }
          : day,
      ),
    );
  }

  /**
   * 点「+」：**不预先塞一个空槽位**。
   *
   * 旧实现在点 + 的瞬间就 push 一个 `exerciseId: null` 的空槽，
   * 于是"点开→反悔关掉"会留下一行「选择动作」。现在先把抽屉打开，
   * 只有**真的选了动作**才落一个槽位；已经存在空槽位时复用那一个，
   * 避免同一天堆出好几行空白。
   */
  function beginAdd(weekday: number) {
    const day = days.find((d) => d.weekday === weekday);
    const empty = day?.slots.find((slot) => slot.exerciseId == null);
    setPicker({ weekday, slotKey: empty ? empty.key : null });
  }

  function removeSlot(weekday: number, key: string) {
    setDays((prev) =>
      prev.map((day) =>
        day.weekday === weekday ? { ...day, slots: day.slots.filter((s) => s.key !== key) } : day,
      ),
    );
    setOpenSlot((current) => (current === key ? null : current));
  }

  /**
   * 长按拖动排序（E70）：把某一天里的第 from 个动作挪到第 to 个位置。
   *
   * 只动本地数组，**不额外调接口**：`buildPayload()` 落库时按数组下标写
   * `order: index + 1`，所以顺序改动会跟着下一次「保存」一起提交 ——
   * 与"改组数/改进度"完全同一条路径，用户的心智模型也一致
   * （这一屏本来就有"有未保存的修改"这条提示）。
   */
  function reorderSlots(weekday: number, from: number, to: number) {
    if (from === to) return;
    setDays((prev) =>
      prev.map((day) => {
        if (day.weekday !== weekday) return day;
        const next = [...day.slots];
        const [moved] = next.splice(from, 1);
        if (!moved) return day;
        next.splice(to, 0, moved);
        return { ...day, slots: next };
      }),
    );
  }

  /** 抽屉里选中一个动作 → 写进对应槽位（新增的槽位会顺便展开，方便马上调组数） */
  function pickExercise(
    weekday: number,
    slotKey: string | null,
    exercise: { id: number; name: string },
  ) {
    if (slotKey) {
      updateSlot(weekday, slotKey, { exerciseId: exercise.id, exerciseName: exercise.name });
      setOpenSlot(slotKey);
    } else {
      // 新增：先加一个空槽位，再把它填上（避免再写一遍 key 生成逻辑）
      const key = Math.random().toString(36).slice(2, 10);
      setDays((prev) =>
        prev.map((day) =>
          day.weekday === weekday
            ? {
                ...day,
                slots: [
                  ...day.slots,
                  {
                    key,
                    exerciseId: exercise.id,
                    exerciseName: exercise.name,
                    targetSets: 4,
                    progression: { type: 'weight', step: 2.5, maxReps: 12 },
                  },
                ],
              }
            : day,
        ),
      );
      setOpenSlot(key);
    }
    setPicker(null);
  }

  return (
    <div className="space-y-3 lg:space-y-4">
      {/*
        桌面端两栏：左栏放大卡（概览 + 周计划），右栏 360px 放日历投影。
        一栏到底的话，7 行日卡会横跨 1300px —— 主题在左端、"+ 动作"在右端，
        中间全是空气，读起来像一张没填完的表。
      */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-4">
        <div className="grid gap-3 lg:gap-4">
          {/* ---------- 1. 周概览（全页唯一的大字） ---------- */}
          <Card>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-100 font-medium text-ink-3">
                  {savedOnce ? '当前计划' : '还没有训练计划'}
                </p>
                <p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0">
                  <span className="tnum text-num font-semibold leading-tight tracking-title text-ink">
                    {trainingDays}
                  </span>
                  <span className="text-200 text-ink-3">/ 7 天已排</span>
                </p>
                <p className="mt-0.5 text-100 text-ink-3">
                  共 {totalSlots} 个动作
                  {totalSets > 0 ? ` · 每周 ${totalSets} 组` : ''}
                </p>
              </div>

              {/* 桌面端把保存放在首屏；移动端另有浮动胶囊（见页面底部）。
              与卡片底部那颗同一条判据：没东西可存就不画。 */}
              {dirty || savedOnce ? (
                <Button
                  size="sm"
                  onClick={save}
                  disabled={saving || !dirty}
                  className="hidden shrink-0 lg:inline-flex"
                >
                  {saving ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Check className="h-4 w-4" aria-hidden />
                  )}
                  保存
                </Button>
              ) : null}
            </div>

            {/*
          七日点带：一眼看出这周哪几天有安排。
          纯展示、不进无障碍树 —— 真正的交互面是下面每一行日卡，
          给它加 aria-label 只会让读屏用户多听七遍"跳到周一"这种无价值导航。
        */}
            <div
              aria-hidden
              className="mt-3 grid max-w-md grid-cols-7 gap-1 border-t border-line-soft pt-3"
            >
              {days.map((day) => {
                const on = realSlots(day).length > 0;
                const isToday = todayWeekday === day.weekday;
                return (
                  <div key={day.weekday} className="flex flex-col items-center gap-1">
                    <span
                      className={cn(
                        /* h-6=32px 是 spacing 令牌里的 6 号键，正好是想要的高度（别写 h-8，那是 72px） */
                        'flex h-6 w-full items-center justify-center rounded-xs text-100 font-medium transition-colors',
                        on ? 'bg-ink text-canvas' : 'bg-canvas text-ink-3',
                        isToday && !on && 'border border-line',
                      )}
                    >
                      {DAY_CHARS[day.weekday - 1]}
                    </span>
                    <span className={cn('text-75', isToday ? 'text-ink-2' : 'text-ink-3')}>
                      {isToday ? '今天' : on ? `${realSlots(day).length}` : '·'}
                    </span>
                  </div>
                );
              })}
            </div>
          </Card>

          {/* ---------- 2. 周计划 ---------- */}
          <Card>
            <CardHeader
              title="周计划"
              description="点主题可直接改，点 + 加动作"
              action={<Badge tone="accent">{totalSlots} 个动作</Badge>}
            />

            <ul className="divide-y divide-line-soft">
              {days.map((day) => (
                <DayRow
                  key={day.weekday}
                  day={day}
                  isToday={todayWeekday === day.weekday}
                  exercises={exercises}
                  lastPerformance={lastPerformance}
                  openSlot={openSlot}
                  onToggleSlot={(key) => setOpenSlot((current) => (current === key ? null : key))}
                  onAdd={() => beginAdd(day.weekday)}
                  onOpenPicker={(slotKey) => setPicker({ weekday: day.weekday, slotKey })}
                  onRename={(name) => updateDay(day.weekday, { name })}
                  onUpdateSlot={(key, patch) => updateSlot(day.weekday, key, patch)}
                  onRemoveSlot={(key) => removeSlot(day.weekday, key)}
                  onReorderSlots={(from, to) => reorderSlots(day.weekday, from, to)}
                />
              ))}
            </ul>

            {/* 正式保存（卡片底部，视觉上与上面的排期表连成一体）。一颗灰着的按钮什么都不做时，
            不如不画出来 —— 一周七个空日时这里只留一句提示。 */}
            <div
              ref={footerRef}
              className="mt-4 flex items-center justify-between gap-3 border-t border-line-soft pt-3"
            >
              <p className="text-100 text-ink-3">
                {dirty ? '有未保存的修改' : savedOnce ? '已是最新' : '排好动作后记得保存'}
              </p>
              {dirty || savedOnce ? (
                <Button onClick={save} disabled={saving || !dirty}>
                  {saving ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Check className="h-4 w-4" aria-hidden />
                  )}
                  保存计划
                </Button>
              ) : null}
            </div>
          </Card>
        </div>

        {/* ---------- 3. 日历投影（右栏） ---------- */}
        <div className="grid gap-3 lg:gap-4">
          <Card>
            <div className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
              <h2 className="text-200 font-semibold text-ink">日历投影</h2>
              <span className="ml-auto text-100 text-ink-3">今天前后两周</span>
            </div>
            {projection.length === 0 ? (
              <p className="mt-2 text-100 text-ink-3">
                排好动作并保存后，这里会显示每天的完成情况。
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-line-soft">
                {projection.map((item) => (
                  <li key={item.date} className="flex min-h-tap items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="w-6 shrink-0 text-100 text-ink-3">
                        {WEEKDAYS[item.weekday - 1]}
                      </span>
                      <span className="min-w-0 truncate text-200 font-medium text-ink">
                        {item.dayName ?? '训练'}
                      </span>
                      <span className="tnum shrink-0 text-100 text-ink-3">
                        {item.date.slice(5)}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <Badge
                        tone={
                          item.status === 'done'
                            ? 'intake'
                            : item.status === 'skipped'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {item.status === 'done'
                          ? '已完成'
                          : item.status === 'skipped'
                            ? '已跳过'
                            : '待完成'}
                      </Badge>
                      {item.workoutId ? (
                        <Link
                          href={`/workouts/${item.workoutId}`}
                          className="text-100 font-medium text-accent"
                        >
                          查看
                        </Link>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {/* ---------- 4. 移动端浮动保存（改完最后一天不用滚回去） ---------- */}
      {dirty && !footerVisible ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-sticky flex justify-center px-4 lg:hidden">
          <div
            className="pointer-events-auto flex items-center gap-2 rounded-pill border border-line py-1.5 pl-3.5 pr-1.5 shadow-3"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--c-card) 94%, transparent)',
              backdropFilter: 'blur(12px)',
              WebkitBackdropFilter: 'blur(12px)',
            }}
          >
            <p className="text-100 font-medium text-ink-2">有未保存的修改</p>
            <Button size="sm" onClick={save} disabled={saving}>
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Check className="h-4 w-4" aria-hidden />
              )}
              保存
            </Button>
          </div>
        </div>
      ) : null}

      {/* ---------- 5. 动作选择抽屉 ---------- */}
      <ExercisePicker
        open={picker !== null}
        title={
          picker
            ? `${WEEKDAYS[picker.weekday - 1]} · ${picker.slotKey ? '换一个动作' : '添加动作'}`
            : '添加动作'
        }
        exercises={exercises}
        lastPerformance={lastPerformance}
        onClose={() => setPicker(null)}
        onPick={(exercise) => {
          if (picker) pickExercise(picker.weekday, picker.slotKey, exercise);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 一天                                                               */
/* ------------------------------------------------------------------ */

function DayRow({
  day,
  isToday,
  lastPerformance,
  openSlot,
  onToggleSlot,
  onAdd,
  onOpenPicker,
  onRename,
  onUpdateSlot,
  onRemoveSlot,
  onReorderSlots,
}: {
  day: PlanDayView;
  isToday: boolean;
  exercises: Array<{ id: number; name: string }>;
  lastPerformance: Record<number, LastPerformanceView>;
  openSlot: string | null;
  onToggleSlot: (key: string) => void;
  onAdd: () => void;
  onOpenPicker: (slotKey: string) => void;
  onRename: (name: string) => void;
  onUpdateSlot: (key: string, patch: Partial<PlanSlotView>) => void;
  onRemoveSlot: (key: string) => void;
  /** 长按拖动排序（E70）：把第 from 个动作挪到第 to 个位置 */
  onReorderSlots: (from: number, to: number) => void;
}) {
  const label = WEEKDAYS[day.weekday - 1];
  const real = day.slots.filter((slot) => slot.exerciseId != null);
  const sortable = useDragReorder({
    onReorder: onReorderSlots,
    unitLabel: '个动作',
  });

  return (
    <li className="flex gap-3 py-3 first:pt-1 last:pb-1">
      {/*
        日徽：有安排 = 墨底方块；休息 = 浅底。今天额外描一圈边。
        ⚠️ 尺寸必须用 9 号键：本仓 Tailwind 的 spacing 把 6/7/8 改成了
        32/48/72px（--sp-6..8），所以 `h-8` 是 72px 而不是 32px ——
        只有 9 号键被 tailwind.config 钉回 2.25rem。这里写 `h-9 w-9` = 36px。
      */}
      <div className="flex w-9 shrink-0 flex-col items-center pt-0.5">
        <span
          className={cn(
            'flex h-9 w-9 items-center justify-center rounded-sm text-100 font-semibold transition-colors',
            real.length > 0 ? 'bg-ink text-canvas' : 'bg-canvas text-ink-3',
            isToday && real.length === 0 && 'border border-line',
          )}
        >
          {DAY_CHARS[day.weekday - 1]}
        </span>
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {/*
            主题：**无边框可编辑文字**。
            边框只在聚焦时出现一条 1px 下划线 —— 静止态读作标题，点下去才读作输入。
            这就是"操作优雅"在这一页最直接的落点：7 个白框 → 7 行排版。
          */}
          <input
            value={day.name}
            onChange={(event) => onRename(event.target.value)}
            placeholder="训练主题"
            aria-label={`${label}的训练主题`}
            className={cn(
              'min-h-tap min-w-0 flex-1 border-b bg-transparent pb-0.5 text-300 font-semibold leading-snug',
              'border-transparent text-ink transition-colors duration-fast',
              'placeholder:font-normal placeholder:text-ink-3',
              'hover:border-line-soft focus:border-line focus:outline-none',
            )}
          />
          {/*
            「今天」不放在日徽下面：那一行只有今天有字，会让 7 行高矮不齐
            （实测今天那行 83px、其余 69px）。放在主题行右侧做一枚小胶囊，
            既不改变行高，也和"这一行属于今天"绑在一起。
          */}
          {isToday ? (
            <span className="shrink-0 rounded-pill border border-line px-1.5 py-0.5 text-75 font-medium text-ink-2">
              今天
            </span>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={onAdd}
            aria-label={`给${label}加一个动作`}
            className="-mr-1 shrink-0 gap-0.5 px-2 text-ink-3"
          >
            <Plus className="h-4 w-4" strokeWidth={1.8} aria-hidden />
            <span className="text-100">动作</span>
          </Button>
        </div>

        {/*
          没有动作时**不写任何字**。
          旧版每行都补一句「休息日」，7 行里有 5 行在复述同一件事，
          而这 5 行的日徽本来就已经是浅色（=没安排）。空行本身就说明问题。
        */}
        {day.slots.length === 0 ? null : (
          <>
            {/*
            长按拖动排序（方案 E70）。
            为什么值得加：这一屏是**唯一一处"顺序有意义"的地方** ——
            练大肌群的动作要排在前面，热身/孤立动作垫后。之前只能删了重加。
            落库零成本：`buildPayload()` 本来就按数组下标写 `order: index + 1`，
            所以"改数组顺序"这一件事本身就等于"改计划顺序"，服务端不用动。
            非手势通路：容器可聚焦，Space/Enter 拾起 → ↑/↓ 移动 → Space 放下，
            进度由下面的 aria-live 播报（§9.1）。
          */}
            <p className="sr-only" aria-live="polite">
              {sortable.announce}
            </p>
            <ul
              {...sortable.containerProps}
              className="mt-2 space-y-1.5"
              aria-label={`${label}的动作顺序，长按可拖动排序`}
            >
              {day.slots.map((slot, index) => {
                const last = slot.exerciseId != null ? lastPerformance[slot.exerciseId] : undefined;
                const suggestion = last
                  ? suggestProgression(last, slot.progression, slot.targetSets)
                  : null;
                const open = openSlot === slot.key;
                const named = slot.exerciseId != null;

                return (
                  /*
                   * `data-sortable-item` 是**拖动排序的锚点**（见 use-drag-reorder.ts）：
                   * 容器按 DOM 里这些元素的顺序算下标，所以值只用 key 保证唯一。
                   * `fx-sortable-item` 负责"长按拾起"时的抬升视觉（阴影 + 3% 放大），
                   * 不放大卡片本体 —— 这里没有 glass，放大是安全的。
                   */
                  <li
                    key={slot.key}
                    data-sortable-item={slot.key}
                    data-sortable-index={index}
                    className={cn(
                      'fx-sortable-item rounded-md bg-canvas',
                      sortable.draggingIndex === index && 'is-lifted',
                    )}
                  >
                    <button
                      type="button"
                      /* 还没选动作时，点这一行 = 去选动作（而不是展开一堆空控件） */
                      onClick={() => (named ? onToggleSlot(slot.key) : onOpenPicker(slot.key))}
                      aria-expanded={named ? open : undefined}
                      className={cn(
                        'flex min-h-tap w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left',
                        'outline-none transition-colors duration-fast hover:bg-canvas-2',
                        'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-line',
                      )}
                    >
                      <Dumbbell
                        className={cn('h-4 w-4 shrink-0', named ? 'text-ink-3' : 'text-line')}
                        strokeWidth={1.5}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            'block truncate text-200',
                            named ? 'font-medium text-ink' : 'text-ink-3',
                          )}
                        >
                          {named ? slot.exerciseName : '选择动作'}
                        </span>
                        <span className="mt-0.5 block truncate text-100 text-ink-3">
                          <span className="tnum">{slot.targetSets} 组</span>
                          <span className="mx-1 text-line">·</span>
                          {progressionLabel(slot.progression)}
                        </span>
                      </span>
                      {suggestion ? (
                        <span className="tnum shrink-0 text-right">
                          <span className="block text-100 font-semibold text-key">
                            {suggestion.weightKg}kg × {suggestion.reps}
                          </span>
                          <span className="block text-75 text-ink-3">本次建议</span>
                        </span>
                      ) : null}
                      {named ? (
                        <ChevronDown
                          className={cn(
                            'h-4 w-4 shrink-0 text-ink-3 transition-transform duration-fast',
                            open && 'rotate-180',
                          )}
                          strokeWidth={1.8}
                          aria-hidden
                        />
                      ) : null}
                    </button>

                    {open ? (
                      <div className="space-y-2.5 border-t border-line-soft px-2.5 py-2.5">
                        <div className="grid grid-cols-3 gap-2">
                          {/*
                          三个字段挤在一行：组数 / 递进 / 步长。
                          旧版是「2 列 + 整行下拉」，展开一个动作要占 240px，
                          同一天下面的动作全被挤出屏幕 —— 这就是"不优雅"的实感。
                          标签用 text-75 贴着控件（不再各占一行），一个动作展开约 130px。
                        */}
                          <label className="flex flex-col gap-0.5">
                            <span className="text-75 text-ink-3">组数</span>
                            <NumberInput
                              className="h-10 w-full px-2 text-200"
                              value={slot.targetSets}
                              aria-label="目标组数"
                              onChange={(event) =>
                                onUpdateSlot(slot.key, {
                                  targetSets: Math.max(1, Number(event.target.value) || 1),
                                })
                              }
                            />
                          </label>
                          <label className="flex flex-col gap-0.5">
                            <span className="text-75 text-ink-3">递进</span>
                            <select
                              value={slot.progression.type}
                              aria-label="递进方式"
                              onChange={(event) =>
                                onUpdateSlot(slot.key, {
                                  progression: {
                                    ...slot.progression,
                                    type: event.target.value as ProgressionConfig['type'],
                                  },
                                })
                              }
                              /* 底色与描边跟 Field/NumberInput 的 FIELD_BASE 对齐（bg-canvas +
                               inset 1px 线），否则同一行里"白下拉 + 灰数字框"会读成两种控件 */
                              className="h-10 w-full rounded-sm bg-canvas px-1 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] focus:outline-none"
                            >
                              <option value="weight">加重量</option>
                              <option value="reps">加次数</option>
                              <option value="rir">减 RIR</option>
                            </select>
                          </label>
                          <label className="flex flex-col gap-0.5">
                            <span className="text-75 text-ink-3">
                              步长（
                              {slot.progression.type === 'reps'
                                ? '次'
                                : slot.progression.type === 'rir'
                                  ? 'RIR'
                                  : 'kg'}
                              ）
                            </span>
                            <NumberInput
                              className="h-10 w-full px-2 text-200"
                              value={slot.progression.step}
                              aria-label="递进步长"
                              onChange={(event) =>
                                onUpdateSlot(slot.key, {
                                  progression: {
                                    ...slot.progression,
                                    step: Number(event.target.value) || 2.5,
                                  },
                                })
                              }
                            />
                          </label>
                        </div>

                        {slot.progression.type === 'reps' ? (
                          <label className="flex items-center justify-between gap-2">
                            <span className="text-100 text-ink-3">次数上限（到顶后改加重量）</span>
                            <NumberInput
                              className="h-10 w-20 shrink-0 px-2 text-200"
                              value={slot.progression.maxReps ?? 12}
                              aria-label="次数上限"
                              onChange={(event) =>
                                onUpdateSlot(slot.key, {
                                  progression: {
                                    ...slot.progression,
                                    maxReps: Number(event.target.value) || 12,
                                  },
                                })
                              }
                            />
                          </label>
                        ) : null}

                        <p className="text-100 text-ink-3">
                          {/*
                          这里只说"上次练成什么样"，不再重复一次「本次建议」——
                          收起态那一行右侧已经写着建议值了，展开后再抄一遍只是噪声。
                          展开了还留着它，是为了在调组数/步长时能立刻对照历史。
                        */}
                          {last ? (
                            <>
                              上次{' '}
                              <span className="tnum text-ink-2">
                                {last.weightKg}kg × {last.reps}
                              </span>
                              {last.completedSets ? `（${last.completedSets} 组全完成）` : ''}
                            </>
                          ) : named ? (
                            '还没有这个动作的历史组数据'
                          ) : (
                            '先选一个动作'
                          )}
                        </p>

                        <div className="flex items-center justify-between gap-2">
                          <Button variant="ghost" size="sm" onClick={() => onOpenPicker(slot.key)}>
                            换动作
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemoveSlot(slot.key)}
                            className="text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            移除
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* 动作选择抽屉                                                        */
/* ------------------------------------------------------------------ */

/**
 * 底部抽屉 + 搜索。
 *
 * 为什么换掉原生 `<select>`：动作库是 20~300 条，手机系统选择器是"逐项滚轮"，
 * 找「上斜哑铃卧推」要滑十几屏。搜索框 + 一行一个动作 + 「上次 100kg×8」的旁证，
 * 才是移动端该有的做法。
 *
 * 用 Radix Dialog（项目已有依赖，`features/foods/quick-log-sheet` 同一个底座），
 * 自带焦点陷阱 / ESC 关闭 / `role=dialog` —— 自己手搓一个 div 弹层这三样都要重写。
 */
function ExercisePicker({
  open,
  title,
  exercises,
  lastPerformance,
  onClose,
  onPick,
}: {
  open: boolean;
  title: string;
  exercises: Array<{ id: number; name: string }>;
  lastPerformance: Record<number, LastPerformanceView>;
  onClose: () => void;
  onPick: (exercise: { id: number; name: string }) => void;
}) {
  const [query, setQuery] = React.useState('');
  // 每次打开清空搜索：上一次找了一半的词留在框里，会让"打开看不到全部动作"
  React.useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const filtered = React.useMemo(() => {
    const q = query.trim();
    if (!q) return exercises;
    return exercises.filter((exercise) => exercise.name.includes(q));
  }, [exercises, query]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <Dialog.Portal>
        <Dialog.Overlay
          /* 与 `features/foods/quick-log-sheet` 同一套：黑 45% + 2px 模糊。
             不要用 token 颜色做遮罩（深色主题下 --c-ink 反过来是近白，
             遮罩会变成"铺一层白纱"）。 */
          className="fixed inset-0 z-modal bg-black/45 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
        />
        <Dialog.Content
          /* 没有说明文字，显式关掉 aria-describedby，否则 Radix 会打一条 warning */
          aria-describedby={undefined}
          className={cn(
            'fixed inset-x-0 bottom-0 z-modal flex max-h-[82dvh] flex-col overflow-hidden bg-card shadow-float outline-none',
            'rounded-t-xl border-t border-line',
            'data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-4 data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom-4',
            'lg:inset-x-auto lg:bottom-auto lg:left-1/2 lg:top-1/2 lg:w-[520px] lg:-translate-x-1/2 lg:-translate-y-1/2 lg:rounded-xl lg:border',
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-2 pt-4">
            <Dialog.Title className="text-300 font-semibold tracking-title text-ink">
              {title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="关闭">
                <X className="h-5 w-5" strokeWidth={1.8} aria-hidden />
              </Button>
            </Dialog.Close>
          </div>

          <div className="shrink-0 px-4 pb-2">
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索动作…"
              aria-label="搜索动作"
              className="h-11"
            />
          </div>

          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-[max(12px,env(safe-area-inset-bottom))]">
            {filtered.length === 0 ? (
              <li className="px-3 py-8 text-center text-100 text-ink-3">没有匹配的动作</li>
            ) : (
              filtered.map((exercise) => {
                const last = lastPerformance[exercise.id];
                return (
                  <li key={exercise.id}>
                    <button
                      type="button"
                      onClick={() => onPick(exercise)}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-canvas focus-visible:bg-canvas"
                    >
                      <span className="min-w-0 flex-1 truncate text-200 text-ink">
                        {exercise.name}
                      </span>
                      {last ? (
                        <span className="tnum shrink-0 text-100 text-ink-3">
                          上次 {last.weightKg}kg×{last.reps}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
