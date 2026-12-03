/**
 * 产品组件的样式补充。
 *
 * ## 为什么要单独 import 这些 css
 *
 * 产品站是 **Next.js**，几个特效样式表是在 `apps/web/src/app/layout.tsx` 里
 * **全局 import** 的：
 *
 *   import '@/styles/controls.css';   // 分段珠（BeadSegmented）
 *   import '@/styles/motion.css';     // 动效
 *   import '@/styles/material.css';   // 材质
 *   import '@/styles/toast.css';      // Toast 胶囊
 *   import '@/styles/dataviz.css';    // 图表
 *
 * 本地 App 没有那份 layout（`main.tsx` 只 import 了 `styles.css`，而 `styles.css`
 * 只 @import 了 `globals.css`），所以这几个表在 APK 里**根本不存在**。
 * 直接后果（不是假想，是类名查得到的）：
 *   · `<FoodSegmented>` → `BeadSegmented` 渲染的是 `.fx-bead-track / .fx-bead-slot /
 *     .fx-bead-label` —— 没有 controls.css 就是三个没样式的行内元素，整条分段控件塌掉；
 *   · `<Toaster>` 渲染的是 `.fx-toast-layer / .fx-toast` —— 没有 toast.css，
 *     提示会变成页面顶部一段没有背景的裸文字（甚至挤进文档流）。
 *
 * 这几个表都是**原生 CSS + var()**（`styles/*.css` 文件头明确禁 @apply/@import），
 * 所以从本目录 import 是安全的：vite 会把它们并进 App 的产物 CSS。
 *
 * dataviz / motion / material 没有用到（本组页面的图表、材质走的是
 * `@ash/ui` 的 tailwind 类），不引入，免得白背 KB。
 */

import '@/styles/controls.css';
import '@/styles/toast.css';