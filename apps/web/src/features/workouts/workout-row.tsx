'use client';

/**
 * 单条运动记录的列表行（「全部记录」页 `/workouts/all` 使用）。
 *
 * 抽出来的原因：原先运动页和「全部记录」页两处都要
 * 「图标 + 类型 + 来源/存疑标记 + 一条元信息 + 心率区间迷你条 + 负荷」，
 * 各写一份必然慢慢长歪（改了一处忘了另一处）。
 *
 * ⚠️ 现状（2026-10-30 核实）：**两处**在消费它 ——
 * `/workouts`（「运动记录」卡内）与 `/workouts/all`（`all-workouts-view`）。
 * 早前注释写「运动页已不再渲染记录列表，只有 /workouts/all 一处消费」是**错的**，
 * 依据是 `app/(app)/workouts/page.tsx` 里仍有 `import { WorkoutRow }` 与
 * `<WorkoutRow key={workout.id} …>`。改这一行前请把两处都跑一遍。
 *
 * 显示口径按真实导入数据定（MiFitness 199 条）：
 *  · 心率区间 199/199、训练负荷 192/199 有值 → 固定显示；
 *  · 距离只有 5 条跑步有、容量只有手录才有 → 有才显示，不占固定格子。
 *
 * ## 2026-11-03：加了两个手势（左滑删除 / 长按弹操作）
 *
 * 选"删除"作为这一行的手势动作，是因为它是**全仓唯一一个"接口早就写好、
 * 前端零调用"的终点**：`DELETE /api/workouts/[id]`（软删，`workouts/[id]/route.ts:199`）
 * 从上线到现在没有任何调用点。手势正好把它接上。
 *
 * 两条通路都做了，且都可以用键盘走：
 *   ① **左滑**露出红色「删除」（`SwipeRow`，动作区打开后 Tab 可达）；
 *   ② **长按**弹动作面板（`LongPressable` + `ActionSheet`，键盘 `Shift+F10` 等价）。
 * 为什么两条都要：左滑是"快"，但发现不了（没有视觉暗示）；
 * 长按是"慢"，但它是用户对"这一行还能做什么"的通用直觉。
 *
 * 删除前一定要确认（`window.confirm`，与 `food-library.tsx:218` 一致）：
 * 这是**不可恢复**的软删 —— 库里只写 `deletedAt`，没有 restore 接口，
 * 所以不能做"撤销"toast（那是假承诺）。确认框是诚实的做法。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ChevronRight, Trash2 } from 'lucide-react';
import { getSportLabel } from '@ash/core/domain/index';
import { formatDistanceKm, formatDuration, relativeDayLabel } from '@ash/core/format/index';
import { formatPace, getPace } from '@ash/core/units/index';
import { formatVolume } from '@ash/core/training/index';
import { Badge, LongPressable, MetaRow, SwipeRow, haptic, toast } from '@ash/ui';
import type { WorkoutSnapshot } from '@ash/ai';
import { Morph, MorphLink } from '@/lib/motion/morph';
import { HrZoneBar } from './hr-zone-bar';
import { sportIcon } from './sport-icon';
import { workoutSourceLabel } from './workout-source';
import { fetchJson, formatKcal } from '@/lib/utils';

/**
 * 运动类型 → 图标。
 *
 * 实现已搬到 `./sport-icon.ts`（无 `'use client'` 的纯模块）——
 * 服务端组件 `/workouts/[id]` 也要用它，留在这里会让那一页整页崩溃。
 * 这里转出去只为不打断既有调用点。
 */
