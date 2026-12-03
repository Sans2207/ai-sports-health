/**
 * 心率五区间可视化（规格 §A1 五分法：热身 / 燃脂 / 有氧 / 无氧 / 极限）
 *
 * 为什么单独抽一个组件：
 *   导入的 199 条真实记录里，**心率区间 100% 有值**，而距离/配速只有 5 条有。
 *   所以「这次练得偏有氧还是偏无氧」才是这批数据里最稳定、最可比的信息 ——
 *   列表每行一条迷你堆叠条，一眼就能看出强度结构。
 *
 * 配色是「冷 → 暖」的语义梯度：绿(轻松) → 蓝(有氧) → 橙(无氧) → 红(极限)。
 */

import { HR_ZONE_LABELS, HR_ZONE_ORDER } from '@ash/core/domain/index';
import type { HrZone } from '@ash/core/domain/index';
import { cn } from '@ash/ui';

export const HR_ZONE_COLORS: Record<HrZone, string> = {
  // 热身是「中性灰」：不能用裸 hex（§4.3），灰色档取 ink-3 令牌，深色主题自动跟随
  warmup: 'var(--c-ink-3)',
  fat_burn: 'var(--c-intake)',
  aerobic: 'var(--c-burn)',
  anaerobic: 'var(--c-kcal)',
  extreme: 'var(--c-danger)',
};

export type HrZones = Partial<Record<HrZone, number>> | null | undefined;

/** 五档时长合计（秒）；无数据返回 0 */
export function hrZoneTotal(zones: HrZones): number {
  if (!zones) return 0;
  return HR_ZONE_ORDER.reduce((sum, zone) => sum + (zones[zone] ?? 0), 0);
}

/** 秒 → 「12 分」；不足 1 分钟显示「<1 分」 */
export function formatZoneMinutes(seconds: number): string {
  if (seconds <= 0) return '0 分';
  if (seconds < 60) return '<1 分';
  return `${Math.round(seconds / 60)} 分`;
}

function describe(zones: HrZones): string {
  const total = hrZoneTotal(zones);
  if (total <= 0) return '无心率区间数据';
  return HR_ZONE_ORDER.filter((zone) => (zones?.[zone] ?? 0) > 0)
    .map((zone) => `${HR_ZONE_LABELS[zone]} ${formatZoneMinutes(zones?.[zone] ?? 0)}`)
    .join('，');
}

/**
 * 迷你堆叠条：只占一行高度，用于列表项。
 * 没有区间数据时返回一条灰底，保持行高一致（不制造空洞）。
 */
export function HrZoneBar({
  zones,
  className,
  height = 6,
}: {
  zones: HrZones;
  className?: string;
  height?: number;
}) {
  const total = hrZoneTotal(zones);

  return (
    <span
      role="img"
      aria-label={describe(zones)}
      className={cn('flex w-full overflow-hidden rounded-pill bg-line', className)}
      style={{ height }}
    >
      {total <= 0
        ? null
        : HR_ZONE_ORDER.map((zone) => {
            const value = zones?.[zone] ?? 0;
            if (value <= 0) return null;
            return (
              <span
                key={zone}
                style={{ width: `${(value / total) * 100}%`, background: HR_ZONE_COLORS[zone] }}
              />
            );
          })}
    </span>
  );
}

/**
 * 带图例的完整分布（用于汇总卡）：堆叠条 + 每档时长/占比。
 */
export function HrZoneBreakdown({
  zones,
  className,
  emptyText = '还没有带心率区间的记录',
}: {
  zones: HrZones;
  className?: string;
  emptyText?: string;
}) {
  const total = hrZoneTotal(zones);

  if (total <= 0) {
    return <p className={cn('text-100 text-ink-3', className)}>{emptyText}</p>;
  }

  return (
    <div className={cn('space-y-3', className)}>
      <HrZoneBar zones={zones} height={10} />

      <ul className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-5">
        {HR_ZONE_ORDER.map((zone) => {
          const value = zones?.[zone] ?? 0;
          const ratio = total > 0 ? value / total : 0;
          return (
            <li key={zone} className="flex items-center gap-2">
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-pill"
                style={{ background: HR_ZONE_COLORS[zone] }}
              />
              <span className="min-w-0">
                <span className="block text-100 text-ink-2">{HR_ZONE_LABELS[zone]}</span>
                <span className="tnum block text-100 text-ink-3">
                  {formatZoneMinutes(value)} · {Math.round(ratio * 100)}%
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
