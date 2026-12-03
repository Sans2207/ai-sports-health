/**
 * @ash/ui · 手势层（gestures）
 *
 * ## 这一层是什么
 *
 * 手机端与网页端共用的**手势原语**。两端（`apps/web` 与 `apps/android-app`）
 * 用的是同一批组件与同一份 CSS，所以"电脑上加了什么、手机上就有什么"
 * 不靠两边各写一遍来保证，而是**物理上只有一份**。
 *
 * ## 分层
 *
 * ```
 * constants.ts        数字与三态（唯一真源；对应方案 §4B 的配方列）
 * session.ts          pointer 会话底座 —— 所有手势都建在它上面
 * use-long-press?     长按 = session(longPressMs) 的一种解读，见 long-press.tsx
 * swipe-row.tsx       E63 滑动行操作（左滑露出动作）
 * use-drag-reorder.ts E70 长按拖拽排序（含键盘通路）
 * pull-to-refresh.tsx E20/E64 下拉刷新
 * use-swipe-nav.ts    E76 页面左右滑切同级页
 * use-sheet-drag.ts   E66 弹层下拉关闭
 * long-press.tsx      E21/E69 长按抬起预览 + E78 长按动作面板
 * use-scroll-memory.ts E82 列表滚动位置记忆
 * ```
 *
 * > 曾经还写过 `use-hold-repeat.ts`（E57 长按连发）与 `use-confirm-tap.ts`（E81
 * > 二次点击确认），但**没有任何页面用上**。按仓库口径"写了但没上页面是最坏的
 * > 第三种状态"（见 `apps/web/scripts/audit-effects.mjs` 的处置口径），两份都删了。
 * > 以后真有步进器/危险按钮要用，再按这两个规格 ID 重写 —— 规格留在
 * > `docs/视觉特效方案-v3.md` §4B 里，不会丢。
 *
 * ## 为什么要从 `@ash/ui` 主 barrel 导出
 *
 * 手势是**页面级**能力，会被 30+ 个组件引用。走深路径导入
 * （`@ash/ui/gestures`）能省一点首屏体积，但代价是每个调用点都要记一个
 * 二级路径、并且 vite/next 两套解析配置要同时维护（android-app 的
 * `@/` 别名已经够复杂了）。这些 hook 本身都是纯函数 + 十几行状态，
 * 实际 gzip 成本合计 < 4KB，不值得为它增加一处分叉。
 *
 * 例外：`.fx-*` 的 CSS **不在**这里 —— 样式属于 `apps/web/src/styles/gestures.css`，
 * 由两个 App 各自 `@import`（`apps/android-app/src/styles.css` 也读同一份）。
 */

export { GESTURE, type GestureAxis, type GesturePhase } from './constants.ts';

export { usePointerSession, type GestureSession, type PointerSessionOptions } from './session.ts';

export {
  SwipeRow,
  type SwipeAction,
  type SwipeActionTone,
  type SwipeRowProps,
} from './swipe-row.tsx';

export { PullToRefresh, type PullToRefreshProps } from './pull-to-refresh.tsx';

export { useDragReorder, type DragReorderOptions } from './use-drag-reorder.ts';

export { useSwipeNav, type SwipeNavItem, type SwipeNavOptions } from './use-swipe-nav.ts';

export { useSheetDrag, type SheetDragOptions } from './use-sheet-drag.ts';

export {
  ActionSheet,
  LongPressable,
  type ActionSheetItem,
  type ActionSheetProps,
  type LongPressableProps,
} from './long-press.tsx';

export { useScrollMemory, saveScroll } from './use-scroll-memory.ts';
