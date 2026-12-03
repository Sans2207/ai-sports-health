'use client';

/**
 * 饮食页「饮水」行（规格 §3.3 C8）
 *
 * 只要一条进度 + 三个快捷按钮；点按钮直接 `POST /api/water`，成功后刷新服务端数据。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { Button, Card, CardHeader, InlineNote, Progress } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import type { WaterSummary } from '@/lib/data/types';

const STEPS = [200, 300, 500] as const;

export function WaterSection({ water, dataSource }: { water: WaterSummary; dataSource: string }) {
  const router = useRouter();
  const [totalMl, setTotalMl] = React.useState(water.totalMl);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const isDemo = dataSource === 'demo';
  const completion = water.targetMl > 0 ? totalMl / water.targetMl : 0;

  async function addWater(ml: number) {
    if (isDemo) {
      setError('演示模式无法记录饮水');
      return;
    }
    setSaving(true);
    setError(null);

    const result = await fetchJson<{ data: { totalMl: number } }>('/api/water', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({ ml }),
    });

    setSaving(false);
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    setTotalMl(result.data.totalMl);
    router.refresh();
  }

  return (
    <Card className="p-4 lg:p-5">
      <CardHeader
        title="饮水"
        action={
          <span className="tnum text-100 text-ink-3">
            {totalMl} / {water.targetMl} 毫升
          </span>
        }
      />

      <Progress value={completion} tone="burn" size="md" label="饮水完成度" />

      <div className="mt-3 flex gap-2">
        {STEPS.map((ml) => (
          <Button
            key={ml}
            type="button"
            variant="outline"
            size="sm"
            className="flex-1"
            disabled={saving}
            onClick={() => void addWater(ml)}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            +{ml}ml
          </Button>
        ))}
      </div>

      {error ? (
        <InlineNote className="mt-3" tone="danger">
          {error}
        </InlineNote>
      ) : null}
    </Card>
  );
}