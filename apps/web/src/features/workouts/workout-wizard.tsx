'use client';

/**
 * 记录运动（`/workouts/new` · 模板 D · 单页三段）
 *
 *  [段 1 运动：类型 / 日期 / 开始时间 / 时长 / 消耗 /（距离、心率按运动类型出现）]
 *  [段 2 动作与组：力量训练才有；可「从上次复制」]
 *  [段 3 备注]
 *  [底部 sticky 保存]
 *
 * 2026-10-29 改版：删掉三步向导的步骤指示器与全部引导语，改成一次填完。
 * 容量 = Σ(重量 × 次数)，跳过热身组（口径来自 packages/core）。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Copy, Loader2, Plus, Trash2 } from 'lucide-react';
import { SPORT_GROUP_LABELS, SPORT_TYPES, findSportType } from '@ash/core/domain/index';
import { estimateOneRm, formatVolume, setVolume } from '@ash/core/training/index';
import type { SportGroup } from '@ash/core/domain/index';
import { Button, Card, CardHeader, ErrorState, Field, Input, MetaRow, NumberInput } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

export interface ExerciseOption {
  id: number;
  name: string;
  category: string | null;
}

const GROUP_ORDER: SportGroup[] = ['strength', 'cardio', 'outdoor', 'water', 'ball', 'flexibility'];

interface SetDraft {
  key: string;
  weightKg: string;
  reps: string;
  rir: string;
  isWarmup: boolean;
}

interface EntryDraft {
  key: string;
  exerciseName: string;
  sets: SetDraft[];
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function toNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function emptySet(): SetDraft {
  return { key: uid(), weightKg: '', reps: '', rir: '', isWarmup: false };
}

function draftVolume(entry: EntryDraft): number {
  return entry.sets.reduce((sum, set) => {
    const weight = toNumber(set.weightKg) ?? 0;
    const reps = toNumber(set.reps) ?? 0;
    return sum + setVolume({ setIndex: 0, weightKg: weight, reps, isWarmup: set.isWarmup });
  }, 0);
}

export function WorkoutWizard({ exercises }: { exercises: ExerciseOption[] }) {
  const router = useRouter();
  const [sportType, setSportType] = React.useState('strength_training');
  const [date, setDate] = React.useState(todayIso());
  const [startTime, setStartTime] = React.useState(nowTime());
  const [durationMin, setDurationMin] = React.useState('');
  const [distanceKm, setDistanceKm] = React.useState('');
  const [calories, setCalories] = React.useState('');
  const [avgHr, setAvgHr] = React.useState('');
  const [maxHr, setMaxHr] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [entries, setEntries] = React.useState<EntryDraft[]>([
    { key: uid(), exerciseName: '', sets: [emptySet(), emptySet(), emptySet()] },
  ]);
  const [saving, setSaving] = React.useState(false);
  const [copying, setCopying] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const def = findSportType(sportType);
  const isStrength = def?.group === 'strength';
  const showsDistance = def?.tracksDistance ?? false;
  const showsHeart = def?.tracksHeartRate ?? false;

  const totalVolume = entries.reduce((sum, entry) => sum + draftVolume(entry), 0);
  const totalSets = entries.reduce((sum, entry) => sum + entry.sets.length, 0);

  /* ---------------------------- 编辑动作 ---------------------------- */

  function updateEntry(key: string, patch: Partial<EntryDraft>) {
    setEntries((prev) => prev.map((entry) => (entry.key === key ? { ...entry, ...patch } : entry)));
  }

  function updateSet(entryKey: string, setKey: string, patch: Partial<SetDraft>) {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === entryKey
          ? {
              ...entry,
              sets: entry.sets.map((set) => (set.key === setKey ? { ...set, ...patch } : set)),
            }
          : entry,
      ),
    );
  }

  function addSet(entryKey: string) {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === entryKey ? { ...entry, sets: [...entry.sets, emptySet()] } : entry,
      ),
    );
  }

  function removeSet(entryKey: string, setKey: string) {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.key === entryKey
          ? { ...entry, sets: entry.sets.filter((set) => set.key !== setKey) }
          : entry,
      ),
    );
  }

  /* -------------------------- 一键复制上次 -------------------------- */

  async function copyLastSession() {
    setCopying(true);
    setError(null);
    const list = await fetchJson<{ data: Array<{ id: number }> }>(
      `/api/workouts?sport=${encodeURIComponent(sportType)}&pageSize=1`,
    );
    if ('error' in list) {
      setCopying(false);
      setError(list.error.message);
      return;
    }
    const latest = list.data[0];
    if (!latest) {
      setCopying(false);
      setNotice('没有可复制的记录');
      return;
    }

    const detail = await fetchJson<{
      data: {
        entries: Array<{
          exerciseName: string | null;
          sets: Array<{
            weightKg: number | null;
            reps: number | null;
            rir: number | null;
            isWarmup: boolean;
          }>;
        }>;
      };
    }>(`/api/workouts/${latest.id}`);
    setCopying(false);
    if ('error' in detail) {
      setError(detail.error.message);
      return;
    }

    const copied: EntryDraft[] = detail.data.entries.map((entry) => ({
      key: uid(),
      exerciseName: entry.exerciseName ?? '',
      sets: entry.sets.map((set) => ({
        key: uid(),
        weightKg: set.weightKg != null ? String(set.weightKg) : '',
        reps: set.reps != null ? String(set.reps) : '',
        rir: set.rir != null ? String(set.rir) : '',
        isWarmup: set.isWarmup,
      })),
    }));
    if (copied.length === 0) {
      setNotice('上次记录无动作数据');
      return;
    }
    setEntries(copied);
    setNotice(`已复制上次（${copied.length} 个动作）`);
  }

  /* ------------------------------ 提交 ------------------------------ */

  const canSave = React.useMemo(() => {
    if (toNumber(durationMin) || toNumber(distanceKm)) return true;
    if (entries.some((entry) => entry.exerciseName.trim() !== '' && entry.sets.length > 0))
      return true;
    return false;
  }, [entries, durationMin, distanceKm]);

  async function submit() {
    setSaving(true);
    setError(null);

    const validEntries = entries
      .filter((entry) => entry.exerciseName.trim() !== '')
      .map((entry, index) => {
        const matched = exercises.find((exercise) => exercise.name === entry.exerciseName.trim());
        return {
          exerciseId: matched ? matched.id : null,
          exerciseName: entry.exerciseName.trim(),
          order: index + 1,
          sets: entry.sets
            .filter((set) => toNumber(set.weightKg) != null || toNumber(set.reps) != null)
            .map((set) => ({
              weightKg: toNumber(set.weightKg),
              reps: toNumber(set.reps),
              rir: toNumber(set.rir),
              isWarmup: set.isWarmup,
            })),
        };
      })
      .filter((entry) => entry.sets.length > 0);

    const durationSeconds = toNumber(durationMin);
    const payload = {
      sportType,
      date,
      startTime,
      durationS: durationSeconds != null ? Math.round(durationSeconds * 60) : undefined,
      distanceKm: toNumber(distanceKm) ?? undefined,
      calories: toNumber(calories) ?? undefined,
      avgHr: toNumber(avgHr) ?? undefined,
      maxHr: toNumber(maxHr) ?? undefined,
      notes: notes.trim() || undefined,
      entries: validEntries.length ? validEntries : undefined,
    };

    const result = await fetchJson<{ data: { id: number } }>('/api/workouts', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify(payload),
    });

    setSaving(false);
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    router.push(`/workouts/${result.data.id}`);
    router.refresh();
  }

  /* ------------------------------ 渲染 ------------------------------ */

  return (
    <div className="space-y-3 pb-[calc(var(--bottom-nav-h)+72px)] lg:pb-0 lg:space-y-4">
      {error ? <ErrorState what="保存失败" detail={error} /> : null}

      {/* ---------- 段 1：运动 ---------- */}
      <Card>
        <CardHeader title="运动" />
        <div className="grid grid-cols-2 gap-3">
          <Field label="类型" className="col-span-2">
            <select
              value={sportType}
              onChange={(e) => setSportType(e.target.value)}
              className="min-h-tap w-full rounded-sm bg-canvas px-2 text-200 text-ink focus:outline-none"
            >
              {GROUP_ORDER.map((group) => {
                const items = SPORT_TYPES.filter((sport) => sport.group === group);
                if (items.length === 0) return null;
                return (
                  <optgroup key={group} label={SPORT_GROUP_LABELS[group]}>
                    {items.map((sport) => (
                      <option key={sport.code} value={sport.code}>
                        {sport.label}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </Field>
          <Field label="日期">
            <Input
              type="date"
              className="min-h-tap"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field label="开始时间">
            <Input
              type="time"
              className="min-h-tap"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </Field>
          <Field label="时长（分钟）">
            <NumberInput
              value={durationMin}
              onChange={(e) => setDurationMin(e.target.value)}
              placeholder="60"
            />
          </Field>
          <Field label="主动消耗（千卡）">
            <NumberInput
              value={calories}
              onChange={(e) => setCalories(e.target.value)}
              placeholder="320"
            />
          </Field>
          {showsDistance ? (
            <Field label="距离（km）">
              <NumberInput
                value={distanceKm}
                onChange={(e) => setDistanceKm(e.target.value)}
                placeholder="5.2"
              />
            </Field>
          ) : null}
          {showsHeart ? (
            <>
              <Field label="平均心率（次/分）">
                <NumberInput
                  value={avgHr}
                  onChange={(e) => setAvgHr(e.target.value)}
                  placeholder="145"
                />
              </Field>
              <Field label="最大心率（次/分）">
                <NumberInput
                  value={maxHr}
                  onChange={(e) => setMaxHr(e.target.value)}
                  placeholder="172"
                />
              </Field>
            </>
          ) : null}
        </div>
      </Card>

      {/* ---------- 段 2：动作与组 ---------- */}
      {isStrength ? (
        <Card>
          <CardHeader
            title="动作与组"
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void copyLastSession()}
                disabled={copying}
              >
                {copying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                )}
                从上次复制
              </Button>
            }
          />
          {notice ? <p className="mb-3 text-100 text-ink-3">{notice}</p> : null}

          <div className="space-y-3">
            {entries.map((entry) => {
              const oneRm = bestOneRm(entry);
              return (
                <div key={entry.key} className="rounded-md bg-canvas p-3">
                  <div className="flex items-end gap-2">
                    <Field label="动作" className="flex-1">
                      <Input
                        list="exercise-options"
                        value={entry.exerciseName}
                        placeholder="动作名"
                        onChange={(e) => updateEntry(entry.key, { exerciseName: e.target.value })}
                      />
                    </Field>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="删除动作"
                      onClick={() =>
                        setEntries((prev) => prev.filter((item) => item.key !== entry.key))
                      }
                    >
                      <Trash2 className="h-4 w-4 text-danger" aria-hidden />
                    </Button>
                  </div>

                  {oneRm != null ? (
                    <MetaRow
                      className="mt-1.5"
                      items={[`预估 1RM ${oneRm} kg`, `容量 ${formatVolume(draftVolume(entry))}`]}
                    />
                  ) : null}

                  <div className="mt-2 space-y-1.5">
                    {entry.sets.map((set, index) => (
                      <div key={set.key} className="flex flex-wrap items-center gap-1.5">
                        <span className="w-9 shrink-0 text-100 text-ink-3">{index + 1}</span>
                        <NumberInput
                          className="w-16"
                          value={set.weightKg}
                          placeholder="kg"
                          aria-label={`第 ${index + 1} 组重量`}
                          onChange={(e) =>
                            updateSet(entry.key, set.key, { weightKg: e.target.value })
                          }
                        />
                        <NumberInput
                          className="w-14"
                          value={set.reps}
                          placeholder="次"
                          aria-label={`第 ${index + 1} 组次数`}
                          onChange={(e) => updateSet(entry.key, set.key, { reps: e.target.value })}
                        />
                        <NumberInput
                          className="w-14"
                          value={set.rir}
                          placeholder="RIR"
                          aria-label={`第 ${index + 1} 组 RIR`}
                          onChange={(e) => updateSet(entry.key, set.key, { rir: e.target.value })}
                        />
                        {/*
                          `min-h-tap` + `px-1` 是必须的，不是可选的排版微调：
                          复选框本身只有 13×13，靠包在外面的 <label> 提供点击区域。
                          没有 `min-h-tap` 时 label 只有 21px 高，低于 24×24 的
                          最小触控目标（2026-10-31 全站扫出来的唯一 3 处不达标，
                          就是这一页三个「热身」复选框）。
                          `min-h-tap` 是本项目 tailwind 里的 44px 令牌，
                          同时满足 WCAG 2.5.8(24px) 与 Apple HIG(44px)。
                        */}
                        <label className="flex min-h-tap shrink-0 items-center gap-1 px-1 text-100 text-ink-3">
                          <input
                            type="checkbox"
                            checked={set.isWarmup}
                            onChange={(e) =>
                              updateSet(entry.key, set.key, { isWarmup: e.target.checked })
                            }
                          />
                          热身
                        </label>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label="删除这一组"
                          onClick={() => removeSet(entry.key, set.key)}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-ink-3" aria-hidden />
                        </Button>
                      </div>
                    ))}
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2"
                    onClick={() => addSet(entry.key)}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    加一组
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setEntries((prev) => [
                  ...prev,
                  { key: uid(), exerciseName: '', sets: [emptySet(), emptySet(), emptySet()] },
                ])
              }
            >
              <Plus className="h-4 w-4" aria-hidden />
              加动作
            </Button>
            <span className="tnum text-100 text-ink-3">
              共 {totalSets} 组 · 容量 {formatVolume(totalVolume)}
            </span>
          </div>

          <datalist id="exercise-options">
            {exercises.map((exercise) => (
              <option key={exercise.id} value={exercise.name} />
            ))}
          </datalist>
        </Card>
      ) : null}

      {/* ---------- 段 3：备注 ---------- */}
      <Card>
        <CardHeader title="备注" />
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="可选" />
      </Card>

      {/* ---------- 保存 ---------- */}
      <div className="sticky bottom-[var(--bottom-nav-h)] z-10 -mx-4 border-t border-line-soft bg-canvas/95 px-4 py-2 backdrop-blur lg:bottom-4 lg:mx-0 lg:rounded-lg lg:border-none lg:bg-card">
        <Button className="w-full" onClick={() => void submit()} disabled={saving || !canSave}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          保存
        </Button>
      </div>
    </div>
  );
}

/* ----------------------------- 工具 ----------------------------- */

function bestOneRm(entry: EntryDraft): number | null {
  let best: number | null = null;
  for (const set of entry.sets) {
    if (set.isWarmup) continue;
    const weight = toNumber(set.weightKg) ?? 0;
    const reps = toNumber(set.reps) ?? 0;
    const oneRm = estimateOneRm(weight, reps, 'average');
    if (oneRm != null && (best == null || oneRm > best)) best = oneRm;
  }
  return best;
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function nowTime(): string {
  const now = new Date();
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
