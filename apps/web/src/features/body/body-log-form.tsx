'use client';

/**
 * 身体数据录入（2026-10-29 改版）
 *
 * 页面级主操作 `记录`：点开后在原位展开表单（不再常驻一整张卡，页面变短）。
 * 提交到 POST /api/body/measurements，同一天重复提交只更新不新增（接口按 userId+date 幂等）。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Plus } from 'lucide-react';
import { Button, Card, CardHeader, Field, InlineNote, Input, NumberInput } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

const GIRTH_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'chest', label: '胸围' },
  { key: 'waist', label: '腰围' },
  { key: 'hip', label: '臀围' },
  { key: 'arm', label: '臂围' },
  { key: 'thigh', label: '腿围' },
];

export function BodyLogForm({ defaultWeightKg }: { defaultWeightKg: number | null }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [date, setDate] = React.useState(todayIso());
  const [weightKg, setWeightKg] = React.useState(defaultWeightKg != null ? String(defaultWeightKg) : '');
  const [bodyFatPct, setBodyFatPct] = React.useState('');
  const [girths, setGirths] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function submit() {
    const trimmedWeight = weightKg.trim();
    const trimmedFat = bodyFatPct.trim();
    const girthPayload: Record<string, number> = {};
    for (const [key, value] of Object.entries(girths)) {
      const parsed = Number(value);
      if (value.trim() !== '' && Number.isFinite(parsed)) girthPayload[key] = parsed;
    }

    if (trimmedWeight === '' && trimmedFat === '' && Object.keys(girthPayload).length === 0) {
      setError('至少填写体重、体脂率或一项围度');
      return;
    }

    setSaving(true);
    setError(null);
    setMessage(null);

    const result = await fetchJson<{ data: { date: string } }>('/api/body/measurements', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        date,
        weightKg: trimmedWeight === '' ? undefined : Number(trimmedWeight),
        bodyFatPct: trimmedFat === '' ? undefined : Number(trimmedFat),
        girths: Object.keys(girthPayload).length ? girthPayload : undefined,
      }),
    });

    setSaving(false);
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    setMessage(`已记录 ${result.data.date}`);
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <div className="flex items-center gap-3">
        <Button size="md" onClick={() => setOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden />
          记录
        </Button>
        {message ? <span className="text-100 text-ink-3">{message}</span> : null}
      </div>
    );
  }

  return (
    <Card>
      <CardHeader title="记录身体数据" />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="日期">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="体重（kg）">
          <NumberInput value={weightKg} onChange={(e) => setWeightKg(e.target.value)} />
        </Field>
        <Field label="体脂率（%）">
          <NumberInput value={bodyFatPct} onChange={(e) => setBodyFatPct(e.target.value)} />
        </Field>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {GIRTH_FIELDS.map((field) => (
          <Field key={field.key} label={`${field.label}（cm）`}>
            <NumberInput
              value={girths[field.key] ?? ''}
              onChange={(e) => setGirths((prev) => ({ ...prev, [field.key]: e.target.value }))}
            />
          </Field>
        ))}
      </div>

      {error ? (
        <InlineNote className="mt-3" tone="danger">
          {error}
        </InlineNote>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => void submit()} disabled={saving}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          保存
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
          取消
        </Button>
      </div>
    </Card>
  );
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}