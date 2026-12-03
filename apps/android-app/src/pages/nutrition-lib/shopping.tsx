/**
 * `/shopping` —— 购物清单（本地 App）
 *
 * **产品 `apps/web/src/app/(app)/shopping/page.tsx` 的 JSX 逐行照抄。**
 *
 * 产品页做且只做一件事：把 `?list=<id>` 解析成 `initialListId`（正整数，否则 null），
 * 递给 `<ShoppingListView>`。**没有任何服务端取数**（清单内容由组件自己拉），
 * 所以本地侧也**不需要新接口** —— 少一个接口就少一份可能对不上的口径。
 *
 * 与产品页的差异只有两类（配方允许的）：
 *   ① 查询串来源：`await searchParams` → `useSearchParams()`（本地 hash 路由）；
 *   ② 根 div 上的 `onClickCapture`。
 *
 * `onClickCapture` 的作用与 `/pantry` 相同：万一组件里出现原生 `<a href="/...">`
 * （空态按钮之类），在 APK 里会白屏；挂在产品页本来就有的根 div 上，
 * 不新增节点、不影响像素。
 */

import { ShoppingListView } from '@/features/recipes/shopping-list';
import { useSearchParams } from '../../lib/next-navigation';
import { handleHashAnchorClick } from './shared';

export function ShoppingPage() {
  const search = useSearchParams();

  /* ── 与产品 shopping/page.tsx L12-14 逐行一致 ──────────────────────── */
  const list = search.get('list');
  const parsed = Number(list);
  const initialListId = Number.isInteger(parsed) && parsed > 0 ? parsed : null;

  /* ↓↓↓ 与产品 L16-20 逐字一致 ↓↓↓ */
  return (
    <div className="space-y-3 lg:space-y-4" onClickCapture={handleHashAnchorClick}>
      <ShoppingListView initialListId={initialListId} />
    </div>
  );
}