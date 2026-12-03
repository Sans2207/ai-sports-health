/**
 * `/recipes/import/photo` —— 拍照识别一餐（本地 App 版）
 *
 * 对应产品页：`apps/web/src/app/(app)/recipes/import/photo/page.tsx`（25 行）
 *
 * 页面本体**原样复用** `@/features/recipes/import-photo`：
 * 选择/拍摄图片 → `POST /api/recipes/import/photo`（multipart，AI 识别）→ 逐条核对
 * （置信度、克重、营养可改、可一键建食材/加别名）→ 记入饮食日志。
 *
 * ⚠️ 这条链路**不创建菜谱**，最终写入的是 `POST /api/meal-logs`（饮食日志）——
 * 这是产品组件的既有语义，不是本次搬运改的。
 *
 * ## 相机：产品组件用的是 `<input type="file" accept="image/*" capture="environment">`
 *
 * · `apps/android-app/package.json` **没有** `@capacitor/camera`（只有 core /
 *   filesystem / bluetooth-le），所以没有原生相机插件可用；
 * · 产品组件的这个 `<input>` 会走 WebView 的 file chooser —— Capacitor Android 的
 *   `BridgeWebChromeClient` 实现了 `onShowFileChooser`，带 `capture` 时会调起系统相机
 *   intent，否则打开相册/文件选择器。也就是说：**拍照这条路是通的，但不依赖插件**。
 * · 未在真机上验证（本机没有连接设备）。若真机上 `capture` 被忽略，最坏退化成
 *   "从相册选图"，而不是不可用 —— 这正是"文件选择降级"的形态。
 *
 * 上传本身是 `fetch('/api/recipes/import/photo', { body: FormData })`：
 * 由全局补丁 `src/lib/install-fetch-base.ts` 把相对路径改写到服务端；
 * `FormData` 不带自定义头，属简单请求，
 * 不触发预检，因此不需要服务端加 CORS 头。
 */

import { RecipeImportPhoto } from '@/features/recipes/import-photo';
import { RecipeSubPage } from './recipe-sub-page';

export function RecipeImportPhotoPage() {
  return (
    <RecipeSubPage>
      <RecipeImportPhoto />
    </RecipeSubPage>
  );
}