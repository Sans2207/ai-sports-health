/**
 * 批量导入：输入 → 预览 → 保存
 */

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { RecipeImportBulk } from '@/features/recipes/import-bulk';

export const dynamic = 'force-dynamic';

export default function ImportBulkPage() {
  return (
    <div className="space-y-3 lg:space-y-4">
      <Link
        href="/recipes"
        className="inline-flex min-h-tap items-center gap-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        菜谱
      </Link>

      <RecipeImportBulk />
    </div>
  );
}