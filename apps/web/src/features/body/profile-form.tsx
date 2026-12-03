'use client';

/**
 * 个人档案（2026-10-29 改版 · 模板 D）
 *
 * 两组表单各一张卡：基本信息 / 目标与单位；第三张卡是随输入实时重算的能量目标。
 * 保存按钮 sticky 在底部（移动端拇指区，桌面右下）。
 * 所有能量口径一律调 packages/core，与 `/api/profile` 服务端口径一致。
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { ACTIVITY_LEVEL_LABELS, ACTIVITY_LEVEL_ORDER, GENDER_LABELS, GOAL_TYPE_LABELS } from '@ash/core/domain/index';
import { calcAge, calcBmr, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import { Badge, Button, Card, CardHeader, InlineNote, NumberInput, NumberStat } from '@ash/ui';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';
import { INPUT_CLASS, Row } from './form-row';

export interface ProfileFormInitial {
  heightCm: number;
  birthdate: string;
  gender: Gender;
  bodyFatPct: number | null;
  activityLevel: ActivityLevel;
  goalType: GoalType;
  targetWeightKg: number | null;
  weightKg: number | null;
  unitPrefs: { weight?: 'kg' | 'lb'; length?: 'cm' | 'in'; energy?: 'kcal' | 'kJ'; distance?: 'km' | 'mi' };
}

const GOAL_TYPES = Object.keys(GOAL_TYPE_LABELS) as GoalType[];

export function ProfileForm({ initial }: { initial: ProfileFormInitial }) {
  const router = useRouter();
  const [heightCm, setHeightCm] = React.useState(String(initial.heightCm));
  const [birthdate, setBirthdate] = React.useState(initial.birthdate);
  const [gender, setGender] = React.useState<Gender>(initial.gender);
  const [bodyFatPct, setBodyFatPct] = React.useState(initial.bodyFatPct != null ? String(initial.bodyFatPct) : '');
  const [weightKg, setWeightKg] = React.useState(initial.weightKg != null ? String(initial.weightKg) : '');
  const [activityLevel, setActivityLevel] = React.useState<ActivityLevel>(initial.activityLevel);
  const [goalType, setGoalType] = React.useState<GoalType>(initial.goalType);
  const [targetWeightKg, setTargetWeightKg] = React.useState(
    initial.targetWeightKg != null ? String(initial.targetWeightKg) : '',
  );
  const [unitWeight, setUnitWeight] = React.useState(initial.unitPrefs.weight ?? 'kg');
  const [unitLength, setUnitLength] = React.useState(initial.unitPrefs.length ?? 'cm');
  const [unitEnergy, setUnitEnergy] = React.useState(initial.unitPrefs.energy ?? 'kcal');
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const num = (value: string): number | null => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const height = num(heightCm);
  const weight = num(weightKg);
  const fat = num(bodyFatPct);
  const ageYears = birthdate ? calcAge(birthdate) : 0;

  /** 实时预览：与保存后服务端算的口径完全一致（都来自 packages/core） */
  const preview = React.useMemo(() => {
    if (height == null || weight == null || weight <= 0 || height <= 0) return null;
    const bmr = calcBmr({ weightKg: weight, heightCm: height, ageYears, gender, bodyFatPct: fat });
    const energy = calcTdee({ bmr: bmr.value, activityLevel });
    const target = calcDailyTarget({ tdee: energy.tdee, goalType });
    const macros = calcMacroTargets({ weightKg: weight, targetKcal: target.targetKcal, goalType });
    return { bmr, energy, target, macros };
  }, [height, weight, ageYears, gender, fat, activityLevel, goalType]);

  /** 只留公式名，去掉"（基于体脂率）"这类解释尾巴 */
  const formulaShortLabel = preview ? preview.bmr.formulaLabel.replace(/（.*?）/g, '') : '';

  async function save() {
    if (height == null || !birthdate) {
      setError('请填写身高与生日');
      return;
    }
    if (weight != null && weight <= 0) {
      setError('体重需要大于 0');
      return;
    }

    setSaving(true);
    setError(null);
    setMessage(null);

    const result = await fetchJson<{ data: unknown }>('/api/profile', {
      method: 'PUT',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        heightCm: height,
        birthdate,
        gender,
        bodyFatPct: fat,
        activityLevel,
        goalType,
        targetWeightKg: num(targetWeightKg),
        weightKg: weight ?? undefined,
        unitPrefs: { weight: unitWeight, length: unitLength, energy: unitEnergy, distance: 'km' },
      }),
    });

    setSaving(false);
    if ('error' in result) {
      setError(result.error.message);
      return;
    }
    setMessage('已保存');
    router.refresh();
  }

  return (
    <div className="space-y-3 pb-[calc(var(--bottom-nav-h)+72px)] lg:pb-0 lg:space-y-4">
      {/* 基本信息 */}
      <Card>
        <CardHeader title="基本信息" />
        <div>
          <Row label="身高">
            <NumberInput value={heightCm} onChange={(e) => setHeightCm(e.target.value)} />
          </Row>
          <Row label="生日">
            <input
              type="date"
              value={birthdate}
              onChange={(e) => setBirthdate(e.target.value)}
              className={INPUT_CLASS}
            />
          </Row>
          <Row label="性别">
            <select value={gender} onChange={(e) => setGender(e.target.value as Gender)} className={INPUT_CLASS}>
              {(Object.keys(GENDER_LABELS) as Gender[]).map((key) => (
                <option key={key} value={key}>
                  {GENDER_LABELS[key]}
                </option>
              ))}
            </select>
          </Row>
          <Row label="年龄">
            <span className="tnum text-200 text-ink-2">{ageYears} 岁</span>
          </Row>
          <Row label="体脂率">
            <NumberInput value={bodyFatPct} onChange={(e) => setBodyFatPct(e.target.value)} />
          </Row>
        </div>
      </Card>

      {/* 目标与单位 */}
      <Card>
        <CardHeader title="目标与单位" />
        <div>
          <Row label="当前体重">
            <NumberInput value={weightKg} onChange={(e) => setWeightKg(e.target.value)} />
          </Row>
          <Row label="目标类型">
            <select
              value={goalType}
              onChange={(e) => setGoalType(e.target.value as GoalType)}
              className={INPUT_CLASS}
            >
              {GOAL_TYPES.map((key) => (
                <option key={key} value={key}>
                  {GOAL_TYPE_LABELS[key]}
                </option>
              ))}
            </select>
          </Row>
          <Row label="目标体重">
            <NumberInput
              value={targetWeightKg}
              onChange={(e) => setTargetWeightKg(e.target.value)}
             
            />
          </Row>
          <Row label="活动水平">
            <select
              value={activityLevel}
              onChange={(e) => setActivityLevel(e.target.value as ActivityLevel)}
              className={INPUT_CLASS}
            >
              {ACTIVITY_LEVEL_ORDER.map((key) => (
                <option key={key} value={key}>
                  {ACTIVITY_LEVEL_LABELS[key]}
                </option>
              ))}
            </select>
          </Row>
          <Row label="重量单位">
            <select
              value={unitWeight}
              onChange={(e) => setUnitWeight(e.target.value as 'kg' | 'lb')}
              className={INPUT_CLASS}
            >
              <option value="kg">kg</option>
              <option value="lb">lb</option>
            </select>
          </Row>
          <Row label="长度单位">
            <select
              value={unitLength}
              onChange={(e) => setUnitLength(e.target.value as 'cm' | 'in')}
              className={INPUT_CLASS}
            >
              <option value="cm">cm</option>
              <option value="in">in</option>
            </select>
          </Row>
          <Row label="热量单位">
            <select
              value={unitEnergy}
              onChange={(e) => setUnitEnergy(e.target.value as 'kcal' | 'kJ')}
              className={INPUT_CLASS}
            >
              <option value="kcal">kcal</option>
              <option value="kJ">kJ</option>
            </select>
          </Row>
        </div>
      </Card>

      {/* 能量目标（实时预览）：没有身高体重就没有可显示的数，整卡不出 */}
      {preview ? (
        <Card>
          <CardHeader title="能量目标" action={<Badge tone="key">{formulaShortLabel}</Badge>} />
          <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
            <NumberStat label="基础代谢" value={preview.bmr.value} unit="千卡" size="sm" tone="burn" />
            <NumberStat label="TDEE" value={preview.energy.tdee} unit="千卡" size="sm" tone="burn" />
            <NumberStat label="每日目标" value={preview.target.targetKcal} unit="千卡" size="sm" tone="ink" />
            <NumberStat label="每周变化" value={preview.target.weeklyWeightChangeKg} unit="kg" size="sm" />
          </div>
          <div className="mt-4 grid grid-cols-3 gap-4">
            <NumberStat label="蛋白质" value={preview.macros.proteinG} unit="g" size="sm" tone="key" />
            <NumberStat label="脂肪" value={preview.macros.fatG} unit="g" size="sm" tone="kcal" />
            <NumberStat label="碳水" value={preview.macros.carbsG} unit="g" size="sm" tone="burn" />
          </div>
          {preview.macros.carbsClamped ? (
            <InlineNote className="mt-3" tone="warning">
              目标热量偏低，碳水已压到 0
            </InlineNote>
          ) : null}
        </Card>
      ) : null}

      {error ? <InlineNote tone="danger">{error}</InlineNote> : null}

      {/* 保存：移动端 sticky 悬浮在底栏之上（底栏自身 82px 高），桌面右下 */}
      <div className="sticky bottom-[var(--bottom-nav-h)] z-sticky flex items-center gap-3 lg:static lg:justify-end">
        <Button size="lg" onClick={() => void save()} disabled={saving} className="w-full lg:w-auto">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          保存
        </Button>
        {message ? <span className="text-100 text-ink-3">{message}</span> : null}
      </div>
    </div>
  );
}