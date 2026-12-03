/**
 * 菜谱子页（新建 / 三个导入面板）共用的外壳。
 *
 * 产品里这 4 个页面的服务端组件长这样（每个都只有 25~27 行）：
 *
 *   <div className="space-y-3 lg:space-y-4">
 *     <Link href="/recipes">‹ 菜谱</Link>
 *     <RecipeEditor />        // 或 <RecipeImportUrl /> / <RecipeImportPhoto /> / <RecipeImportBulk />
 *   </div>
 *
 * 它们**没有任何服务端取数**（`export const dynamic = 'force-dynamic'` 只是为了别被静态化，
 * 数据全在客户端组件里自己拉），所以本地 App 侧不需要 `/api/mobile/...` 接口，
 * 整页就是「布局 + 原组件」。
 *
 * ## 补的一件事
 *
 * **`HashLinkScope`**：见 `shared.tsx` 文件头（拦复用组件里残留的原生 `<a href>`）。
 *
 * 注：`<Toaster />` 原本由本文件补挂，现已**收到 `App.tsx` 根部统一挂**（全 App 只有一个）。
 * 原因：toast 是全 App 级反馈通道，散在各页挂会出现"某个页面上点了没反应"、
 * 或者两处同时挂导致同一个操作弹两条。这里不再挂，避免双份。
 */

import type { ReactNode } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Link as AppLink } from '../../components/link';
import { HashLinkScope } from './shared';

export function RecipeSubPage({ children }: { children: ReactNode }) {
  return (
    <HashLinkScope>
      <div className="space-y-3">
        <AppLink
          href="/recipes"
          className="inline-flex min-h-tap items-center gap-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
        >
          <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          菜谱
        </AppLink>

        {children}
      </div>

    </HashLinkScope>
  );
}