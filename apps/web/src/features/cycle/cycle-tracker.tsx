'use client';

/**
 * 经期记录与预测（2026-10-29 改版 · 模板 A）
 *
 *  1. 预测卡：当前阶段 + 距下次 N 天 + 周期圆环（环内 = 本周期第几天）+ 三个日期
 *  2. 记录经期：点开才展开表单（编辑历史记录时也复用这张表单）
 *  3. 历史记录：行式列表（起止日期 + 流量 / 持续 / 体温 / 症状 / 心情）
 *  4. 页脚两行 text-nano：隐私 + 医疗免责
 *
 * 所有计算（预测 / 汇总 / 提醒）都来自 packages/core，前端不重算。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { CalendarHeart, Droplet, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { CYCLE_FLOW_LABELS, CYCLE_SYMPTOMS, MEDICAL_DISCLAIMER } from '@ash/core/domain/index';
import { CYCLE_PHASE_LABELS } from '@ash/core/cycle/index';
import type { CycleFlow } from '@ash/core/domain/index';
import type { CyclePredictionResult } from '@ash/core/cycle/index';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  InlineNote,
  Input,
  MetaRow,
  NumberInput,
  ProgressRing,
} from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

export interface CycleLogView {
  id: number;
  startDate: string;
  endDate: string | null;
  durationDays: number | null;
  flow: string | null;
  symptoms: string[];
  temperature: number | null;
  mood: string | null;
}

export interface CycleTrackerProps {
  logs: CycleLogView[];
  prediction: CyclePredictionResult;
  remind: boolean;
}

const CONFIDENCE_LABELS: Record<CyclePredictionResult['confidence'], string> = {
  low: '可信度低',
  medium: '可信度中',
  high: '可信度高',
};

const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

export function CycleTracker({ logs, prediction, remind }: CycleTrackerProps) {
  const router = useRouter();

  const [open, setOpen] = React.useState(false);
  const [editingId, setEditingId] = React.useState<number | null>(null);
  const [startDate, setStartDate] = React.useState(todayIso());
  const [endDate, setEndDate] = React.useState('');
  const [flow, setFlow] = React.useState<CycleFlow>('medium');
  const [symptoms, setSymptoms] = React.useState<string[]>([]);
  const [temperature, setTemperature] = React.useState('');
  const [mood, setMood] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  function resetForm() {
    setEditingId(null);
    setStartDate(todayIso());
    setEndDate('');
    setFlow('medium');
    setSymptoms([]);
    setTemperature('');
    setMood('');
  }

  function startEdit(log: CycleLogView) {
    setOpen(true);
    setEditingId(log.id);
    setStartDate(log.startDate);
    setEndDate(log.endDate ?? '');
    setFlow((log.flow as CycleFlow) ?? 'medium');
    setSymptoms(log.symptoms ?? []);
    setTemperature(log.temperature != null ? String(log.temperature) : '');
    setMood(log.mood ?? '');
    setFeedback(null);
  }

  function toggleSymptom(item: string) {
    setSymptoms((prev) => (prev.includes(item) ? prev.filter((s) => s !== item) : [...prev, item]));
  }

  async function submit() {
    if (!startDate) {
      setFeedback('请选择开始日期');
      return;
    }
    setBusy(true);
    setFeedback(null);

    const payload = {
      startDate,
      endDate: endDate || null,
      flow,
      symptoms,
      temperature: temperature ? Number(temperature) : null,
      mood: mood || null,
    };

    const result = editingId
      ? await fetchJson<{ data: { message: string } }>('/api/cycle', {
          method: 'PATCH',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify({ id: editingId, ...payload }),
        })
      : await fetchJson<{ data: { message: string } }>('/api/cycle', {
          method: 'POST',
          headers: { 'Idempotency-Key': newIdempotencyKey() },
          body: JSON.stringify(payload),
        });

    setBusy(false);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    setFeedback(null);
    resetForm();
    setOpen(false);
    router.refresh();
  }

  async function remove(log: CycleLogView) {
    setBusy(true);
    const result = await fetchJson<{ data: { message: string } }>(`/api/cycle?id=${log.id}`, { method: 'DELETE' });
    setBusy(false);
    if ('error' in result) {
      setFeedback(result.error.message);
      return;
    }
    if (editingId === log.id) resetForm();
    router.refresh();
  }

  const ringValue =
    prediction.dayOfCycle != null && prediction.avgCycleLength > 0
      ? Math.min(Math.max(prediction.dayOfCycle / prediction.avgCycleLength, 0), 1)
      : 0;

  const daysUntil = prediction.daysUntilNext;

  return (
    <div className="space-y-3 lg:space-y-4">
      {/* 1. 预测（没有任何历史时，这一卡全是"--"，直接不出） */}
      {logs.length === 0 ? null : (
      <Card>
        <CardHeader
          title="周期预测"
          action={
            <Badge
              tone={
                prediction.confidence === 'high' ? 'intake' : prediction.confidence === 'medium' ? 'kcal' : 'neutral'
              }
            >
              {CONFIDENCE_LABELS[prediction.confidence]}
            </Badge>
          }
        />
        <div className="flex items-center gap-5">
          <ProgressRing value={ringValue} size={128} stroke={10} color="var(--c-key)" gradient trackTone label="本周期进度">
            <span className="tnum text-400 font-semibold leading-none text-ink">{prediction.dayOfCycle ?? '--'}</span>
            <span className="mt-1 text-75 text-ink-3">第几天</span>
          </ProgressRing>

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-200 font-semibold text-ink">{CYCLE_PHASE_LABELS[prediction.currentPhase]}</span>
              {remind ? <Badge tone="kcal">临近</Badge> : null}
            </div>

            <div>
              <span className="text-100 text-ink-2">距下次</span>
              <div className="flex items-baseline gap-1">
                <span
                  className={
                    'tnum text-num font-semibold leading-none ' +
                    (daysUntil != null && daysUntil < 0 ? 'text-danger' : 'text-ink')
                  }
                >
                  {daysUntil ?? '--'}
                </span>
                <span className="text-100 text-ink-3">天</span>
              </div>
            </div>

            <MetaRow
              items={[
                prediction.nextStart ? `下次 ${prediction.nextStart}` : null,
                prediction.ovulation ? `排卵 ${prediction.ovulation}` : null,
                prediction.fertileWindow
                  ? `易孕 ${prediction.fertileWindow.start} ~ ${prediction.fertileWindow.end}`
                  : null,
                `平均 ${prediction.avgCycleLength} 天`,
              ]}
            />
          </div>
        </div>
      </Card>
      )}

      {/* 2. 记录经期 */}
      {logs.length === 0 ? null : (
        <div className="flex items-center justify-between gap-3">
          <span className="text-100 text-ink-3">共 {logs.length} 条</span>
          {open ? null : (
            <Button
              size="md"
              onClick={() => {
                resetForm();
                setOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden />
              记录经期
            </Button>
          )}
        </div>
      )}

      {open ? (
        <Card>
          <CardHeader title={editingId ? '修改记录' : '记录经期'} />

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="开始日期">
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="结束日期">
              <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
          </div>

          <Field label="流量" className="mt-3">
            <div className="flex gap-2">
              {(Object.keys(CYCLE_FLOW_LABELS) as CycleFlow[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setFlow(level)}
                  aria-pressed={flow === level}
                  className={
                    'flex min-h-tap items-center gap-1.5 rounded-pill px-3 text-100 font-medium ' +
                    (flow === level ? 'bg-accent-2/10 text-accent' : 'bg-canvas text-ink-3 hover:bg-line')
                  }
                >
                  <Droplet className="h-3.5 w-3.5" aria-hidden />
                  {CYCLE_FLOW_LABELS[level]}
                </button>
              ))}
            </div>
          </Field>

          <Field label="症状" className="mt-3">
            <div className="flex flex-wrap gap-2">
              {CYCLE_SYMPTOMS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => toggleSymptom(item)}
                  aria-pressed={symptoms.includes(item)}
                  className={
                    'min-h-tap rounded-pill px-3 text-100 font-medium ' +
                    (symptoms.includes(item) ? 'bg-accent-2/10 text-accent' : 'bg-canvas text-ink-3 hover:bg-line')
                  }
                >
                  {item}
                </button>
              ))}
            </div>
          </Field>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="体温（°C）">
              <NumberInput
                value={temperature}
                min={30}
                step="0.1"
                onChange={(e) => setTemperature(e.target.value)}
              />
            </Field>
            <Field label="心情">
              <Input value={mood} onChange={(e) => setMood(e.target.value)} />
            </Field>
          </div>

          {feedback ? (
            <InlineNote className="mt-3" tone="danger">
              {feedback}
            </InlineNote>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => void submit()} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              保存
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                resetForm();
                setOpen(false);
              }}
              disabled={busy}
            >
              取消
            </Button>
          </div>
        </Card>
      ) : null}

      {/* 3. 历史记录（空态本身是一张卡，不再套卡） */}
      {logs.length === 0 ? (
        <>
          <EmptyState
            icon={<CalendarHeart className="h-7 w-7" strokeWidth={1.5} aria-hidden />}
            title="还没有经期记录"
            /* 2026-10-31 文案审查：补一句说清"记了能得到什么"，
               否则用户不知道为什么要在健康 App 里记这个。
               只加 description 字符串，不动结构与 className。 */
            description="记下开始日期，之后的周期预测和提醒才会准。"
            actionLabel="记录经期"
            onAction={() => setOpen(true)}
          />
          {/* 2026-10-31 空态补密度（写手 D）：原页只有标题 + 按钮 + 一句隐私说明，
              用户不知道"为什么至少要记两次"、"预测到底靠不靠谱"。
              这里补的是 prediction.ts 里的**真实算法**（间隔取中位数、只收 21–40 天、
              无历史回落到 28 天），每条都能对着源码核；不是安慰话，也没有新视觉元素。 */}
          <Card>
            <CardHeader headingLevel={3} title="预测是怎么算的" description="三条规则，没有黑箱" />
            <ul className="mt-1 space-y-1.5 text-200 leading-relaxed text-ink-3">
              <li>· 两条记录相隔多少天，就是一个周期的长度 —— 至少要记 2 次；只记 1 次时算不出间隔。</li>
              <li>· 只采用 21–40 天之间的间隔，范围外的数值不参与计算，一次异常记录不会把后面全带偏。</li>
              <li>· 有历史后取这些间隔的中位数推下次开始日；一条历史都没有时，先按 28 天显示。</li>
            </ul>
            <InlineNote className="mt-3">
              经期天数 = 开始日到结束日（含首尾两天），只有填了结束日才算得出来。
            </InlineNote>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader title="历史记录" />
          <ul className="divide-y divide-line-soft">
            {logs.map((log) => (
              <li key={log.id} className="flex min-h-[56px] items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-200 text-ink">
                    {log.startDate}
                    {log.endDate ? ` ~ ${log.endDate}` : ''}
                  </p>
                  <MetaRow
                    className="mt-0.5"
                    items={[
                      log.flow ? `流量 ${CYCLE_FLOW_LABELS[log.flow as CycleFlow] ?? log.flow}` : null,
                      log.durationDays != null ? `${log.durationDays} 天` : null,
                      log.temperature != null ? `${log.temperature}°C` : null,
                      log.symptoms.length ? log.symptoms.join('、') : null,
                      log.mood ?? null,
                    ]}
                  />
                </div>
                <span className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => startEdit(log)}
                    disabled={busy}
                    aria-label="编辑"
                  >
                    <Pencil className="h-4 w-4" aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void remove(log)}
                    disabled={busy}
                    aria-label="删除"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* 4. 页脚：隐私 + 免责（各一行） */}
      <p className="text-nano text-ink-3">仅你本人可见</p>
      <p className="text-nano text-ink-3">{MEDICAL_DISCLAIMER}</p>
    </div>
  );
}