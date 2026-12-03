/**
 * 运动类型 → 图标映射（**纯函数模块，不得加 `'use client'`**）。
 *
 * ── 2026-11-03 为什么单独拆出来 ──
 *
 * 这个函数原先住在 `workout-row.tsx` 里，而那个文件顶部是 `'use client'`。
 * 服务端组件 `app/(app)/workouts/[id]/page.tsx` 直接
 * `import { sportIcon } from '@/features/workouts/workout-row'` 并在渲染期调用，
 * 于是整页崩在 Next 的客户端边界检查上：
 *
 *     Attempted to call sportIcon() from the server but sportIcon is on the client
 *
 * 症状是详情页只剩一个「加载失败 / 错误编号 xxxxx」的错误边界页 —— 不是样式问题，
 * 是打不开。修复办法不是给那个文件去掉 `'use client'`（里面用了 useRouter / toast /
 * 手势，去不掉），而是**把这个纯映射搬到一个没有指令的文件**里：
 * 图标只是 `lucide-react` 的组件引用，本身既不需要状态也不需要事件，
 * 服务端渲染完全合法。两端各自 import 即可。
 *
 * ⚠️ 以后任何"服务端也要用"的小工具，都别再放进带 `'use client'` 的文件。
 */

import { Dumbbell, Music2, Mountain, PersonStanding, Timer } from 'lucide-react';
import { findSportType } from '@ash/core/domain/index';

/** 运动类型 → lucide 图标（规格 §4.8.2：MiFitness 的 4 种类型用 lucide 补齐） */
export function sportIcon(code: string) {
  const name = findSportType(code)?.icon;
  switch (name) {
    case 'Mountain':
      return Mountain;
    case 'Footprints':
      return Music2;
    case 'PersonStanding':
      return PersonStanding;
    case 'Timer':
      return Timer;
    default:
      return Dumbbell;
  }
}
