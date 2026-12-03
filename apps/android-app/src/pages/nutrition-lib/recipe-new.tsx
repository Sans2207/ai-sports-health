/**
 * `/recipes/new` —— 新建菜谱（本地 App）
 *
 * **产品 `apps/web/src/app/(app)/recipes/new/page.tsx` 的 JSX 逐行照抄。**
 *
 * 产品页只有 27 行、**没有任何服务端取数**（`dynamic='force-dynamic'` 只是为了别被
 * 静态化；数据全在客户端组件里自己拉），所以本地侧也**不需要新接口**：
 * 整页就是「布局 + `<RecipeEditor />`」。
 *
 * 与产品页的差异只有两类（配方允许的）：
 *   ① 加载态 —— 这里不需要（没有 await）；
 *   ② 末尾多一个 `<Toaster />`。
 *
 * ## 为什么要补 `<Toaster />`
 *
 * 产品站把它挂在 root layout（`components/app-providers`）一处；本地 App 的
 * `App.tsx` 里没有。而 `RecipeEditor` 保存的结果**只**通过
 * `toast.success / toast.error` 反馈（`recipe-editor.tsx:270-276`）——
 * 不挂就等于"点了保存，界面毫无反应"。
 *
 * `Toaster` 渲染的 `.fx-toast-layer` 是 `position: fixed`、无内容时零像素，
 * 且与产品根 div 平级放在 Fragment 里（**不新增包裹节点**），所以对像素无影响。
 */

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { Toaster } from '@ash/ui';
import { RecipeEditor } from '@/features/recipes/recipe-editor';

export function RecipeNewPage() {
  return (
    <>
      {/* ↓↓↓ 与产品 new/page.tsx L15-25 逐字一致 ↓↓↓ */}
      <div className="space-y-3 lg:space-y-4">
        <Link
          href="/recipes"
          className="inline-flex min-h-tap items-center gap-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
        >
          <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          菜谱
        </Link>

        <RecipeEditor />
      </div>

      {/* 产品由 root layout 提供；本地没有（见文件头） */}
      <Toaster />
    </>
  );
}