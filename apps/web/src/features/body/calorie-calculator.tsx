'use client';

/**
 * 热量计算器（2026-10-29 改版 · 模板 D）
 *
 * 输入 7 项 → 结果卡（BMR / TDEE / 每日目标 / 每周变化 / 三大营养素）+ 5 公式对照表。
 * 对照表用真 <table>：行 = 公式（点公式名即切换选中），列 = BMR / TDEE。
 *
 * 公式口径：
 *  - Mifflin-St Jeor / Katch-McArdle 走 packages/core；
 *  - Harris-Benedict（1984 修订）/ Cunningham / TPN 在 core 中没有，本组件内实现；
 *  - TDEE / 每日目标 / 宏量一律走 core 的 calcTdee / calcDailyTarget / calcMacroTargets。
 */

import * as React from 'react';
import { ACTIVITY_LEVEL_LABELS, ACTIVITY_LEVEL_ORDER, GENDER_LABELS, GOAL_TYPE_LABELS } from '@ash/core/domain/index';
import { calcDailyTarget, calcLeanBodyMass, calcMacroTargets, calcTdee, katchMcArdle, mifflinStJeor } from '@ash/core/body/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import { Badge, Card, CardHeader, NumberInput, NumberStat, cn } from '@ash/ui';
import { INPUT_CLASS, Row } from './form-row';

type FormulaKey = 'mifflin' | 'katch' | 'harris' | 'cunningham' | 'tpn';

const FORMULA_ORDER: FormulaKey[] = ['mifflin', 'katch', 'harris', 'cunningham', 'tpn'];

const FORMULA_LABELS: Record<FormulaKey, string> = {
  mifflin: 'Mifflin-St Jeor',
  katch: 'Katch-McArdle',
  harris: 'Harris-Benedict',
  cunningham: 'Cunningham',
  tpn: 'TPN',
};

/** Harris-Benedict（1984 修订版） */
function harrisBenedict(weightKg: number, heightCm: number, ageYears: number, gender: Gender): number {
  return gender === 'male'
    ? 88.362 + 13.397 * weightKg + 4.799 * heightCm - 5.677 * ageYears
    : 447.593 + 9.247 * weightKg + 3.098 * heightCm - 4.33 * ageYears;
}

const GOAL_TYPES = Object.keys(GOAL_TYPE_LABELS) as GoalType[];

