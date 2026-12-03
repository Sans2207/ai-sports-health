/**
 * `/recipes/import/url` —— 网页抓取导入（本地 App 版）
 *
 * 对应产品页：`apps/web/src/app/(app)/recipes/import/url/page.tsx`（25 行）
 *
 * 页面本体**原样复用** `@/features/recipes/import-url`（输入 → 预览 → 保存三段）。
 *
 * ## 依赖的后端（组件内部调用，一处都不改）
 *
 * · `POST /api/recipes/import/url` —— 抓取与解析全部在 Python sidecar
 *   （`services/recipe-parser`，`.env` 的 `RECIPE_PARSER_URL`，默认 :8000）里完成。
 *   **sidecar 没启动时这一步必然失败**，组件会显示「菜谱解析服务未启动」并给出启动命令。
 *   这是产品的既有行为，不是本次搬运引入的问题 —— App 只是把它如实呈现出来。
 * · `POST /api/recipes` —— 确认后落库。
 *
 * 该组件自己处理了「抓取中 / 失败 / 预览」三种状态，本页无需再包一层。
 */

import { RecipeImportUrl } from '@/features/recipes/import-url';
import { RecipeSubPage } from './recipe-sub-page';

export function RecipeImportUrlPage() {
  return (
    <RecipeSubPage>
      <RecipeImportUrl />
    </RecipeSubPage>
  );
}