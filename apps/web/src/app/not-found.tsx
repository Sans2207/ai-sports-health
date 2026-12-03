import Link from 'next/link';
import { Button } from '@ash/ui';

/**
 * 404（2026-10-29 新增）
 *
 * 改版前访问不存在的路由会落到 Next 默认 404（英文、无导航、无返回入口）。
 * 这里保持与主站同一套排版：一个数字、一句状态、一个动作。
 */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-canvas px-6 text-center">
      <p className="display-num text-ink">404</p>
      <p className="text-300 font-medium text-ink-2">页面不存在</p>
      <Button asChild>
        <Link href="/">回到今日</Link>
      </Button>
    </main>
  );
}