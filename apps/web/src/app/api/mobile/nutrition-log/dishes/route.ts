/**
 * GET /api/mobile/nutrition-log/dishes —— 本地 App「点菜」页的服务端半边
 *
 * ## 它对应网页的哪个页面
 *
 * `apps/web/src/app/(app)/dishes/page.tsx`（服务端组件）取两样东西交给
 * `@/features/dishes/dish-board`（`DishBoard`）：
 *   · `initialItems`：家庭组内的点菜请求（含状态、评价、`nextStatuses` 动作表）
 *   · `me`：当前用户
 *
 * ## 为什么这个文件是个"转发"而不是又写一遍 prisma 查询
 *
 * 网页那个页面把查询**直接内联**在 page.tsx 里（没有 `getDishesPageData()` 这类函数可借），
 * 但同一份查询**已经存在于** `GET /api/dish-requests`：
 *   同样是「家庭组 → 成员 → dishRequest（take 200, createdAt desc）→ 关联菜谱名 →
 *   用 `DISH_REQUEST_TRANSITIONS` 生成 `nextStatuses`」，
 * 连字段名都和 `DishRequestView` 对得上（`/api/dish-requests` 就是点菜板自己的刷新接口，
 * 组件内部改完状态调用的也是它）。
 *
 * 所以在 App 的路由里再抄一遍 prisma 查询 = **第二份实现**：哪天改了取数范围/排序，
 * 手机端和网页端就会各说各话。这里改成**直接复用那个路由处理器的导出** ——
 * 一份实现、一个口径；本文件只负责把它挂到 App 统一的前缀下，
 * 让 App 的四个页面都从 `/api/mobile/nutrition-log/*` 取数（便于排查）。
 *
 * 返回形状与 `/api/dish-requests` 完全一致：
 * `{ data: { items, me, stats } }`（`stats` App 不用，但顺手透传，不做裁剪逻辑）。
 *
 * ⚠️ 演示模式下 `/api/dish-requests` 只回 `{ items: [], stats }`（没有 `me`），
 *    客户端对 `me` 做了兜底（见 `apps/android-app/src/pages/nutrition-log/dishes.tsx`）。
 */

import { GET as dishRequestsGET } from '@/app/api/dish-requests/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  /* 纯转发：查询、鉴权、字段映射全部在 /api/dish-requests 里，一字不改 */
  return dishRequestsGET(request);
}