export function CalorieCalculator({
  initial,
}: {
  initial: { weightKg: number | null; heightCm: number; ageYears: number; gender: Gender; bodyFatPct: number | null };
}) {
  const [weightKg, setWeightKg] = React.useState(initial.weightKg != null ? String(initial.weightKg) : '');
  const [heightCm, setHeightCm] = React.useState(String(initial.heightCm));
  const [ageYears, setAgeYears] = React.useState(String(initial.ageYears));
  const [gender, setGender] = React.useState<Gender>(initial.gender);
  const [bodyFatPct, setBodyFatPct] = React.useState(initial.bodyFatPct != null ? String(initial.bodyFatPct) : '');
  const [activityLevel, setActivityLevel] = React.useState<ActivityLevel>('moderate');
  const [goalType, setGoalType] = React.useState<GoalType>('maintain');
  const [selected, setSelected] = React.useState<FormulaKey>('mifflin');

  const num = (value: string): number | null => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const weight = num(weightKg);
  const height = num(heightCm);
  const age = num(ageYears);
  const fat = num(bodyFatPct);
  const hasBodyFat = fat != null && fat > 0 && fat < 70;
  const lbm = weight != null && hasBodyFat ? calcLeanBodyMass(weight, fat) : null;

  const rows = React.useMemo(() => {
    const ready = weight != null && weight > 0 && height != null && height > 0 && age != null;
    return FORMULA_ORDER.map((key) => {
      let bmr: number | null = null;
      if (ready) {
        if (key === 'mifflin') bmr = Math.round(mifflinStJeor(weight, height, age, gender));
        else if (key === 'katch') bmr = lbm != null ? Math.round(katchMcArdle(lbm)) : null;
        else if (key === 'harris') bmr = Math.round(harrisBenedict(weight, height, age, gender));
        else if (key === 'cunningham') bmr = lbm != null ? Math.round(500 + 22 * lbm) : null;
        else bmr = Math.round(25 * weight);
      }
      const tdee = bmr != null ? calcTdee({ bmr, activityLevel }).tdee : null;
      return { key, label: FORMULA_LABELS[key], bmr, tdee };
    });
  }, [weight, height, age, gender, lbm, activityLevel]);

  const activeRow = rows.find((row) => row.key === selected) ?? null;
  const detail = React.useMemo(() => {
    if (activeRow?.bmr == null || weight == null) return null;
    const energy = calcTdee({ bmr: activeRow.bmr, activityLevel });
    const target = calcDailyTarget({ tdee: energy.tdee, goalType });
    const macros = calcMacroTargets({ weightKg: weight, targetKcal: target.targetKcal, goalType });
    return { bmr: activeRow.bmr, energy, target, macros };
  }, [activeRow, weight, activityLevel, goalType]);

  return (
    <div className="space-y-3 lg:space-y-4">
      <Card>
        <CardHeader title="输入" />
        <div>
          <Row label="体重">
            <NumberInput value={weightKg} onChange={(e) => setWeightKg(e.target.value)} />
          </Row>
          <Row label="身高">
            <NumberInput value={heightCm} onChange={(e) => setHeightCm(e.target.value)} />
          </Row>
          <Row label="年龄">
            <NumberInput value={ageYears} onChange={(e) => setAgeYears(e.target.value)} />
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
          <Row label="体脂率">
            <NumberInput value={bodyFatPct} onChange={(e) => setBodyFatPct(e.target.value)} />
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
          <Row label="目标">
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
        </div>
      </Card>

      {detail ? (
        <Card>
          <CardHeader title="结果" action={<Badge tone="key">{FORMULA_LABELS[selected]}</Badge>} />
          <div className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
            <NumberStat label="基础代谢" value={detail.bmr} unit="千卡" size="sm" tone="burn" />
            <NumberStat label="TDEE" value={detail.energy.tdee} unit="千卡" size="sm" tone="burn" />
            <NumberStat label="每日目标" value={detail.target.targetKcal} unit="千卡" size="sm" tone="ink" />
            <NumberStat label="每周变化" value={detail.target.weeklyWeightChangeKg} unit="kg" size="sm" />
          </div>
          <div className="mt-4 grid grid-cols-3 gap-4">
            <NumberStat label="蛋白质" value={detail.macros.proteinG} unit="g" size="sm" tone="key" />
            <NumberStat label="脂肪" value={detail.macros.fatG} unit="g" size="sm" tone="kcal" />
            <NumberStat label="碳水" value={detail.macros.carbsG} unit="g" size="sm" tone="burn" />
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="5 公式对照" />
        <table className="w-full table-fixed">
          <thead>
            <tr className="border-b border-line-soft text-100 text-ink-3">
              <th className="py-2 text-left font-medium">公式</th>
              <th className="w-24 py-2 text-right font-medium">BMR 千卡</th>
              <th className="w-24 py-2 text-right font-medium">TDEE 千卡</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const active = row.key === selected;
              return (
                <tr
                  key={row.key}
                  className={cn('border-b border-line-soft last:border-0', active && 'bg-canvas')}
                >
                  <td className="py-1">
                    <button
                      type="button"
                      onClick={() => setSelected(row.key)}
                      aria-pressed={active}
                      className={cn(
                        'flex min-h-tap w-full items-center gap-2 text-left text-200',
                        active ? 'font-semibold text-ink' : 'text-ink-2',
                      )}
                    >
                      {row.label}
                    </button>
                  </td>
                  <td className="py-1 text-right tnum text-200 text-ink">{row.bmr ?? '--'}</td>
                  <td className="py-1 text-right tnum text-200 text-ink-2">{row.tdee ?? '--'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </div>
  );
}