'use client';

/**
 * 2D 肌肉热力图（规格 §5.4③、§16.4④、§4.10.2）
 *
 * ── 为什么必须有它 ────────────────────────────────────────────────
 *  低端机 / 软件渲染 / 省电模式下**不建 canvas**，但"这周练到哪儿了"这个信息
 *  不能因此消失。纯 SVG + CSS 变量着色，零 WebGL、可无障碍朗读。
 *  与 3D 版共用同一份 `VisualDataSet`（§5.4⑤），两种呈现说的是同一件事。
 *
 * ── 2026-10-23 人体图重做（从"椭圆拼图"换成真实解剖路径）────────────
 * 旧实现是用十几个 `<ellipse>` 摆出一个人形，用户反馈"太简陋、像一坨屎"—— 准确。
 * 椭圆只能表达"这一块大概在这个位置"，表达不了肌肉的形状、边界和体积感，
 * 而且胸肌画成两个圆、腹肌画成一根圆柱，完全不像人体。
 *
 * 现在换成**真实贝塞尔曲线的解剖路径**：
 *   · 正面 19 个肌群 / 86 段路径，背面 16 个肌群 / 68 段路径
 *   · 每块肌肉按 left/right 分别描边（左右胸、左右背阔肌是两段独立曲线）
 *   · 含头、颈、手、脚、踝等完整轮廓，不是只有几大块色斑
 *   · 路径数据来自 `react-native-body-highlighter` (MIT, ELABBASSI Hicham)，
 *     见 `data/body-muscles.json` 与 THIRD_PARTY 说明
 *
 * 坐标系：原库把正/背面拼在一张 1448×1448 画布上 ——
 *   正面 viewBox = `0 0 724 1448`，背面 viewBox = `724 0 724 1448`。
 * 这里直接用这两个 viewBox，不再自己算坐标。
 *
 * ── 着色策略（这是热力图能不能"读"出来的关键）─────────────────────
 *  ① 有训练的肌群 → `heatColor(load)` 暖色，透明度随负荷提高
 *  ② 没训练的肌群 → 中性灰底（`--c-line`），保持人体可辨认但不抢眼
 *  ③ 鼠标悬停 / 点击的肌群 → 描边加粗 + 提到最上层（SVG 没有 z-index，
 *     只能靠"后绘制即在上层"来保证描边不被相邻肌肉盖住）
 */

import * as React from 'react';
import { MUSCLE_LABELS, type MuscleId, type MuscleLoad, type VisualDataSet } from './types';
import bodyMuscles from './data/body-muscles.json';

interface MuscleMap2DProps {
  data: VisualDataSet;
  /** 是否显示正面（false 时显示背面） */
  side?: 'front' | 'back';
  /** 点击某块肌肉时的回调（用于联动"这块肌肉有哪些动作"） */
  onSelectMuscle?: (muscle: MuscleId) => void;
  className?: string;
}

/** 解剖库的 slug → 本项目的 MuscleId（对不上的直接不参与着色，但仍会画出来） */
const SLUG_TO_MUSCLE: Record<string, MuscleId> = {
  chest: 'chest',
  /**
   * ⚠️ 背部的映射是最容易错的一处。
   * 解剖库背面视图把背拆成 `upper-back`（背阔肌 + 大圆肌区域，y≈380-580）
   * 和 `lower-back`（竖脊肌，y≈580-630）两块；
   * 而本项目的数据里同时存在 `back`（泛指背部动作）和 `lats`（背阔肌）两个 key，
   * 实测同一周内 `back=7835kg`、`lats=2205kg` 都会出现。
   * 若只映射其中一个，另一个的负荷就无处显示 → 背部一大块永远是灰的。
   * 所以 `upper-back` 映射到 `lats`，再通过下面的 ALIASES 把 `back` 合进来。
   */
  'upper-back': 'lats',
  'lower-back': 'lower_back',
  trapezius: 'traps',
  deltoids: 'shoulders',
  biceps: 'biceps',
  triceps: 'triceps',
  forearm: 'forearms',
  abs: 'abs',
  obliques: 'obliques',
  gluteal: 'glutes',
  quadriceps: 'quads',
  hamstring: 'hamstrings',
  calves: 'calves',
  neck: 'neck',
};

/**
 * 同一片肌肉在数据里可能有多个 id（`back` / `lats` 都指背部主体）。
 * 取它们的**最大值**而不是相加：相加会让同一块肌肉的百分比虚高，
 * 而两者本来就是对同一片区域的两种命名。
 */