export { sportIcon } from './sport-icon';
export function WorkoutRow({ workout }: { workout: WorkoutSnapshot }) {
  const Icon = sportIcon(workout.sportType);
  const pace =
    workout.distanceKm && workout.durationS ? getPace(workout.distanceKm, workout.durationS) : null;
  const longSession = (workout.durationS ?? 0) > 4 * 3600;
  const source = workoutSourceLabel(workout.source);
  const router = useRouter();
  const [deleting, setDeleting] = React.useState(false);
  const label = getSportLabel(workout.sportType);

  const remove = React.useCallback(async (): Promise<boolean | void> => {
    if (deleting) return false;
    if (!window.confirm(`删除「${label}」这条记录？删除后不会再计入统计，且无法恢复。`)) {
      // 返回 false = 让 SwipeRow 别把动作区收回去：用户取消了，
      // 让他还能看到自己刚才拉出来的按钮，而不是"什么都没发生"。
      return false;
    }
    setDeleting(true);
    haptic('medium');
    const result = await fetchJson<{ data: { message?: string } }>(`/api/workouts/${workout.id}`, {
      method: 'DELETE',
    });
    setDeleting(false);
    if ('error' in result) {
      toast.error(result.error.message);
      return false;
    }
    toast.success('已删除这条运动记录');
    // web：重跑服务端组件；手机：广播给 useApi 重新取数（两端同一个调用）
    router.refresh();
  }, [deleting, label, router, workout.id]);

  const menu = React.useMemo(
    () => [
      {
        key: 'delete',
        label: '删除这条记录',
        hint: '不影响已同步到手表里的原始数据',
        icon: Trash2,
        tone: 'danger' as const,
        onSelect: async () => {
          await remove();
        },
      },
    ],
    [remove],
  );

  return (
    <li>
      {/*
        ⚠️ E16（共享元素）的两端之一。`<Morph id>` 只能包住**一个**宿主元素
        （React 会给子树里第 2 个以后的宿主元素依次加 `_1`/`_2` 后缀名，
        多出来的命名元素没有对应物、纯属浪费合成资源）。

        所以这里只包**图标瓦片**，不包整行：
          · 瓦片是行里唯一的"实体"，形变进详情页的瓦片读作"这条记录被拿起来了"；
          · 整行 15+ 个元素全部命名 = 一次转场十几份快照，而且 `.ash-card`
            的玻璃还在下面（命名会新建 backdrop root）。
        详情页那一端是 `app/(app)/workouts/[id]/page.tsx` 的 `<Morph id>`，
        **name 由 `morphName(id)` 统一生成，两端同名才会 morph**。
      */}
      <SwipeRow
        actions={[
          {
            key: 'delete',
            label: deleting ? '删除中' : '删除',
            icon: Trash2,
            tone: 'danger',
            disabled: deleting,
            onAction: remove,
          },
        ]}
      >
        <LongPressable menu={menu} menuTitle={`${label} · 记录操作`}>
          <MorphLink
            href={`/workouts/${workout.id}`}
            className="-mx-2 flex min-h-tap items-start gap-3 rounded-md px-2 py-3 transition-colors duration-fast hover:bg-canvas"
          >
            <Morph id={workout.id}>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-canvas">
                <Icon className="h-5 w-5 text-accent" strokeWidth={1.5} aria-hidden />
              </span>
            </Morph>

            <span className="min-w-0 flex-1 space-y-1.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate text-300 font-medium text-ink">
                  {getSportLabel(workout.sportType)}
                </span>
                {source ? <Badge tone="neutral">{source}</Badge> : null}
                {/* 超过 4 小时基本是忘了停表，标出来免得误读成「练了 13 小时」 */}
                {longSession ? <Badge tone="kcal">时长存疑</Badge> : null}
              </span>

              <MetaRow
                items={[
                  relativeDayLabel(workout.startAt),
                  formatDuration(workout.durationS, 'short'),
                  workout.calories ? `${formatKcal(workout.calories)} 千卡` : null,
                  workout.avgHr ? `均心 ${workout.avgHr}` : null,
                  workout.maxHr ? `峰值 ${workout.maxHr}` : null,
                  workout.distanceKm ? `${formatDistanceKm(workout.distanceKm)} km` : null,
                  pace ? `${formatPace(pace)}/km` : null,
                  workout.volumeKg > 0 ? `容量 ${formatVolume(workout.volumeKg)}` : null,
                ]}
              />

              {/* 心率区间：这批数据里最稳定的一维，列表里直接给一条迷你堆叠条 */}
              {workout.hrZones ? <HrZoneBar zones={workout.hrZones} /> : null}
            </span>

            {/* 右侧：训练负荷（有值时才有意义）+ 统一的「点进去」箭头 */}
            <span className="flex shrink-0 items-center gap-2 self-center">
              {workout.trainLoad != null ? (
                <span className="text-right">
                  <span className="tnum block text-200 font-semibold text-ink">
                    {Math.round(workout.trainLoad)}
                  </span>
                  <span className="block text-75 text-ink-3">负荷</span>
                </span>
              ) : null}
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
            </span>
          </MorphLink>
        </LongPressable>
      </SwipeRow>
    </li>
  );
}
