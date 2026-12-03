/**
 * 菜谱卡片（v2 排版封面网格的一格）—— **两端共用的纯展示件**
 *
 * 为什么单独拆出来：
 *   网页（`app/(app)/recipes/page.tsx`，服务端组件）与手机 App
 *   （`android-app/src/pages/nutrition-lib/recipes-list.tsx`）要**同一套 DOM/类名**。
 *   卡片是这个页面上重复 620 次的最大一块结构，抄两遍必然漂移（改一处忘一处）。
 *   所以卡片在这里只写一次，App 通过 vite 的 `@/` 别名直接引用同一份源码。
 *
 * ## v2（2026-11-03）改了哪些
 *
 *   ① **封面 5:4 + 类型淡色底**：颜色不再算"中性明度档"，而是走
 *      `recipe-visual.ts` 的类型色（`.r2-t-<key>` 提供 `--h/--hs`）。
 *      同一个大类的菜在网格里自动成块 —— 这是扫读"有哪些汤/哪些酱"的最快途径。
 *   ② **抽象几何母题占位**，不是照片也不是图标：书稿没有成品照（契约 §3.2
 *      明令不许伪造实物），而"用弧线/色块/条纹拼一张构图"是版面语言，不冒充食物。
 *      母题由类型键（`recipeTypeKey`）决定 —— 汤是同心弧、酱是叠色块、海鲜是波纹……
 *      同一母题内部的旋转/偏移/数量由**菜名哈希**决定：同一道菜永远同一张，
 *      同类菜的 40 多道又各不相同（真实卡片不会读作"一个模板刷出来的"）。
 *   ③ 菜名换成**衬线**、两行截断；meta 行固定为「份数 · 分钟 · 步骤数」。
 *   ④ kcal 徽标是**全卡唯一用语义色的地方**（`text-kcal`）—— 它是真数据，
 *      其余颜色全部来自类型色或中性令牌。
 *
 * ## 三条沿用下来的刻意约束
 *
 *   ① **不做服务端 import**（不引 `@/lib/data/recipes`）：App 的类型检查会把
 *      被 import 的文件一起拉进来，一旦沾上 `@ash/db`，prisma 的类型就顺着爬进
 *      APK 的类型检查程序，冒出一堆与 App 无关的报错。所以卡片只声明自己需要的
 *      那几个字段（结构上是数据层 `RecipeCard` 的子集，直接传整个对象即可）。
 *   ② **不伪造菜品照片**（同上）。
 *   ③ 颜色一律走 CSS 变量 / 语义类，浅色与深色两套主题自动成立。
 *
 * ## 长按抬起预览（方案 E21 / V10）继续保留
 *
 * 长按的语义是「抬起预览 → 松手仍然进详情」：网格里的一格只有 ~170px 宽，
 * 弹菜单会盖住三格，还得再点一次才能进去。卡片的正式入口一直是 `<Link>`，
 * 键盘 Tab + Enter、读屏双击都能进 —— 长按只是"多给你看一眼"的加速器。
 *
 * 刻意**不做** `scale`：卡片在 `.glass-scope` 下曾经是玻璃，scale 会每帧重建
 * 合成层。v2 的卡片改成平纸面了，但仍然只用「上移 1px + 阴影升一档 + 边线加深」
 * 表达抬起 —— 这三个属性不触发重新采样，滚动时不会掉帧。
 */

'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LongPressable, cn } from '@ash/ui';
import {
  SERIF,
  recipeTypeKey,
  typeClass,
  type RecipeTypeKey,
} from '@/features/recipes/recipe-visual';

/* ------------------------------------------------------------------ */
/* 卡片需要的字段（数据层 `RecipeCard` 的子集）                          */
/* ------------------------------------------------------------------ */

export interface RecipeCardItem {
  id: number;
  slug: string;
  name: string;
  dishForm: string | null;
  cuisine: string | null;
  volume: number | null;
  page: number | null;
  portions: number;
  yieldWeightG: number | null;
  minutes: number | null;
  /** 步骤数（v2 的 meta 行要用；App 的旧 payload 没有时自动省略） */
  steps?: number | null;
  kcal: number | null;
  chips: string[];
}

/* ------------------------------------------------------------------ */
/* 数字/文案口径（卡片自己的，不依赖服务端工具）                          */
/* ------------------------------------------------------------------ */

