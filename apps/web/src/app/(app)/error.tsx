'use client';

import Link from 'next/link';
import { Button } from '@ash/ui';

/**
 * (app) 分组的错误边界（2026-10-29 新增）
 *
 * 改版前没有 error.tsx：任何一个页面在服务端抛错，用户看到的是 Next 默认的
 * 黑白堆栈页（字体、配色、语言全和产品无关），在 Capacitor 壳里更是一片白。
 *
 * 这一版只做三件事：说清发生了什么、给一个重试、给一条退路。
 * 不写"这意味着…/可能因为…"这类解释（总纲 §5）。
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
      <p className="text-400 font-semibold text-ink">加载失败</p>
      {error.digest ? <p className="text-100 tnum text-ink-3">错误编号 {error.digest}</p> : null}
      <div className="mt-1 flex items-center gap-2">
        <Button onClick={reset}>重试</Button>
        <Button variant="ghost" asChild>
          <Link href="/">回到今日</Link>
        </Button>
      </div>
    </div>
  );
}