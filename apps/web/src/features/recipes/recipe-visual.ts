/**
 * 菜谱视觉契约（v2）—— 列表页与详情页共用
 * ─────────────────────────────────────────────────────────────────────────────
 * 这个文件是**唯一**把「一道菜」映射成「一组视觉参数」的地方。
 * 列表卡片和详情页都必须从这里取，不许各写一套，否则同一道菜在两个页面里颜色不同。
 *
 * 配色值本身不在 TS 里，在 globals.css 的 `.r2-t-*` 类上（见该文件「菜谱 v2 视觉层」）。
 * 这里只负责回答两件事：
 *   ① 这道菜属于 12 个类型里的哪一个（决定 --h / --hs）
 *   ② 拿到可以直接拼进 className 的类名
 */

/** v2 的 12 个菜品类型。顺序即提案里的展示顺序。 */
export const RECIPE_TYPE_KEYS = [
  'soup',
  'sauce',
  'sea',
  'veg',
  'gel',
  'foam',
  'grain',
  'bake',
  'sweet',
  'meat',
  'fat',
  'dry',
] as const;

export type RecipeTypeKey = (typeof RECIPE_TYPE_KEYS)[number];

/** 类型的中文名（筛选面板「菜型」以外的场景用，如 aria-label） */
export const RECIPE_TYPE_LABEL: Record<RecipeTypeKey, string> = {
  soup: '汤羹',
  sauce: '酱汁',
  sea: '海鲜',
  veg: '蔬食',
  gel: '凝胶',
  foam: '泡沫慕斯',
  grain: '米面谷物',
  bake: '烘焙面点',
  sweet: '甜点饮品',
  meat: '肉料理',
  fat: '油脂',
  dry: '干粉复合',
};

/**
 * 数据库 `recipe_category.name` → 类型键。
 * 这张表是按库里**实际存在的 40 个分类**逐一列出来的（不是我凭印象编的），
 * 新增分类走下面的关键词兜底，不会崩。改这里之前先跑一次：
 *   docker exec ash-postgres-dev psql -U ash -d ai_sports_health -c "select name from recipe_category order by name"
 */
const CATEGORY_TO_TYPE: Record<string, RecipeTypeKey> = {
  // 汤
  '汤/羹': 'soup',
  汤羹: 'soup',
  中式汤羹: 'soup',
  '高汤/汤底': 'soup',
  // 酱汁
  '酱汁/调味汁': 'sauce',
  复合调味基底: 'sauce',
  '酸/调味剂': 'sauce',
  浓缩液: 'sauce',
  '果酱/果膏': 'sauce',
  // 海鲜
  海鲜料理: 'sea',
  // 蔬食
  蔬菜料理: 'veg',
  中式凉菜: 'veg',
  凉菜: 'veg',
  中式腌菜: 'veg',
  // 凝胶
  凝胶体: 'gel',
  // 泡沫慕斯
  '泡沫/慕斯': 'foam',
  // 米面谷物
  '米饭/谷物碗': 'grain',
  中式主食: 'grain',
  主食: 'grain',
  '意面/面食': 'grain',
  汤面: 'grain',
  // 烘焙面点
  '烘焙/面点': 'bake',
  烘焙: 'bake',
  中式点心: 'bake',
  // 甜点饮品
  甜点: 'sweet',
  冷冻甜品: 'sweet',
  饮品: 'sweet',
  // 肉料理
  肉料理: 'meat',
  中式烧烤: 'meat',
  中式卤味: 'meat',
  中式火锅: 'meat',
  // 油脂
  '黄油/油脂制品': 'fat',
  蛋料理: 'fat',
  // 干粉复合
  '干料/粉体': 'dry',
  '泥/糊/粉': 'dry',
  '料理(复合)': 'dry',
  减脂餐: 'dry',
  家常菜: 'dry',
  快手菜: 'dry',
  早餐: 'dry',
};

/** 关键词兜底：分类表里没登记的，按名字猜一个，宁可粗也不算错 */
const KEYWORD_TO_TYPE: ReadonlyArray<[RegExp, RecipeTypeKey]> = [
  [/汤|羹|高汤/, 'soup'],
  [/酱|汁|浓缩|果膏/, 'sauce'],
  [/海|鱼|虾|蟹|贝/, 'sea'],
  [/蔬|菜|凉|腌/, 'veg'],
  [/凝胶|冻/, 'gel'],
  [/泡沫|慕斯/, 'foam'],
  [/饭|面|谷物|主食/, 'grain'],
  [/烘焙|面点|点心|包|饼/, 'bake'],
  [/甜|饮|果/, 'sweet'],
  [/肉|烧|卤|火锅|禽/, 'meat'],
  [/油|脂|黄油/, 'fat'],
];

/**
 * 一道菜 → 类型键。
 * 入参优先级：分类名 → 菜型名 → 菜名。前两个为空时才用菜名猜。
 */
export function recipeTypeKey(input: {
  category?: string | null;
  dishForm?: string | null;
  name?: string | null;
}): RecipeTypeKey {
  for (const raw of [input.category, input.dishForm]) {
    const key = raw?.trim();
    if (!key) continue;
    const exact = CATEGORY_TO_TYPE[key];
    if (exact) return exact;
    for (const [re, type] of KEYWORD_TO_TYPE) if (re.test(key)) return type;
  }
  const name = input.name ?? '';
  for (const [re, type] of KEYWORD_TO_TYPE) if (re.test(name)) return type;
  return 'dry';
}

/* ── 类名工具：tsx 里只出现这些字符串，不出现裸色值 ─────────────────────── */

/** 作用域根：包在菜谱页最外层，子树内所有 bg-canvas / text-ink-2 自动变暖纸色 */
export const R2_SCOPE = 'r2';

/** 给定类型键，返回带 --h / --hs 的类名 */
export function typeClass(key: RecipeTypeKey): string {
  return `r2-t-${key}`;
}

/** 常用组合，省得每个组件各拼一遍 */
export const typeStyles = {
  /** 颜色取自 --h（文字/顶线/序号） */
  ink: 'r2-tc',
  /** 底色取自 --h（实心块） */
  solid: 'r2-tbg',
  /** 底色取自 --hs（淡底：封面、chip） */
  soft: 'r2-tsbg',
  /** 边框取自 --h */
  border: 'r2-tbd',
  /** 边框取自 --hs */
  softBorder: 'r2-tsbd',
} as const;

/** 衬线字体类（菜名 / 大标题 / 大数字） */
export const SERIF = 'r2-serif';

/** 纸纹类（只加在有实物感的容器上，别全页铺） */
export const GRAIN = 'r2-grain';