/** 封面上那一行只放数字：`1.2kg` / `650g`（"成品"两个字由位置表达） */
function weightNote(grams: number | null): string | null {
  if (grams == null || !Number.isFinite(grams) || grams <= 0) return null;
  if (grams >= 1000) return `${(grams / 1000).toFixed(1)}kg`;
  return `${Math.round(grams)}g`;
}

function portionLabel(portions: number): string | null {
  if (!Number.isFinite(portions) || portions <= 0) return null;
  return `${Number.isInteger(portions) ? portions : portions.toFixed(1)} 份`;
}

/**
 * 时长展示的收敛口径。
 *
 * `cook_min` 是 OCR 从步骤里累计出来的，实测有 27 条 > 4320 分钟、最大 1,945,769 分钟
 * （≈3.7 年）。直接印出来会毁掉整张卡的信任感，所以分档：
 *   ≤60 → `X 分钟`；≤1440 → `X 小时`；≤4320 → `X 天`；**>4320 → 不给时长，只标「长时」**。
 * 库里真值不动 —— 这是"展示收敛"，不是"清洗数据"。
 */
const MAX_SANE_MINUTES = 4320;

function durationLabel(minutes: number | null): { text: string | null; long: boolean } {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0)
    return { text: null, long: false };
  if (minutes > MAX_SANE_MINUTES) return { text: null, long: true };
  if (minutes <= 60) return { text: `${Math.round(minutes)} 分钟`, long: false };
  if (minutes <= 1440) return { text: `${Math.round(minutes / 60)} 小时`, long: false };
  return { text: `${Math.round(minutes / 1440)} 天`, long: false };
}

/* ------------------------------------------------------------------ */
/* 封面：按类型给的几何母题                                              */
/* ------------------------------------------------------------------ */

/**
 * 名字 → 32 位种子（FNV-1a）。
 *
 * 为什么封面要"确定性变化"：网格一屏 8 张卡，如果同类菜是同一张图，
 * 620 道铺开就读作"一个模板刷出来的"。但随机又不能真随机 —— 同一道菜
 * 每次进列表必须还是同一张（否则滚动/返回时画面在跳）。
 * 所以：**母题由类型决定，变化由菜名哈希决定**。
 */
