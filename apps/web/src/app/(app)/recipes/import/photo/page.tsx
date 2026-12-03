/**
 * 拍照识别：识别一餐 → 核对 → 记入饮食日志
 */

import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { RecipeImportPhoto } from '@/features/recipes/import-photo';

export const dynamic = 'force-dynamic';

export default function ImportPhotoPage() {
  return (
    <div className="space-y-3 lg:space-y-4">
      <Link
        href="/recipes"
        className="inline-flex min-h-tap items-center gap-1 text-100 text-ink-3 transition-colors duration-fast hover:text-ink-2"
      >
        <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        菜谱
      </Link>

      <RecipeImportPhoto />
    </div>
  );
}