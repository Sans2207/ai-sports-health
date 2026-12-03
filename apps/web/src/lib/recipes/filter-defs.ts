/**
 * 菜谱筛选的「九个维度」定义 —— **纯常量，零依赖**
 *
 * 为什么单独放一个模块，而不是写在 `lib/data/recipes.ts` 里：
 *   ① 数据层（`lib/data/recipes.ts`）会 `import('@ash/db')`、读会话。它一旦被
 *      客户端组件 import，整个 prisma 客户端会被拖进浏览器 bundle。
 *   ② 但筛选面板（`features/recipes/recipe-filters.tsx`，`'use client'`）和
 *      页面（服务端）都**必须知道同一份**「键名 → URL 参数 → 中文标签」映射。
 *      两边各写一遍的结果是：面板加了一个维度，URL 却没人认（点了没反应）。
 *   ③ 所以这份映射提到一个不 import 任何东西的文件里，三处共用：
 *      数据层（解析/查询）、页面（拼链接/报头）、筛选面板（渲染分组）。
 *
 * 参数名与提案一致（`?form=…&cuisine=…`），旧参数名一个都没改：
 *   `form / cuisine / time` 已有外部链接与 App 在用，改了就是断链。
 */

/** 九个筛选维度（顺序即面板里的分组顺序） */
export const RECIPE_FILTER_KEYS = [
  'dishForm',
  'cuisine',
  'time',
  'kcal',
  'flavor',
  'technique',
  'dietary',
  'equipment',
  'portion',
] as const;

export type RecipeFilterKey = (typeof RECIPE_FILTER_KEYS)[number];

export interface RecipeFilterDef {
  /** 数据层/组件里用的键名 */
  key: RecipeFilterKey;
  /** URL 查询参数名 */
  param: string;
  /** 面板里的中文分组名 */
  label: string;
  /** 分组的一句话说明（抽屉里做副标题，桌面栏省掉） */
  hint: string;
}

export const RECIPE_FILTER_DEFS: ReadonlyArray<RecipeFilterDef> = [
  { key: 'dishForm', param: 'form', label: '菜型', hint: '按书里的菜品形态' },
  { key: 'cuisine', param: 'cuisine', label: '菜系', hint: '按地域/流派' },
  { key: 'time', param: 'time', label: '时间', hint: '从头到尾要多久' },
  { key: 'kcal', param: 'kcal', label: '热量', hint: '每份热量区间' },
  { key: 'flavor', param: 'flavor', label: '风味', hint: '尝起来是什么味道' },
  { key: 'technique', param: 'technique', label: '工艺', hint: '用了哪种料理手法' },
  { key: 'dietary', param: 'dietary', label: '膳食', hint: '过敏原与饮食限制' },
  { key: 'equipment', param: 'equipment', label: '器具', hint: '需要什么设备' },
  { key: 'portion', param: 'portion', label: '份量', hint: '这一锅够几个人吃' },
];

/** 键名 → URL 参数（数据层解析、页面拼链接都走这张表） */
export const RECIPE_FILTER_PARAM: Record<RecipeFilterKey, string> = Object.fromEntries(
  RECIPE_FILTER_DEFS.map((def) => [def.key, def.param]),
) as Record<RecipeFilterKey, string>;

/** URL 参数 → 键名（反向解析用） */
export const RECIPE_FILTER_KEY_BY_PARAM: Record<string, RecipeFilterKey> = Object.fromEntries(
  RECIPE_FILTER_DEFS.map((def) => [def.param, def.key]),
);

/**
 * 数值桶（时间 / 热量 / 份量）。
 *
 * 三个维度都不是"词表"，是"区间"。区间定义放在这里的原因和筛选映射一样：
 * 数据层要拿它生成 SQL 谓词与 facet 分桶，面板要拿它**兜底渲染 0 条的桶** ——
 * 界面上要求「计数为 0 的选项置灰但不隐藏」，而 0 条的桶在数据库分组里
 * 根本不会出现，只能由这份定义补出来。**只定义一次**，两边不会漂移。
 *
 * 区间语义统一为 `[gte, lt)`（下界含、上界不含）：
 *   · 时间/热量/份量都用 `<` 当上界，是为了让「≤15 分钟」与「16–30 分钟」
 *     这种标注在整数分钟（cook_min 是 Int）上既不重叠也不漏：0–15 / 16–30。
 *   · 末档 `lt: null` 表示无上界。
 */
