/**
 * 新建菜谱（模板 D：分段表单 + sticky 保存）
 *
 * 四段由 RecipeEditor 内部提供：基本信息 / 食材 / 步骤 / 备注。
 */

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { RecipeEditor } from '@/features/recipes/recipe-editor';

export const dynamic = 'force-dynamic';

export default function NewRecipePage() {
  return (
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
  );
}