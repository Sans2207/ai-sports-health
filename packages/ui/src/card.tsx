/**
 * Card（规格 §11.3 法则 #2：一切信息装进卡片，卡内再分区）
 *
 * 卡片三件套：白底 + --r-lg(20) + --sp-4(16) 内边距 + 12px 卡间距。
 * 深色卡片用 <NarrativeCard>，只允许出现在 3 个白名单位置（§11.1）。
 *
 * ── 2026-10-19 视觉重构 ────────────────────────────────────────────
 * 三条改动，都刻意"轻"：
 *  ① 卡片顶部加一道**极细的内缘高光**（before 伪元素）：
 *     纯色卡面在浅色底上会"贴住"，一道 1px 亮线立刻分出材质层级。
 *  ② 新增 `interactive` 变体（可点卡片）：hover 抬起 2px + 阴影升一级。
 *     静态信息卡不加，否则整页都在晃（那是廉价感的来源）。
 *  ③ 新增 `flat`（卡内嵌套用）与 `tone`（按语义着色左侧脊）。
 */

import * as React from 'react';
import { cn } from './lib/cn.ts';

/* ------------------------------------------------------------------ */
/* Card                                                               */
/* ------------------------------------------------------------------ */

/**
 * 材质档（方案 v3.4 §2.2 的 M0–M2；M3=玻璃不在此列，它是 `.lg*` / `.glass-scope` 的事）
 *
 *  · `m0` 平：无阴影，只有 1px 发丝边。给"贴在台面上"的面用（列表行、嵌入块）。
 *  · `m1` 浮：**当前观感**，也就是默认值。它**不加任何类** —— 现有 200+ 处用法
 *         的 DOM 因此逐字节不变（批次 0 的「像素完全一致」基线不能被这一手破掉）。
 *  · `m2` 主：内发光 + 边缘色散 + `--sh-2`。给"一屏一个"的 Hero 卡。
 *
 * ⚠️ 在 `.glass-scope` 里（`(app)` 布局）卡片本来就是 M3 玻璃，材质档按层叠
 * 优先级**不生效**（M3 > M2 > M1）。这是设计意图，不要去提特异度抢赢它。
 */
export type CardMaterial = 'm0' | 'm1' | 'm2';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 可点/可交互卡片：hover 抬起（只用于真的能点的卡片） */
  interactive?: boolean;
  /** 卡内嵌套：去掉阴影，只用极浅底色（避免"卡中卡"叠出脏灰） */
  flat?: boolean;
  /** 语义色脊（左侧 3px 竖条），用于"这是哪一类数据"的快速识别 */
  tone?: 'intake' | 'burn' | 'key' | 'kcal' | 'danger' | 'brand';
  /** 内容是否紧凑（列表类卡片用） */
  dense?: boolean;
  /** 材质档，默认 'm1' = 现状。`flat` 优先于本档（嵌套卡不该有层级）。 */
  material?: CardMaterial;
}

const TONE_BAR: Record<NonNullable<CardProps['tone']>, string> = {
  intake: 'before:bg-intake',
  burn: 'before:bg-burn',
  key: 'before:bg-key',
  kcal: 'before:bg-kcal',
  danger: 'before:bg-danger',
  brand: 'before:bg-brand',
};

