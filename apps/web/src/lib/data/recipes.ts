/**
 * 菜谱库列表数据层 —— **唯一实现**（契约 §2）
 *
 * 为什么单独开一个文件，而不是继续用 `lib/data/prisma.ts` 的 dashboard 聚合：
 *   · dashboard 里那条 recipe 查询写死了 `take: 30`、`orderBy: updatedAt`，它是给
 *     首页「最近菜谱」用的。菜谱库要能翻到 620 道、要按书序排、要一次算好 facet
 *     计数；把口径塞进 dashboard 只会让首页跟着变慢（每加载一次首页就多扫
 *     620 行 + 4 张关联表）。所以这里独立实现，**dashboard 一行不动**。
 *
 * 三条硬口径（三端必须一致，契约 §6）：
 *   ① 只查 `source='book' and deleted_at is null` + 当前 household；
 *   ② 网页页面与 `/api/mobile/recipes-view` 调**同一个函数**，total/facet 天然一致；
 *   ③ 排序必须稳定（最后一级永远 `id asc`），否则翻页会漏行/重行。
 *
 * ── 九个筛选维度（2026-11-03 扩维）──────────────────────────────────
 * 参数名与数据来源见 `lib/recipes/filter-defs.ts`（那份文件是"键名 ↔ URL 参数 ↔
 * 中文标签"的唯一映射，面板与数据层共用）。这里只负责把它翻译成 SQL：
 *
 *    form       recipe_category.name          （EXISTS 关联）
 *    cuisine    recipe.cuisine                （标量）
 *    time       recipe.cook_min               （5 个区间桶）
 *    kcal       recipe_nutrition.per_serving  （5 个区间桶，EXISTS 关联）
 *    flavor     recipe.taste_tags @> ARRAY[]  （数组包含）
 *    technique  recipe_tag.name               （EXISTS 关联，与 dietary 同表分类）
 *    dietary    recipe_tag.name               （同上）
 *    equipment  recipe_tool.name              （EXISTS 关联）
 *    portion    recipe.servings               （4 个区间桶）
 *
 * ── 为什么过滤/排序全用 SQL 表达式，而不是 Prisma 的 findMany where ──────
 * 「按书序」= 从 `attribution` 里解析卷号/页码再排（`第2卷第176页` → 2 / 176）。
 * Prisma 的 `orderBy` 不支持表达式。若「过滤走 Prisma、排序走另一套 SQL」，
 * 两套谓词迟早会漂移 —— total 与列表条数对不上是最难查的一类 bug。
 * 所以：**过滤 / 计数 / 分组 / 取 id 全部共用同一份 where 片段**（`whereParts`），
 * 最后再用 Prisma 按 id 取详情（这一步只为了类型安全，不参与任何筛选）。
 *
 * ── 为什么自己写这 20 行 SQL 拼装器，而不用 `Prisma.sql` ────────────────
 * 实测（2026-11-03，Next 16.4.3 + Turbopack + 本项目生成的 client）：
 * `prisma.$queryRaw\`... ${Prisma.sql\`...\`} ...\`` 里的嵌套片段**不被识别**，
 * 会被当成一个普通参数送下去，Postgres 报 `syntax error at or near "$1"`；
 * 同一份代码在 `node` 里直跑是正常的 —— 即它依赖模块单例，在这个服务端打包结果里
 * 不成立（旁证：同一个命名空间上 `Prisma.Sql` 直接是 undefined）。
 * 与其依赖"某个私有类必须来自同一份 runtime 副本"，不如把拼装握在自己手里：
 * 文本只有编译期常量 + 已校验的数字，外部值一律走 `$n` 参数位 —— 既安全，
 * 也不会有第二套谓词。**注意：SQL 文本里不要出现字面量 `?`**（它是占位标记）。
 */

import type { PrismaClient } from '@ash/db';
import { currentDataSource } from './index.ts';
import {
  KCAL_BUCKETS,
  PORTION_BUCKETS,
  RECIPE_FILTER_DEFS,
  RECIPE_FILTER_KEYS,
  TIME_BUCKETS,
  VALUE_BUCKETS,
  findBucket,
  tagBelongsTo,
  type RecipeFilterKey,
  type RecipeValueBucket,
} from '@/lib/recipes/filter-defs';

/* ================================================================== */
/* 公开类型（契约 §2；改字段前先改契约）                                  */
/* ================================================================== */

export interface RecipeCard {
  id: number;
  slug: string;
  name: string;
  /** recipe_category[0]（菜品形态；决定封面类型色与几何构成） */
  dishForm: string | null;
  cuisine: string | null;
  /** 从 attribution 解析出的卷号（`第2卷` → 2） */
  volume: number | null;
  /** 从 attribution 解析出的页码（`第176页` → 176） */
  page: number | null;
  /** servings */
  portions: number;
  yieldWeightG: number | null;
  /** cookMin */
  minutes: number | null;
  /** 步骤条数（卡片 meta 行「份数 · 分钟 · 步骤数」） */
  steps: number;
  /** nutrition.perServingKcal */
  kcal: number | null;
  protein: number | null;
  /** 卡片上展示的 ≤3 个（tasteTags 前 2 + 标签前 1，契约 §2） */
  chips: string[];
  /** 全部标签（搜索/详情用） */
  tags: string[];
  lastMadeAt: string | null;
  isFavorite: boolean;
}