function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 以哈希为种子的线性同余序列（只要 0..1 就够了，不需要统计质量） */
function seededRandom(seed: number): () => number {
  let state = seed || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/**
 * 十二个类型各有一套"母题"（见 `RECIPE_TYPE_KEYS` 的顺序）：
 *
 *   soup  同心弧线 / 半圆碗口      gel   一小摞错位方块
 *   sauce 两三块叠色（重叠加深）    foam  大小不一的圆点群
 *   sea   横向波纹曲线             grain 短竖条纹阵列
 *   veg   叶形斜切块               bake  十字网格
 *   sweet 圆点 + 一道斜线          meat  两三根粗短条
 *   fat   水滴形                   dry   散点 + 一条细斜线
 *
 * 全部用 `currentColor`（= 类型色 `--h`）+ 透明度绘制：浅色/深色主题、
 * 十二种类型都自动成立，一个色值都不用写。刻意不画任何可辨认的食物形状 ——
 * 封面表达的是"这一格属于哪一类书页"，不是"这道菜长什么样"（书稿没有成品照，
 * 编不出来，契约 §3.2 也不许伪造）。
 */
function coverMotif(type: RecipeTypeKey, name: string): React.ReactNode {
  const random = seededRandom(hashSeed(name));
  /** 位移 ±7、角度 ±6°：同类菜的差别看得出来，又不会歪出封面 */
  const jitter = (span: number) => (random() - 0.5) * span;
  const angle = jitter(12);
  const dx = jitter(16);
  const dy = jitter(12);

  /**
   * 包一层"整体旋转 + 平移 + 缩放"，让同一母题的两张卡也不重合。
   * 缩放以画布中心 (50,40) 为原点（外层的 translate 把它钉回来），
   * 否则放大会把图形推向右下角。0.9–1.1 的幅度：一眼能看出不一样，又不至于破格。
   */
  const wrap = (children: React.ReactNode, extraRotate = 0) => {
    const scale = (0.9 + random() * 0.2).toFixed(2);
    return (
      <g
        transform={`rotate(${(angle + extraRotate).toFixed(2)} 50 40) translate(${dx.toFixed(1)} ${dy.toFixed(1)}) translate(50 40) scale(${scale}) translate(-50 -40)`}
      >
        {children}
      </g>
    );
  };

  switch (type) {
    /* 汤羹：两种子母题 —— 碗口同心弧（从底部往上收）/ 汤面涟漪（整圈波纹） */
    case 'soup': {
      const cx = 50 + jitter(8);
      const rings = 3 + Math.floor(random() * 3);
      const ripples = random() > 0.58;

      if (ripples) {
        const cy = 34 + jitter(10);
        return wrap(
          <>
            {Array.from({ length: rings }, (_, index) => (
              <circle
                key={index}
                cx={cx.toFixed(1)}
                cy={cy.toFixed(1)}
                r={(9 + index * (8 + Math.floor(random() * 5))).toFixed(1)}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.3 - index * 0.05}
                strokeWidth="1"
              />
            ))}
            <line x1="14" y1="72" x2="86" y2="72" stroke="currentColor" strokeOpacity="0.16" />
          </>,
        );
      }

      return wrap(
        <>
          {Array.from({ length: rings }, (_, index) => {
            const radius = 16 + index * (9 + Math.floor(random() * 4));
            return (
              <path
                key={index}
                d={`M ${(cx - radius).toFixed(1)} 74 A ${radius} ${radius} 0 0 1 ${(cx + radius).toFixed(1)} 74`}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.34 - index * 0.06}
                strokeWidth="1"
              />
            );
          })}
          <line
            x1={cx - 30}
            y1="74"
            x2={cx + 30}
            y2="74"
            stroke="currentColor"
            strokeOpacity="0.14"
          />
        </>,
      );
    }

    /* 酱汁：两三块叠色，交叠处自然加深 */
    case 'sauce': {
      const blocks = 2 + Math.floor(random() * 2);
      return wrap(
        <>
          {Array.from({ length: blocks }, (_, index) => {
            const size = 26 + random() * 16;
            return (
              <rect
                key={index}
                x={(16 + index * 20 + jitter(6)).toFixed(1)}
                y={(26 + index * 6 + jitter(8)).toFixed(1)}
                width={size.toFixed(1)}
                height={size.toFixed(1)}
                rx={2}
                fill="currentColor"
                fillOpacity={0.12}
                transform={`rotate(${(index * 9 + jitter(6)).toFixed(1)} 50 40)`}
              />
            );
          })}
        </>,
      );
    }

    /* 海鲜：横向波纹（三条不同相位/振幅的正弦） */
    case 'sea': {
      const waves = 3 + Math.floor(random() * 2);
      const wavePath = (baseY: number, amplitude: number, phase: number) => {
        const points: string[] = [];
        for (let x = -6; x <= 106; x += 8) {
          const y = baseY + Math.sin((x + phase) / 16) * amplitude;
          points.push(`${x === -6 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
        }
        return points.join(' ');
      };
      return wrap(
        <>
          {Array.from({ length: waves }, (_, index) => (
            <path
              key={index}
              d={wavePath(24 + index * 14 + jitter(6), 4 + random() * 4, random() * 40)}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.3 - index * 0.06}
              strokeWidth="1"
            />
          ))}
        </>,
      );
    }

    /* 蔬食：两片叶形（中间一道叶脉），斜切摆放 */
    case 'veg': {
      const leaves = 2 + (random() > 0.6 ? 1 : 0);
      return wrap(
        <>
          {Array.from({ length: leaves }, (_, index) => (
            <g
              key={index}
              transform={`rotate(${(index * 34 - 18 + jitter(10)).toFixed(1)} 50 42) translate(${(index * 10 - 5).toFixed(1)} 0)`}
            >
              <path
                d="M50 13 C 68 24, 71 46, 50 67 C 29 46, 32 24, 50 13 Z"
                fill="currentColor"
                fillOpacity={0.1 + index * 0.03}
              />
              <path d="M50 18 L 50 62" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1" />
            </g>
          ))}
        </>,
      );
    }

    /* 凝胶：一小摞方块，每块带一道错位的浅投影 */
    case 'gel': {
      const cubes = 3 + Math.floor(random() * 2);
      return wrap(
        <>
          {Array.from({ length: cubes }, (_, index) => {
            const size = 22 + random() * 8;
            const x = 22 + index * 7 + jitter(4);
            const y = 18 + index * 13 + jitter(4);
            return (
              <g key={index}>
                <rect
                  x={(x + 3).toFixed(1)}
                  y={(y + 3).toFixed(1)}
                  width={size.toFixed(1)}
                  height={size.toFixed(1)}
                  fill="currentColor"
                  fillOpacity={0.06}
                />
                <rect
                  x={x.toFixed(1)}
                  y={y.toFixed(1)}
                  width={size.toFixed(1)}
                  height={size.toFixed(1)}
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.26"
                  strokeWidth="1"
                />
              </g>
            );
          })}
        </>,
      );
    }

    /* 泡沫：大小不一的圆点群 */
    case 'foam': {
      const dots = 6 + Math.floor(random() * 4);
      return wrap(
        <>
          {Array.from({ length: dots }, (_, index) => {
            const radius = 2 + random() * 6;
            return (
              <circle
                key={index}
                cx={(14 + random() * 72).toFixed(1)}
                cy={(16 + random() * 50).toFixed(1)}
                r={radius.toFixed(1)}
                fill="currentColor"
                fillOpacity={0.08 + random() * 0.14}
              />
            );
          })}
        </>,
      );
    }

    /* 米面谷物：短竖条纹阵列（长度不齐，像一排面条/麦穗） */
    case 'grain': {
      const bars = 11 + Math.floor(random() * 5);
      return wrap(
        <>
          {Array.from({ length: bars }, (_, index) => {
            const x = 8 + (index * 84) / bars + jitter(1.6);
            const top = 20 + random() * 12;
            const bottom = 62 + random() * 8;
            return (
              <line
                key={index}
                x1={x.toFixed(1)}
                y1={top.toFixed(1)}
                x2={x.toFixed(1)}
                y2={bottom.toFixed(1)}
                stroke="currentColor"
                strokeOpacity={0.16 + random() * 0.16}
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            );
          })}
        </>,
      );
    }

    /* 烘焙面点：十字网格（横竖各三条），交界处压一块实心方 */
    case 'bake': {
      const lines = 3;
      return wrap(
        <>
          {Array.from({ length: lines }, (_, index) => {
            const offset = 22 + index * 22 + jitter(4);
            return (
              <g key={index}>
                <line
                  x1={offset.toFixed(1)}
                  y1="10"
                  x2={offset.toFixed(1)}
                  y2="72"
                  stroke="currentColor"
                  strokeOpacity="0.2"
                  strokeWidth="1"
                />
                <line
                  x1="8"
                  y1={offset.toFixed(1)}
                  x2="94"
                  y2={offset.toFixed(1)}
                  stroke="currentColor"
                  strokeOpacity="0.2"
                  strokeWidth="1"
                />
              </g>
            );
          })}
          <rect
            x={(22 + jitter(6)).toFixed(1)}
            y={(22 + jitter(6)).toFixed(1)}
            width="18"
            height="18"
            fill="currentColor"
            fillOpacity="0.1"
          />
        </>,
      );
    }

    /* 甜点饮品：两三个圆点 + 一道斜线（杯口与吸管的抽象） */
    case 'sweet': {
      const dots = 2 + Math.floor(random() * 2);
      return wrap(
        <>
          {Array.from({ length: dots }, (_, index) => (
            <circle
              key={index}
              cx={(30 + index * 18 + jitter(8)).toFixed(1)}
              cy={(28 + index * 12 + jitter(8)).toFixed(1)}
              r={(6 + random() * 5).toFixed(1)}
              fill="currentColor"
              fillOpacity={0.16 - index * 0.03}
            />
          ))}
          <line
            x1="18"
            y1="66"
            x2="82"
            y2="14"
            stroke="currentColor"
            strokeOpacity="0.26"
            strokeWidth="1"
          />
        </>,
      );
    }

    /* 肉料理：两三根粗短条（横放，端头圆） */
    case 'meat': {
      const bars = 2 + Math.floor(random() * 2);
      return wrap(
        <>
          {Array.from({ length: bars }, (_, index) => {
            const height = 9 + random() * 5;
            const width = 40 + random() * 18;
            return (
              <rect
                key={index}
                x={(50 - width / 2 + jitter(8)).toFixed(1)}
                y={(24 + index * 15 + jitter(5)).toFixed(1)}
                width={width.toFixed(1)}
                height={height.toFixed(1)}
                rx={height / 2}
                fill="currentColor"
                fillOpacity={0.14 + index * 0.02}
                transform={`rotate(${jitter(8).toFixed(1)} 50 40)`}
              />
            );
          })}
        </>,
      );
    }

    /* 油脂：水滴形 + 一小滴 */
    case 'fat': {
      const scale = 0.85 + random() * 0.3;
      return wrap(
        <>
          <path
            d="M50 12 C 62 30, 70 40, 70 50 C 70 62, 61 70, 50 70 C 39 70, 30 62, 30 50 C 30 40, 38 30, 50 12 Z"
            fill="currentColor"
            fillOpacity="0.12"
            transform={`rotate(${(angle * 0.6).toFixed(1)} 50 44) scale(${scale.toFixed(2)}) translate(${(50 * (1 - scale)).toFixed(1)} ${(44 * (1 - scale)).toFixed(1)})`}
          />
          <circle
            cx={(70 + jitter(6)).toFixed(1)}
            cy={(20 + jitter(6)).toFixed(1)}
            r="3.5"
            fill="currentColor"
            fillOpacity="0.2"
          />
        </>,
      );
    }

    /* 干粉复合：散点 + 一条细斜线（筛落的粉与筛边） */
    default: {
      const dots = 9 + Math.floor(random() * 6);
      return wrap(
        <>
          {Array.from({ length: dots }, (_, index) => (
            <circle
              key={index}
              cx={(10 + random() * 80).toFixed(1)}
              cy={(14 + random() * 54).toFixed(1)}
              r={(0.9 + random() * 2).toFixed(1)}
              fill="currentColor"
              fillOpacity={0.14 + random() * 0.18}
            />
          ))}
          <line
            x1="12"
            y1="70"
            x2="88"
            y2="16"
            stroke="currentColor"
            strokeOpacity="0.2"
            strokeWidth="1"
          />
        </>,
      );
    }
  }
}

/**
 * 封面主视觉 = 母题（由类型决定）+ `<svg>` 画布。
 *
 * 必须把母题包在 `<svg>` 里：母题自己返回的是 `<g>`，而 `<g>` 在 SVG 之外
 * 是**不渲染也不报错**的 —— 表现是"封面整片空底色"，最容易漏看的一种 bug
 * （DOM 里有元素、没有控制台错误，只有截图能发现）。
 * `preserveAspectRatio="xMidYMid slice"`：封面是 5:4、画布是 100×80（正好 5:4），
 * 不同断点下等比裁切，不会拉扁圆形。
 */
function CoverArt({ type, name }: { type: RecipeTypeKey; name: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 80"
      preserveAspectRatio="xMidYMid slice"
      className="h-full w-full"
    >
      {coverMotif(type, name)}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* 卡片                                                               */
/* ------------------------------------------------------------------ */

export function RecipeCard({ recipe }: { recipe: RecipeCardItem }) {
  const router = useRouter();
  const href = `/recipes/${encodeURIComponent(recipe.slug)}`;

  /*
    长按松手要进详情（E21「松手进详情」）。

    为什么不能"靠原生 click 顺带进去"：实测（`_tools/gesture-probe.mjs`）
    按住 420ms 再松手，浏览器**不会**补发 `click` —— 它把这次触摸当成长按
    （即使我们把 contextmenu 压掉了，click 依旧被吞）。所以必须显式导航。

    反过来，桌面鼠标上没有这个过程：鼠标长按后松手**会**发 click。
    于是两种输入各走一条路，必须有去重 —— 用时间戳挡住紧随其后的那次 click。
  */
  const handledAtRef = React.useRef(0);
  const openDetail = React.useCallback(() => {
    handledAtRef.current = performance.now();
    router.push(href);
  }, [href, router]);

  const type = recipeTypeKey({
    category: recipe.dishForm,
    name: recipe.name,
  });

  const duration = durationLabel(recipe.minutes);
  /*
    meta 行固定三段：份数 · 分钟 · 步骤数。
    缺的段直接不占位（`cook_min` 为 null 的 101 条、步骤数为 0 的不会有「--」）。
  */
  const meta = [
    portionLabel(recipe.portions),
    duration.long ? '长时' : duration.text,
    recipe.steps != null && recipe.steps > 0 ? `${recipe.steps} 步` : null,
  ].filter((value): value is string => Boolean(value));

  const source = [
    recipe.volume != null ? `第${recipe.volume}卷` : null,
    recipe.page != null ? `${recipe.page}页` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    /*
      `h-full` 一路传下去是为了让同一行的两张卡片等高 ——
      网格里正文底部参差不齐是这一页最刺眼的一种不齐。
    */
    <LongPressable className="h-full" onLongPressRelease={openDetail}>
      <Link
        href={href}
        className="group block h-full min-h-tap rounded-lg"
        onClick={(event) => {
          // 长按已经导航过了 → 吞掉浏览器随后补的这次 click（见 openDetail 注释）
          if (performance.now() - handledAtRef.current < 700) {
            event.preventDefault();
            handledAtRef.current = 0;
          }
        }}
        aria-label={source ? `${recipe.name}（${source}）` : recipe.name}
      >
        <article
          className={cn(
            typeClass(type),
            'relative flex h-full flex-col overflow-hidden rounded-lg border border-line bg-card',
            'transition-[transform,box-shadow,border-color,background-color] duration-quick ease-out',
            // 抬起：上移 1px + 阴影升一档 + 边线加深。三个都是合成/绘制属性，不重排
            'hover:-translate-y-0.5 hover:border-ink-3 hover:shadow-2',
            // 键盘聚焦（Tab 到这张卡）：给同一套反馈，别只靠浏览器的焦点环
            'group-focus-visible:-translate-y-0.5 group-focus-visible:border-ink-3 group-focus-visible:shadow-2',
            // 移动端按下：没有 hover，用位移与底色给一次明确反馈
            'active:translate-y-0 active:bg-card-2',
          )}
        >
          {/* ---------- 封面（5:4，类型淡色底 + 几何构成，无照片） ---------- */}
          <div className="r2-tsbg relative aspect-[5/4] overflow-hidden">
            {/* 顶部一道类型色细线：全卡最强的"这是哪一类"信号，只占 2px */}
            <span aria-hidden className="r2-tbg absolute inset-x-0 top-0 z-10 h-0.5 opacity-80" />

            {/* 几何母题：由类型决定画什么，由菜名哈希决定怎么变化 */}
            <span className="r2-tc absolute inset-0 block opacity-90">
              <CoverArt type={type} name={recipe.name} />
            </span>

            {/* 左上：菜型微标签（类型色文字，压在淡底上对比足够） */}
            {recipe.dishForm ? (
              <span className="r2-tc absolute left-2 top-2 max-w-[62%] truncate text-nano tracking-label">
                {recipe.dishForm}
              </span>
            ) : null}

            {/* 右上：kcal 徽标 —— **全卡唯一使用语义色的地方**（这是数据） */}
            {recipe.kcal != null ? (
              <span className="absolute right-2 top-2 rounded-pill bg-card px-1.5 py-0.5 text-nano font-medium tabular-nums text-kcal">
                {Math.round(recipe.kcal)}
                <span className="ml-0.5 font-normal text-ink-3">kcal</span>
              </span>
            ) : null}

            {/* 左下：成品量（封面注记，不占正文一行） */}
            {weightNote(recipe.yieldWeightG) ? (
              <span className="r2-tc absolute bottom-1.5 left-2 text-nano tabular-nums opacity-70">
                {weightNote(recipe.yieldWeightG)}
              </span>
            ) : null}

            {/* 右下：书页码 */}
            {recipe.page != null ? (
              <span className="r2-tc absolute bottom-1.5 right-2 text-nano tabular-nums opacity-70">
                {recipe.page}
              </span>
            ) : null}
          </div>

          {/* ---------- 正文 ---------- */}
          <div className="flex flex-1 flex-col gap-1 p-3">
            <h3 className={cn(SERIF, 'line-clamp-2 text-200 leading-snug text-ink')}>
              {recipe.name}
            </h3>

            {/* meta 行：数字一律等宽，三段用中点分隔 */}
            <p className="mt-auto pt-1 text-75 tabular-nums text-ink-3">{meta.join(' · ')}</p>

            {/* 书稿出处：37 条没有 attribution 的整行省略（不留空线） */}
            {source ? (
              <p className="border-t border-line-soft pt-1.5 text-nano tabular-nums text-ink-3">
                {source}
              </p>
            ) : null}
          </div>
        </article>
      </Link>
    </LongPressable>
  );
}
