'use client';

/**
 * BMI 计算器（2026-10-29 改版 · 模板 D）
 *
 * 输入 4 项 + 结果卡：BMI 数值 / 分级 / 刻度假 / 健康体重区间 / 腰臀比。
 * 分级与区间全部调 packages/core（classifyBmi / healthyWeightRange / waistHipRatio）。
 * 解释性段落已按总纲 §5 删除。
 */

import * as React from 'react';
import { Badge, Card, CardHeader, NumberInput, NumberStat, type BadgeTone } from '@ash/ui';
import { BeadSegmented } from '@/features/controls/bead-segmented';
import { classifyBmi, healthyWeightRange, waistHipRatio } from '@ash/core/body/index';
import type { BmiResult, BmiStandard } from '@ash/core/body/index';
import { Row } from './form-row';

const STANDARDS: Array<{ value: BmiStandard; label: string }> = [
  { value: 'cn', label: '中国标准' },
  { value: 'who', label: 'WHO 标准' },
];

const SCALE_MIN = 15;
const SCALE_MAX = 35;

/** BMI 分级语义色 → Badge 配色 */
function badgeTone(tone: BmiResult['tone']): BadgeTone {
  switch (tone) {
    case 'success':
      return 'intake';
    case 'warning':
      return 'kcal';
    case 'danger':
      return 'danger';
    default:
      return 'burn';
  }
}

/** 分级色（刻度段与标记点） */
function segmentColor(tone: BmiResult['tone']): string {
  switch (tone) {
    case 'success':
      return 'var(--c-intake)';
    case 'warning':
      return 'var(--c-kcal)';
    case 'danger':
      return 'var(--c-danger)';
    default:
      return 'var(--c-burn)';
  }
}

export function BmiCalculator({
  initial,
}: {
  initial: { weightKg: number | null; heightCm: number | null };
}) {
  const [weightKg, setWeightKg] = React.useState(initial.weightKg != null ? String(initial.weightKg) : '');
  const [heightCm, setHeightCm] = React.useState(initial.heightCm != null ? String(initial.heightCm) : '');
  const [standard, setStandard] = React.useState<BmiStandard>('cn');
  const [waistCm, setWaistCm] = React.useState('');
  const [hipCm, setHipCm] = React.useState('');

  const num = (value: string): number | null => {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const weight = num(weightKg);
  const height = num(heightCm);
  const waist = num(waistCm);
  const hip = num(hipCm);

  const result = weight != null && height != null ? classifyBmi(weight, height, standard) : null;
  const range = height != null ? healthyWeightRange(height, standard) : null;
  const whr = waist != null && hip != null ? waistHipRatio(waist, hip) : null;

  // 刻度：按分级阈值把 [15, 35] 切成 4 段（宽度与阈值区间成正比）
  const boundaries = standard === 'cn' ? [SCALE_MIN, 18.5, 24, 28, SCALE_MAX] : [SCALE_MIN, 18.5, 25, 30, SCALE_MAX];
  const tones: BmiResult['tone'][] = ['info', 'success', 'warning', 'danger'];
  const segments = boundaries.slice(0, -1).map((start, index) => ({
    start,
    end: boundaries[index + 1]!,
    tone: tones[index]!,
    widthPct: ((boundaries[index + 1]! - start) / (SCALE_MAX - SCALE_MIN)) * 100,
  }));

  const markerPct =
    result != null
      ? Math.min(Math.max(((result.value - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)) * 100, 0), 100)
      : null;

  return (
    <div className="space-y-3 lg:space-y-4">
      <Card>
        <CardHeader
          title="输入"
          action={
            <BeadSegmented
              options={STANDARDS}
              value={standard}
              onChange={setStandard}
              ariaLabel="分级标准"
              width="fit"
              noEcho
            />
          }
        />
        <div>
          <Row label="体重">
            <NumberInput value={weightKg} onChange={(e) => setWeightKg(e.target.value)} />
          </Row>
          <Row label="身高">
            <NumberInput value={heightCm} onChange={(e) => setHeightCm(e.target.value)} />
          </Row>
          <Row label="腰围">
            <NumberInput value={waistCm} onChange={(e) => setWaistCm(e.target.value)} />
          </Row>
          <Row label="臀围">
            <NumberInput value={hipCm} onChange={(e) => setHipCm(e.target.value)} />
          </Row>
        </div>
      </Card>

      {result ? (
        <Card>
          <CardHeader title="结果" action={<Badge tone={badgeTone(result.tone)}>{result.label}</Badge>} />
          <div className="flex items-baseline gap-2">
            <span className="tnum text-num font-semibold leading-none tracking-tight text-ink">
              {result.value}
            </span>
            <span className="text-100 text-ink-3">kg/m²</span>
          </div>

          {/* 刻度假：4 段分级 + 当前位置 */}
          <div className="relative mt-5">
            <div className="flex h-2 overflow-hidden rounded-pill">
              {segments.map((segment) => (
                <span
                  key={segment.start}
                  style={{ width: `${segment.widthPct}%`, background: segmentColor(segment.tone) }}
                  className="h-full opacity-45 last:rounded-r-pill first:rounded-l-pill"
                />
              ))}
            </div>
            {markerPct != null ? (
              <span
                aria-hidden
                className="absolute -top-1 h-4 w-1 -translate-x-1/2 rounded-pill bg-ink shadow-1"
                style={{ left: `${markerPct}%` }}
              />
            ) : null}
            <div className="mt-2 flex justify-between tnum text-75 text-ink-3">
              {boundaries.map((value) => (
                <span key={value}>{value}</span>
              ))}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4">
            <NumberStat
              label="健康体重"
              value={range ? `${range.minKg}–${range.maxKg}` : '--'}
              unit="kg"
              size="sm"
              tone="intake"
            />
            <NumberStat
              label="腰臀比"
              value={whr != null ? whr.toFixed(2) : '--'}
              size="sm"
              tone={whr != null && whr >= 0.9 ? 'danger' : 'ink'}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}