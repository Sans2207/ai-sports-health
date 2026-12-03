'use client';

/**
 * 菜谱详情（规格 §4.9.3 四态设计：这里落地 VIEW 与 COOK 两态）
 *
 * ⚠️ 这个文件是**网页端和手机 APK 的唯一实现**：
 *   `apps/android-app/vite.config.ts` 把 `@/` 指向 `apps/web/src`，App 的
 *   `pages/nutrition-lib/recipe-detail.tsx` 直接 import 这里的 `RecipeDetailView`。
 *   所以：
 *     ① 改这里 = 两端同时生效，不要另写一份；
 *     ② **不要在顶层 import 只在 android-app 里存在的模块**（那会把 Vite 专属依赖
 *        带进 Next 构建）。需要"我在哪一端"的信息时，用零依赖的浏览器 API 自己判断，
 *        见下面的 `resolveAssetUrl`。
 *     ③ 导出签名（`RecipeDetailView` / `RecipeSummaryProp` / 各 Detail 类型）不许破坏。
 *
 * ## 视觉 v2（2026-11-03）
 *
 * 只换观感，不动数据链路。四条规则：
 *   ① **作用域**：根节点带 `R2_SCOPE`（`.r2`）—— 子树内 --c-canvas / --c-card /
 *      --c-ink-* / --c-line* 全部换成暖纸色（浅深各一套），已有 Tailwind 颜色类
 *      自动适配；再叠一个 `r2-t-<type>` 给整页一个"这道菜的类型色"（--h / --hs）。
 *      `.r2` 由组件自己带（不能只靠 page.tsx —— 安卓端没有 page.tsx）。
 *   ② **只用令牌**：不写裸 px / 十六进制色 / 阴影。分寸感靠"发丝线（border-line）+
 *      衬线标题（SERIF）+ 细分字号阶（75/100/200/450/num）"，不靠色块和投影。
 *   ③ **类型色只编码信息**：短横线、阶段标签、步骤序号、时长徽标。
 *      标签 chip 一律中性色 —— 一屏里六种彩色 chip 不是"设计感"，是噪音。
 *   ④ **纸纹（GRAIN）只给 hero 与烹饪模式**，不整页铺（见 recipe-visual.ts 注释）。
 *
 * ## 结构
 *
 *  VIEW（默认）：hero（衬线菜名 / 别名 / 出处 / 版本 / 成品量 / 四项计数）
 *                → 用料（主料 / 辅料 / 调味三组 + 脚注）
 *                → 做法（阶段分组的步骤）
 *                → 营养（每份 / 每 100 克 + 份量缩放）
 *                → 原书对照（扫描原件）
 *  COOK（?cook=1）：全屏一步一屏，超大字，按钮翻页 + 横向滑动，进度点，
 *                   屏幕常亮（失败静默降级），Esc / 关闭按钮退出。
 *
 * 份量缩放调用 @ash/core 的 scaleIngredientQuantity / scaleServingNutrition，
 * 营养口径与服务端完全一致（同一份 core 代码）。
 */

import * as React from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Play,
  Share2,
  Timer,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { MEAL_TYPES, MEAL_TYPE_LABELS, RECIPE_DIFFICULTY_LABELS } from '@ash/core/domain/index';
import {
  formatQuantity,
  isMetricUnitName,
  scaleIngredientQuantity,
  scaleServingNutrition,
} from '@ash/core/nutrition/index';
import type { MealType, NutrientKey, RecipeDifficulty } from '@ash/core/domain/index';
import {
  Badge,
  Button,
  CardSkeleton,
  ErrorState,
  InlineLoading,
  InlineNote,
  ListSkeleton,
  toast,
} from '@ash/ui';

import { fetchJson, formatKcal, newIdempotencyKey } from '@/lib/utils';
import {
  GRAIN,
  RECIPE_TYPE_LABEL,
  R2_SCOPE,
  SERIF,
  recipeTypeKey,
  typeClass,
} from './recipe-visual';

/* ----------------------------- 类名拼接 ----------------------------- */

/**
 * 类名拼接：**故意不用 `@ash/ui` 的 `cn()`**。
 *
 * `cn()` = clsx + tailwind-merge，而 tailwind-merge 只认它内置的 tshirt 字阶
 * （text-xs…text-9xl）与 arbitrary length（text-[12px]）。本项目的字阶是
 * `text-75 / text-200 / text-450 / text-num / text-display` 这类**自定义令牌**，
 * 它识别不出这是字号 → 归到"文字颜色"组 → 后写的 `text-ink` 把字号类**静默吃掉**。
 *
 * 实测（tailwind-merge 3.7.0）：
 *   twMerge('text-display text-ink')            → 'text-ink'
 *   twMerge('tnum text-450 … text-ink')         → 'tnum … text-ink'   ← 字号没了
 * 症状极隐蔽：DOM 上有类名、样式却退回继承值（烹饪模式那个巨型序号只剩 14px）。
 *
 * 这里只需要"把几段类名接起来"，不需要去重（本文件的类名从不互相覆盖），
 * 所以就用最朴素的方式拼 —— 宁可不合并，也不能悄悄丢字号。
 */
function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/* ----------------------------- 类型 ----------------------------- */

export interface DetailIngredient {
  id: number;
  foodId: number | null;
  foodName: string | null;
  unitId: number | null;
  unitName: string | null;
  quantity: number | null;
  /** 自由用量文本（「依需要」「依口味」），quantity 为空时显示它 */
  amountText: string | null;
  note: string | null;
  originalText: string | null;
  /** 分区标题：菜谱表里用横线隔开的一个食材组 */
  section: string | null;
  order: number;
  /** 服务端换算出的克数（用量列旁注） */
  grams: number | null;
  /** 比例列：相对基准食材的百分比（烘焙比例法） */
  ratioPercent: number | null;
  isRatioBase: boolean;
}

export interface DetailStep {
  idx: number;
  title: string | null;
  text: string;
  /** 关联的食材 id：该步骤会显示在（序最靠前的）那一行右侧 */
  linkedIngredientIds: number[];
}

/** 菜谱脚注 */
export interface DetailFootnote {
  marker: string;
  text: string;
}

/**
 * 营养（**保留 null**：缺数据就是缺数据，不能当 0 显示）。
 *
 * 为什么不直接用 `Record<NutrientKey, number>`：那个结构里没有"这条没录入"的表达，
 * 书稿大量原料匹配不到成分表，把缺失写成 0 会让「每 100 克钠 0 毫克」这种假数字
 * 出现在界面上 —— 用户会据此做饮食决策，这比不显示更糟。
 */
export interface DetailNutrition {
  perServingKcal: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  fiber: number | null;
  sodium: number | null;
  /** 成品总重（克）：算「每 100 克」口径的分母 */
  totalWeightG: number | null;
}

export interface RecipeDetail {
  id: number;
  slug: string;
  name: string;
  /** 别名（书稿里同一道菜的其它叫法） */
  aliases: string[];
  servings: number;
  prepMin: number | null;
  cookMin: number | null;
  difficulty: string | null;
  cuisine: string | null;
  tasteTags: string[];
  description: string | null;
  rating: number | null;
  isFavorite: boolean;
  tags: string[];
  categories: string[];
  tools: string[];
  lastMadeAt: string | null;
  source: string;
  /** 灵感来源（书稿是 `《现代主义烹调》第2卷第176页`） */
  attribution: string | null;
  /** 成品量（克）；为空时用营养物化的总重兜底 */
  yieldWeightG: number | null;
  /** 版本历史 */
  edition: string | null;
  /** 封面（书稿 = 扫描对照图，相对路径 `/recipe-scans/...`） */
  coverImage: string | null;
  /** 图集；书稿只有一张扫描图，`images[0]` 即「原书对照」 */
  images: string[];
  footnotes: DetailFootnote[];
  ingredients: DetailIngredient[];
  steps: DetailStep[];
  /** 每份营养（core 的 NutrientKey 口径）：份量缩放与环图用 */
  perServing: Record<NutrientKey, number> | null;
  /** 营养（保留 null 的展示口径） */
  nutrition: DetailNutrition | null;
}

interface ApiDetail {
  id: number;
  slug: string;
  name: string;
  aliases?: string[] | null;
  servings: number;
  prepMin: number | null;
  cookMin: number | null;
  difficulty: string | null;
  cuisine: string | null;
  tasteTags: string[];
  description: string | null;
  rating: number | null;
  isFavorite: boolean;
  tags: string[];
  categories: string[];
  tools: string[];
  lastMadeAt: string | null;
  source: string;
  attribution?: string | null;
  yieldWeightG?: number | null;
  edition?: string | null;
  coverImage?: string | null;
  images?: string[] | null;
  footnotes?: DetailFootnote[];
  ingredients: Array<{
    id: number;
    foodId: number | null;
    foodName: string | null;
    unitId: number | null;
    unitName: string | null;
    quantity: number | null;
    amountText?: string | null;
    note: string | null;
    originalText: string | null;
    section: string | null;
    order: number;
    grams?: number | null;
    ratioPercent?: number | null;
    isRatioBase?: boolean;
  }>;
  steps: Array<{ idx: number; title: string | null; text: string; linkedIngredientIds?: number[] }>;
  nutrition: {
    perServingKcal: number | null;
    protein: number | null;
    fat: number | null;
    carbs: number | null;
    fiber: number | null;
    sodium: number | null;
    totalWeightG?: number | null;
  } | null;
}

/**
 * 演示模式下接口没有真实详情（`/api/recipes/[slug]` 直接 404），
 * 这里按演示菜谱名给出可操作的示例食材与步骤，保证 VIEW / COOK 两态都能演示。
 * 接入数据库后走真实详情，这段不会被用到。
 */
const DEMO_INGREDIENTS: Record<string, Array<[string, number, string]>> = {
  'fan-qie-chao-dan': [
    ['鸡蛋', 3, '个'],
    ['番茄', 2, '个'],
    ['食用油', 1, '勺'],
    ['食盐', 2, '克'],
  ],
  'ji-xiong-rou-xi-lan-hua': [
    ['鸡胸肉', 200, '克'],
    ['西兰花', 200, '克'],
    ['橄榄油', 1, '勺'],
  ],
  'niu-rou-chao-qing-jiao': [
    ['牛里脊', 200, '克'],
    ['青椒', 2, '个'],
    ['生抽', 1, '勺'],
  ],
  'mai-pian-niu-nai-zao-can': [
    ['燕麦片', 40, '克'],
    ['牛奶', 250, '毫升'],
    ['香蕉', 1, '个'],
  ],
  'fanzhou-suancai-tang': [
    ['番茄', 2, '个'],
    ['酸菜', 150, '克'],
    ['鸡蛋', 1, '个'],
  ],
};

const DEMO_STEPS: Record<string, string[]> = {
  'fan-qie-chao-dan': [
    '番茄切块，鸡蛋打散加少许盐',
    '热锅下油，倒蛋液炒至半凝固盛出',
    '下番茄炒出汁，回锅鸡蛋翻匀，调味出锅',
  ],
  'ji-xiong-rou-xi-lan-hua': [
    '鸡胸肉切块用生抽腌制 10 分钟',
    '西兰花焯水 1 分钟备用',
    '热锅下油炒鸡胸至变色，加入西兰花翻匀',
  ],
  'niu-rou-chao-qing-jiao': [
    '牛里脊逆纹切片，生抽抓匀',
    '青椒切条',
    '大火快炒牛肉至变色，下青椒炒 1 分钟',
  ],
  'mai-pian-niu-nai-zao-can': ['燕麦片加牛奶煮 3 分钟', '香蕉切片铺面', '拌匀即可，可加少许坚果'],
  'fanzhou-suancai-tang': ['番茄切块略炒出汁', '加酸菜与清水煮开', '淋入蛋液成蛋花，调味出锅'],
};

