/**
 * @ash/ui —— UI 基座
 *
 * 命名约定：所有组件都用命名导出（shadcn 风格），
 * 组件内一律引用设计令牌（规格 §11.2），禁止裸写 px / 颜色 / 阴影。
 *
 * 2026-10-19：新增 CardGrid / SegmentedBar / 一批交互组件（Spotlight / Reveal）。
 */

export { cn } from './lib/cn.ts';

export { Button, buttonVariants, type ButtonProps } from './button.tsx';
export {
  Card,
  CardGrid,
  CardHeader,
  CardSection,
  NarrativeCard,
  type CardHeaderProps,
  type CardMaterial,
  type CardProps,
  type NarrativeCardProps,
} from './card.tsx';
export { Badge, PriorityTag, type BadgeTone } from './badge.tsx';
export { Field, Input, Label, NumberInput, Textarea } from './field.tsx';
export { NumberStat, type NumberStatProps } from './number-stat.tsx';
export { LegendDot, MetaRow } from './meta-row.tsx';
export {
  CardSkeleton,
  EmptyState,
  ErrorState,
  InlineLoading,
  InlineNote,
  ListSkeleton,
  Skeleton,
  type InlineTone,
} from './feedback.tsx';
export {
  Progress,
  ProgressRing,
  SegmentedBar,
  type ProgressRingProps,
  type Segment,
} from './progress.tsx';

/* 交互增强（客户端） */
export { Reveal, RevealGroup } from './motion.tsx';
export { Spotlight } from './spotlight.tsx';

/* ── 2026-10-30 视觉特效方案 v3.4 · 批次 0c ───────────────────────────────
   控制件的两枚原语（方案 §4B.1「四件基本件」）。
   Bead 是从底栏 .lg-drop 提取的物理规律，供分段控件 / Tabs / 步骤条共用。 */
export { BeadTrack, BeadSlot, type BeadTrackProps, type BeadSlotProps } from './bead.tsx';
export {
  Press,
  haptic,
  usePress,
  type PressProps,
  type PressHandlers,
  type HapticStrength,
  type UsePressOptions,
} from './press.tsx';

export {
  Toaster,
  toast,
  pauseToast,
  resumeToast,
  dismiss,
  type ToastTone,
  type ToastOptions,
  type ToastAction,
} from './toast.tsx';

/* ── 2026-11-03 手势层（文档见 gestures/index.ts 文件头）──────────────────
   两端共用的手势原语：长按 / 滑动行 / 拖拽排序 / 下拉刷新 / 页面横滑 /
   弹层下拉 / 长按连发 / 缩放 / 二次确认 / 滚动位置记忆。
   样式在 `apps/web/src/styles/gestures.css`（两个 App 各自 @import 同一份）。 */
export {
  ActionSheet,
  GESTURE,
  LongPressable,
  PullToRefresh,
  SwipeRow,
  saveScroll,
  useDragReorder,
  usePointerSession,
  useScrollMemory,
  useSheetDrag,
  useSwipeNav,
  type ActionSheetItem,
  type ActionSheetProps,
  type DragReorderOptions,
  type GestureAxis,
  type GesturePhase,
  type GestureSession,
  type LongPressableProps,
  type PointerSessionOptions,
  type PullToRefreshProps,
  type SheetDragOptions,
  type SwipeAction,
  type SwipeActionTone,
  type SwipeNavItem,
  type SwipeNavOptions,
  type SwipeRowProps,
} from './gestures/index.ts';

/* ── 84 条效果登记表：**故意不在 barrel 里再导出** ────────────────────────
 *
 * 2026-10-30 实测：把它挂在 barrel 上，会让**每一条路由的首屏**都多背 3.11 KB gz。
 * 机制是模块顶层求值：
 *   `export const EFFECT_IDS = Object.keys(EFFECTS)` + `CORE_EFFECT_IDS = EFFECT_IDS.filter(...)`
 *   → 顶层有副作用 → Turbopack 不能 DCE → 任何 import `@ash/ui` 的客户端组件
 *   都会把整张 84 条的表拖进首屏。
 * 而全仓**没有任何模块 import 它**（它只被 `scripts/audit-effects.mjs` 当文本读取）。
 *
 * 所以：表留在 `./effects.ts`，需要的人**显式深引入** `@ash/ui/effects`，
 * 让"要不要这 3 KB"变成一个明确的决定，而不是一条 `import { Card } from '@ash/ui'` 的副作用。
 */
// export { CORE_EFFECT_IDS, EFFECTS, EFFECT_IDS, MOTION_VERBS, effectOn, ... } from './effects.ts';
//   ↑ 需要时改成：import { effectOn } from '@ash/ui/effects';
