'use client';

/**
 * 组数据 · 动作分组 + 圈选联动（规格 §3.1 A2 / §11.3）
 *
 * ## 2026-11 改版（v3）：从「图表 + 7 列表格」改成「按动作分组的填充式组行」
 *
 * 改版前这一块在 394px 上的实测问题：
 *
 *  ① **图表的 X 轴标签挤成一团**。`CartesianChart` 拿到的 labels 是
 *     `sets.map(s => s.label)` —— 16 组的 label 里只有 5 个不同的动作名，
 *     于是轴下渲成「杠铃深蹲 腿举 #1 罗马尼亚硬拉 卷腹 站姿提踵 #3」，
 *     互相叠字、读不出任何东西。
 *  ② **7 列表格必须横向滚动**。动作 / 组 / 重量 / 次数 / RIR / 容量 / 1RM，
 *     394px 放不下，`overflow-x-auto` 把最后两列推到屏幕外 —— 而「容量」与
 *     「1RM」恰恰是用户最想对比的两个数。
 *  ③ **两个 range 滑块占了将近 100px 高**，比数据本身还高。
 *
 * ## 现在的结构（对应改版原型 ⑥ 记录详情）
 *
 * 每个动作一个分组标题（动作名 + N 组 + 该动作容量），组行是**填充式弹道条**：
 * 背景填充比例 = 该组容量 / 本次最大组容量，一眼看出哪几组是重头。
 * 一行读完「组号 · 重量 × 次数 · RIR」，没有横向滚动。
 *
 * 圈选能力**保留但不占地方**：桌面端（≥lg）仍然显示图表 + 两个滑块，
 * 移动端改用「点组行切换选中」—— 同一个 state，键盘 Enter/Space 可操作。
 * 这是把"拖拽是唯一入口"的历史问题一并解决，而不是简单删掉功能。
 */

import * as React from 'react';
import { RotateCcw } from 'lucide-react';
import { Badge, Button, Card, CardHeader, MetaRow, cn } from '@ash/ui';
import { CartesianChart, type ChartSeries } from '@/features/charts';

export interface FlattenedSet {
  label: string;
  exerciseName: string;
  setIndex: number;
  weightKg: number | null;
  reps: number | null;
  rir: number | null;
  isWarmup: boolean;
  volumeKg: number;
  oneRm: number | null;
}

/** 按动作把扁平的组列表切成一段一段（保持原始顺序，同一动作只出现一次） */
function groupByExercise(sets: FlattenedSet[]): Array<{
  name: string;
  sets: Array<FlattenedSet & { flatIndex: number }>;
  volumeKg: number;
}> {
  const order: string[] = [];
  const buckets = new Map<string, Array<FlattenedSet & { flatIndex: number }>>();

  sets.forEach((set, flatIndex) => {
    let bucket = buckets.get(set.exerciseName);
    if (!bucket) {
      bucket = [];
      buckets.set(set.exerciseName, bucket);
      order.push(set.exerciseName);
    }
    bucket.push({ ...set, flatIndex });
  });

  return order.map((name) => {
    const list = buckets.get(name) ?? [];
    return {
      name,
      sets: list,
      /* 只算非热身组的容量：热身不算训练量，混进去会让数字虚高 */
      volumeKg: list.reduce((sum, s) => (s.isWarmup ? sum : sum + s.volumeKg), 0),
    };
  });
}