function buildDemoDetail(input: {
  slug: string;
  name: string;
  servings: number;
  perServingKcal: number | null;
  tags: string[];
  lastMadeAt: string | null;
}): RecipeDetail {
  const rows = DEMO_INGREDIENTS[input.slug] ?? [
    [input.name, 200, '克'] as [string, number, string],
  ];
  const steps = DEMO_STEPS[input.slug] ?? ['准备好全部食材', '按顺序下锅烹制', '调味装盘'];
  const perServing: Record<NutrientKey, number> = {
    calories: input.perServingKcal ?? 0,
    proteinContent: 0,
    fatContent: 0,
    carbohydrateContent: 0,
    saturatedFatContent: 0,
    transFatContent: 0,
    unsaturatedFatContent: 0,
    fiberContent: 0,
    sugarContent: 0,
    sodiumContent: 0,
    cholesterolContent: 0,
  };
  return {
    id: -1,
    slug: input.slug,
    name: input.name,
    aliases: [],
    servings: input.servings,
    prepMin: 10,
    cookMin: 15,
    difficulty: 'easy',
    cuisine: input.tags[0] ?? null,
    tasteTags: input.tags,
    description: null,
    rating: null,
    isFavorite: false,
    tags: input.tags,
    categories: [],
    tools: [],
    lastMadeAt: input.lastMadeAt,
    source: 'demo',
    attribution: null,
    yieldWeightG: null,
    edition: null,
    coverImage: null,
    images: [],
    footnotes: [],
    ingredients: rows.map(([foodName, quantity, unitName], index) => ({
      id: index + 1,
      foodId: null,
      foodName,
      unitId: null,
      unitName,
      quantity,
      amountText: null,
      note: null,
      originalText: `${quantity} ${unitName} ${foodName}`,
      section: null,
      order: index + 1,
      // 演示数据没有单位换算表 → 克数留空，比例按「第一条为 100%」粗略算出来给排版演示
      grams: null,
      ratioPercent: null,
      isRatioBase: index === 0,
    })),
    steps: steps.map((text, index) => ({
      idx: index + 1,
      title: null,
      text,
      // 演示：第 n 步关联第 n 条食材，让步骤落在对应的食材行右侧
      linkedIngredientIds: index < rows.length ? [index + 1] : [],
    })),
    perServing: input.perServingKcal ? perServing : null,
    // 演示数据只知道每份热量，其它养分一律 null（不编数字）
    nutrition: input.perServingKcal
      ? {
          perServingKcal: input.perServingKcal,
          protein: null,
          fat: null,
          carbs: null,
          fiber: null,
          sodium: null,
          totalWeightG: null,
        }
      : null,
  };
}

/** 演示数据补一套「比例」列（没有换算表，按用量数值直接算），只为让排版能看到效果 */
function fillDemoRatios(ingredients: DetailIngredient[]): DetailIngredient[] {
  const base =
    ingredients.find((i) => i.isRatioBase && i.quantity) ?? ingredients.find((i) => i.quantity);
  if (!base?.quantity) return ingredients;
  return ingredients.map((ing) =>
    ing.quantity && ing.quantity > 0
      ? { ...ing, ratioPercent: Math.round((ing.quantity / base.quantity!) * 1000) / 10 }
      : ing,
  );
}

export interface RecipeSummaryProp {
  slug: string;
  name: string;
  servings: number;
  perServingKcal: number | null;
  tags: string[];
  lastMadeAt: string | null;
}

/* ----------------------- 文本 / 数值小工具 ----------------------- */

/** 步骤序号用 ①-⑳，超过 20 步退回「(21)」 */
const STEP_MARKERS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/**
 * 书稿步骤正文**自带** ①②③ 圈号（导入方按契约「原文一字不改」落库），
 * 而界面上我们另有一个序号槽。直接拼会渲染成「① ①将烤箱预热…」。
 *
 * 这里把正文开头的那个圈号摘出来丢掉：视觉上序号由版式提供，
 * 内容一个字没改，只是不让同一个圈号出现两遍。
 */
function splitStepMarker(text: string): string {
  const first = text.charAt(0);
  if (first && STEP_MARKERS.includes(first)) {
    return text.slice(1).replace(/^[\s　]+/, '');
  }
  return text;
}

/** 温度 / 时长（「245°C」「5分钟」）—— 只包一层 span 做内联强调，不改动文字本身 */
const STEP_EMPHASIS = /(\d+(?:\.\d+)?\s*(?:°C|°F|℃|℉|度|分钟|小时|秒))/g;

function renderStepBody(body: string): React.ReactNode {
  const parts = body.split(STEP_EMPHASIS);
  // split 带捕获组时：偶数下标是普通文本，奇数下标是被捕获的强调片段
  if (parts.length <= 1) return body;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <span key={index} className="tnum font-medium text-ink">
        {part}
      </span>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    ),
  );
}

/**
 * 步骤里的时长 → 徽标文案（「5 分钟」「30 秒」）。
 *
 * 只从正文里**读**，不推断、不累加：正文说了多久就是多久；没说就没有徽标。
 * 书稿里 `1½分钟` 这种分数字符先归一成小数再匹配，匹配不到就返回 null
 * （宁可少一个徽标，也不要显示一个猜出来的值）。
 */
const STEP_DURATION_RE = /(\d+(?:\.\d+)?)\s*(小时|分钟|分|秒)/;

function parseStepDuration(text: string): string | null {
  const matched = STEP_DURATION_RE.exec(
    text.replace(/½/g, '.5').replace(/¼/g, '.25').replace(/¾/g, '.75'),
  );
  if (!matched) return null;
  const value = Number(matched[1]);
  const unit = matched[2];
  // OCR 会把页码/编号当时长（实测最长 1,945,769 分钟）→ 明显不合常理的直接不给徽标
  if (!Number.isFinite(value) || value <= 0 || value > 4320) return null;
  return `${value} ${unit === '分' ? '分钟' : unit}`;
}

/** 成品量文案：≥1kg 用千克，否则用克 */
function formatYield(grams: number): string {
  return grams >= 1000 ? `${Number((grams / 1000).toFixed(2))} 千克` : `${Math.round(grams)} 克`;
}

/** 摘要格用的「数值 + 单位」拆开（单位要单独降一级字号） */
function splitYield(grams: number): { value: string; unit: string } {
  return grams >= 1000
    ? { value: String(Number((grams / 1000).toFixed(2))), unit: '千克' }
    : { value: String(Math.round(grams)), unit: '克' };
}

/** 比例文案：整数不带小数，否则保留一位 */
function formatRatio(percent: number): string {
  return `${Number.isInteger(percent) ? percent : percent.toFixed(1)}%`;
}

/**
 * 时长文案（书稿的 `cookMin` 是步骤内时长累计出来的，OCR 会造出垃圾值）。
 *
 * 实测分布：绝大多数 ≤ 4 小时；27 条 > 4320 分钟，最大 1,945,769 分钟
 * （`油封龙虾蘑菇` —— 那是把「1,945,769」这种编号/页码当成了分钟）。
 * 所以超过 3 天就不给数字了：宁可说「长时 · 见步骤」，也不能把假数字当事实印出来。
 */
function formatDuration(minutes: number | null | undefined): string | null {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return null;
  const round = (value: number) => Number(value.toFixed(1));
  if (minutes <= 60) return `${Math.round(minutes)} 分钟`;
  if (minutes <= 1440) return `${round(minutes / 60)} 小时`;
  if (minutes <= 4320) return `${round(minutes / 1440)} 天`;
  return '长时 · 见步骤';
}

/** 时长是否已经不可信（>4320 分钟）：摘要格与 COOK 头都用它决定要不要显示数字 */
function isUntrustedDuration(minutes: number | null | undefined): boolean {
  return minutes != null && Number.isFinite(minutes) && minutes > 4320;
}

/** 摘要格用的时长拆解：数值与单位分开（单位要降一级字号），阈值与 formatDuration 一致 */
function splitDuration(minutes: number): { value: string; unit: string } {
  const round = (value: number) => String(Number(value.toFixed(1)));
  if (minutes <= 60) return { value: String(Math.round(minutes)), unit: '分钟' };
  if (minutes <= 1440) return { value: round(minutes / 60), unit: '小时' };
  return { value: round(minutes / 1440), unit: '天' };
}

/**
 * 从 `attribution` 里解析卷/页。
 * 导入方按契约把格式钉成 `《现代主义烹调》第2卷第176页`（列表页也用同一个正则），
 * 解析不到就整体当文案用 —— 不要为此编一个页码出来。
 */
function parseBookRef(
  attribution: string | null | undefined,
): { volume: number; page: number } | null {
  if (!attribution) return null;
  const matched = /第(\d+)卷第(\d+)页/.exec(attribution);
  if (!matched) return null;
  return { volume: Number(matched[1]), page: Number(matched[2]) };
}

/** 去掉空白后比较，用来判断「原文用量」是否比换算后的用量多带了信息 */
function compactText(text: string): string {
  return text.replace(/[\s　]+/g, '');
}

/* ---------------------- 手机端资源地址解析 ---------------------- */

/** App 里存服务端地址的 localStorage 键（与 apps/android-app/src/lib/api.ts 的 currentBase 同一份） */
const APP_SERVER_KEY = 'ash.band.direct.server';
const APP_SERVER_AUTO_KEY = 'ash.band.direct.server.auto';

function readAppServerBase(): string {
  try {
    // 优先用户/上次探测写下的地址，其次探测结果缓存；与 currentBase() 的优先级一致
    const manual = localStorage.getItem(APP_SERVER_KEY)?.trim();
    if (manual) return manual;
    return localStorage.getItem(APP_SERVER_AUTO_KEY)?.trim() ?? '';
  } catch {
    // 隐私模式 / WebView 禁 localStorage：退回相对路径，至少不会崩
    return '';
  }
}

/**
 * 把服务端返回的**相对**资源路径（如 `/recipe-scans/p12_1.png`）解析成当前环境能用的 URL。
 *
 * ## 为什么必须分两端
 *
 * - 网页端：页面本身就是 3500 端口提供的 → 相对路径 = 同源，直接用。
 * - 手机 APK：Capacitor 把本地 dist 挂在 **`https://localhost`** 这个虚拟 origin 上，
 *   相对 `/recipe-scans/...` 会被当成"向 APK 自己的 assets 要这个文件" → **404**。
 *   而图片走的是 `<img src>`，App 里那个给 `/api/*` 补前缀的 fetch 补丁（
 *   `install-fetch-base.ts`）**碰不到它**，所以必须在这里自己拼绝对地址。
 *
 * ## 为什么不 import `currentBase()`
 *
 * 这个文件同时被 Next（网页）和 Vite（APK）打包。`@/lib/band/...` 之类只要在顶层
 * import，就会把只属于某一端的依赖带进另一端的构建。这里只读 localStorage 的
 * 同一个键 —— 零 import、两端都安全，也不会因为模块解析顺序不同而拿不到值。
 *
 * 已经是绝对地址（`http:` / `data:` / `blob:`）的路径原样放行。
 */
function resolveAssetUrl(path: string): string {
  if (!path) return path;
  // 绝对 URL / data: / blob: 一律不动
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  if (!path.startsWith('/')) return path;
  // 服务端渲染（网页首屏）没有 window：相对路径就是正确答案
  if (typeof window === 'undefined') return path;

  const { protocol, hostname } = window.location;
  // Capacitor 本地壳的判据：虚拟 origin。手机浏览器访问 3500 时协议是 http:，不会命中。
  const isLocalShell =
    hostname === 'localhost' && (protocol === 'https:' || protocol === 'capacitor:');
  if (!isLocalShell) return path;

  const base = readAppServerBase();
  if (!base) return path;
  return `${base.replace(/\/+$/, '')}${path}`;
}

/* ------------------------ 屏幕常亮（静默降级） ------------------------ */

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}
interface WakeLockLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
}

