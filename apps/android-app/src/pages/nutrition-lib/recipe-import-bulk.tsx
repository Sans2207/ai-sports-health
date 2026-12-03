/**
 * `/recipes/import/bulk` —— 批量导入（本地 App 版）
 *
 * 对应产品页：`apps/web/src/app/(app)/recipes/import/bulk/page.tsx`（25 行）
 *
 * 页面本体**原样复用** `@/features/recipes/import-bulk`：
 * 粘贴文本（`---` 分隔）或选 `.txt/.json` 文件 → 本地解析成多条草稿 → 逐条
 * `POST /api/recipes`，每条单独反馈成功/失败。
 *
 * ## 文件选择在 APK 里能用的原因
 *
 * 组件的「选择文件」是原生 `<input type="file" accept=".txt,.json,.md">`，
 * 走 WebView 的 file chooser（Capacitor Android 的 `BridgeWebChromeClient`
 * 实现了 `onShowFileChooser`，会挂系统文件选择器）。不需要额外插件。
 */

import { RecipeImportBulk } from '@/features/recipes/import-bulk';
import { RecipeSubPage } from './recipe-sub-page';

export function RecipeImportBulkPage() {
  return (
    <RecipeSubPage>
      <RecipeImportBulk />
    </RecipeSubPage>
  );
}