export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, interactive = false, flat = false, tone, dense = false, material = 'm1', ...props }, ref) => {
    /*
      材质档只在"非嵌套卡"上生效：`flat` 的语义就是"卡中卡，不要层级"，
      两者同时给会互相打架（flat 说要没阴影，m2 说要 --sh-2）。flat 优先。
    */
    const tier: CardMaterial | null = flat ? null : material;
    return (
      <div
        ref={ref}
        className={cn(
          'relative rounded-lg',
          /*
            ⚠️ `ash-card` / `ash-card--flat` 是**稳定钩子类**，不要删、不要改名。
            它们不携带任何观感，只提供一个可靠的 CSS 入口 ——
            全局的「液态玻璃卡片」样式（globals.css 里的 `.glass-scope .ash-card`）
            靠它选中卡片。用别人的工具类（`bg-card` / `shadow-1`）当钩子是不行的：
            那些类哪天被换掉，玻璃就会安静地失效，而且没有任何报错。
          */
          'ash-card',
          flat && 'ash-card--flat',
          /* 材质档（material.css）：m1 是默认且**不产类**，保证默认零变化。
             m2 的阴影/内发光由 `.fx-m2` 一条规则写全（box-shadow 是整条替换）。 */
          tier === 'm0' && 'fx-elev-0 fx-hairline',
          tier === 'm2' && 'fx-m2 fx-surface',
          flat ? 'bg-card-2 shadow-none' : 'bg-card',
          // m1：保留现有的 shadow-1；m0 无阴影、m2 由 .fx-m2 自带 --sh-2
          tier === 'm1' && 'shadow-1',
          dense ? 'p-3' : 'p-4',
          /*
            ── 2026-10-30（材质层 E）：删掉原先这里那道 `before:` 白渐变顶线 ──
            原来卡片顶边有**两条**白线：
              ① `glass-edge` 的 `inset 0 1px 0 rgba(255,255,255,.75)`（全宽、贴边）
              ② `before:` 伪元素的 `via-white/70`（左右各缩 12px、两端淡出）
            同一视觉目的写了两遍，叠起来反而把顶边糊成一条 2px 的"发毛亮边"，
            在亮色主题的白卡上尤其明显（方案 §2.4：亮色面只该有一条真正的边）。
            保留 ①：它是令牌化的边缘光，暗色主题会自己换成 α.075，且卡在玻璃作用域里
            与 `.glass-scope .ash-card` 用的是同一套语言。
            删掉 ②：它不可令牌化、两端淡出还会在窄屏上与 ① 错位。
          */
          // 液态玻璃的"边缘光"：上亮下暗的一圈内阴影 → 读作"有厚度的实体玻璃"。
          // ⚠️ 卡片**不用** backdrop-filter：全站几十张卡，逐个加会拖死滚动帧率。
          // 只借液态玻璃的"边缘光"这一层，成本几乎为零（不创建合成层）。
          // m2 不用它：`.glass-edge.glass-edge`(0,2,0) 会把 `.fx-m2` 的 --sh-2 盖成 --sh-1。
          tier === 'm1' && 'glass-edge',
          tone &&
            cn(
              'after:absolute after:left-0 after:top-4 after:h-[calc(100%-2rem)] after:w-[3px] after:rounded-pill after:content-[""]',
              TONE_BAR[tone],
            ),
          // 可点卡片：抬起 + 品牌色外发光（`edge-glow` 只动 shadow，不扩尺寸 → 不重排）
          interactive && 'lift edge-glow cursor-pointer',
          className,
        )}
        {...props}
      />
    );
  },
);
Card.displayName = 'Card';

/* ------------------------------------------------------------------ */
/* CardHeader                                                         */
/* ------------------------------------------------------------------ */

export interface CardHeaderProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  /** 标题前的图标/色点 */
  leading?: React.ReactNode;
  /** 标题右侧的极小徽标（如"N 条""新"） */
  badge?: React.ReactNode;
  /**
   * 标题的语义层级，默认 2。
   *
   * 为什么默认是 2 而不是 3：页面结构是「一个 h1（页面主标题）→ 若干张卡片」，
   * 卡片标题就是第二级。原来写死 h3 会让层级从 h1 直接跳到 h3，
   * axe 的 heading-order 规则判为违规，屏幕阅读器用户按标题跳读时也会困惑
   * （"这里缺了一级"）。
   * 只有确实嵌套在有 h2 的小节里的卡片才需要传 3。
   */
  headingLevel?: 2 | 3 | 4;
}