/** 屏幕常亮：浏览器不支持 / 被拒绝时都静默忽略，不影响烹饪流程 */
function useKeepAwake(enabled: boolean): { supported: boolean; active: boolean } {
  const [active, setActive] = React.useState(false);
  const sentinelRef = React.useRef<WakeLockSentinelLike | null>(null);
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  React.useEffect(() => {
    if (!enabled || !supported) return;
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;
    if (!wakeLock) return;

    let cancelled = false;

    const acquire = async () => {
      try {
        const sentinel = await wakeLock.request('screen');
        if (cancelled) {
          void sentinel.release();
          return;
        }
        sentinelRef.current = sentinel;
        setActive(true);
      } catch {
        // 权限被拒 / 页面不可见：静默降级，不做任何提示
        setActive(false);
      }
    };

    void acquire();

    const onVisible = () => {
      if (document.visibilityState === 'visible' && !sentinelRef.current) void acquire();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      const sentinel = sentinelRef.current;
      sentinelRef.current = null;
      setActive(false);
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
  }, [enabled, supported]);

  return { supported, active };
}

/* ═══════════════════════ v2 派生数据（只读，不改库） ═══════════════════════ */

/** 这道菜属于 12 个类型里的哪一个（颜色从 recipe-visual 的契约里取，不在这里另写一套） */
function recipeTypeOf(detail: RecipeDetail): { className: string; label: string } {
  const key = recipeTypeKey({
    category: detail.categories[0] ?? detail.cuisine,
    name: detail.name,
  });
  return { className: typeClass(key), label: RECIPE_TYPE_LABEL[key] };
}

/**
 * 作用域根：`.r2` 让子树内所有令牌变暖纸色，`r2-t-*` 提供本菜的类型色。
 *
 * 为什么组件自己带 `.r2`，而不是只靠 `page.tsx` 那一层：
 * 安卓 APK 里没有 `page.tsx`（它直接渲染 `<RecipeDetailView>`），
 * 少这一层整页就会退回冷灰底 —— 那是"两端看起来不是同一个产品"。
 */
function RecipeScope({
  detail,
  className,
  children,
}: {
  detail: RecipeDetail;
  className?: string;
  children: React.ReactNode;
}) {
  const type = recipeTypeOf(detail);
  return <div className={cls(R2_SCOPE, type.className, className)}>{children}</div>;
}

/* ---------------------------- 主按钮 ---------------------------- */

/**
 * 主按钮（「开始烹饪」「下一步」）：墨底纸字。
 *
 * `bg-ink` + `text-canvas` 这两个令牌**会一起翻转** —— 浅色是「深墨底 + 纸色字」，
 * 深色是「暖白底 + 暗字」，两个主题都是正对比，不需要各写一套。
 *
 * 为什么不用 `@ash/ui` 的 `<Button variant="primary">`：它在深色主题下写死了一条
 * 冷蓝灰渐变（packages/ui/src/button.tsx 的 `dark:bg-[linear-gradient(...)]`），
 * 压在暖纸配色的详情页上会像一块外来的塑料。那个文件不许改，所以这里用同一套
 * 设计令牌自己拼一颗 —— 视觉层不该为了复用而妥协。
 */
const PRIMARY_ACTION_CLASS =
  'inline-flex min-h-tap items-center justify-center gap-2 rounded-pill bg-ink px-5 text-200 font-medium ' +
  'text-canvas transition-colors duration-fast hover:bg-ink-2 active:bg-ink ' +
  'disabled:pointer-events-none disabled:opacity-[0.55]';

/* ---------------------------- 用料分组 ---------------------------- */

type IngredientGroupKey = 'main' | 'side' | 'seasoning';

const INGREDIENT_GROUP_LABEL: Record<IngredientGroupKey, string> = {
  main: '主料',
  side: '辅料',
  seasoning: '调味',
};

/**
 * 「这行是不是调味料」——按**名称/备注里的词**判断。
 *
 * ⚠️ 这是启发式，不是分类学。库里的 `recipe_ingredient` 没有「原料/调料」这一列
 * （schema 不改），所以只能从文字里认：命中「酱油/盐/糖/醋/油$…」这类词的当调味。
 * 拿不准的**一律不当调味**（宁可把它放主料/辅料，也不要把 500 克主料藏进调味里）。
 */
const SEASONING_RE =
  /酱油|生抽|老抽|鱼露|蚝油|豆瓣|豆豉|醋|盐|糖|味噌|味淋|料酒|黄酒|米酒|酒精|胡椒|花椒|辣椒粉|五香粉|咖喱粉|香料|香精|味精|鸡精|淀粉|泡打粉|小苏打|酵母|明胶|琼脂|吉利丁|乳化|稳定剂|增稠|油/;

/** 有重量才会参与「主料」判定：≥ 成品总量的这个比例算主料 */
const MAIN_WEIGHT_RATIO = 0.1;

/**
 * 这一行的克重。服务端匹配到成分表的行有 `grams`；
 * 没匹配到的（书稿里大半材料在成分表里没有）只有「用量 + 单位」，
 * 单位本身就是克/毫升时把数值当克重用 —— 只用于**分组**，不显示。
 */
function ingredientWeightG(ing: DetailIngredient): number | null {
  if (ing.grams != null && Number.isFinite(ing.grams) && ing.grams > 0) return ing.grams;
  if (
    ing.quantity != null &&
    Number.isFinite(ing.quantity) &&
    ing.quantity > 0 &&
    isMetricUnitName(ing.unitName)
  ) {
    return ing.quantity;
  }
  return null;
}

/**
 * 用料 → 主料 / 辅料 / 调味三组（保持原书顺序，组内不改序）。
 *
 * 判据优先级（代码就是判据，别在别处再写一套）：
 *  ① 名称/备料说明命中调味词，且**用量不超过总量 30%** → 调味
 *     （黄油蛋糕里 200 克黄油是主料，不能因为名字里有「油」就塞进调味）
 *  ② 有重量且 ≥ 总量 10% → 主料
 *  ③ 其余 → 辅料
 *  ④ 整道菜**完全没有重量信息**时不做比例判断，非调味的一律进主料
 *     （无依据的"平均分配"比单列一组更误导：用户会以为那是原书的分类）
 */
function groupIngredients(
  ingredients: DetailIngredient[],
): Array<{ key: IngredientGroupKey; items: DetailIngredient[] }> {
  const weights = ingredients.map(ingredientWeightG);
  const total = weights.reduce<number>((sum, weight) => sum + (weight ?? 0), 0);
  const buckets: Record<IngredientGroupKey, DetailIngredient[]> = {
    main: [],
    side: [],
    seasoning: [],
  };

  ingredients.forEach((ing, index) => {
    const weight = weights[index] ?? null;
    const looksSeasoning = SEASONING_RE.test(
      `${ing.foodName ?? ''} ${ing.originalText ?? ''} ${ing.note ?? ''}`,
    );
    const share = weight != null && total > 0 ? weight / total : null;

    if (looksSeasoning && (share == null || share <= 0.3)) {
      buckets.seasoning.push(ing);
      return;
    }
    if (share != null && share >= MAIN_WEIGHT_RATIO) {
      buckets.main.push(ing);
      return;
    }
    if (total <= 0) {
      buckets.main.push(ing);
      return;
    }
    buckets.side.push(ing);
  });

  return (['main', 'side', 'seasoning'] as const)
    .map((key) => ({ key, items: buckets[key] }))
    .filter((group) => group.items.length > 0);
}

/* ---------------------------- 阶段分组 ---------------------------- */

interface RecipePhase {
  key: string;
  steps: DetailStep[];
  /** 这一阶段带进来的用料（只有分区来自书稿时才有） */
  ingredients: DetailIngredient[];
  /**
   * 书稿的分区名（`组块 1` 之类）；没有就是 null。
   * **只用于分组，不作为标题显示** —— 理由见 StepPanel 块头那段注释。
   */
  bookSection: string | null;
}

/** 没有任何分区信息时，兜底的阶段切分粒度（见 derivePhases 的注释） */
const PHASE_FALLBACK_SIZE = 5;

/**
 * 步骤 → 阶段。
 *
 * ## 权宜之计（重要，别当成数据模型）
 *
 * `recipe_step` **没有阶段/分组列**，schema 不改（硬约束）。能用的只有两条既有信息：
 *   ① `recipe_step.linked_ingredient_ids` —— 这一步用到哪几味料；
 *   ② `recipe_ingredient.section` —— 书稿版面里的「组块 N」（原书一栏一栏的排版分组）。
 *
 * 于是：**步骤关联的（序最靠前的）那味料，它属于哪个组块，这一步就属于哪个阶段**。
 * 实测《粤式炒饭》这样分出来正好 6 段、步数 3/2/1/2/4/2 —— 与提案里
 * 「阶段 2 / 6」的读法一致。步骤没关联用料（或关联的料没有组块）时**沿用上一阶段**，
 * 不单开一个"无分区"阶段把节奏打碎。
 *
 * 书稿里没有组块（自建菜谱）时**没有真实阶段可依**，只能按固定步数均分：
 * 这一步只是给版面一个呼吸（每 5 步分一段），不代表任何烹饪语义 ——
 * 界面上的「阶段 N」是版式序号，不是原书说法（所以也不给它配菜品式的小标题）。
 */
function derivePhases(detail: RecipeDetail): RecipePhase[] {
  const { steps, ingredients } = detail;
  if (steps.length === 0) return [];

  const orderById = new Map(ingredients.map((ing) => [ing.id, ing.order]));
  const sectionById = new Map(ingredients.map((ing) => [ing.id, ing.section]));

  /** 每一步 → 它所属的书稿分区（取关联用料里排序最靠前的那一行的 section） */
  const sectionOfStep = steps.map((step) => {
    const target = [...step.linkedIngredientIds]
      .filter((id) => orderById.has(id))
      .sort((a, b) => (orderById.get(a) ?? 0) - (orderById.get(b) ?? 0))[0];
    const section = target == null ? null : (sectionById.get(target) ?? null);
    return section && section.trim() ? section.trim() : null;
  });

  // 一条分区信息都没有 → 均分兜底（纯排版用，不谎称来自原书）
  if (!sectionOfStep.some((section) => section != null)) {
    const phases: RecipePhase[] = [];
    for (let start = 0; start < steps.length; start += PHASE_FALLBACK_SIZE) {
      phases.push({
        key: `fallback-${start}`,
        steps: steps.slice(start, start + PHASE_FALLBACK_SIZE),
        ingredients: [],
        bookSection: null,
      });
    }
    return phases;
  }

  const phases: RecipePhase[] = [];
  let previous: string | null = null;
  for (const step of steps) {
    const index = steps.indexOf(step);
    const section: string | null = sectionOfStep[index] ?? previous;
    previous = section;
    const last = phases[phases.length - 1];
    if (last && last.bookSection === section) {
      last.steps.push(step);
    } else {
      phases.push({
        key: `phase-${section ?? 'none'}-${step.idx}`,
        steps: [step],
        ingredients: [],
        bookSection: section,
      });
    }
  }

  for (const phase of phases) {
    if (!phase.bookSection) continue;
    phase.ingredients = ingredients.filter((ing) => ing.section?.trim() === phase.bookSection);
  }
  return phases;
}

/* ----------------------------- 主组件 ----------------------------- */

export function RecipeDetailView({
  slug,
  cook,
  initialRecipe,
  dataSource,
}: {
  slug: string;
  cook: boolean;
  initialRecipe: RecipeSummaryProp | null;
  dataSource: string;
}) {
  // 演示模式下 /api/recipes/[slug] 没有真实详情，但服务端已经把菜谱摘要传了进来。
  // 这里用它直接构造演示详情作为首屏内容，避免「先闪一下骨架、再补数据」。
  // 数据库模式没有可用的兜底，保持骨架等真实接口返回。
  const seedDemo = dataSource === 'demo' && initialRecipe != null;

  const [detail, setDetail] = React.useState<RecipeDetail | null>(() => {
    if (!seedDemo || !initialRecipe) return null;
    const demo = buildDemoDetail(initialRecipe);
    return { ...demo, ingredients: fillDemoRatios(demo.ingredients) };
  });
  const [loading, setLoading] = React.useState(!seedDemo);
  const [error, setError] = React.useState<string | null>(null);
  const [isDemoDetail, setIsDemoDetail] = React.useState(seedDemo);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await fetchJson<{ data: ApiDetail }>(`/api/recipes/${encodeURIComponent(slug)}`);
    if ('error' in result) {
      // 演示模式没有真实详情 → 用演示数据兜底；其它失败才报错
      if (initialRecipe) {
        setIsDemoDetail(true);
        setDetail((prev) => {
          if (prev) return prev;
          const demo = buildDemoDetail(initialRecipe);
          return { ...demo, ingredients: fillDemoRatios(demo.ingredients) };
        });
        setError(null);
      } else {
        setError(result.error.message);
      }
    } else {
      const row = result.data;
      setDetail({
        id: row.id,
        slug: row.slug,
        name: row.name,
        aliases: (row.aliases ?? []).filter(
          (alias): alias is string => typeof alias === 'string' && alias.trim().length > 0,
        ),
        servings: row.servings,
        prepMin: row.prepMin,
        cookMin: row.cookMin,
        difficulty: row.difficulty,
        cuisine: row.cuisine,
        tasteTags: row.tasteTags ?? [],
        description: row.description,
        rating: row.rating,
        isFavorite: row.isFavorite,
        tags: row.tags ?? [],
        categories: row.categories ?? [],
        tools: row.tools ?? [],
        lastMadeAt: row.lastMadeAt,
        source: row.source,
        attribution: row.attribution ?? null,
        yieldWeightG: row.yieldWeightG ?? null,
        edition: row.edition ?? null,
        coverImage: row.coverImage ?? null,
        images: (row.images ?? []).filter(
          (image): image is string => typeof image === 'string' && image.length > 0,
        ),
        footnotes: row.footnotes ?? [],
        ingredients: row.ingredients.map((ing) => ({
          id: ing.id,
          foodId: ing.foodId,
          foodName: ing.foodName,
          unitId: ing.unitId,
          unitName: ing.unitName,
          quantity: ing.quantity,
          amountText: ing.amountText ?? null,
          note: ing.note,
          originalText: ing.originalText,
          section: ing.section,
          order: ing.order,
          grams: ing.grams ?? null,
          ratioPercent: ing.ratioPercent ?? null,
          isRatioBase: ing.isRatioBase ?? false,
        })),
        steps: row.steps.map((s) => ({
          idx: s.idx,
          title: s.title,
          text: s.text,
          linkedIngredientIds: s.linkedIngredientIds ?? [],
        })),
        perServing: row.nutrition
          ? {
              calories: row.nutrition.perServingKcal ?? 0,
              proteinContent: row.nutrition.protein ?? 0,
              fatContent: row.nutrition.fat ?? 0,
              carbohydrateContent: row.nutrition.carbs ?? 0,
              saturatedFatContent: 0,
              transFatContent: 0,
              unsaturatedFatContent: 0,
              fiberContent: row.nutrition.fiber ?? 0,
              sugarContent: 0,
              sodiumContent: row.nutrition.sodium ?? 0,
              cholesterolContent: 0,
            }
          : null,
        nutrition: row.nutrition
          ? {
              perServingKcal: row.nutrition.perServingKcal,
              protein: row.nutrition.protein,
              fat: row.nutrition.fat,
              carbs: row.nutrition.carbs,
              fiber: row.nutrition.fiber,
              sodium: row.nutrition.sodium,
              totalWeightG: row.nutrition.totalWeightG ?? null,
            }
          : null,
      });
      setIsDemoDetail(false);
    }
    setLoading(false);
  }, [slug, initialRecipe]);

  React.useEffect(() => {
    void load();
  }, [load]);

  // 只有「还没有任何内容」时才显示骨架；已有演示兜底内容就继续渲染。
  // 服务端摘要能拿到时（数据库模式也有），先把菜名/份数/热量画出来 —— 别让首屏空着。
  if (loading && !detail) {
    return (
      <div className="space-y-3 lg:space-y-4">
        {initialRecipe && !cook ? <RecipePreviewHeader summary={initialRecipe} /> : null}
        <CardSkeleton lines={3} />
        <ListSkeleton rows={2} />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <ErrorState what="这道菜谱打不开" detail={error ?? undefined} onRetry={() => void load()} />
    );
  }

  return cook ? (
    <CookMode detail={detail} isDemo={isDemoDetail} />
  ) : (
    <ViewMode detail={detail} isDemo={isDemoDetail} />
  );
}

