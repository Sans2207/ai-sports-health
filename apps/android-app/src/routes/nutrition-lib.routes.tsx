/**
 * 饮食 · 库与采购组的路由清单。
 *
 * OWNER: nutrition-lib 队友（只改这个文件 + `src/pages/nutrition-lib/`）
 *
 * 覆盖（10 条，对应产品 `apps/web/src/app/(app)/` 下的 9 个页面 + 1 个产品里不存在的）：
 *   /recipes               菜谱列表        ← recipes/page.tsx
 *   /recipes/new           新建菜谱        ← recipes/new/page.tsx
 *   /recipes/:slug         菜谱详情/烹饪    ← recipes/[slug]/page.tsx
 *   /recipes/import/url    网页抓取        ← recipes/import/url/page.tsx
 *   /recipes/import/photo  拍照记录        ← recipes/import/photo/page.tsx
 *   /recipes/import/bulk   批量导入        ← recipes/import/bulk/page.tsx
 *   /foods                 食材库          ← foods/page.tsx
 *   /foods/:id             产品里**没有**这个页面（见 food-detail.tsx 文件头）
 *   /pantry                冰箱库存        ← pantry/page.tsx
 *   /shopping              购物清单        ← shopping/page.tsx
 *
 * ⚠️ `/recipes/new`、`/recipes/import/*` 必须排在 `/recipes/:slug` 之前 ——
 *    匹配是"按数组顺序取第一个命中"，否则 `new` 会被当成一个 slug。
 *
 * ## 只在模块加载时补一条样式（不是副作用滥用）
 *
 * `import '../pages/nutrition-lib/styles'` 把 `controls.css` / `toast.css` 并进产物：
 * 产品站是在 `app/layout.tsx` 里**全局** import 的，本地 App 没有那份 layout。
 * 不补的话「食材库 / 冰箱库存」的分段珠（`.fx-bead-*`）和 Toast（`.fx-toast-*`）
 * 全是没样式的裸元素 —— 这是类名查得到的硬事实，不是保险。
 *
 * 相对 `/api/*` 请求的改写由全局补丁负责（`src/lib/install-fetch-base.ts`，
 * 在 `main.tsx` 渲染前安装），本组页面**不再自己包** fetch。
 */

import type { RouteEntry } from './types';

/* 副作用 import：把产品组件的两条样式表并进 App 的产物 CSS */
import '../pages/nutrition-lib/styles';

import { FoodDetailPage } from '../pages/nutrition-lib/food-detail';
import { FoodsPage } from '../pages/nutrition-lib/foods';
import { PantryPage } from '../pages/nutrition-lib/pantry';
import { RecipeDetailPage } from '../pages/nutrition-lib/recipe-detail';
import { RecipeImportBulkPage } from '../pages/nutrition-lib/recipe-import-bulk';
import { RecipeImportPhotoPage } from '../pages/nutrition-lib/recipe-import-photo';
import { RecipeImportUrlPage } from '../pages/nutrition-lib/recipe-import-url';
import { RecipeNewPage } from '../pages/nutrition-lib/recipe-new';
import { RecipesPage } from '../pages/nutrition-lib/recipes-list';
import { ShoppingPage } from '../pages/nutrition-lib/shopping';

export const nutritionLibRoutes: RouteEntry[] = [
  /* ---------- 具体路径优先 ---------- */
  { pattern: '/recipes/new', Page: RecipeNewPage, sub: true },
  { pattern: '/recipes/import/url', Page: RecipeImportUrlPage, sub: true },
  { pattern: '/recipes/import/photo', Page: RecipeImportPhotoPage, sub: true },
  { pattern: '/recipes/import/bulk', Page: RecipeImportBulkPage, sub: true },

  /* ---------- 列表与详情 ---------- */
  { pattern: '/recipes', Page: RecipesPage },
  { pattern: '/recipes/:slug', Page: RecipeDetailPage, sub: true },

  /* ---------- 食材域 ---------- */
  { pattern: '/foods', Page: FoodsPage },
  { pattern: '/foods/:id', Page: FoodDetailPage, sub: true },

  /* ---------- 库存与采购 ---------- */
  { pattern: '/pantry', Page: PantryPage },
  { pattern: '/shopping', Page: ShoppingPage },
];