const ALIASES: Partial<Record<MuscleId, MuscleId[]>> = {
  lats: ['lats', 'back'],
  back: ['back', 'lats'],
};

interface PackedMuscle {
  slug: string;
  /**
   * 路径按方位分组。
   * ⚠️ 除了 left/right/front，原库对**头、头发**这类"不分成对的部位"用的是
   * `common` 键 —— 少了它头就画不出来，人体会变成"无头的躯干"。
   */
  path: { left?: string[]; right?: string[]; front?: string[]; common?: string[] };
}

const FRONT_DATA = (bodyMuscles as { front: PackedMuscle[] }).front;
const BACK_DATA = (bodyMuscles as { back: PackedMuscle[] }).back;

/** 正/背面各自的 viewBox（来自原库：同一张 1448×1448 画布切成左右两半） */
const VIEW_BOX = {
  front: '0 0 724 1448',
  back: '724 0 724 1448',
} as const;

export function MuscleMap2D({ data, side = 'front', onSelectMuscle, className }: MuscleMap2DProps) {
  /**
   * `active` = 鼠标悬停的肌群（预览，移开即消失）
   * `pinned` = 点击"钉住"的肌群（移开鼠标也保持，再点一次或点空白取消）
   *
   * 为什么要分两个状态：悬停是"扫一眼"，点击是"我要仔细看"。
   * 只有 hover 的话，鼠标移向下方详情面板时信息就消失了，根本没法读；
   * 只有 click 的话，鼠标扫过没有任何反馈，不像可交互。
   * 两者结合：悬停即时反馈，点击后可稳定查看。
   */
  const [active, setActive] = React.useState<MuscleId | null>(null);
  const [pinned, setPinned] = React.useState<MuscleId | null>(null);

  /** 详情面板显示谁：钉住的优先，否则显示悬停的 */
  const focused = pinned ?? active;

  // 肌群 → 负荷（后端只给了有训练的肌群，其余按 0 处理）
  const loadByMuscle = React.useMemo(() => {
    const map = new Map<MuscleId, MuscleLoad>();
    for (const item of data.muscleLoad) map.set(item.muscle, item);
    return map;
  }, [data.muscleLoad]);

  /**
   * 取某块肌肉的负荷（含背面别名合并）。
   * 返回 null 表示"这块肌肉没有训练数据"，用于决定画灰底还是上热色。
   */
  const loadOf = React.useCallback(
    (muscle: MuscleId | undefined): MuscleLoad | null => {
      if (!muscle) return null;
      const direct = loadByMuscle.get(muscle);
      const aliases = ALIASES[muscle];
      if (!aliases) return direct ?? null;
      // 别名取最大值：同一片区域两个 id 都可能有值
      let best = direct ?? null;
      for (const a of aliases) {
        const v = loadByMuscle.get(a);
        if (v && (!best || v.load > best.load)) best = v;
      }
      return best;
    },
    [loadByMuscle],
  );

  const source = side === 'front' ? FRONT_DATA : BACK_DATA;

  /**
   * 把"每块肌肉"摊平成"每条路径"，并带上着色所需的一切。
   *
   * 为什么要摊平：一块肌肉可能由多段路径拼成（左右胸各一段，
   * 腹肌更是多段碎片），渲染时是逐个 <path>，但它们共享同一个负荷与交互状态。
   */
  const shapes = React.useMemo(() => {
    const out: Array<{
      key: string;
      d: string;
      muscle: MuscleId | undefined;
      load: number;
      hasLoad: boolean;
    }> = [];

    for (const item of source) {
      const muscle = SLUG_TO_MUSCLE[item.slug];
      const load = loadOf(muscle);
      const segments = [
        ...(item.path.common ?? []),
        ...(item.path.left ?? []),
        ...(item.path.right ?? []),
        ...(item.path.front ?? []),
      ];
      segments.forEach((d, i) => {
        out.push({
          key: `${item.slug}-${i}`,
          d,
          muscle,
          load: load?.load ?? 0,
          hasLoad: load != null && load.load > 0,
        });
      });
    }

    /**
     * 排序：有负荷的排后面（SVG 后绘制者在最上层），
     * 这样暖色肌肉的描边不会被相邻的灰底肌肉盖住。
     * 再让当前 active 的最后画。
     */
    return out.sort((a, b) => {
      const rank = (s: typeof a) => (s.muscle === active ? 3 : s.hasLoad ? 2 : 1);
      return rank(a) - rank(b);
    });
  }, [source, loadOf, active]);

  /** 该侧实际有负荷的肌群（用于底部摘要），按负荷从高到低 */
  const trainedOnThisSide = React.useMemo(() => {
    const seen = new Map<MuscleId, MuscleLoad>();
    for (const item of source) {
      const muscle = SLUG_TO_MUSCLE[item.slug];
      if (!muscle || seen.has(muscle)) continue;
      const load = loadOf(muscle);
      if (load && load.load > 0) seen.set(muscle, load);
    }
    return [...seen.values()].sort((a, b) => b.load - a.load);
  }, [source, loadOf]);

  /** 当前聚焦肌群的负荷明细（用于下方详情面板） */
  const focusedLoad = focused ? loadOf(focused) : null;

  return (
    <div className={className}>
      <svg
        viewBox={VIEW_BOX[side]}
        className="mx-auto block h-auto w-full max-w-[230px]"
        /*
          ⚠️ 这里**不能**用 `role="img"`（2026-10-23 axe 检查发现的 serious 违规）。
          每块肌肉是 `role="button"` + `tabIndex=0` 的可聚焦元素，
          而 `role="img"` 在 ARIA 语义上是"叶子节点"，内部不允许有可交互后代 ——
          axe 的 nested-interactive 规则会直接判为 serious 违规，
          屏幕阅读器也可能把整块 SVG 当一张图吞掉，里面的按钮根本读不到。

          改成 `role="group"`：容器本身不是叶子，允许内部有按钮；
          再用 aria-label 给这组按钮一个可朗读的组名。
          这样既保留"这是一张人体负荷图"的语义，又让 16 个肌群按钮可以被逐个 Tab 到。
        */
        role="group"
        aria-label={`${side === 'front' ? '正面' : '背面'}肌肉训练负荷分布，可逐个查看各肌群`}
        /*
          点击 SVG 空白处（不是肌肉路径）时取消钉住。
          判断放在 svg 上、并检查 currentTarget === target：
          点在某个 path 上时 target 是 path，不会误触发。
        */
        onClick={(e) => {
          if (e.target === e.currentTarget) setPinned(null);
        }}
      >
        {/* 每一段解剖路径：灰底 + 热色叠加，靠 opacity 表达负荷强度 */}
        {shapes.map((shape) => {
          const isFocused =
            shape.muscle != null && (shape.muscle === pinned || shape.muscle === active);
          const clickable = shape.muscle != null;
          return (
            <path
              key={shape.key}
              d={shape.d}
              // 有负荷 → 热色；没有 → 中性灰底，保证人体轮廓永远可辨认
              fill={shape.hasLoad ? heatColor(shape.load) : 'var(--c-line)'}
              /*
                ⚠️ 透明度下限从 0.35 提到 0.62（2026-10-23 调整）。
                0.35 时 52% 负荷的腘绳肌只有 0.69 实，叠在浅色背景上几乎看不出颜色，
                用户读到的是"一整片淡蓝"，分不出 52% 和 30% 的差别。
                热力图的前提是**差异可读**，所以底色阶必须够实：
                0.62 起步 → 100% 时 1.0，中间留有可感知的梯度。
                未训练的部位降到 0.5，比有负荷的任一档都淡，层级依然清楚。
              */
              opacity={shape.hasLoad ? Math.min(0.62 + shape.load * 0.38, 1) : 0.5}
              /*
                悬停/钉住的高亮。
                ⚠️ 不能用 `outline`：SVG 元素加了 tabIndex 后，Chrome 会在点击时
                画一圈**黑色矩形**焦点框 —— 这正是用户反馈的"点击出现黑色矩形方框"。
                改用 `stroke` 描路径本身的轮廓，形状贴合肌肉，永远不会是方框。

                ⚠️ 也不能用深色描边（试过 2.5px 和 1.5px 的墨色）：
                压在红色股四头肌上会被读成"黑边红底"，像报错框而不是高亮。
                最终方案是**同色系加亮**：
                  · 描边用白色、0.85 不透明、1.5px —— 读作"边缘被光提亮了"
                  · 再加一层白色 drop-shadow，让这块肌肉从相邻肌肉里浮出来
                这样无论底下是红、蓝还是紫，高亮都是"变亮"而不是"被框住"。
              */
              stroke={isFocused ? '#ffffff' : 'transparent'}
              strokeWidth={isFocused ? 1.5 : 0}
              strokeOpacity={isFocused ? 0.85 : 1}
              strokeLinejoin="round"
              style={{
                cursor: clickable ? 'pointer' : 'default',
                transition: 'opacity 200ms ease-out, fill 200ms ease-out, stroke 160ms ease-out',
                // 白色外发光：从相邻肌肉里"浮"出来，替代深色描边的强调作用
                filter: isFocused ? 'drop-shadow(0 0 3px rgba(255,255,255,0.85))' : undefined,
                // 去掉鼠标点击时的黑色矩形焦点框（真正的焦点反馈由上面的描边承担）
                outline: 'none',
              }}
              onClick={() => shape.muscle && setPinned(pinned === shape.muscle ? null : shape.muscle)}
              onMouseEnter={() => shape.muscle && setActive(shape.muscle)}
              onMouseLeave={() => setActive(null)}
              role={clickable ? 'button' : undefined}
              tabIndex={clickable ? 0 : undefined}
              onFocus={() => shape.muscle && setActive(shape.muscle)}
              onBlur={() => setActive(null)}
              onKeyDown={
                clickable
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setPinned(pinned === shape.muscle ? null : (shape.muscle as MuscleId));
                      }
                      if (e.key === 'Escape') setPinned(null);
                    }
                  : undefined
              }
              aria-label={
                shape.muscle
                  ? `${MUSCLE_LABELS[shape.muscle]}${
                      shape.hasLoad ? `，负荷 ${Math.round(shape.load * 100)}%` : '，本周未训练'
                    }`
                  : undefined
              }
            />
          );
        })}
      </svg>

      {/*
        ── 详情面板（用户需求：点一下能看出"这是什么肌肉、练了什么、有什么动作"）──
        显示的优先级：钉住的 > 悬停的 > 提示语。
        面板高度固定预留，避免出现/消失时把下方内容顶得跳动。
      */}
      <div className="mt-3 min-h-[76px]">
        {focused ? (
          <div className="rounded-md border border-line-soft bg-canvas px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-100 font-medium text-ink">
                {MUSCLE_LABELS[focused]}
                {focusedLoad && focusedLoad.load > 0 ? (
                  <span className="ml-1.5 tnum text-75 font-normal text-ink-3">
                    负荷 {Math.round(focusedLoad.load * 100)}%
                    {focusedLoad.volumeKg > 0 ? ` · ${(focusedLoad.volumeKg / 1000).toFixed(1)} 吨` : ''}
                  </span>
                ) : (
                  <span className="ml-1.5 text-75 font-normal text-ink-3">本周未训练</span>
                )}
              </span>
              {pinned ? (
                <button
                  type="button"
                  onClick={() => setPinned(null)}
                  className="shrink-0 rounded-pill px-2 py-0.5 text-nano text-ink-3 hover:bg-canvas-2 hover:text-ink"
                >
                  收起
                </button>
              ) : null}
            </div>

            {focusedLoad?.exercises && focusedLoad.exercises.length > 0 ? (
              <ul className="mt-1.5 space-y-0.5">
                {focusedLoad.exercises.map((ex) => (
                  <li key={ex.name} className="flex items-baseline justify-between gap-2 text-75">
                    <span className="truncate text-ink-2">
                      {ex.name}
                      {!ex.primary ? <span className="ml-1 text-nano text-ink-3">协同</span> : null}
                    </span>
                    <span className="shrink-0 tnum text-ink-3">
                      {ex.sets} 组 · {(ex.volumeKg / 1000).toFixed(1)} 吨
                    </span>
                  </li>
                ))}
                {focusedLoad.exerciseCount && focusedLoad.exerciseCount > focusedLoad.exercises.length ? (
                  <li className="pt-0.5 text-nano text-ink-3">
                    另有 {focusedLoad.exerciseCount - focusedLoad.exercises.length} 个动作也练到这块
                  </li>
                ) : null}
              </ul>
            ) : (
              <p className="mt-1 text-75 text-ink-3">
                {focusedLoad && focusedLoad.load > 0
                  ? '这周练到了这块肌肉'
                  : '本周还没练到这块肌肉'}
              </p>
            )}

            {/* 规格 §4.10.2「点肌肉筛动作」的入口 */}
            <a
              href={`/workouts/new?muscle=${focused}`}
              className="mt-1.5 inline-block text-75 font-medium text-accent underline-offset-2 hover:underline"
              onClick={() => onSelectMuscle?.(focused)}
            >
              看这块肌肉有哪些动作 →
            </a>
          </div>
        ) : (
          <p className="pt-1 text-100 text-ink-3">
            {trainedOnThisSide.length > 0
              ? '点一下任意部位，可以看这块肌肉练了什么'
              : `${side === 'front' ? '正面' : '背面'}本周还没有训练记录`}
          </p>
        )}
      </div>

      {/* 摘要：一句话说清这侧练了什么（元信息一行串联，规格 §11.3 法则 #12） */}
      {trainedOnThisSide.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-75 text-ink-3">
          <span>本周练到：</span>
          {trainedOnThisSide.map((item) => (
            <span key={item.muscle} className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: heatColor(item.load) }}
              />
              {MUSCLE_LABELS[item.muscle]}
              <span className="tnum text-ink-2">{Math.round(item.load * 100)}%</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 负荷 → 颜色。
 *
 * ── 为什么从 4 档改成"色相插值"（2026-10-23）───────────────────────
 * 原来只有 4 个硬档位（0.3 / 0.6 / 0.85），实测出了问题：
 * 腘绳肌 52% 和小腿 30% 都落在 0.3~0.6 之间 → **同一个蓝色**，
 * 而背 38% 也在这个区间 → 三块肌肉看着一模一样，
 * 可它们实际差了一倍多的训练量。热力图连"谁练得多"都读不出来，就失去意义了。
 *
 * 现在改成在色相上**连续插值**：
 *   紫（几乎没练）→ 蓝（练了一些）→ 青（中等）→ 琥珀（练得多）→ 红（练到位）
 * 这样 30% / 38% / 52% 会呈现三种明显不同的颜色，梯度是连续可读的。
 *
 * 用 OKLCH 插值而不是 sRGB：直接插 rgb 在蓝→琥珀之间会经过一段发灰的浑浊色，
 * OKLCH 的亮度通道是感知均匀的，过渡始终干净。
 * 但仍要保证两个端点用的是**设计系统里已有的语义色**，
 * 这样热力图与「负荷比」那张卡的配色语义一致，用户不用学第二套。
 */
export function heatColor(load: number): string {
  const v = Math.min(Math.max(load, 0), 1);
  /**
   * ⚠️ 必须用 `in oklab`，不能用 `in oklch`（2026-10-23 实测修正）。
   *
   * 这张图的语义是「颜色越暖 = 练得越多」，所以色序必须是
   * 紫 → 蓝 → 琥珀 → 红 这样**单调变暖**。
   *
   * 最初用了 `oklch`（按色相插值），结果 52% 的腘绳肌渲染成了**绿色** ——
   * 因为蓝(hue≈264)到琥珀(hue≈70)按最短色相路径插值，中间会经过绿(hue≈140)。
   * 绿色在本项目的语义里是「摄入」，出现在热力图上完全讲不通，
   * 而且绿不属于"暖"，直接破坏了"越暖越多"的读图前提。
   *
   * `oklab` 是直角坐标插值（不绕色相），蓝 → 琥珀会经过**中性灰蓝**，
   * 不会串到绿色。代价是中间段饱和度略低，但这恰好符合"中等负荷"的观感。
   *
   * 阈值为什么这样分：实测 90%（臀）原本落在"青→琥珀"段、渲染成橙棕，
   * 而用户对"练爆了"的直觉是**红**。所以把红色段前移到 0.72，
   * 让 ≥80% 一律读作明确的红。
   *
   * 浏览器不支持 `color-mix()`（Chrome 111 以下）时，
   * 会退化成第一个参数的颜色 —— 不会空白，只是梯度变平。
   */
  if (v < 0.15) return 'var(--c-key)';
  if (v < 0.35) {
    // 紫 → 蓝
    const t = Math.round(((v - 0.15) / 0.2) * 100);
    return `color-mix(in oklab, var(--c-burn) ${t}%, var(--c-key))`;
  }
  if (v < 0.55) {
    // 蓝 → 琥珀（oklab 下经过中性灰，不会串绿）
    const t = Math.round(((v - 0.35) / 0.2) * 100);
    return `color-mix(in oklab, var(--c-kcal) ${t}%, var(--c-burn))`;
  }
  if (v < 0.72) {
    // 琥珀 → 橙红（继续加暖，但不跳到纯红，给 0.72 以上的"红"留出区分度）
    const t = Math.round(((v - 0.55) / 0.17) * 45);
    return `color-mix(in oklab, var(--c-danger) ${t}%, var(--c-kcal))`;
  }
  // 琥珀 → 红（跨度 0.28，让红得透彻）
  const t = Math.round(((v - 0.72) / 0.28) * 100);
  return `color-mix(in oklab, var(--c-danger) ${t}%, var(--c-kcal))`;
}