export function CardHeader({
  title,
  description,
  action,
  className,
  leading,
  badge,
  headingLevel = 2,
}: CardHeaderProps) {
  const Heading = `h${headingLevel}` as 'h2' | 'h3' | 'h4';
  return (
    <div className={cn('mb-3 flex items-start justify-between gap-3', className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {leading ? <div className="mt-0.5 shrink-0">{leading}</div> : null}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Heading className="text-300 font-semibold tracking-title text-ink">{title}</Heading>
            {badge}
          </div>
          {description ? <p className="mt-0.5 text-100 leading-snug text-ink-3">{description}</p> : null}
        </div>
      </div>
      {/*
        action 槽里放的都是「全部 / 详情 / 曲线 / 档案」这类纯文字链接。
        ⚠️ 2026-10-31 实测：它们原本只有 **26×16**，达不到 WCAG 2.5.8 AA 要求的
        24×24 触控目标。给槽位一个 min-h-6 + 居中：链接自身样式一个字都不改
        （hover 态与字重由调用方决定），视觉上看不出区别，可点区域变成 26×24 起步。
        改在槽位而不是改链接，是为了让**以后新加的 action 自动合规**。 */}
      {action ? (
        <div className="flex shrink-0 items-center [&>*]:inline-flex [&>*]:min-h-[24px] [&>*]:items-center">
          {action}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* NarrativeCard（叙事表面）                                            */
/* ------------------------------------------------------------------ */

export interface NarrativeCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * 光斑浓度。首页主卡传 'rich'（光斑 + 精密网格），
   * 次要叙事卡传 'calm'（只有同色柔光，不抢戏）。
   */
  glow?: 'rich' | 'calm';
}

/**
 * 叙事表面卡片（深色舞台）
 * ⚠️ 只放数字、短标签、3D 画布；禁止正文段落、禁止表单（§11.1）
 *
 * squircle 大圆角 + 斜向双色光斑 + 内侧高光描边。光斑是静态层，不随动画重绘。
 * 光斑全部走 `color-mix(... brand 令牌)`，换主题/换品牌色时自动跟随。
 *
 * ── 2026-10-22 重做光斑：从"品牌彩色光斑"改为**中性灰阶光斑** ──
 * 原先铺的是蓝（brand-1）+ 青（brand-2）+ 橙（kcal）三团彩色光。
 * 问题：深卡是全站面积最大的深色面，三团彩色叠在炭黑上会被读成"发烧的蓝紫色"，
 * 与用户要求的黑白灰基调直接冲突。
 * 现在改成：**白/黑两色的明暗光斑**（右上偏亮、左下偏暗），
 * 只靠明度制造"体积感"，不带任何色相。彩色只留给数据本身。
 */
export const NarrativeCard = React.forwardRef<HTMLDivElement, NarrativeCardProps>(
  ({ className, children, glow = 'rich', ...props }, ref) => (
    <div
      ref={ref}
      className={cn('surface-deep relative overflow-hidden rounded-xl p-5 text-white', className)}
      {...props}
    >
      {/* 亮光（右上）：纯白，提亮右上角制造"光源在上"的体积感 */}
      <span
        aria-hidden
        className="pointer-events-none absolute -right-16 -top-20 h-52 w-52 rounded-pill"
        style={{
          background: 'radial-gradient(closest-side, rgba(255, 255, 255, 0.09), transparent)',
        }}
      />
      {/* 暗部（左下）：纯黑，把左下压下去 → 与右上形成对角明暗轴 */}
      <span
        aria-hidden
        className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-pill"
        style={{
          background: 'radial-gradient(closest-side, rgba(0, 0, 0, 0.42), transparent)',
        }}
      />
      {/* 次级亮部（右下）：极淡白，避免右下角死黑 */}
      <span
        aria-hidden
        className="pointer-events-none absolute -bottom-16 right-6 h-40 w-40 rounded-pill"
        style={{
          background: 'radial-gradient(closest-side, rgba(255, 255, 255, 0.045), transparent)',
        }}
      />
      {glow === 'rich' ? (
        <>
          {/* 中段微亮（左上偏中）：让大面积纯黑不至于"平" */}
          <span
            aria-hidden
            className="pointer-events-none absolute -left-10 top-10 h-32 w-32 rounded-pill opacity-70"
            style={{
              background: 'radial-gradient(closest-side, rgba(255, 255, 255, 0.035), transparent)',
            }}
          />
          {/* 精密网格：5% 不透明度，只在 rich 档出现 */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-[0.05]"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(255,255,255,0.5) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.5) 1px, transparent 1px)',
              backgroundSize: '28px 28px',
              maskImage: 'radial-gradient(120% 90% at 70% 15%, #000 10%, transparent 72%)',
              WebkitMaskImage: 'radial-gradient(120% 90% at 70% 15%, #000 10%, transparent 72%)',
            }}
          />
        </>
      ) : null}
      {/*
        斜切高光：一道 132° 的极淡亮带擦过卡面（纯静态渐变，零运行时）。
        这是 2026-10-22 加的"2D 光感"统一层 —— 让深卡读作"一块有玻璃面的实体"，
        而不是"一块被涂深了的矩形"。
      */}
      <span aria-hidden className="glass-sheen" />
      <div className="relative">{children}</div>
    </div>
  ),
);
NarrativeCard.displayName = 'NarrativeCard';

/* ------------------------------------------------------------------ */
/* CardSection                                                        */
/* ------------------------------------------------------------------ */

/** 卡内分区（主数字 / 次级指标 / 操作区） */
export function CardSection({
  label,
  children,
  className,
  action,
}: {
  label?: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className={cn('space-y-2', className)}>
      {label ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-100 font-semibold text-ink-2">{label}</p>
          {action}
        </div>
      ) : null}
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* CardGrid：卡片的统一栅格（避免每页自己写 gap）                        */
/* ------------------------------------------------------------------ */

export function CardGrid({
  children,
  className,
  cols = 2,
}: {
  children: React.ReactNode;
  className?: string;
  cols?: 2 | 3;
}) {
  return (
    <div
      className={cn(
        'grid gap-3',
        // items-stretch + 子项 h-full：同一行卡片等高（否则一张长一张短，底部参差不齐）
        'items-stretch [&>*]:min-w-0',
        cols === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3',
        className,
      )}
    >
      {children}
    </div>
  );
}
