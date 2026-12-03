/**
 * 运动类型分布卡（`/workouts/all`）
 *
 * 回答一个问题：**这段时间里，我的训练时间花在哪几种运动上？**
 *
 * 用户原话：「全部记录里面要有对运动类型的分类统计，比如力量训练的总时长之类的」。
 * 只有总计数的列表看不出结构 —— 260 条记录里到底多少是力量、多少是跑步，
 * 光看「260 次 · 244 小时」是不知道的。
 *
 * 每行给到：类型名 · 次数 · 总时长 · 该类型特有指标 · 占比 · 最近一次。
 * 「特有指标」按类型区分，这是本卡的关键设计：
 *   · 力量训练 → 容量（吨），因为力量的"量"是重量×次数，时长说明不了强度
 *   · 跑步/骑行/户外 → 距离（km），有氧的"量"是距离
 *   · 其余按消耗（千卡）兜底
 * 如果所有类型都只显示时长，力量和跑步就失去了可比性。
 */

import { CalendarRange } from 'lucide-react';
import { formatDistanceKm, formatDuration, relativeDayLabel } from '@ash/core/format/index';
import { formatVolume, UNKNOWN_SPORT_TYPE } from '@ash/core/training/index';
import { getSportColor, getSportLabel } from '@ash/core/domain/index';
import type { SportTypeGroup } from '@ash/core/training/index';
import { Card, CardHeader, cn, SegmentedBar, type Segment } from '@ash/ui';
import type { WorkoutSnapshot } from '@ash/ai';
import { formatKcal } from '@/lib/utils';

/**
 * 有距离概念的运动（这类运动"练了多少"看公里数，而不是重量）。
 *
 * ⚠️ 类型码必须用 `@ash/core` 里 `SPORT_TYPE_MAP` 的真实 code：
 * 跑步是 `outdoor_running` 而不是 `outdoor_run` —— 写错的后果不是报错，
 * 而是 `isDistanceSport` 静默为 false，界面上少一行提示，很难被发现。
 */
const DISTANCE_SPORTS = new Set([
  'outdoor_running',
  'treadmill_running',
  'trail_running',
  'walking',
  'hiking',
  'mountaineering',
  'cycling',
  'indoor_cycling',
  'e_bike',
  'swimming',
  'rowing',
  'rowing_machine',
  'kayaking',
  'skating',
  'skiing_alpine',
  'skiing_nordic',
]);

/** 该类型最能说明"练了多少"的那个指标 */
function primaryMetric(group: SportTypeGroup<WorkoutSnapshot>): string | null {
  const t = group.totals;
  if (t.volumeKg > 0) return `容量 ${formatVolume(t.volumeKg)}`;
  if (t.distanceKm > 0) return `${formatDistanceKm(t.distanceKm)} km`;
  if (t.calories > 0) return `${formatKcal(t.calories)} 千卡`;
  return null;
}

/** 平均单次时长（分钟），无有效时长时返回 null */
function avgSessionMinutes(group: SportTypeGroup<WorkoutSnapshot>): number | null {
  const { durationS, count } = group.totals;
  if (durationS <= 0 || count <= 0) return null;
  return Math.round(durationS / count / 60);
}

/**
 * 类型码 → 展示名。
 *
 * 为什么不直接用 `getSportLabel`：它对任何未登记的码都返回「其他运动」，
 * 而 `__unknown__` 桶的含义是**数据本身缺类型码**，说成"其他运动"
 * 等于替脏数据编了个类型。这里如实标成「未分类」，用户才知道该去补数据。
 * 调用方（筛选提示条）也要用这个，否则两处文案会不一致。
 */
export function sportTypeLabel(code: string): string {
  return code === UNKNOWN_SPORT_TYPE ? '未分类' : getSportLabel(code);
}