export interface RecipeFacetCount {
  name: string;
  count: number;
}

/** 九个维度的分面计数（键名与 `RecipeFilterKey` 一一对应） */
export type RecipeFacets = Record<RecipeFilterKey, RecipeFacetCount[]>;

export interface RecipeLibraryPayload {
  items: RecipeCard[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  facets: RecipeFacets;
  stats: {
    recipes: number;
    volumes: number;
    /** 本书配方来自第几卷到第几卷（从 attribution 解析，不硬写） */
    volumeMin: number | null;
    volumeMax: number | null;
    blocks: number;
    ingredients: number;
    steps: number;
  };
}

export type RecipeSort = 'book' | 'kcal' | 'name';

/** 九个维度一律"单选一个值"；空/未传 = 该维度不筛 */
export type RecipeFilterValues = Partial<Record<RecipeFilterKey, string>>;

export interface RecipeLibraryInput extends RecipeFilterValues {
  query?: string;
  sort?: RecipeSort;
  page?: number;
  pageSize?: number;
}

/* ================================================================== */
/* 常量                                                               */
/* ================================================================== */

/** 首屏条数（契约：手机端不一次渲染 620 条） */
export const LIBRARY_PAGE_SIZE = 60;

/** 最多展开到第几屏（620 ÷ 60 = 11 屏，留一格余量） */
const MAX_SCREENS = 12;
const MAX_PAGE_SIZE = LIBRARY_PAGE_SIZE * MAX_SCREENS;

/** 书稿来源字面量（importer 唯一负责写入，契约 §1.1） */
const BOOK_SOURCE = 'book';

/**
 * `attribution` 的严格格式：`《现代主义烹调》第2卷第176页`
 * （契约 §1.1 规定格式不许改，所以这里敢直接解析）
 */
const ATTRIBUTION_RE = '第(\\d+)卷第(\\d+)页';

/**
 * 时长档位（区间定义在 `lib/recipes/filter-defs.ts`，这里再导出一次只是为了让
 * 旧调用方与测试继续可用）。
 *
 * ⚠️ 旧版把 >4320 分钟的 27 条 OCR 垃圾值整段排除在时长之外；改成 5 桶
 * 「3 小时以上」后**不再排除** —— 那 27 条确实 >3 小时，把它们藏起来会让
 * 「3 小时以上」的点选结果与卡片上的"长时"角标对不上。卡片侧照旧显示「长时」，
 * 库里真值不动。
 */
export const TIME_FACETS = TIME_BUCKETS;

/** 热量档位 */
export const KCAL_FACETS = KCAL_BUCKETS;

/** 份量档位 */
export const PORTION_FACETS = PORTION_BUCKETS;

/* ================================================================== */
/* 20 行 SQL 拼装器                                                    */
/* ================================================================== */

/** 一段 SQL：文本里用 `?` 表示参数位，`values` 按出现顺序对应 */
interface SqlChunk {
  readonly text: string;
  readonly values: readonly unknown[];
}

type SqlPart = string | SqlChunk;

/** 标签模板（和 `Prisma.sql` 同形，但对象是自己造的，不受打包影响） */
function q(strings: TemplateStringsArray, ...values: unknown[]): SqlChunk {
  let text = strings[0] ?? '';
  for (let index = 0; index < values.length; index += 1) {
    text += `?${strings[index + 1] ?? ''}`;
  }
  return { text, values };
}

/** 把若干片段按分隔符拼起来（递归展开嵌套片段，参数顺序不变） */
function joinParts(parts: readonly SqlPart[], separator = ''): SqlChunk {
  const text: string[] = [];
  const values: unknown[] = [];
  parts.forEach((part, index) => {
    if (index > 0) text.push(separator);
    if (typeof part === 'string') {
      text.push(part);
      return;
    }
    text.push(part.text);
    values.push(...part.values);
  });
  return { text: text.join(''), values };
}

/** `?` → `$1..$n`（只有这一步会改动文本，且外部值永远不进入文本） */
function toQuery(chunk: SqlChunk): { text: string; params: unknown[] } {
  let index = 0;
  const text = chunk.text.replace(/\?/g, () => {
    index += 1;
    return `$${index}`;
  });
  return { text, params: [...chunk.values] };
}

/* ================================================================== */
/* URL → 查询入参（网页页与 /api/mobile/recipes-view 共用这一份解析）        */
/* ================================================================== */

/**
 * 解析出来的查询 + `screens`（已展开到第几屏）。
 *
 * ── 为什么 URL 的 `page` 不是"第几个窗口" ────────────────────────────
 * 「加载更多」在服务端渲染下只有一条路：改 URL。而用户的心智是
 * 「点一次多一批，前面的还在」。若 `?page=2` 只渲染第 2 屏那 60 条，
 * 就变成了"翻页"而不是"加载更多"，与契约 §3.2 的按钮文案（还有 N 道）矛盾。
 *
 * 所以 URL 的 page = **展开到第几屏**：page=2 请求"前 120 条"（一个更宽的窗口）。
 * 因此 loader 收到的永远是 `page: 1`，`page` 是视图概念、不是分页窗口号。
 * 两个入口都走这个函数，所以网页与 App 拿到同一个窗口、同一组数字。
 */
export interface RecipeLibraryQuery extends RecipeLibraryInput {
  screens: number;
  /** 归一化后的排序（URL 里乱填的一律回到书序） */
  sort: RecipeSort;
}

function text(value: string | null | undefined): string | undefined {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
}

function toInt(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** URL 参数名 → 键名（与 `filter-defs` 的反向表同源，避免两处漂移） */
const FILTER_PARAM_TO_KEY = new Map<string, RecipeFilterKey>(
  RECIPE_FILTER_DEFS.map((def) => [def.param, def.key]),
);

/**
 * 九个维度**唯一**的 URL 解析入口。
 *
 * 区间维度（time/kcal/portion）会顺手校验桶名：URL 里写了不存在的桶
 * （手改链接、旧书签）就当作没筛，而不是拿一个永远匹配不到的值去查库。
 */
export function readRecipeLibraryQuery(params: URLSearchParams): RecipeLibraryQuery {
  const screens = Math.min(Math.max(toInt(params.get('page'), 1), 1), MAX_SCREENS);
  const rawSort = params.get('sort');

  const filters: RecipeFilterValues = {};
  for (const [param, key] of FILTER_PARAM_TO_KEY) {
    const value = text(params.get(param));
    if (!value) continue;
    if (VALUE_BUCKETS[key] && !findBucket(key, value)) continue;
    filters[key] = value;
  }

  return {
    ...filters,
    query: text(params.get('q')),
    sort: rawSort === 'kcal' || rawSort === 'name' ? rawSort : 'book',
    page: 1,
    pageSize: LIBRARY_PAGE_SIZE * screens,
    screens,
  };
}

/* ================================================================== */
/* 主函数                                                             */
/* ================================================================== */

export async function getRecipeLibrary(input: RecipeLibraryInput = {}): Promise<RecipeLibraryPayload> {
  const page = Math.max(1, Math.trunc(input.page ?? 1));
  const pageSize = Math.min(
    Math.max(Math.trunc(input.pageSize ?? LIBRARY_PAGE_SIZE), 1),
    MAX_PAGE_SIZE,
  );
  const offset = (page - 1) * pageSize;
  const sort: RecipeSort = input.sort ?? 'book';

  /*
    演示模式（没连库）返回空 payload 而不是抛错：
    这一页是「书稿导入」的产物，演示数据里没有书稿。给空态比让整页 500 好 ——
    首屏仍然能打开，用户还能去别的页。
  */
  if (currentDataSource() === 'demo') {
    return {
      items: [],
      total: 0,
      page,
      pageSize,
      hasMore: false,
      facets: emptyFacets(),
      stats: emptyStats(),
    };
  }

  const { prisma } = await import('@ash/db');
  const householdId = await currentHouseholdId();

  const query = text(input.query);

  /*
    ── 谓词 ───────────────────────────────────────────────────────
    `omit` 用来算 facet：某个维度的计数要**排除它自己**的筛选条件，
    否则选中「汤」之后其它形态的选项会全变 0（用户再也切不回去）。
    「排除自己」也正是「选项上的数字 = 点进去之后的 total」这条验收（§6）成立的前提。
  */
  const baseParts = (): SqlPart[] => [
    q`r.household_id = ${householdId}`,
    q`r.source = ${BOOK_SOURCE}`,
    q`r.deleted_at IS NULL`,
  ];

  const whereParts = (omit: RecipeFilterKey | null): SqlPart[] => {
    const parts: SqlPart[] = baseParts();

    if (query) {
      const like = `%${escapeLike(query)}%`;
      parts.push(q`(
        r.name ILIKE ${like}
        OR ${query} = ANY (COALESCE(r.aliases, ARRAY[]::text[]))
        OR EXISTS (
          SELECT 1 FROM "_RecipeTags" jt
          JOIN recipe_tag t ON t.id = jt."B"
          WHERE jt."A" = r.id AND t.name ILIKE ${like}
        )
        OR EXISTS (
          SELECT 1 FROM "_RecipeCategories" jc2
          JOIN recipe_category c2 ON c2.id = jc2."B"
          WHERE jc2."A" = r.id AND c2.name ILIKE ${like}
        )
      )`);
    }

    const active = (key: RecipeFilterKey): string | undefined =>
      omit === key ? undefined : text(input[key]);
    const bucketPart = (key: RecipeFilterKey, column: SqlChunk): SqlPart | null => {
      const bucket = findBucket(key, active(key));
      if (!bucket) return null;
      return rangePart(column, bucket);
    };

    const dishForm = active('dishForm');
    if (dishForm) {
      parts.push(q`EXISTS (
        SELECT 1 FROM "_RecipeCategories" jc
        JOIN recipe_category c ON c.id = jc."B"
        WHERE jc."A" = r.id AND c.name = ${dishForm}
      )`);
    }

    const cuisine = active('cuisine');
    if (cuisine) parts.push(q`r.cuisine = ${cuisine}`);

    const timePart = bucketPart('time', q`r.cook_min`);
    if (timePart) parts.push(timePart);

    const kcalPart = bucketPart('kcal', q`n.per_serving_kcal`);
    if (kcalPart) {
      /*
        热量在 `recipe_nutrition` 上（可选的一对一），所以用 EXISTS 而不是 JOIN：
        用 JOIN 就得让 count / page / 每个 facet 查询都记得带这张表，
        漏一处就会出现"列表 60 条、total 0"这种最难查的偏差。
      */
      parts.push(
        joinParts([
          q`EXISTS (SELECT 1 FROM recipe_nutrition n WHERE n.recipe_id = r.id AND `,
          kcalPart,
          q` )`,
        ]),
      );
    }

    const flavor = active('flavor');
    if (flavor) parts.push(q`r.taste_tags @> ARRAY[${flavor}]::text[]`);

    for (const key of ['technique', 'dietary'] as const) {
      const name = active(key);
      if (!name) continue;
      parts.push(q`EXISTS (
        SELECT 1 FROM "_RecipeTags" jt
        JOIN recipe_tag t ON t.id = jt."B"
        WHERE jt."A" = r.id AND t.name = ${name}
      )`);
    }

    const equipment = active('equipment');
    if (equipment) {
      parts.push(q`EXISTS (
        SELECT 1 FROM "_RecipeTools" jt
        JOIN recipe_tool t ON t.id = jt."B"
        WHERE jt."A" = r.id AND t.name = ${equipment}
      )`);
    }

    const portionPart = bucketPart('portion', q`r.servings`);
    if (portionPart) parts.push(portionPart);

    return parts;
  };

  const where = (omit: RecipeFilterKey | null): SqlChunk =>
    joinParts(['WHERE ', joinParts(whereParts(omit), ' AND ')]);

  /**
   * 「按书序」：卷 → 页 → id。
   *
   * 读者找菜的方式就是"我记得在第 2 卷 176 页"，所以卷/页是最自然的目录序；
   * `r.id ASC` 兜底保证稳定（同一页里有多个配方时）。
   * 解析不出来的（attribution 为空）排到最后：它们不属于任何一页，
   * 排前面会把整本目录搅乱。
   */
  const orderBy = (): SqlChunk => {
    if (sort === 'kcal') {
      // 没有营养数的排最后：未知不该被当成"0 千卡"混进低热量区
      return q`n.per_serving_kcal DESC NULLS LAST, r.id ASC`;
    }
    if (sort === 'name') return q`r.name ASC, r.id ASC`;
    return q`
      ((regexp_match(r.attribution, ${ATTRIBUTION_RE}::text)) [1])::int ASC NULLS LAST,
      ((regexp_match(r.attribution, ${ATTRIBUTION_RE}::text)) [2])::int ASC NULLS LAST,
      r.id ASC
    `;
  };

  const countQuery = toQuery(
    joinParts([q`SELECT COUNT(*)::int AS count FROM recipe r `, where(null)]),
  );
  /*
    LIMIT / OFFSET 直接内联成整数字面量：它们是 `Math.trunc` + 上下限夹过的 number，
    没有注入面；而作为参数下发时 Prisma 会按 double precision 送，Postgres 的
    `LIMIT` 只收 bigint（会报 "argument of LIMIT must be type bigint"）。
  */
  const pageQuery = toQuery(
    joinParts([
      q`SELECT r.id AS id FROM recipe r `,
      sort === 'kcal' ? q`LEFT JOIN recipe_nutrition n ON n.recipe_id = r.id ` : '',
      where(null),
      q` ORDER BY `,
      orderBy(),
      ` LIMIT ${Math.trunc(pageSize)} OFFSET ${Math.trunc(offset)}`,
    ]),
  );
  const statsQuery = toQuery(
    joinParts([
      q`
      SELECT
        (SELECT COUNT(*)::int FROM recipe r WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL) AS recipes,
        (
          SELECT COUNT(DISTINCT ((regexp_match(r.attribution, ${ATTRIBUTION_RE}::text)) [1])::int)::int
          FROM recipe r
          WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
        ) AS volumes,
        (
          SELECT MIN(((regexp_match(r.attribution, ${ATTRIBUTION_RE}::text)) [1])::int)::int
          FROM recipe r
          WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
        ) AS "volumeMin",
        (
          SELECT MAX(((regexp_match(r.attribution, ${ATTRIBUTION_RE}::text)) [1])::int)::int
          FROM recipe r
          WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
        ) AS "volumeMax",
        (
          SELECT COUNT(*)::int FROM (
            SELECT DISTINCT i.recipe_id, i.section
            FROM recipe_ingredient i
            JOIN recipe r ON r.id = i.recipe_id
            WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
              AND i.section IS NOT NULL
          ) grouped
        ) AS blocks,
        (
          SELECT COUNT(*)::int FROM recipe_ingredient i
          JOIN recipe r ON r.id = i.recipe_id
          WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
        ) AS ingredients,
        (
          SELECT COUNT(*)::int FROM recipe_step s
          JOIN recipe r ON r.id = s.recipe_id
          WHERE r.household_id = ${householdId} AND r.source = ${BOOK_SOURCE} AND r.deleted_at IS NULL
        ) AS steps
    `,
    ]),
  );

  /*
    ── facet 查询（每个维度一条，各自 `omit` 自己）─────────────────────
    单值维度（cuisine / time / kcal / portion）分组后还要在 TS 侧分桶；
    多值维度（dishForm / flavor / tag / tool）直接按名字分组。
  */
  const facetQueries = {
    dishForm: toQuery(
      joinParts([
        q`
        SELECT c.name AS name, COUNT(DISTINCT r.id)::int AS count
        FROM recipe r
        JOIN "_RecipeCategories" jc ON jc."A" = r.id
        JOIN recipe_category c ON c.id = jc."B"
        `,
        where('dishForm'),
        q` GROUP BY c.name`,
      ]),
    ),
    cuisine: toQuery(
      joinParts([
        q`SELECT r.cuisine AS name, COUNT(*)::int AS count FROM recipe r `,
        where('cuisine'),
        q` AND r.cuisine IS NOT NULL AND r.cuisine <> '' GROUP BY r.cuisine`,
      ]),
    ),
    time: toQuery(
      joinParts([
        q`SELECT r.cook_min AS "value", COUNT(*)::int AS count FROM recipe r `,
        where('time'),
        q` AND r.cook_min IS NOT NULL GROUP BY r.cook_min`,
      ]),
    ),
    kcal: toQuery(
      joinParts([
        q`
        SELECT n.per_serving_kcal AS "value", COUNT(*)::int AS count
        FROM recipe r
        JOIN recipe_nutrition n ON n.recipe_id = r.id
        `,
        where('kcal'),
        q` AND n.per_serving_kcal IS NOT NULL GROUP BY n.per_serving_kcal`,
      ]),
    ),
    flavor: toQuery(
      joinParts([
        q`SELECT tag AS name, COUNT(DISTINCT r.id)::int AS count FROM recipe r CROSS JOIN LATERAL unnest(r.taste_tags) AS tag `,
        where('flavor'),
        q` AND tag <> '' GROUP BY tag`,
      ]),
    ),
    technique: toQuery(
      joinParts([
        q`
        SELECT t.name AS name, COUNT(DISTINCT r.id)::int AS count
        FROM recipe r
        JOIN "_RecipeTags" jt ON jt."A" = r.id
        JOIN recipe_tag t ON t.id = jt."B"
        `,
        where('technique'),
        q` GROUP BY t.name`,
      ]),
    ),
    dietary: toQuery(
      joinParts([
        q`
        SELECT t.name AS name, COUNT(DISTINCT r.id)::int AS count
        FROM recipe r
        JOIN "_RecipeTags" jt ON jt."A" = r.id
        JOIN recipe_tag t ON t.id = jt."B"
        `,
        where('dietary'),
        q` GROUP BY t.name`,
      ]),
    ),
    equipment: toQuery(
      joinParts([
        q`
        SELECT t.name AS name, COUNT(DISTINCT r.id)::int AS count
        FROM recipe r
        JOIN "_RecipeTools" jt ON jt."A" = r.id
        JOIN recipe_tool t ON t.id = jt."B"
        `,
        where('equipment'),
        q` GROUP BY t.name`,
      ]),
    ),
    portion: toQuery(
      joinParts([
        q`SELECT r.servings AS "value", COUNT(*)::int AS count FROM recipe r `,
        where('portion'),
        q` AND r.servings IS NOT NULL GROUP BY r.servings`,
      ]),
    ),
  };

  /*
    ── 选项全集（不动任何筛选、也不动搜索）───────────────────────────
    为什么需要它：界面要求「计数为 0 的选项置灰但**不隐藏**」。
    而筛选后的 GROUP BY 只会返回"至少还有 1 道"的选项 —— 0 条的那些
    在结果里根本不存在，只能靠这份全集把名字补回来。
    六个开放维度合并成一条 UNION ALL（省 5 次往返）。
  */
  const universeQuery = toQuery(
    joinParts([
      q`
      SELECT 'dishForm' AS dim, c.name AS name, COUNT(DISTINCT r.id)::int AS count
      FROM recipe r
      JOIN "_RecipeCategories" jc ON jc."A" = r.id
      JOIN recipe_category c ON c.id = jc."B"
      `,
      whereBase(baseParts()),
      q` GROUP BY c.name
      UNION ALL
      SELECT 'cuisine' AS dim, r.cuisine AS name, COUNT(*)::int AS count
      FROM recipe r `,
      whereBase(baseParts()),
      q` AND r.cuisine IS NOT NULL AND r.cuisine <> '' GROUP BY r.cuisine
      UNION ALL
      SELECT 'flavor' AS dim, tag AS name, COUNT(DISTINCT r.id)::int AS count
      FROM recipe r CROSS JOIN LATERAL unnest(r.taste_tags) AS tag `,
      whereBase(baseParts()),
      q` AND tag <> '' GROUP BY tag
      UNION ALL
      SELECT 'tag' AS dim, t.name AS name, COUNT(DISTINCT r.id)::int AS count
      FROM recipe r
      JOIN "_RecipeTags" jt ON jt."A" = r.id
      JOIN recipe_tag t ON t.id = jt."B"
      `,
      whereBase(baseParts()),
      q` GROUP BY t.name
      UNION ALL
      SELECT 'tool' AS dim, t.name AS name, COUNT(DISTINCT r.id)::int AS count
      FROM recipe r
      JOIN "_RecipeTools" jt ON jt."A" = r.id
      JOIN recipe_tool t ON t.id = jt."B"
      `,
      whereBase(baseParts()),
      q` GROUP BY t.name`,
    ]),
  );

  const [countRows, pageRows, statsRows, facetRows, universeRows] = await Promise.all([
    prisma.$queryRawUnsafe<Array<{ count: number }>>(countQuery.text, ...countQuery.params),
    prisma.$queryRawUnsafe<Array<{ id: bigint }>>(pageQuery.text, ...pageQuery.params),
    prisma.$queryRawUnsafe<Array<RecipeLibraryPayload['stats']>>(statsQuery.text, ...statsQuery.params),
    Promise.all(
      Object.entries(facetQueries).map(async ([key, built]) => {
        const rows = await prisma.$queryRawUnsafe<Array<{ name?: string; value?: number; count: number }>>(
          built.text,
          ...built.params,
        );
        return [key, rows] as const;
      }),
    ),
    prisma.$queryRawUnsafe<Array<{ dim: string; name: string; count: number }>>(
      universeQuery.text,
      ...universeQuery.params,
    ),
  ]);

  const total = countRows[0]?.count ?? 0;
  const items = await hydrate(prisma, pageRows.map((row) => Number(row.id)));
  const stats = statsRows[0] ?? emptyStats();

  /* 计数表：维度键 → (选项名 → 计数)。DB 返回的 count 是 bigint 之外的 int，统一 Number */
  const counts = new Map<string, Map<string, number>>();
  for (const [key, rows] of facetRows) {
    const map = new Map<string, number>();
    for (const row of rows) map.set(String(row.name ?? row.value), Number(row.count));
    counts.set(key, map);
  }
  const countOf = (key: string): Map<string, number> => counts.get(key) ?? new Map();

  /* 全集：维度键 → 选项名[]（tag 一行拆成 technique / dietary 两组） */
  const universe = new Map<string, RecipeFacetCount[]>();
  const pushUniverse = (dim: string, name: string, count: number) => {
    const list = universe.get(dim);
    if (list) list.push({ name, count });
    else universe.set(dim, [{ name, count }]);
  };
  for (const row of universeRows) {
    const dim = String(row.dim);
    const name = String(row.name ?? '');
    if (!name) continue;
    if (dim === 'tag') {
      if (tagBelongsTo('technique', name)) pushUniverse('technique', name, Number(row.count));
      if (tagBelongsTo('dietary', name)) pushUniverse('dietary', name, Number(row.count));
      continue;
    }
    pushUniverse(dim, name, Number(row.count));
  }

  const facets: RecipeFacets = {
    dishForm: mergeFacets(universe.get('dishForm') ?? [], countOf('dishForm')),
    cuisine: mergeFacets(universe.get('cuisine') ?? [], countOf('cuisine')).filter(
      (facet) => facet.name !== CUISINE_FALLBACK,
    ),
    time: bucketFacets(TIME_BUCKETS, pickBucketCounts(facetRows, 'time')),
    kcal: bucketFacets(KCAL_BUCKETS, pickBucketCounts(facetRows, 'kcal')),
    flavor: mergeFacets(universe.get('flavor') ?? [], countOf('flavor')),
    technique: mergeFacets(
      universe.get('technique') ?? [],
      filterTagCounts(countOf('technique'), 'technique'),
    ),
    dietary: mergeFacets(
      universe.get('dietary') ?? [],
      filterTagCounts(countOf('dietary'), 'dietary'),
    ),
    equipment: mergeFacets(universe.get('tool') ?? [], countOf('equipment')),
    portion: bucketFacets(PORTION_BUCKETS, pickBucketCounts(facetRows, 'portion')),
  };

  return {
    items,
    total,
    page,
    pageSize,
    hasMore: offset + items.length < total,
    facets,
    stats,
  };
}

/* ================================================================== */
/* 内部实现                                                           */
/* ================================================================== */

/**
 * 当前 household。
 *
 * 复用 `resolveCurrentUser()`，与 `lib/data/prisma.ts` 的 `currentHouseholdId()`
 * 走同一套身份优先级（会话 → DEFAULT_USER_EMAIL → 第一个账号）。
 * **不要**在这里另写一套：身份解析分叉过一次，症状是「接口保存成功、页面数字不变」。
 */
async function currentHouseholdId(): Promise<number> {
  const { resolveCurrentUser } = await import('@/lib/auth/session');
  const user = await resolveCurrentUser();
  return user?.householdId ?? 1;
}

/**
 * LIKE 通配符转义。
 *
 * 不转的话用户搜 `100%` 会变成 `%100%%`；更要紧的是 `_`：它会被当成"任意单字"，
 * 搜出一堆不相干的结果。反斜杠是 PostgreSQL LIKE 的默认转义符。
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** 只取当前窗口需要的字段（不 include 全量食材/步骤 —— 列表页用不到） */
async function hydrate(prisma: PrismaClient, ids: number[]): Promise<RecipeCard[]> {
  if (ids.length === 0) return [];

  const rows = await prisma.recipe.findMany({
    where: { id: { in: ids.map((id) => BigInt(id)) } },
    select: {
      id: true,
      slug: true,
      name: true,
      cuisine: true,
      attribution: true,
      servings: true,
      yieldWeightG: true,
      cookMin: true,
      tasteTags: true,
      isFavorite: true,
      lastMadeAt: true,
      categories: { select: { id: true, name: true } },
      tags: { select: { id: true, name: true } },
      nutrition: { select: { perServingKcal: true, protein: true } },
      _count: { select: { steps: true } },
    },
  });

  type Row = (typeof rows)[number];
  const byId = new Map<number, Row>(rows.map((row) => [Number(row.id), row]));

  // SQL 已经排好序，这里按 id 顺序回填（Prisma 的 `in` 不保证返回顺序）
  return ids
    .map((id) => byId.get(id))
    .filter((row): row is Row => row != null)
    .map((row) => {
      /*
        隐式多对多的关联顺序由数据库决定，没有 order 列可依。
        importer 按「权重降序、缺的再 create」写入，所以 id 升序 ≈ 权重降序；
        按 id 排一次至少让同一道菜每次打开形态都一样。
      */
      const categories = [...row.categories].sort((a, b) => Number(a.id) - Number(b.id));
      const tags = [...row.tags].sort((a, b) => Number(a.id) - Number(b.id)).map((tag) => tag.name);
      const { volume, page } = parseAttribution(row.attribution);
      const taste = row.tasteTags.filter((tag) => tag.trim() !== '');

      return {
        id: Number(row.id),
        slug: row.slug,
        name: row.name,
        dishForm: categories[0]?.name ?? null,
        cuisine: row.cuisine,
        volume,
        page,
        portions: row.servings,
        yieldWeightG: row.yieldWeightG,
        minutes: row.cookMin,
        steps: row._count.steps,
        kcal: row.nutrition?.perServingKcal ?? null,
        protein: row.nutrition?.protein ?? null,
        // 契约 §2：tasteTags 前 2 + 标签前 1
        chips: unique([...taste.slice(0, 2), ...tags]).slice(0, 3),
        tags: unique([...tags, ...taste]),
        lastMadeAt: row.lastMadeAt ? row.lastMadeAt.toISOString() : null,
        isFavorite: row.isFavorite,
      };
    });
}

/**
 * `《现代主义烹调》第2卷第176页` → `{ volume: 2, page: 176 }`
 *
 * 与 SQL 里的 `ATTRIBUTION_RE` 是同一个正则（那里为排序、这里为角标）。
 * 格式变化时两边一起改。
 */
export function parseAttribution(attribution: string | null): {
  volume: number | null;
  page: number | null;
} {
  if (!attribution) return { volume: null, page: null };
  const matched = new RegExp(ATTRIBUTION_RE).exec(attribution);
  if (!matched) return { volume: null, page: null };
  const volume = Number.parseInt(matched[1] ?? '', 10);
  const page = Number.parseInt(matched[2] ?? '', 10);
  return {
    volume: Number.isFinite(volume) ? volume : null,
    page: Number.isFinite(page) ? page : null,
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** 空分面（演示模式 / 查询异常兜底）：九个键都在，面板不会因为某个键 undefined 崩掉 */
export function emptyFacets(): RecipeFacets {
  return Object.fromEntries(RECIPE_FILTER_KEYS.map((key) => [key, []])) as unknown as RecipeFacets;
}

/** 空统计（演示模式 / 查询异常兜底）：报头显示 0 而不是崩掉 */
function emptyStats(): RecipeLibraryPayload['stats'] {
  return {
    recipes: 0,
    volumes: 0,
    volumeMin: null,
    volumeMax: null,
    blocks: 0,
    ingredients: 0,
    steps: 0,
  };
}

/**
 * 书稿的兜底分类值（importer 在缺菜系时写的），**不是菜系**。
 * 620 道里 463 道都是它 —— 放成选项等于给用户一个"筛了等于没筛"的按钮。
 */
const CUISINE_FALLBACK = '现代主义(默认归属)';

/**
 * 把「全集（不动筛选）」和「计数（排除本维度自身筛选）」合起来。
 *
 * 语义（这是界面验收的核心）：
 *   · 名字来自全集 → 选项永远在，不会因为别处选了什么而消失；
 *   · 计数来自本次筛选 → 勾一个维度，其它维度里的数字实时变成"点进去能拿到几道"；
 *   · 没有计数的项保留 0（界面置灰），**不删**。
 *
 * 排序：计数降序 → 名字升序。0 条的自然沉底，置灰后不会干扰视线。
 */
function mergeFacets(universe: RecipeFacetCount[], counts: Map<string, number>): RecipeFacetCount[] {
  const seen = new Set<string>();
  const merged: RecipeFacetCount[] = universe.map((facet) => {
    seen.add(facet.name);
    return { name: facet.name, count: counts.get(facet.name) ?? 0 };
  });
  // 兜底：计数里出现、全集里没有的（理论上不会，防数据集变动时丢选项）
  for (const [name, count] of counts) {
    if (!seen.has(name)) merged.push({ name, count });
  }
  return merged.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

/**
 * `technique` / `dietary` 共用 `recipe_tag` 表：SQL 分组出来的是**整张表**的名字，
 * 所以合并前必须按同一套分类规则筛一遍 —— 否则两组的选项一模一样
 * （工艺组里会出现「无麸质」，膳食组里会出现「离心」）。
 */
function filterTagCounts(
  counts: Map<string, number>,
  key: 'technique' | 'dietary',
): Map<string, number> {
  const filtered = new Map<string, number>();
  for (const [name, count] of counts) {
    if (tagBelongsTo(key, name)) filtered.set(name, count);
  }
  return filtered;
}

/** 从 facet 查询结果里取某个"数值维度"的原始分组行 */
function pickBucketCounts(
  facetRows: ReadonlyArray<readonly [string, Array<{ name?: string; value?: number; count: number }>]>,
  key: RecipeFilterKey,
): Map<number, number> {
  const rows = facetRows.find(([rowKey]) => rowKey === key)?.[1] ?? [];
  const map = new Map<number, number>();
  for (const row of rows) {
    const value = Number(row.value ?? row.name);
    if (!Number.isFinite(value)) continue;
    map.set(value, (map.get(value) ?? 0) + Number(row.count));
  }
  return map;
}

/**
 * 数值区间分桶。桶定义来自 `filter-defs`（**只定义一次**），
 * 这里只做"原始值落在哪个桶"的归属，然后按桶定义顺序返回 ——
 * 0 条的桶照样返回，界面据此置灰显示。
 */
function bucketFacets(
  buckets: ReadonlyArray<RecipeValueBucket>,
  counts: Map<number, number>,
): RecipeFacetCount[] {
  const totals = new Map(buckets.map((bucket) => [bucket.name, 0]));
  for (const [value, count] of counts) {
    const bucket = buckets.find(
      (candidate) =>
        (candidate.gte == null || value >= candidate.gte) &&
        (candidate.lt == null || value < candidate.lt),
    );
    if (bucket) totals.set(bucket.name, (totals.get(bucket.name) ?? 0) + count);
  }
  return buckets.map((bucket) => ({ name: bucket.name, count: totals.get(bucket.name) ?? 0 }));
}

/**
 * `[gte, lt)` 区间谓词。
 *
 * ⚠️ 列名（`r.cook_min` / `n.per_serving_kcal` / `r.servings`）是**片段**，不是值：
 * 必须用 `joinParts` 展开，不能塞进 `q` 模板的 `${}` 里 —— `q` 会把任何插值当成
 * 参数位，把一个片段当成 `$n` 送下去，Postgres 直接报语法错。
 */
function rangePart(column: SqlChunk, bucket: RecipeValueBucket): SqlChunk {
  const parts: SqlPart[] = [];
  if (bucket.gte != null) parts.push(joinParts([column, q` >= ${bucket.gte}`]));
  if (bucket.lt != null) parts.push(joinParts([column, q` < ${bucket.lt}`]));
  return joinParts(parts, ' AND ');
}

/** 只有基础作用域、没有任何筛选的 WHERE（选项全集用） */
function whereBase(baseParts: SqlPart[]): SqlChunk {
  return joinParts(['WHERE ', joinParts(baseParts, ' AND ')]);
}