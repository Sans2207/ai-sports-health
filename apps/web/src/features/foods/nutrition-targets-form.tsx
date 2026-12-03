'use client';

/**
 * 热量与宏量目标 · 表单（模板 D）
 *
 * 为什么是客户端组件：`NumberInput` 内部带 `onKeyDown`（拦 `- + e`），
 * 事件处理器不能从服务端组件传进 DOM，所以表单必须落在客户端边界内。
 * 页面（`app/(app)/nutrition/targets/page.tsx`）只负责取档案、算数、把结果传进来。
 *
 * 表单用 GET 提交（无 JS 也能用），结果由服务端按同一套 @ash/core 公式重算。
 */

import Link from 'next/link';
import { ACTIVITY_LEVEL_LABELS, ACTIVITY_LEVEL_ORDER, GOAL_TYPE_LABELS } from '@ash/core/domain/index';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { Badge, Button, Card, CardHeader, MetaRow, NumberInput, NumberStat } from '@ash/ui';

const GOAL_ORDER: GoalType[] = ['cut', 'maintain', 'bulk'];

const SELECT_CLASS =
  'h-9 rounded-md bg-canvas px-2 text-right text-100 text-ink ring-1 ring-line focus:outline-none';

export interface TargetsFormData {
  weightKg: number;
  activityLevel: ActivityLevel;
  goalType: GoalType;
  exerciseNetCalories: number;
  heightCm: number | null;
  ageYears: number | null;
  gender: string;
  bmr: number;
  tdee: number;
  targetKcal: number;
  weeklyWeightChangeKg: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  carbsClamped: boolean;
}

export function NutritionTargetsForm({ data }: { data: TargetsFormData }) {
  return (
    <form method="get" className="space-y-3 pb-[calc(var(--bottom-nav-h)+72px)] lg:pb-0 lg:space-y-4">
      {/* ---------- 基础信息 ---------- */}
      <Card className="p-4 lg:p-5">
        <CardHeader title="基础信息" />
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="weightKg" className="text-100 text-ink-2">
              体重（kg）
            </label>
            <NumberInput
              id="weightKg"
              name="weightKg"
              step="0.1"
              defaultValue={data.weightKg > 0 ? String(data.weightKg) : ''}
              className="h-9 w-28 text-right"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="activity" className="text-100 text-ink-2">
              活动水平
            </label>
            <select id="activity" name="activity" defaultValue={data.activityLevel} className={SELECT_CLASS}>
              {ACTIVITY_LEVEL_ORDER.map((level) => (
                <option key={level} value={level}>
                  {ACTIVITY_LEVEL_LABELS[level]}
                </option>
              ))}
            </select>
          </div>
          <MetaRow
            className="pt-1"
            items={[
              data.heightCm ? `身高 ${data.heightCm} cm` : null,
              data.ageYears ? `年龄 ${data.ageYears}` : null,
              data.gender === 'female' ? '女' : '男',
            ]}
          />
        </div>
      </Card>

      {/* ---------- 目标 ---------- */}
      <Card className="p-4 lg:p-5">
        <CardHeader
          title="目标"
          badge={
            <Badge
              tone={data.goalType === 'cut' ? 'burn' : data.goalType === 'bulk' ? 'intake' : 'neutral'}
            >
              {GOAL_TYPE_LABELS[data.goalType]}
            </Badge>
          }
        />
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="goal" className="text-100 text-ink-2">
              目标类型
            </label>
            <select id="goal" name="goal" defaultValue={data.goalType} className={SELECT_CLASS}>
              {GOAL_ORDER.map((goal) => (
                <option key={goal} value={goal}>
                  {GOAL_TYPE_LABELS[goal]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="exercise" className="text-100 text-ink-2">
              运动净消耗（千卡）
            </label>
            <NumberInput
              id="exercise"
              name="exercise"
              defaultValue={String(data.exerciseNetCalories)}
              className="h-9 w-28 text-right"
            />
          </div>
          <MetaRow
            className="pt-1"
            items={[`每周约 ${data.weeklyWeightChangeKg > 0 ? '+' : ''}${data.weeklyWeightChangeKg} kg`]}
          />
        </div>
      </Card>

      {/* ---------- 结果 ---------- */}
      <Card className="p-4 lg:p-5">
        <CardHeader
          title="结果"
          badge={data.carbsClamped ? <Badge tone="danger">碳水 0</Badge> : null}
          action={
            <Link href="/body/profile" className="text-100 font-medium text-accent">
              档案
            </Link>
          }
        />
        <div className="grid grid-cols-3 gap-3">
          <NumberStat label="基础代谢" value={data.bmr} unit="千卡" size="sm" />
          <NumberStat label="总消耗" value={data.tdee} unit="千卡" size="sm" />
          <NumberStat label="每日目标" value={data.targetKcal} unit="千卡" size="sm" tone="kcal" />
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <NumberStat label="蛋白质" value={data.proteinG} unit="g" size="sm" tone="key" />
          <NumberStat label="脂肪" value={data.fatG} unit="g" size="sm" tone="kcal" />
          <NumberStat label="碳水" value={data.carbsG} unit="g" size="sm" tone="burn" />
        </div>
      </Card>

      <div className="sticky bottom-[var(--bottom-nav-h)] z-sticky lg:static lg:flex lg:justify-end">
        <Button type="submit" size="md" block className="lg:w-auto">
          重新计算
        </Button>
      </div>
    </form>
  );
}