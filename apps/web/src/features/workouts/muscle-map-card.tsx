'use client';

/**
 * 本周肌肉训练图（今日 / 运动 两页共用的外壳卡）
 * ============================================================================
 * 2026-10-30 重建。之前「本周练到哪儿了」这张卡被误删了 —— 当时用户要删的是
 * 「杠铃/哑铃那个小卡片区域」，我把整张卡（连同人体图）一起删了。
 * `MuscleMap2D` 组件本体一直在 `packages/three/src/MuscleMap2D.tsx` 里，
 * 只是没有任何页面再引用它，所以界面上就"消失"了。
 *
 * ── 分工（别再往这里塞详情逻辑）────────────────────────────────────────
 * 人体图、点击钉住、详情面板（这块肌肉练了什么 / 哪些动作 / 几组 / 主练还是协同）、
 * 以及底部"本周练到：胸 82% 肱三 41%…"的摘要行，**全部由 `MuscleMap2D` 自己做**。
 * 这里只负责三件事：
 *   ① 卡片的标题与入口链接
 *   ② 正/背面切换（组件本身没有切换器，它是纯受控的 `side` prop）
 *   ③ 把服务端取到的原始负荷数据归一化成 `VisualDataSet`
 *
 * 一开始我在右侧又写了一套详情面板和排行 —— 那是重复实现，已经删掉。
 * 单点真相：详情的口径只在 `MuscleMap2D` 一处。
 */

import * as React from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Card, CardHeader, cn } from '@ash/ui';
import { BeadSegmented } from '@/features/controls/bead-segmented';
/* ⚠️ 三个 import 路径都不能换成 `@ash/three` 根入口。
   · 根入口（index.ts）会把整个增强层的纯逻辑模块（food-gaps / macro-arcs /
     load-surface…）一起拉进页面 chunk —— 实测这一条就让首屏多 80KB gzip。
   · `@ash/three/client` 更糟：顶层静态 import 了 `DumbbellProgress3D` /
     `CameraRelay3D` 等 3D 组件，会把 three.js + R3F（约 600KB）拖进来。
   所以走三个专用子路径：types（纯类型 + 归一化）/ muscle-map（零 WebGL 的 SVG）。 */
import {
  MUSCLE_LABELS,
  emptyVisualDataSet,
  normalizeMuscleLoad,
  type MuscleId,
  type VisualDataSet,
} from '@ash/three/types';
import { MuscleMap2D } from '@ash/three/muscle-map';

/** `getMuscleLoad()` 的返回形状（服务端原样传过来） */
export interface RawMuscleLoad {
  muscle: string;
  volumeKg: number;
  exercises?: Array<{ name: string; volumeKg: number; sets: number; primary: boolean }>;
  exerciseCount?: number;
}

const MUSCLE_SET = new Set(Object.keys(MUSCLE_LABELS));

/** 原始行 → `VisualDataSet`：只保留本项目认识的 muscle id，再交给统一的归一化函数 */
export function toVisualData(raw: RawMuscleLoad[]): VisualDataSet {
  const known = raw.filter((item) => MUSCLE_SET.has(item.muscle));
  return {
    ...emptyVisualDataSet(),
    muscleLoad: normalizeMuscleLoad(
      known.map((item) => ({
        muscle: item.muscle as MuscleId,
        volumeKg: item.volumeKg,
        exercises: item.exercises,
        exerciseCount: item.exerciseCount,
      })),
    ),
  };
}

/** 正/背面切换：分段控件（44px 触摸目标，`aria-pressed` 表达状态）
 *
 * 2026-10-30 · 批次 C：换成带珠的轨道（E51/E59）。原来选中是 `bg-ink` 反白，
 * 属于"换颜色"；珠滑过去才是底栏那套语言。`noEcho` 因为控件小、在卡片头部，
 * 拖尾会糊到标题上。 */
function SideSwitch({
  side,
  onChange,
}: {
  side: 'front' | 'back';
  onChange: (s: 'front' | 'back') => void;
}) {
  return (
    <BeadSegmented
      ariaLabel="切换正面 / 背面"
      width="fit"
      noEcho
      value={side}
      onChange={onChange}
      options={[
        { value: 'front', label: '正面' },
        { value: 'back', label: '背面' },
      ]}
    />
  );
}

export function MuscleMapCard({
  loads,
  title = '本周练到哪儿了',
  moreHref,
  className,
}: {
  loads: RawMuscleLoad[];
  title?: string;
  /** 右上角入口链接的目标 */
  moreHref?: string;
  className?: string;
}) {
  const data = React.useMemo(() => toVisualData(loads), [loads]);
  const [side, setSide] = React.useState<'front' | 'back'>('front');

  return (
    <Card className={cn('p-4 lg:p-5', className)}>
      {/* CardHeader 的 action 槽放切换器：标题与控件同一行，手机上也放得下 */}
      <CardHeader title={title} action={<SideSwitch side={side} onChange={setSide} />} />

      <MuscleMap2D data={data} side={side} />

      {moreHref ? (
        <Link
          href={moreHref}
          className="mt-2 inline-flex min-h-tap items-center gap-0.5 text-100 font-medium text-accent"
        >
          去运动页看全部记录
          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
        </Link>
      ) : null}
    </Card>
  );
}