/* ------------------------- 首屏摘要（服务端预渲染） ------------------------- */

/**
 * 详情还在路上时先渲染的报头。
 *
 * 书稿导入后库里有 620 道，服务端以前只从 dashboard 的 30 条里找摘要 →
 * 95% 的详情页打开时首屏是空的。现在每道菜都有一条真实摘要，这里先画出来，
 * 骨架只留给还没到的部分。
 */
function RecipePreviewHeader({ summary }: { summary: RecipeSummaryProp }) {
  return (
    <div className="rounded-lg border border-line bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className={cls(SERIF, 'text-num font-semibold leading-tight text-ink')}>
            {summary.name}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-100 text-ink-3">
            <span className="tnum">{summary.servings} 份</span>
            {summary.perServingKcal != null ? (
              <>
                <span aria-hidden className="text-line">
                  ·
                </span>
                <span className="tnum">{formatKcal(summary.perServingKcal)} 千卡/份</span>
              </>
            ) : null}
          </p>
          {summary.tags.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {summary.tags.slice(0, 4).map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center rounded-pill bg-canvas-2 px-2.5 py-0.5 text-75 text-ink-2"
                >
                  {tag}
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className="shrink-0">
          <InlineLoading label="正在读取配方" />
        </div>
      </div>
    </div>
  );
}

/* ----------------------------- VIEW ----------------------------- */

function ViewMode({ detail, isDemo }: { detail: RecipeDetail; isDemo: boolean }) {
  const router = useRouter();
  const [servings, setServings] = React.useState(detail.servings);
  const [mealType, setMealType] = React.useState<MealType>('dinner');
  const [busy, setBusy] = React.useState(false);
  const [favorite, setFavorite] = React.useState(detail.isFavorite);
  const [favBusy, setFavBusy] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [deleteBusy, setDeleteBusy] = React.useState(false);

  /** 收藏：PUT /api/recipes/[slug] { isFavorite }，失败走 toast */
  async function toggleFavorite() {
    const next = !favorite;
    setFavBusy(true);
    const result = await fetchJson<{ data: unknown }>(
      `/api/recipes/${encodeURIComponent(detail.slug)}`,
      {
        method: 'PUT',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
        body: JSON.stringify({ isFavorite: next }),
      },
    );
    setFavBusy(false);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    setFavorite(next);
    toast.success(next ? '已收藏' : '已取消收藏');
  }

  async function logMeal() {
    setBusy(true);
    const result = await fetchJson<{ data: { id: number } }>('/api/meal-logs', {
      method: 'POST',
      headers: { 'Idempotency-Key': newIdempotencyKey() },
      body: JSON.stringify({
        mealType,
        recipeId: detail.id > 0 ? detail.id : undefined,
        servings,
        source: 'manual',
      }),
    });
    setBusy(false);
    if ('error' in result) {
      toast.error(result.error.message);
      return;
    }
    toast.success(`已记入${MEAL_TYPE_LABELS[mealType]}`);
  }

  /** 分享：能用系统分享就用，不能用就复制链接（两端都无第三方依赖） */
  async function shareRecipe() {
    const url = typeof window === 'undefined' ? '' : window.location.href;
    if (!url) return;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ title: detail.name, url });
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        toast.success('链接已复制');
        return;
      }
      toast.error('这个环境不支持分享');
    } catch {
      // 用户取消系统分享面板 → 不提示（不是错误）
    }
  }

  /** 删除：DELETE /api/recipes/[slug]（服务端是软删除，历史饮食快照不受影响） */
  async function deleteRecipe() {
    setDeleteBusy(true);
    const result = await fetchJson<{ data: unknown }>(
      `/api/recipes/${encodeURIComponent(detail.slug)}`,
      {
        method: 'DELETE',
        headers: { 'Idempotency-Key': newIdempotencyKey() },
      },
    );
    setDeleteBusy(false);
    if ('error' in result) {
      toast.error(result.error.message);
      setConfirmDelete(false);
      return;
    }
    toast.success('已删除这道菜谱');
    router.push('/recipes');
  }

  const chips = buildChips(detail);
  const scanImage = detail.images[0] ?? detail.coverImage ?? null;
  /*
    书稿里有 11 条 OCR 没识别出步骤、2 条连原料都没有（`微波番茄粉`）。
    这不是 bug 也不是"空状态"：原书那一页就是一张扫描图，界面必须把它当**正常条目**对待 ——
    默认展开原书对照让人直接核对，而不是给一张空表格。空表格比没有更糟。
  */
  const emptyRecipe = detail.ingredients.length === 0 && detail.steps.length === 0;

  // 章节目录（只在窄屏当 tab 用；宽屏两侧栏同时可见，不需要它）
  const sections = React.useMemo(() => {
    const items: Array<{ id: string; label: string; count?: number }> = [];
    if (!emptyRecipe) {
      items.push({ id: 'ingredients', label: '用料', count: detail.ingredients.length });
      items.push({ id: 'steps', label: '做法', count: detail.steps.length });
      items.push({ id: 'nutrition', label: '营养' });
    }
    if (scanImage) items.push({ id: 'scan', label: '原书' });
    return items;
  }, [emptyRecipe, detail.ingredients.length, detail.steps.length, scanImage]);

  return (
    <RecipeScope detail={detail} className="space-y-4 lg:space-y-5">
      <DetailHero
        detail={detail}
        isDemo={isDemo}
        chips={chips}
        favorite={favorite}
        favBusy={favBusy}
        onToggleFavorite={() => void toggleFavorite()}
        onShare={() => void shareRecipe()}
        confirmDelete={confirmDelete}
        deleteBusy={deleteBusy}
        onAskDelete={() => setConfirmDelete(true)}
        onCancelDelete={() => setConfirmDelete(false)}
        onConfirmDelete={() => void deleteRecipe()}
        servings={servings}
        mealType={mealType}
        onMealTypeChange={setMealType}
        busy={busy}
        onLogMeal={() => void logMeal()}
      />

      {sections.length > 1 ? <SectionTabs items={sections} /> : null}

      {emptyRecipe ? null : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start lg:gap-5">
          <IngredientPanel detail={detail} servings={servings} />
          <StepPanel detail={detail} servings={servings} />
        </div>
      )}

      {emptyRecipe ? null : (
        <NutritionPanel detail={detail} servings={servings} setServings={setServings} />
      )}

      {scanImage ? (
        <BookScanSection
          image={scanImage}
          name={detail.name}
          page={parseBookRef(detail.attribution)?.page ?? null}
          defaultOpen={emptyRecipe}
          notice={
            emptyRecipe ? '原书该条目 OCR 未识别出原料与步骤，可直接查看扫描原件核对。' : null
          }
        />
      ) : null}
    </RecipeScope>
  );
}

/**
 * 报头 chips：菜系 + 形态（recipe_category）+ 风味，最多 6 个。
 * 书稿的 16 维标签不适合全铺在报头上（那是「标签墙」，不是信息层级），先给最相关的几个。
 */
function buildChips(detail: RecipeDetail): string[] {
  const candidates = [detail.cuisine, ...detail.categories, ...detail.tasteTags, ...detail.tags];
  const out: string[] = [];
  for (const item of candidates) {
    const name = item?.trim();
    if (!name || out.includes(name)) continue;
    out.push(name);
    if (out.length >= 6) break;
  }
  return out;
}

/* ------------------------------ hero ------------------------------ */

/**
 * 报头（hero）。
 *
 * 版式按提案 03「详情 / 顶部」：
 *   类型短线 + 类型名 → 衬线大菜名 → 别名 → 风味 chip → 出处/版本/成品量 →
 *   操作（收藏 / 开始烹饪 / 分享 / 删除）→ 四项计数（用料 · 步骤 · 份数 · 总时长）。
 *
 * 计数那一条用**发丝竖线**分格而不是色块：四个数字之间只需要一条 1px 的线，
 * 加底色反而会把"信息"画成"按钮"。
 */