export function WorkoutSetsPanel({ sets, volumeKg }: { sets: FlattenedSet[]; volumeKg: number }) {
  const [range, setRange] = React.useState<{ startIndex: number; endIndex: number }>({
    startIndex: 0,
    endIndex: Math.max(0, sets.length - 1),
  });

  const chartSeries = React.useMemo<ChartSeries[]>(
    () => [
      {
        key: 'volumeKg',
        label: '组容量',
        kind: 'bar',
        color: 'var(--c-ink)',
        unit: ' kg',
        format: (value) => Math.round(value).toLocaleString('zh-CN'),
        values: sets.map((set) => set.volumeKg),
      },
      {
        key: 'weightKg',
        label: '重量',
        kind: 'line',
        color: 'var(--c-ink-3)',
        unit: ' kg',
        format: (value) => String(Math.round(value * 10) / 10),
        dots: sets.length <= 30,
        values: sets.map((set) => set.weightKg),
      },
    ],
    [sets],
  );

  const groups = React.useMemo(() => groupByExercise(sets), [sets]);

  /** 填充条基准：本次所有组里最大的组容量。0 时不做除法（全是自重动作） */
  const maxSetVolume = React.useMemo(
    () => sets.reduce((max, set) => Math.max(max, set.volumeKg), 0),
    [sets],
  );

  if (sets.length === 0) {
    return (
      <Card>
        <CardHeader title="组数据" />
      </Card>
    );
  }

  const inRange = (index: number) => index >= range.startIndex && index <= range.endIndex;

  /** 起点后移时把终点一起推走，永远保持 start ≤ end */
  const moveStart = (next: number) => {
    const start = Math.min(Math.max(next, 0), sets.length - 1);
    setRange((current) => ({ startIndex: start, endIndex: Math.max(start, current.endIndex) }));
  };
  const moveEnd = (next: number) => {
    const end = Math.min(Math.max(next, 0), sets.length - 1);
    setRange((current) => ({ startIndex: Math.min(current.startIndex, end), endIndex: end }));
  };

  /** 移动端：点一行把圈选收窄到这一组（再点一次恢复全部） */
  const tapSet = (index: number) => {
    if (range.startIndex === index && range.endIndex === index) {
      setRange({ startIndex: 0, endIndex: sets.length - 1 });
      return;
    }
    setRange({ startIndex: index, endIndex: index });
  };

  const workingSets = sets.filter((set) => !set.isWarmup).length;

  return (
    <Card>
      <CardHeader
        title="组数据"
        description={`${sets.length} 组 · ${groups.length} 个动作`}
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setRange({ startIndex: 0, endIndex: sets.length - 1 })}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            重置
          </Button>
        }
      />

      {/*
        ---------- 桌面端才显示图表与滑块 ----------
        移动端把这块整段隐藏，理由见文件头 ①②③。
        用 `hidden lg:block` 而不是条件渲染：这个组件在服务端也会渲染，
        条件渲染会让 hydration 前后结构不一致。
      */}
      <div className="hidden lg:block">
        <CartesianChart
          height={240}
          /* 标签改成"动作 #组号"，避免同名动作连续渲染成一串重复文字 */
          labels={sets.map((set) => `${set.exerciseName} #${set.setIndex}`)}
          series={chartSeries}
          highlightRange={[range.startIndex, range.endIndex]}
          summary={`这次训练的组数据，共 ${sets.length} 组，组容量柱状与重量折线，当前圈选第 ${
            range.startIndex + 1
          } 到第 ${range.endIndex + 1} 组`}
        />

        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-75 text-ink-3">
            <span>
              圈选起始：第 <span className="tnum font-medium text-ink">{range.startIndex + 1}</span>{' '}
              组
            </span>
            <input
              type="range"
              min={1}
              max={sets.length}
              step={1}
              value={range.startIndex + 1}
              onChange={(event) => moveStart(Number(event.target.value) - 1)}
              aria-label="圈选起始组"
              className="min-h-tap w-full accent-key"
            />
          </label>
          <label className="flex flex-col gap-1 text-75 text-ink-3">
            <span>
              圈选结束：第 <span className="tnum font-medium text-ink">{range.endIndex + 1}</span> 组
            </span>
            <input
              type="range"
              min={1}
              max={sets.length}
              step={1}
              value={range.endIndex + 1}
              onChange={(event) => moveEnd(Number(event.target.value) - 1)}
              aria-label="圈选结束组"
              className="min-h-tap w-full accent-key"
            />
          </label>
        </div>
      </div>

      <MetaRow
        className="mt-1 lg:mt-3"
        items={[
          `共 ${sets.length} 组`,
          `有效 ${workingSets} 组`,
          `圈选 ${range.endIndex - range.startIndex + 1} 组`,
          `容量 ${volumeKg.toLocaleString('zh-CN')} kg`,
        ]}
      />

      {/* ---------- 按动作分组的填充式组行（两端都显示） ---------- */}
      <div className="mt-2">
        {groups.map((group) => (
          <div key={group.name} className="border-t border-line-soft py-2.5 first:border-t-0">
            <div className="flex items-baseline justify-between gap-2">
              <b className="text-100 font-semibold text-ink">{group.name}</b>
              <span className="tnum text-nano font-semibold text-ink-3">
                {group.sets.length} 组
                {group.volumeKg > 0 ? ` · ${group.volumeKg.toLocaleString('zh-CN')} kg` : ''}
              </span>
            </div>

            <div className="mt-1">
              {group.sets.map((set) => {
                const ratio =
                  maxSetVolume > 0 ? Math.min(set.volumeKg / maxSetVolume, 1) : 0;
                const selected = inRange(set.flatIndex);
                return (
                  <button
                    key={`${set.exerciseName}-${set.setIndex}-${set.flatIndex}`}
                    type="button"
                    onClick={() => tapSet(set.flatIndex)}
                    aria-pressed={selected}
                    className={cn(
                      'wk-setrow w-full text-left transition-opacity duration-fast',
                      /* 圈选外的组降透明度：一眼看到"当前圈的是哪几组" */
                      selected ? '' : 'opacity-45',
                    )}
                    data-warmup={set.isWarmup ? 'true' : 'false'}
                  >
                    {/*
                      填充条必须是**绝对定位**（见 `.wk-setfill`）。
                      它是 grid 的第一个子元素，若参与网格会占掉第 1 格 ——
                      序号被挤到第 2 格、重量到第 3 格，RIR 就掉到第二行去了。
                      第一版实测就是这样：每行 RIR 单独占一行，行高翻倍。
                    */}
                    {ratio > 0 ? (
                      <span
                        aria-hidden
                        className="wk-setfill"
                        style={{ width: `${Math.max(ratio * 100, 8)}%` }}
                      />
                    ) : null}
                    {/*
                      三栏 grid（列定义见 `workouts.css` 的 `.wk-setrow`）：
                      序号 / 重量×次数 / RIR。

                      ⚠️ 热身徽标**不能占新的网格格**：`.wk-setrow` 只有 3 列，
                      多出第 4 个子元素会掉到第二行网格里，整行被撑成两行高
                      （第一版实测：序号「1」和「热身」标签各占一行）。
                      所以热身组的标记改成把序号换成「热」字，位置不变。
                    */}
                    <span className="wk-setidx" data-warmup={set.isWarmup ? 'true' : 'false'}>
                      {set.isWarmup ? '热' : set.setIndex}
                    </span>
                    <span className="wk-setload">
                      {set.weightKg != null && set.weightKg > 0 ? (
                        <>
                          <b>{set.weightKg}</b> kg
                        </>
                      ) : (
                        <b>自重</b>
                      )}
                      {set.reps != null ? <> × {set.reps}</> : null}
                    </span>
                    {set.rir != null ? <span className="wk-setrir">RIR {set.rir}</span> : <span />}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