export function SportTypeBreakdownCard({
  groups,
  className,
  selected = null,
  onSelect,
}: {
  /** 已按当前口径过滤 + 按类型分组的结果（由调用方用 core 的函数算好） */
  groups: Array<SportTypeGroup<WorkoutSnapshot>>;
  className?: string;
  /** 当前选中的类型码（null = 未筛选） */
  selected?: string | null;
  /**
   * 点某一行时回调（点同一行再次回调同一个值 = 取消）。
   * 不传则整张卡只读、行不可点 —— 保持组件在无交互场景下也能用。
   */
  onSelect?: (sportType: string) => void;
}) {
  if (groups.length === 0) {
    return (
      <Card className={className}>
        <CardHeader title="运动类型" />
        <p className="text-100 text-ink-3">这个区间还没有记录</p>
      </Card>
    );
  }

  // 分段条按**时长**占比：问的是"时间花在哪"，不是"练了几次"。
  // 没记录时长的类型（durationS 全 0）会让 total 为 0，此时 SegmentedBar
  // 会退化成一条空轨道，但下面的列表仍然把次数等信息列出来。
  const segments: Segment[] = groups.map((group) => ({
    ratio: group.durationShare,
    color: getSportColor(group.sportType),
    label: sportTypeLabel(group.sportType),
  }));

  return (
    <Card className={className}>
      {/*
        标题行右侧的「点一行只看这类」是这张卡唯一缺失的东西：
        行是可点的（筛选列表），但旧版没有任何提示，用户根本不会去点。
        原先这里还有一行卡底元信息「2026年10月 · 共 260 次 · 244h40m」——
        它和上面的区间摘要卡逐字重复，删掉（总次数/总时长已在摘要卡里）。
      */}
      <CardHeader title="运动类型" description={onSelect ? '点一行只看这类' : undefined} />

      <SegmentedBar
        segments={segments}
        size="thick"
        className="mb-3"
        label={`运动类型时长构成：${groups
          .map((g) => `${sportTypeLabel(g.sportType)} ${Math.round(g.durationShare * 100)}%`)
          .join('，')}`}
      />

      <ul className="space-y-1">
        {groups.map((group) => {
          const label = sportTypeLabel(group.sportType);
          const color = getSportColor(group.sportType);
          const metric = primaryMetric(group);
          const avgMin = avgSessionMinutes(group);
          const share = Math.round(group.durationShare * 100);
          const isDistanceSport = DISTANCE_SPORTS.has(group.sportType);
          const isSelected = selected === group.sportType;
          const clickable = Boolean(onSelect);

          /*
            行内容（名称/次数/时长/占比/细分指标）。
            抽成变量是因为「可点击」和「只读」两种外壳要包同一份内容，
            避免写两遍导致两边慢慢长歪。
          */
          const body = (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden
                    className="inline-block h-2 w-2 shrink-0 rounded-pill"
                    style={{ background: color }}
                  />
                  <span className="truncate text-200 font-medium text-ink">{label}</span>
                  <span className="tnum shrink-0 text-100 text-ink-3">{group.totals.count} 次</span>
                </span>
                <span className="shrink-0 tnum text-200 font-semibold text-ink">
                  {group.totals.durationS > 0
                    ? formatDuration(group.totals.durationS, 'short')
                    : '--'}
                  {group.totals.durationS > 0 ? (
                    <span className="ml-1 text-100 font-normal text-ink-3">占 {share}%</span>
                  ) : null}
                </span>
              </div>

              {/*
                细分一行：把"这个类型独有"的量摆出来。
                用并列条件而不是 switch —— 一条记录可能同时有距离和容量
                （例如负重爬楼），宁可多显示也不要漏。
              */}
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-3.5 text-100 text-ink-3">
                {metric ? <span>{metric}</span> : null}
                {isDistanceSport && group.totals.distanceKm === 0 ? <span>无距离记录</span> : null}
                {avgMin != null ? <span>平均 {avgMin} 分钟/次</span> : null}
                {group.lastAt ? (
                  <span className="inline-flex items-center gap-1">
                    <CalendarRange className="h-3 w-3" strokeWidth={1.5} aria-hidden />
                    最近 {relativeDayLabel(group.lastAt)}
                  </span>
                ) : null}
              </div>
            </>
          );

          if (!clickable) {
            return <li key={group.sportType}>{body}</li>;
          }

          /*
            无障碍：这里**故意不写 aria-label**。
            axe 的 label-content-name-mismatch 规则要求"可见文字必须是无障碍名称的一部分"，
            而 `aria-label="只看XX的记录"` 既不包含可见的「25 次 / 25h / 占 86%」，
            也和可见文字对不上，直接被判 serious 违规。
            改成让按钮自己的文字当名称（读屏会念"力量训练 25 次 25h 占 86%…"），
            再用 aria-pressed 表达"是否正在只看这一种"——语义已经完整，
            筛选生效后由调用方在列表上方给出「只看 X · 显示全部」的横幅。
          */
          return (
            <li key={group.sportType}>
              <button
                type="button"
                onClick={() => onSelect!(group.sportType)}
                aria-pressed={isSelected}
                className={cn(
                  'w-full rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-fast',
                  'focus-visible:ring-2 focus-visible:ring-ring',
                  isSelected ? 'bg-canvas-2 ring-1 ring-inset ring-line' : 'hover:bg-canvas',
                )}
              >
                {body}
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
