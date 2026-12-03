'use client';

/**
 * 食材营养面板（维生素 / 矿物质 / 脂肪酸占比…）
 *
 * 只负责「把 core 的归一化行渲染出来」：
 * 分组顺序、中英文名、单位、以及「null 显示为 —（未检测）」全部来自
 * `@ash/core` 的 `foodNutrientRows` / `groupNutrientRows`，
 * 界面不自己判断任何一个数字，避免三处各写一份口径。
 */

import * as React from 'react';
import { foodNutrientRows, groupNutrientRows } from '@ash/core/nutrition/index';
import type { FoodNutrientPanel } from '@ash/core/nutrition/index';
import type { FoodNutrition } from './food-constants';

export interface NutrientSource {
  nutrition: FoodNutrition;
  nutrients: FoodNutrientPanel | null;
}

export function NutrientPanel({ food, className }: { food: NutrientSource; className?: string }) {
  const groups = React.useMemo(
    () => groupNutrientRows(foodNutrientRows({ ...food.nutrition, nutrients: food.nutrients })),
    [food],
  );

  const hasAny = groups.some((group) => group.rows.some((row) => row.value != null));
  if (!hasAny) {
    return (
      <p className={['text-100 text-ink-3', className].filter(Boolean).join(' ')}>暂无营养数据</p>
    );
  }

  return (
    <div className={['space-y-4', className].filter(Boolean).join(' ')}>
      {groups.map((group) => (
        <section key={group.group}>
          <p className="mb-2 flex flex-wrap items-baseline gap-2 text-100 font-semibold text-ink-2">
            <span>{group.label}</span>
          </p>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3">
            {group.rows.map((row) => (
              <div key={row.key} className="flex items-baseline justify-between gap-2">
                <dt className="truncate text-100 text-ink-3" title={row.labelEn}>
                  {row.label}
                </dt>
                <dd
                  className={[
                    'shrink-0 text-100 tabular-nums',
                    row.value == null ? 'text-ink-3' : 'font-medium text-ink-2',
                  ].join(' ')}
                >
                  {row.display}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
