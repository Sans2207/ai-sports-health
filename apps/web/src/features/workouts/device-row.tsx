'use client';

/**
 * 运动页的「手环」一行（模板 A 的第 5 块）。
 *
 * 只回答两件事：连没连、点进去设置。连接状态直接订阅 `bandStore`
 * （手环域的 store，本域只读订阅，不重复维护第二份状态）。
 */

import Link from 'next/link';
import { Bluetooth, ChevronRight } from 'lucide-react';
import { Card } from '@ash/ui';
import { bandStore } from '@/lib/band/store';

export function DeviceRow() {
  const s = bandStore.use();
  const connected = s.state === 'ready' || s.state === 'authenticating' || s.state === 'connecting';

  return (
    <Card>
      <Link href="/band" className="flex min-h-[56px] items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-200 text-ink">
          <Bluetooth className="h-[18px] w-[18px] text-ink-3" strokeWidth={1.5} aria-hidden />
          手环
        </span>
        <span className="flex items-center gap-1 text-100 text-ink-3">
          <span className={connected ? 'text-intake' : undefined}>
            {connected ? '已连接' : '未连接'}
          </span>
          <span className="text-accent">去连接</span>
          <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden />
        </span>
      </Link>
    </Card>
  );
}