export interface RecipeValueBucket {
  name: string;
  /** 含下界；null = 无下界（0 起算的字段直接写 0 更直白，这里仍允许 null） */
  gte: number | null;
  /** 不含上界；null = 无上界 */
  lt: number | null;
}

export const TIME_BUCKETS: ReadonlyArray<RecipeValueBucket> = [
  { name: '≤15 分钟', gte: 0, lt: 16 },
  { name: '16–30 分钟', gte: 16, lt: 31 },
  { name: '31–60 分钟', gte: 31, lt: 61 },
  { name: '1–3 小时', gte: 61, lt: 181 },
  { name: '3 小时以上', gte: 181, lt: null },
];

export const KCAL_BUCKETS: ReadonlyArray<RecipeValueBucket> = [
  { name: '<200 千卡', gte: 0, lt: 200 },
  { name: '200–350 千卡', gte: 200, lt: 350 },
  { name: '350–500 千卡', gte: 350, lt: 500 },
  { name: '500–700 千卡', gte: 500, lt: 700 },
  { name: '≥700 千卡', gte: 700, lt: null },
];

export const PORTION_BUCKETS: ReadonlyArray<RecipeValueBucket> = [
  { name: '1–2 份', gte: 1, lt: 3 },
  { name: '3–4 份', gte: 3, lt: 5 },
  { name: '5–8 份', gte: 5, lt: 9 },
  { name: '9 份以上', gte: 9, lt: null },
];

export const VALUE_BUCKETS: Partial<Record<RecipeFilterKey, ReadonlyArray<RecipeValueBucket>>> = {
  time: TIME_BUCKETS,
  kcal: KCAL_BUCKETS,
  portion: PORTION_BUCKETS,
};

/** 在区间定义里找一个桶（URL 里乱填的桶名直接当作没有筛选） */
export function findBucket(
  key: RecipeFilterKey,
  name: string | undefined,
): RecipeValueBucket | null {
  const buckets = VALUE_BUCKETS[key];
  if (!buckets || !name) return null;
  return buckets.find((bucket) => bucket.name === name) ?? null;
}

/**
 * `recipe_tag` 一张表承担两个维度 —— 按标签名分类。
 *
 * 为什么必须分类：工艺与膳食共用 `recipe_tag` 表，实测 68 个标签里有 14 个是
 * 「过敏原 / 饮食声明」（含乳、无麸质、素食…），剩下的是「料理手法」。
 * 不分类的话两边的 facet 会互相串（同一个标签在两组的计数一模一样）。
 *
 * 判据写在下面而不是硬编码一份 14 项的清单：库里的标签会随导入变化，
 * 规则能跟上，清单跟不上。分类结果仍然**全部来自数据库**（facet 的名字与
 * 计数都是查出来的），这里只回答"这一行该归哪一组"。
 */
const DIETARY_NAME = /^(含|无)\S|素(食|$)|^高钠$|^低钠$/;

/**
 * 规则例外：`含长时静置/发酵` 字面匹配「含…」，但它是**工艺**（要静置多久），
 * 不是成分声明。这是目前库里唯一需要单列的一条。
 */
const NON_DIETARY_TAGS = new Set(['含长时静置/发酵']);

/**
 * 体积/时长档位标签（`中份(250-1000g)`、`快速(<45分钟)`…）。
 *
 * 它们既不是工艺也不是膳食：内容与「份量」「时间」两个维度完全重复，
 * 放进工艺组等于给用户两套同名筛选。所以两个维度都不收。
 * （计数依然留在库里，只是不在这两组的 facet 里出现。）
 */
const META_SIZE_TIME_TAG = /^(小|中|大)份\(|^(快速|中等|长时|超长)\(/;

/** 营养声明标签（低卡/高碳水…）：库里没有配套的"缺少声明"反选项，单列会误导 */
const NUTRITION_CLAIM_TAG = /^(低卡|低碳水|高碳水|高蛋白|高热量)/;

export function tagBelongsTo(key: 'technique' | 'dietary', name: string): boolean {
  if (NON_DIETARY_TAGS.has(name) || META_SIZE_TIME_TAG.test(name) || NUTRITION_CLAIM_TAG.test(name))
    return false;
  const dietary = DIETARY_NAME.test(name);
  return key === 'dietary' ? dietary : !dietary;
}