function DetailHero({
  detail,
  isDemo,
  chips,
  favorite,
  favBusy,
  onToggleFavorite,
  onShare,
  confirmDelete,
  deleteBusy,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
  servings,
  mealType,
  onMealTypeChange,
  busy,
  onLogMeal,
}: {
  detail: RecipeDetail;
  isDemo: boolean;
  chips: string[];
  favorite: boolean;
  favBusy: boolean;
  onToggleFavorite: () => void;
  onShare: () => void;
  confirmDelete: boolean;
  deleteBusy: boolean;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  servings: number;
  mealType: MealType;
  onMealTypeChange: (value: MealType) => void;
  busy: boolean;
  onLogMeal: () => void;
}) {
  const type = recipeTypeOf(detail);
  const bookRef = parseBookRef(detail.attribution);
  const totalMin = (detail.prepMin ?? 0) + (detail.cookMin ?? 0);
  const durationText = formatDuration(totalMin);
  const untrustedDuration = isUntrustedDuration(totalMin);
  const yieldG = detail.yieldWeightG ?? detail.nutrition?.totalWeightG ?? null;

  /** 四项计数：数值与单位分开排（单位降一级），缺数据是「—」而不是 0 */
  const stats: Array<{ key: string; label: string; value: string; unit: string; text?: string }> = [
    { key: 'ingredients', label: '用料', value: String(detail.ingredients.length), unit: '项' },
    { key: 'steps', label: '步骤', value: String(detail.steps.length), unit: '步' },
    { key: 'servings', label: '份数', value: String(detail.servings), unit: '份' },
    untrustedDuration
      ? { key: 'time', label: '总时长', value: '—', unit: '', text: durationText ?? '见步骤' }
      : durationText
        ? {
            key: 'time',
            label: '总时长',
            value: splitDuration(totalMin).value,
            unit: splitDuration(totalMin).unit,
          }
        : { key: 'time', label: '总时长', value: '—', unit: '' },
  ];

  // 超长菜名（书稿里有 245 字的一"条"）降一档字号，否则 44px 会占掉三屏
  const longName = detail.name.length > 24;

  // 菜系已经在上一行（类型短线那一行）显示过了，chips 里再来一次是重复信息
  const visibleChips = chips.filter((chip) => chip !== detail.cuisine);

  /** 出处 / 版本 / 成品量：三条都是"这道菜从哪来"，用一个 · 分隔成一行 */
  const metaItems: React.ReactNode[] = [];
  if (detail.attribution) {
    metaItems.push(
      <span key="attribution" className="inline-flex items-center gap-1">
        <BookOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
        {/* 解析得到的卷/页用固定格式重排（与列表页角标同一套文案）；解析不到就原样显示 */}
        {bookRef
          ? `《现代主义烹调》第${bookRef.volume}卷 · ${bookRef.page} 页`
          : detail.attribution}
      </span>,
    );
  }
  if (detail.edition) metaItems.push(<span key="edition">{detail.edition}</span>);
  if (yieldG != null) {
    metaItems.push(
      <span key="yield">
        成品 <span className="tnum text-ink-2">{formatYield(yieldG)}</span>
      </span>,
    );
  }

  return (
    <header
      className={cls(
        'relative overflow-hidden rounded-lg border border-line bg-card px-4 py-5 sm:px-6 sm:py-6',
        GRAIN,
      )}
    >
      {/* 类型短线 + 类型名：全页唯一的"颜色入口" */}
      <p
        className={cls(
          'flex flex-wrap items-center gap-2 text-75 font-semibold tracking-label',
          'r2-tc',
        )}
      >
        <span aria-hidden className="h-px w-4 r2-tbg" />
        {type.label}
        {detail.cuisine ? (
          <>
            <span aria-hidden className="text-line">
              /
            </span>
            <span className="text-ink-3">{detail.cuisine}</span>
          </>
        ) : null}
        {isDemo ? <Badge tone="neutral">演示数据</Badge> : null}
      </p>

      <h1
        className={cls(
          SERIF,
          'mt-2 break-words font-semibold tracking-title text-ink',
          longName ? 'text-450 sm:text-500' : 'text-num',
        )}
      >
        {detail.name}
      </h1>

      {detail.aliases.length > 0 ? (
        <p className="mt-1.5 text-100 leading-snug text-ink-3">
          又名 · {detail.aliases.join(' · ')}
        </p>
      ) : null}

      {detail.description ? (
        <p className="mt-2 line-clamp-3 max-w-prose text-100 leading-relaxed text-ink-2">
          {detail.description}
        </p>
      ) : null}

      {visibleChips.length > 0 || detail.difficulty ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {visibleChips.map((chip) => (
            <span
              key={chip}
              className="inline-flex items-center rounded-pill bg-canvas-2 px-2.5 py-0.5 text-75 text-ink-2"
            >
              {chip}
            </span>
          ))}
          {detail.difficulty ? (
            <span className="inline-flex items-center rounded-pill bg-canvas-2 px-2.5 py-0.5 text-75 text-ink-2">
              {RECIPE_DIFFICULTY_LABELS[detail.difficulty as RecipeDifficulty] ?? detail.difficulty}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* 出处 / 版本 / 成品量：三条都是"这道菜从哪来"，排成一行细字，不占层级 */}
      {metaItems.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-100 leading-snug text-ink-3">
          {metaItems.map((item, index) => (
            // 分隔点与它后面那条放在同一个 inline-flex 盒里：否则折行时会出现「行尾孤零零一个点」。
            // 窄屏这东西经常折成两行、行首又冒出「· 第6卷」—— 所以 sm 以下干脆不显示点，
            // 靠 12px 的间距分组（实测这样读起来最干净）。
            <span key={index} className="inline-flex items-center gap-2">
              {index > 0 ? (
                <span aria-hidden className="hidden text-ink-3 sm:inline">
                  ·
                </span>
              ) : null}
              {item}
            </span>
          ))}
        </div>
      ) : null}

      {/* 操作 */}
      {confirmDelete ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <span className="text-100 text-ink-2">
            删除后不可恢复（软删除，历史饮食记录不受影响）。
          </span>
          <Button variant="outline" size="sm" onClick={onCancelDelete} disabled={deleteBusy}>
            取消
          </Button>
          <Button variant="danger" size="sm" onClick={onConfirmDelete} disabled={deleteBusy}>
            {deleteBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Trash2 className="h-4 w-4" aria-hidden />
            )}
            确认删除
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-stretch gap-2">
          {/*
            操作行：手机上一排次要动作（收藏 / 分享 / 删除）+ 下一行整宽主按钮（开始烹饪）；
            宽屏（lg）把它们收回一排：收藏 / 开始烹饪 / 分享 / 删除。
            为什么不硬塞一排：实测卡片内容宽度 390 → 324px、320 → 254px，而
            「收藏 100 + 分享 44 + 删除 44 + 间距 24」已经吃掉 212px —— 390 上留给
            主按钮的只有 112px，比「▶ 开始烹饪」本身需要的 ~120px 还窄。
            硬塞的结果是字号被压成竖排（实测 320 上「开/始/烹/饪」四行）或末尾图标掉行。
            折成两排之后，主按钮拿到整宽，拇指更容易按；次级动作也不至于孤零零掉一行。
          */}
          <Button
            variant="outline"
            size="md"
            onClick={onToggleFavorite}
            disabled={favBusy}
            aria-pressed={favorite}
            className="order-1 shrink-0"
          >
            {favBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Bookmark
                className={cls('h-4 w-4', favorite && 'fill-current text-accent')}
                aria-hidden
              />
            )}
            {favorite ? '已收藏' : '收藏'}
          </Button>
          <Button
            variant="outline"
            size="icon"
            onClick={onShare}
            aria-label="分享这道菜谱"
            className="order-2 shrink-0"
          >
            <Share2 className="h-4 w-4" aria-hidden />
          </Button>
          <Button
            variant="outline"
            size="icon"
            onClick={onAskDelete}
            aria-label="删除这道菜谱"
            className="order-3 shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
          <Link
            href={`/recipes/${detail.slug}?cook=1`}
            className={cls(
              PRIMARY_ACTION_CLASS,
              'order-4 w-full whitespace-nowrap lg:order-2 lg:w-auto lg:flex-none lg:min-w-40',
            )}
          >
            <Play className="h-4 w-4" aria-hidden />
            开始烹饪
          </Link>
        </div>
      )}

      {/* 四项计数：发丝竖线分格 */}
      <dl className="mt-4 grid grid-cols-4 border-t border-line pt-3">
        {stats.map((stat, index) => (
          <div
            key={stat.key}
            className={cls('min-w-0 px-2 first:pl-0', index > 0 && 'border-l border-line')}
          >
            <dt className="text-75 tracking-label text-ink-3">{stat.label}</dt>
            <dd className="mt-1">
              {stat.text ? (
                <span className="block text-100 font-medium leading-snug text-ink-2">
                  {stat.text}
                </span>
              ) : (
                <span className="flex flex-wrap items-baseline gap-1">
                  <span className={cls(SERIF, 'tnum text-450 font-semibold leading-none text-ink')}>
                    {stat.value}
                  </span>
                  {stat.unit ? <span className="text-75 text-ink-3">{stat.unit}</span> : null}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>

      {/* 记入饮食日志：报头底部一条（保留原有能力，视觉上压到最轻） */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <span className="text-100 text-ink-3">记入</span>
        <select
          value={mealType}
          onChange={(event) => onMealTypeChange(event.target.value as MealType)}
          className="min-h-tap rounded-sm border border-line bg-canvas px-2 text-100 text-ink outline-none"
          aria-label="选择餐次"
        >
          {MEAL_TYPES.map((type) => (
            <option key={type} value={type}>
              {MEAL_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
        <span className="tnum text-100 text-ink-3">{servings} 份</span>
        <Button variant="outline" size="sm" onClick={onLogMeal} disabled={busy}>
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <UtensilsCrossed className="h-4 w-4" aria-hidden />
          )}
          写入饮食日志
        </Button>
      </div>
    </header>
  );
}

/* ---------------------------- 章节目录 ---------------------------- */

/**
 * 窄屏的「用料 / 做法 / 营养 / 原书」目录。
 *
 * 用**滚动定位**而不是显隐切换：切换会把内容藏起来（截图/读屏/回退都只能用一次），
 * 滚动定位则是"目录"的本义，且不需要额外状态。当前项由 IntersectionObserver 标出。
 */
function SectionTabs({ items }: { items: Array<{ id: string; label: string; count?: number }> }) {
  const [active, setActive] = React.useState(items[0]?.id ?? '');

  React.useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const targets = items
      .map((item) => document.getElementById(item.id))
      .filter((element): element is HTMLElement => element != null);
    if (targets.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible?.target.id) setActive(visible.target.id);
      },
      { rootMargin: '-15% 0px -70% 0px', threshold: [0, 0.25, 0.5, 1] },
    );
    for (const target of targets) observer.observe(target);
    return () => observer.disconnect();
  }, [items]);

  return (
    <nav aria-label="页内章节" className="lg:hidden">
      <div className="flex items-stretch border-y border-line">
        {items.map((item) => {
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() =>
                document
                  .getElementById(item.id)
                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              aria-current={isActive ? 'true' : undefined}
              className={cls(
                'relative flex min-h-tap flex-1 items-center justify-center gap-1.5 px-2 text-100 transition-colors duration-fast',
                isActive ? 'font-semibold text-ink' : 'text-ink-3',
              )}
            >
              {item.label}
              {item.count != null ? (
                <span className="tnum text-75 text-ink-3">{item.count}</span>
              ) : null}
              <span
                aria-hidden
                className={cls(
                  'absolute inset-x-3 bottom-0 h-px transition-colors duration-fast',
                  isActive ? 'r2-tbg' : 'bg-transparent',
                )}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/* ----------------------------- 用料 ----------------------------- */

/** 分区小标题：一段类型色短线 + 名称（+ 计数）。全站唯一允许出现类型色的地方之一。 */
function GroupLabel({ title, note }: { title: string; note?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span aria-hidden className="h-px w-3 translate-y-[-0.2em] r2-tbg" />
      <span className="text-75 font-semibold tracking-label text-ink-2">{title}</span>
      {note ? <span className="tnum text-75 text-ink-3">{note}</span> : null}
    </div>
  );
}

/**
 * 用料表。
 *
 * 三组（主料 / 辅料 / 调味）由 `groupIngredients` 按用量与词表判定，不是库里的列。
 * 数量右对齐 + 等宽数字；克数换算（`≈ N 克`）与「原文 160克（4个）」都保留原有逻辑；
 * 脚注（`footnotes`）渲染在表格下方 —— 它就是原书表下的注，放在别处会丢掉出处关系。
 */
function IngredientPanel({ detail, servings }: { detail: RecipeDetail; servings: number }) {
  const groups = groupIngredients(detail.ingredients);
  const hasRatio = detail.ingredients.some((ing) => ing.ratioPercent != null);

  return (
    <section id="ingredients" className="scroll-mt-24 rounded-lg border border-line bg-card p-4">
      <div className="flex items-end justify-between gap-3 border-b border-line pb-2">
        <h2 className={cls(SERIF, 'text-450 font-semibold text-ink')}>用料</h2>
        <p className="text-100 text-ink-3">
          <span className="tnum text-ink-2">{detail.ingredients.length}</span> 项 · {servings} 份
        </p>
      </div>

      {detail.ingredients.length === 0 ? (
        <p className="mt-3 text-100 text-ink-3">原书这一条没有提取到原料。</p>
      ) : (
        <div className="mt-3">
          {groups.map((group) => (
            <div key={group.key} className="mt-4 first:mt-0">
              {groups.length > 1 ? (
                <GroupLabel
                  title={INGREDIENT_GROUP_LABEL[group.key]}
                  note={`${group.items.length} 项`}
                />
              ) : null}
              <ul className={cls(groups.length > 1 && 'mt-1')}>
                {group.items.map((ing) => {
                  const facts = ingredientFacts(detail, ing, servings);
                  return (
                    <li
                      key={ing.id}
                      className="flex items-baseline gap-2 border-t border-line-soft py-2.5 first:border-t-0"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="text-200 leading-snug text-ink">{facts.name}</span>
                        {facts.note ? (
                          <span className="ml-1.5 text-75 leading-snug text-ink-3">
                            {facts.note}
                          </span>
                        ) : null}
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="tnum text-200 font-medium text-ink">
                          {facts.amountLabel}
                        </span>
                        {facts.scaledGrams != null ? (
                          <span className="tnum block text-75 text-ink-3">
                            ≈ {Math.round(facts.scaledGrams)} 克
                          </span>
                        ) : null}
                        {facts.amountSource ? (
                          <span className="block text-75 text-ink-3">
                            原文 {facts.amountSource}
                          </span>
                        ) : null}
                      </div>
                      {hasRatio ? (
                        <div className="w-11 shrink-0 text-right">
                          {ing.ratioPercent != null ? (
                            <span className="tnum text-75 text-ink-3">
                              {formatRatio(ing.ratioPercent)}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      {/* 脚注：不显示 0 条脚注的空白区 */}
      {detail.footnotes.length > 0 ? (
        <div className="mt-4 space-y-1 border-t border-line pt-3">
          {detail.footnotes.map((footnote, index) => (
            <p key={`${footnote.marker}-${index}`} className="text-100 leading-snug text-ink-2">
              <span className="tnum mr-1.5 r2-tc">{footnote.marker}</span>
              {footnote.text}
            </p>
          ))}
        </div>
      ) : null}

      {detail.ingredients.length > 0 &&
      detail.ingredients.filter((ing) => ing.foodId != null).length < detail.ingredients.length ? (
        <p className="mt-3 text-75 leading-snug text-ink-3">
          成分表覆盖{' '}
          <span className="tnum text-ink-2">
            {detail.ingredients.filter((ing) => ing.foodId != null).length}/
            {detail.ingredients.length}
          </span>{' '}
          行 —— 未匹配的行不影响按原书用量做菜。
        </p>
      ) : null}
    </section>
  );
}

/* ----------------------------- 做法 ----------------------------- */

/**
 * 做法：按阶段分组的步骤。
 *
 * 阶段怎么来的见 `derivePhases` 的注释（`recipe_step` 没有阶段列，用的是
 * "步骤关联用料 → 用料所属组块"这条既有链路，属于权宜之计）。
 * 每个阶段顶部列出这一阶段带进来的用料 —— 原书那个「组块」本来就是"这一批料一起下锅"；
 * 块头的名字就靠这排用料 + 步骤范围说话，不再另起一个编号或编一个菜名式的标题。
 */
function StepPanel({ detail, servings }: { detail: RecipeDetail; servings: number }) {
  const phases = React.useMemo(() => derivePhases(detail), [detail]);

  return (
    <section id="steps" className="scroll-mt-24 rounded-lg border border-line bg-card p-4">
      <div className="flex items-end justify-between gap-3 border-b border-line pb-2">
        <h2 className={cls(SERIF, 'text-450 font-semibold text-ink')}>做法</h2>
        <p className="text-100 text-ink-3">
          <span className="tnum text-ink-2">{detail.steps.length}</span> 步
          {phases.length > 1 ? (
            <>
              {' · '}
              <span className="tnum text-ink-2">{phases.length}</span> 个阶段
            </>
          ) : null}
        </p>
      </div>

      {detail.steps.length === 0 ? (
        <p className="mt-3 text-100 text-ink-3">原书未提取到步骤，见下方「原书对照」。</p>
      ) : (
        <div className="mt-3 space-y-3">
          {phases.map((phase, phaseIndex) => {
            const firstIdx = phase.steps[0]?.idx ?? phaseIndex + 1;
            const lastIdx = phase.steps[phase.steps.length - 1]?.idx ?? firstIdx;
            return (
              <div key={phase.key} className="rounded-md border border-line-soft bg-canvas-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  {/*
                    块头只写「阶段 N」一个编号。
                    原书的分区名（`组块 3`）**不显示**：`组块`是书稿排版术语（那一栏的位置），
                    和「阶段 3」说的是同一件事，两个编号并排读起来像没写完。
                    也不合成语义名：`recipe_step.title` 实测 6226 条全为 NULL、
                    表里没有 phase 列 —— 靠动词猜出来的「煎炒香菇」一旦猜错，
                    比没有名字更糟（用户会把它当原书说法）。
                  */}
                  <span
                    className={cls(
                      'flex items-baseline gap-1.5 text-75 font-semibold tracking-label',
                      'r2-tc',
                    )}
                  >
                    <span aria-hidden className="h-px w-3 r2-tbg" />
                    阶段 {phaseIndex + 1}
                  </span>
                  <span className="tnum text-75 text-ink-3">
                    {firstIdx === lastIdx ? `步骤 ${firstIdx}` : `步骤 ${firstIdx}–${lastIdx}`}
                  </span>
                </div>

                {/* 这一阶段的用料（只在分区来自书稿时才有） */}
                {phase.ingredients.length > 0 ? (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {phase.ingredients.map((ing) => {
                      const facts = ingredientFacts(detail, ing, servings);
                      return (
                        <li
                          key={ing.id}
                          className="inline-flex items-baseline gap-1 rounded-pill bg-card px-2 py-0.5 text-75 text-ink-2"
                        >
                          {facts.name}
                          <span className="tnum text-ink-3">{facts.amountLabel}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}

                <ol className="mt-3 space-y-3">
                  {phase.steps.map((step) => {
                    const body = splitStepMarker(step.text);
                    const duration = parseStepDuration(body);
                    return (
                      <li key={step.idx} className="flex gap-2.5">
                        <span
                          className={cls(
                            SERIF,
                            'tnum mt-px w-5 shrink-0 text-right text-100 font-semibold',
                            'r2-tc',
                          )}
                        >
                          {step.idx}
                        </span>
                        <div className="min-w-0 flex-1">
                          {step.title ? (
                            <p className="text-100 font-semibold leading-snug text-ink">
                              {step.title}
                            </p>
                          ) : null}
                          <p className="text-200 leading-relaxed text-ink-2">
                            {renderStepBody(body)}
                          </p>
                          {duration ? (
                            <span className="mt-1.5 inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-75 r2-tsbg">
                              <Timer className="h-3 w-3 r2-tc" aria-hidden />
                              <span className="r2-tc">{duration}</span>
                            </span>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ----------------------------- 营养 ----------------------------- */

/**
 * 营养（每份 / 每 100 克）+ 份量缩放。
 *
 * 缺数据一律「—」，绝不补 0（见 DetailNutrition 的注释）。
 * 与营养物化同源：perServing 走 `@ash/core` 的 scaleServingNutrition。
 */
function NutritionPanel({
  detail,
  servings,
  setServings,
}: {
  detail: RecipeDetail;
  servings: number;
  setServings: React.Dispatch<React.SetStateAction<number>>;
}) {
  const nutrition = detail.nutrition;
  const perServing = detail.perServing;
  const totalNutrition = perServing ? scaleServingNutrition(perServing, servings) : null;
  const totalWeightG = nutrition?.totalWeightG ?? null;
  const unmatchedRows = detail.ingredients.filter((ing) => ing.foodId == null).length;
  const totalRows = detail.ingredients.length;

  /**
   * 每 100g：整份合计 ÷ 成品总重 × 100。
   * 与 `@ash/core` 的 toPer100g 是同一个公式；这里不用它，是因为它会把
   * 「没录入成分表」的养分补成 0 —— 本卡要求缺数据就显示「—」。
   */
  const per100 = (value: number | null): number | null => {
    if (value == null || totalWeightG == null || totalWeightG <= 0) return null;
    return (value * servings * 100) / totalWeightG;
  };

  const rows: Array<{ key: string; label: string; unit: string; perServingValue: number | null }> =
    [
      {
        key: 'kcal',
        label: '能量',
        unit: '千卡',
        perServingValue: nutrition?.perServingKcal ?? null,
      },
      { key: 'protein', label: '蛋白质', unit: '克', perServingValue: nutrition?.protein ?? null },
      { key: 'fat', label: '脂肪', unit: '克', perServingValue: nutrition?.fat ?? null },
      { key: 'carbs', label: '碳水', unit: '克', perServingValue: nutrition?.carbs ?? null },
      { key: 'fiber', label: '膳食纤维', unit: '克', perServingValue: nutrition?.fiber ?? null },
      { key: 'sodium', label: '钠', unit: '毫克', perServingValue: nutrition?.sodium ?? null },
    ];

  const hasNutrition = nutrition?.perServingKcal != null;
  const kcalPerServing = nutrition?.perServingKcal ?? null;

  return (
    <section id="nutrition" className="scroll-mt-24 rounded-lg border border-line bg-card p-4">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-2">
        <h2 className={cls(SERIF, 'text-450 font-semibold text-ink')}>营养</h2>
        <div className="flex items-center gap-2">
          <span className="text-100 text-ink-3">每份 · 每 100 克</span>
          {/* 份量缩放：+/-，数字等宽；份数同时影响用料表与合计 */}
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="sm"
              aria-label="减少份数"
              onClick={() => setServings((value) => Math.max(1, value - 1))}
              disabled={servings <= 1}
            >
              −
            </Button>
            <span className="tnum min-w-8 text-center text-200 font-semibold text-ink">
              {servings}
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label="增加份数"
              onClick={() => setServings((value) => value + 1)}
            >
              +
            </Button>
          </div>
        </div>
      </div>

      {!hasNutrition ? (
        <div className="mt-3">
          <InlineNote tone="warning">
            这道菜还没有营养数据（原料未匹配到成分表，或还没计算）。
          </InlineNote>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
          {/* 大数字：一份多少千卡。比环形图更符合"像一本书"的版式，也省一帧合成 */}
          <div className="shrink-0">
            <p className="flex items-baseline gap-1.5">
              <span className={cls(SERIF, 'tnum text-num font-semibold leading-none text-ink')}>
                {kcalPerServing != null ? formatNutrient(kcalPerServing) : '—'}
              </span>
              <span className="text-100 text-ink-3">千卡 / 份</span>
            </p>
            <p className="mt-1.5 text-75 text-ink-3">
              本次 <span className="tnum text-ink-2">{servings}</span> 份合计{' '}
              <span className="tnum font-semibold text-ink">
                {totalNutrition ? formatKcal(totalNutrition.calories) : '—'}
              </span>{' '}
              千卡
            </p>
            {totalWeightG != null ? (
              <p className="mt-1 text-75 text-ink-3">
                成品总重 <span className="tnum text-ink-2">{splitYield(totalWeightG).value}</span>{' '}
                {splitYield(totalWeightG).unit}
              </p>
            ) : null}
          </div>

          <div className="min-w-0 flex-1">
            {/* 数字表不铺满整行：铺满会在「成分」和数值之间留出一条空走廊 */}
            <table className="w-full max-w-md border-collapse">
              <thead>
                <tr className="text-75 tracking-label text-ink-3">
                  <th scope="col" className="pb-1 text-left font-medium">
                    成分
                  </th>
                  <th scope="col" className="pb-1 pl-2 text-right font-medium">
                    每份
                  </th>
                  <th scope="col" className="pb-1 pl-2 text-right font-medium">
                    每 100 克
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key} className="border-t border-line-soft">
                    <th
                      scope="row"
                      className="py-1.5 pr-2 text-left text-100 font-normal text-ink-2"
                    >
                      {row.label}
                    </th>
                    <td className="tnum py-1.5 pl-2 text-right text-200 text-ink">
                      {formatNutrient(row.perServingValue)}
                      <span className="ml-0.5 text-75 text-ink-3">{row.unit}</span>
                    </td>
                    <td className="tnum py-1.5 pl-2 text-right text-200 text-ink-2">
                      {formatNutrient(per100(row.perServingValue))}
                      <span className="ml-0.5 text-75 text-ink-3">{row.unit}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/*
        覆盖率说明必须按**数据来源**分叉 —— 这决定它是"事实"还是"警示"：
        · source==='book'：营养是原书标注的总量（importer 直接从打标 JSON 的
          tags.nutrition 落库），跟"我们匹配到几行食材"毫无关系，甚至比我们自己算的
          更可信。所以这里语气要中性，且要说清 foodId 匹配与否只影响单项明细/替换。
        · 其它来源：营养确实是我们按匹配到的成分表算的，覆盖不足就必须用警示语气，
          否则用户会把"部分合计"当成整道菜的真实数值。
        缺失一律显示「—」，绝不补 0。
      */}
      {hasNutrition ? (
        detail.source === 'book' ? (
          <p className="mt-3 text-75 leading-snug text-ink-3">
            本页营养按原书标注（每份含全部原料）。
            {unmatchedRows > 0 ? (
              <>
                其中 <span className="tnum">{totalRows - unmatchedRows}</span>/
                <span className="tnum">{totalRows}</span>{' '}
                行原料已关联食材库，用于单项明细与替换参考。
              </>
            ) : null}
          </p>
        ) : unmatchedRows > 0 ? (
          <div className="mt-3">
            <InlineNote tone="warning">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden />
              部分原料未录入成分表（<span className="tnum">{totalRows - unmatchedRows}</span>/
              <span className="tnum">{totalRows}</span> 行已匹配），数值为覆盖部分的合计。
            </InlineNote>
          </div>
        ) : null
      ) : null}
      {hasNutrition && totalWeightG == null && rows.some((row) => row.perServingValue != null) ? (
        <p className="mt-2 text-75 text-ink-3">未记录成品总重，暂不显示每 100 克口径。</p>
      ) : null}
    </section>
  );
}

/** 营养数值：缺数据（null）显示「—」，不显示 0 */
function formatNutrient(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return String(Math.round(value * 10) / 10);
}

/* ------------------------- 原书对照（扫描原件） ------------------------- */

function BookScanSection({
  image,
  name,
  page,
  defaultOpen = false,
  notice = null,
}: {
  image: string;
  name: string;
  page: number | null;
  /** OCR 没识别出内容时默认展开：这时扫描件就是全部内容，不该藏在一个折叠条后面 */
  defaultOpen?: boolean;
  /** 展开理由（只有"原书条目 OCR 无内容"这一种情况会传） */
  notice?: string | null;
}) {
  return (
    <section id="scan" className="scroll-mt-24 rounded-lg border border-line bg-card p-4">
      {notice ? (
        <div className="mb-3">
          <InlineNote tone="info">{notice}</InlineNote>
        </div>
      ) : null}
      {/*
        `open` 作为初始属性下发（不是受控组件）：用户手动折叠后，组件重渲染时
        这个值没变 → React 不会再把 open 写回去，交互照旧由浏览器负责。
      */}
      <details className="group" open={defaultOpen}>
        <summary className="flex min-h-tap cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 r2-tc" strokeWidth={1.5} aria-hidden />
            <span className={cls(SERIF, 'min-w-0 truncate text-300 font-semibold text-ink')}>
              原书对照{page != null ? ` · 第 ${page} 页` : ''}
            </span>
          </span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-ink-3 transition-transform duration-med ease-out group-open:rotate-180"
            strokeWidth={1.5}
            aria-hidden
          />
        </summary>
        <figure className="mt-3">
          <ScanImage path={image} name={name} />
          <figcaption className="mt-1.5 text-75 text-ink-3">
            {page != null ? `扫描原件 · 第 ${page} 页` : '扫描原件'}
          </figcaption>
        </figure>
      </details>
    </section>
  );
}

/**
 * 扫描图：加载失败（文件还没同步 / App 端地址不通）时给一句能看懂的话，不留破图。
 *
 * 不写 `width`/`height`：扫描件是整页裁切，实测 1200×(499~1357) 各不相同，
 * 写死一组尺寸会先按错的宽高比占位、加载完成再跳一下（CLS）。
 * 这里让浏览器按图片自身比例排版，外面套一个链接 —— 书页上的小字需要新窗口放大才看得清。
 */
function ScanImage({ path, name }: { path: string; name: string }) {
  const [failed, setFailed] = React.useState(false);
  if (failed) {
    return (
      <InlineNote tone="warning">
        扫描原件暂时打不开（图片文件可能还没同步到服务端，或手机端还没连上服务端）。
      </InlineNote>
    );
  }
  const src = resolveAssetUrl(path);
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="block rounded-sm focus-visible:outline-none"
      aria-label={`在新窗口打开《${name}》的原书扫描件`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 不能用 next/image：
          这个文件同时被手机 APK 的 Vite 构建打包，`next/image` 在那边没有替身，
          一旦引入整个 APK 构建会直接失败（而两端共用一份实现是硬约束）。
          扫描图是服务端 public/ 下的静态 PNG，next/image 的缩放收益也有限。 */}
      <img
        src={src}
        alt={`${name} 原书扫描件`}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        // 浅色下靠 border（--c-line）给一道细边；深色主题同一个 token 自动换
        className="w-full rounded-sm border border-line bg-canvas-2"
      />
    </a>
  );
}

/* ------------------------- 原料显示模型（两端共用） ------------------------- */

interface IngredientFacts {
  name: string;
  /** 备料说明（书稿的 prepDesc / 跨卷引用），弱化显示的第二级 */
  note: string | null;
  /** 换算到当前份数的用量（不带原文的括号补充） */
  amountLabel: string;
  /** 原文用量：只在它比换算值多带了信息时出现（「160克（4个）」这种补充不能丢） */
  amountSource: string | null;
  /** 换算出的克数旁注（非公制单位才有意义） */
  scaledGrams: number | null;
}

/**
 * 书稿的原料原文常写成「名，处理方式」（「香菇，切薄片」「鸡油，精炼的」）。
 * 两级排版就是把这个逗号后面那半句降一级 —— 名字在上、备料说明在下，
 * 读起来才是一张表，而不是一句句话。**原文一个字都没丢**，只是换了行。
 */
function splitOriginalName(original: string): { primary: string; secondary: string | null } {
  const matched = /^(.+?)[，,]\s*(.+)$/.exec(original);
  const primary = matched?.[1]?.trim();
  const secondary = matched?.[2]?.trim();
  if (!primary || !secondary) return { primary: original, secondary: null };
  return { primary, secondary };
}

/** 两段备注合成一行；重复的丢掉（书稿的 prepDesc 常常已经写在原文名里了，别再念一遍） */
function mergeNotes(...candidates: Array<string | null | undefined>): string | null {
  const out: string[] = [];
  for (const raw of candidates) {
    const value = raw?.trim();
    if (!value) continue;
    const compact = compactText(value);
    if (
      out.some((kept) => compactText(kept).includes(compact) || compact.includes(compactText(kept)))
    )
      continue;
    out.push(value);
  }
  return out.length > 0 ? out.join(' · ') : null;
}

/**
 * 原料的「主名 + 备料说明」：
 *  - 书稿行用**原文名**（`originalText` 带「切薄片」这类版面信息，导入方按契约原样落库，
 *    这正是判据「与书稿原文一致」要求的那一列）；`foodName` 只是成分表匹配结果。
 *  - 自建行反过来用食材库名：它们的 `originalText` 是「名 + 用量」的扁平串
 *    （如 `鸡蛋 3 个`），拿来当主名会和右上角的用量重复。
 */
function ingredientHeadline(
  detail: RecipeDetail,
  ing: DetailIngredient,
): { name: string; note: string | null } {
  const original = ing.originalText?.trim() || null;
  const food = ing.foodName?.trim() || null;
  const note = ing.note?.trim() || null;

  if (detail.source === 'book' && original) {
    const { primary, secondary } = splitOriginalName(original);
    return { name: primary, note: mergeNotes(secondary, note) };
  }
  const fallback = original ? splitOriginalName(original).primary : null;
  return { name: food ?? fallback ?? '（缺名称）', note };
}

function ingredientFacts(
  detail: RecipeDetail,
  ing: DetailIngredient,
  servings: number,
): IngredientFacts {
  const scaledQty = scaleIngredientQuantity(ing.quantity, detail.servings, servings);
  const scaledGrams = scaleIngredientQuantity(ing.grams, detail.servings, servings);
  const unitName = ing.unitName?.trim() || '';
  const amountLabel =
    scaledQty != null
      ? `${formatQuantity(scaledQty)}${unitName ? ` ${unitName}` : ''}`
      : ing.amountText?.trim() || '适量';

  const rawText = ing.amountText?.trim() || null;
  const amountSource =
    rawText && scaledQty != null && compactText(rawText) !== compactText(amountLabel)
      ? rawText
      : null;
  const headline = ingredientHeadline(detail, ing);

  return {
    name: headline.name,
    note: headline.note,
    amountLabel,
    amountSource,
    // 单位本身就是「克/毫升」时克数等于用量，再显示一遍只是噪音 —— 只在换算过才显示
    scaledGrams: isMetricUnitName(ing.unitName) ? null : scaledGrams,
  };
}

/* ----------------------------- COOK ----------------------------- */

/** 烹饪模式里的一屏 = 一个步骤（带上它所属的阶段，用来显示阶段名与该阶段用料） */
interface CookSlide {
  step: DetailStep;
  phase: RecipePhase;
  phaseIndex: number;
}

/**
 * 烹饪模式（`?cook=1`）。
 *
 * 做饭时手是湿的、眼睛离屏幕远、注意力在锅里 —— 所以：
 *   · **一步一屏**，不滚动、不串行（不再左右两栏各滚一份）；
 *   · 正文用 `text-450`（20px）+ 衬线大序号压在文字上方当"背景刻度"；
 *   · 翻页有两条通路：按钮（拇指区）与**横向滑动**；进度点可直接跳；
 *   · 屏幕常亮（Wake Lock）失败静默降级，右上角只标"已开启/未生效"；
 *   · Esc / 关闭按钮退出（回到 `?cook=1` 的上一级地址）。
 *
 * 原来的清单式烹饪（可勾选步骤 + 看全部用料 + 每份营养）没有被删掉：
 * 「用料」按钮打开的那张表就是它 —— 一屏里仍然能查到全部原料与营养。
 *
 * ⚠️ 这一层挂了 `data-no-swipe-nav`：页面级的「左右滑切同级页」会拦横滑，
 *    不声明的话翻步骤会变成翻页面。
 */
function CookMode({ detail, isDemo }: { detail: RecipeDetail; isDemo: boolean }) {
  const router = useRouter();
  const type = recipeTypeOf(detail);
  const phases = React.useMemo(() => derivePhases(detail), [detail]);
  const slides = React.useMemo<CookSlide[]>(
    () =>
      phases.flatMap((phase, phaseIndex) =>
        phase.steps.map((step) => ({ step, phase, phaseIndex })),
      ),
    [phases],
  );
  const [index, setIndex] = React.useState(0);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  /** 只有挂载后才有 document.body 可以 portal（SSR / 首次水合时不渲染这一层） */
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const { supported, active } = useKeepAwake(true);

  const total = slides.length;
  const safeIndex = Math.min(Math.max(index, 0), Math.max(0, total - 1));
  const current = slides[safeIndex];
  const isLast = total === 0 || safeIndex >= total - 1;
  const exit = React.useCallback(() => {
    router.push(`/recipes/${encodeURIComponent(detail.slug)}`);
  }, [router, detail.slug]);
  const goPrev = React.useCallback(() => setIndex((value) => Math.max(0, value - 1)), []);
  const goNext = React.useCallback(
    () => setIndex((value) => Math.min(Math.max(0, total - 1), value + 1)),
    [total],
  );

  /* 键盘：← → 翻页，Esc 退出（桌面端的主要通路） */
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        exit();
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        goNext();
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        goPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exit, goNext, goPrev]);

  /* 横向滑动翻页：起点/终点比一次，纵向占优就放行给滚动 */
  const touchStart = React.useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    const start = touchStart.current;
    touchStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    if (dx < 0) goNext();
    else goPrev();
  };

  const progress = total > 0 ? ((safeIndex + 1) / total) * 100 : 0;

  const overlay = (
    <div
      className={cls(
        R2_SCOPE,
        type.className,
        'fixed inset-0 z-modal flex flex-col bg-canvas',
        GRAIN,
      )}
      data-no-swipe-nav
    >
      {/* 顶栏：退出 / 菜名 / 进度 */}
      <div className="relative flex items-center gap-3 px-4 pb-3 pt-3">
        <button
          type="button"
          onClick={exit}
          aria-label="退出烹饪模式"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill border border-line bg-card text-ink-2 transition-colors duration-fast hover:text-ink"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-100 text-ink-2">
          {detail.name}
        </span>
        <span className="tnum shrink-0 text-100 text-ink-3">
          {total === 0 ? '0 / 0' : `${safeIndex + 1} / ${total}`}
        </span>
      </div>

      {/* 进度条：只有 2px，知道走到哪了但不占注意力 */}
      <div className="h-0.5 w-full overflow-hidden bg-line" aria-hidden>
        <div
          className="h-full r2-tbg transition-[width] duration-med ease-out"
          style={{ width: `${progress}%` }}
        />
      </div>

      {/* 一步一屏 */}
      <main
        className="relative flex-1 overflow-y-auto px-5 pb-8 pt-8"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {current ? (
          <>
            <p
              className={cls(
                'flex items-center gap-2 text-75 font-semibold tracking-label',
                'r2-tc',
              )}
            >
              <span aria-hidden className="h-px w-4 r2-tbg" />
              阶段 {current.phaseIndex + 1}
              {phases.length > 1 ? (
                <span className="font-normal text-ink-3">/ {phases.length}</span>
              ) : null}
            </p>

            {/* 序号当背景：大号衬线数字压在正文上方，只到"看得见刻度"的程度 */}
            <span
              aria-hidden
              className={cls(
                SERIF,
                'tnum mt-2 block select-none text-display font-semibold leading-none text-ink opacity-20',
              )}
            >
              {String(current.step.idx).padStart(2, '0')}
            </span>

            {/* 负 margin 让正文"压"在巨型序号的下缘上（有层次但不压字，320 上实测仍有 4px 净空） */}
            <div className="-mt-1">
              {current.step.title ? (
                <p className="text-300 font-semibold leading-snug text-ink">{current.step.title}</p>
              ) : null}
              <p className="text-500 leading-snug text-ink">
                {renderStepBody(splitStepMarker(current.step.text))}
              </p>
              {parseStepDuration(current.step.text) ? (
                <span className="mt-3 inline-flex items-center gap-1.5 rounded-pill px-2.5 py-1 text-100 r2-tsbg">
                  <Timer className="h-3.5 w-3.5 r2-tc" aria-hidden />
                  <span className="r2-tc">这一步大约 {parseStepDuration(current.step.text)}</span>
                </span>
              ) : null}
            </div>

            {/* 这一阶段要用到的料 */}
            {current.phase.ingredients.length > 0 ? (
              <ul className="mt-6 flex flex-wrap gap-1.5">
                {current.phase.ingredients.map((ing) => {
                  const facts = ingredientFacts(detail, ing, detail.servings);
                  return (
                    <li
                      key={ing.id}
                      className="inline-flex items-baseline gap-1 rounded-pill bg-card px-2.5 py-1 text-100 text-ink-2 ring-1 ring-line"
                    >
                      {facts.name}
                      <span className="tnum text-75 text-ink-3">{facts.amountLabel}</span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        ) : (
          <div className="mt-6 space-y-3">
            <p className={cls(SERIF, 'text-450 font-semibold text-ink')}>{detail.name}</p>
            <InlineNote tone="info">
              这一条在书稿里没有可提取的原料与步骤（OCR
              未识别），请退出烹饪模式，在详情页的「原书对照」里看扫描原件。
            </InlineNote>
            <ul className="space-y-1.5">
              {detail.ingredients.map((ing) => {
                const facts = ingredientFacts(detail, ing, detail.servings);
                return (
                  <li
                    key={ing.id}
                    className="flex items-baseline justify-between gap-3 border-t border-line-soft py-2"
                  >
                    <span className="min-w-0 text-200 text-ink">{facts.name}</span>
                    <span className="tnum shrink-0 text-200 text-ink-2">{facts.amountLabel}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </main>

      {/* 进度点（可直接跳）+ 拇指区按钮 */}
      <div className="border-t border-line">
        {total > 1 ? (
          <div className="flex flex-wrap items-center justify-center gap-1.5 px-4 pt-3">
            {slides.map((slide, slideIndex) => (
              <button
                key={slide.step.idx}
                type="button"
                onClick={() => setIndex(slideIndex)}
                aria-label={`跳到第 ${slideIndex + 1} 步`}
                aria-current={slideIndex === safeIndex ? 'step' : undefined}
                className={cls(
                  'h-1.5 rounded-pill transition-all duration-fast',
                  slideIndex === safeIndex ? 'w-4 r2-tbg' : 'w-1.5 bg-line',
                )}
              />
            ))}
          </div>
        ) : null}

        <div className="flex items-stretch gap-2 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
          <Button variant="outline" size="md" onClick={goPrev} disabled={safeIndex === 0}>
            <ChevronLeft className="h-4 w-4" aria-hidden />
            上一步
          </Button>
          <Button
            variant="outline"
            size="icon"
            onClick={() => setSheetOpen(true)}
            aria-label="查看全部用料与营养"
          >
            <UtensilsCrossed className="h-4 w-4" aria-hidden />
          </Button>
          <button
            type="button"
            className={cls(PRIMARY_ACTION_CLASS, 'flex-1')}
            onClick={() => {
              if (isLast) exit();
              else goNext();
            }}
            disabled={total === 0}
          >
            {isLast ? '完成' : '下一步'}
            {isLast ? null : <ChevronRight className="h-4 w-4" aria-hidden />}
          </button>
        </div>

        <p className="px-4 pb-2 text-center text-75 text-ink-3">
          {supported ? (active ? '屏幕常亮已开启' : '屏幕常亮未生效') : '不支持屏幕常亮'}
          {' · Esc 退出'}
        </p>
      </div>

      {sheetOpen ? (
        <CookIngredientsSheet detail={detail} isDemo={isDemo} onClose={() => setSheetOpen(false)} />
      ) : null}
    </div>
  );

  /*
    为什么必须走 portal：这一层是 `fixed inset-0`，但祖先里有 `.glass-scope` 与手势外壳，
    它们带 `backdrop-filter` / `transform` —— 这两个属性都会给子元素**新建包含块**，
    于是 `fixed` 不再相对视口定位，而只盖住 `<main>` 那一块（实测：顶部 AppHeader
    与底部 Tab 都露在弹层外面，看起来像"弹窗没盖住"）。
    挂到 document.body 就彻底脱离那些祖先，也不会因为以后谁给外层加个 transform 再坏一次。

    首帧不渲染：SSR 时没有 document.body，水合前挂载点也不该被外人往里塞节点。
  */
  return mounted ? createPortal(overlay, document.body) : null;
}

/**
 * 烹饪模式里的「用料 + 营养」抽屉。
 *
 * 它就是原清单式烹饪保留下来的一半能力（另一半是"能勾选步骤"，现在由单步翻页本身承担）：
 * 站在灶台前临时想确认"还要不要放盐"时，不用退出烹饪模式。
 */
function CookIngredientsSheet({
  detail,
  isDemo,
  onClose,
}: {
  detail: RecipeDetail;
  isDemo: boolean;
  onClose: () => void;
}) {
  const nutrition = detail.nutrition;
  return (
    <div className="absolute inset-0 z-10 flex flex-col justify-end">
      <button
        type="button"
        aria-label="关闭用料"
        onClick={onClose}
        className="absolute inset-0 bg-black/40"
      />
      <div className="relative max-h-[80%] overflow-y-auto rounded-t-lg border-t border-line bg-card px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className={cls(SERIF, 'text-300 font-semibold text-ink')}>
            全部用料 · {detail.servings} 份
          </h2>
          <div className="flex items-center gap-2">
            {isDemo ? <Badge tone="neutral">演示数据</Badge> : null}
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭">
              <X className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>

        <ul className="mt-2">
          {detail.ingredients.map((ing) => {
            const facts = ingredientFacts(detail, ing, detail.servings);
            return (
              <li
                key={ing.id}
                className="flex items-baseline gap-2 border-t border-line-soft py-2.5 first:border-t-0"
              >
                <span className="min-w-0 flex-1 text-200 leading-snug text-ink">{facts.name}</span>
                <span className="tnum shrink-0 text-200 font-medium text-ink">
                  {facts.amountLabel}
                </span>
              </li>
            );
          })}
          {detail.ingredients.length === 0 ? (
            <li className="py-2 text-100 text-ink-3">还没有食材</li>
          ) : null}
        </ul>

        {nutrition?.perServingKcal != null ? (
          <div className="mt-3 border-t border-line pt-3">
            <p className="text-75 tracking-label text-ink-3">每份营养</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-100 text-ink-2">
              <span>
                热量{' '}
                <span className="tnum text-ink">{formatNutrient(nutrition.perServingKcal)}</span>{' '}
                千卡
              </span>
              <span>
                蛋白质 <span className="tnum text-ink">{formatNutrient(nutrition.protein)}</span> 克
              </span>
              <span>
                脂肪 <span className="tnum text-ink">{formatNutrient(nutrition.fat)}</span> 克
              </span>
              <span>
                碳水 <span className="tnum text-ink">{formatNutrient(nutrition.carbs)}</span> 克
              </span>
            </p>
          </div>
        ) : (
          <div className="mt-3 border-t border-line pt-3">
            <InlineNote tone="warning">这道菜还没有营养数据</InlineNote>
          </div>
        )}
      </div>
    </div>
  );
}
