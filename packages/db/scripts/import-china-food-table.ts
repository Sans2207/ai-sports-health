/**
 * 中国食物成分表导入器（食材库数据源）
 *
 * 数据来源：中国营养学会 / 中国疾病预防控制中心营养与健康所「食物营养成分查询平台」
 *   https://nlc.chinanutri.cn/fq/
 *   站内列表页背后是个 JSON 接口，一行 36 列、带单位后缀，见 core 的
 *   `nutrition/china-food-table.ts`（解析逻辑全在那儿，本文件只做 HTTP 与写库）。
 *
 * ⚠️ 使用限制：站点声明「未经……允许，任何单位和个人不得用于商业目的」。
 *    本仓库仅作个人非商业用途，保留来源署名，见 docs/DEVIATIONS.md #13。
 *
 * 设计要点：
 *  - **全量**：按首页分类树逐类抓完，再补一次全量列表，捞回没有分类的漏网条目
 *  - **幂等**：以 `Food.source_ref = 'nlc:<来源id>'` 为唯一键 upsert，重跑不产生重复
 *  - **同名只留一行**（2026-10-31 修复）：数据集里同一食物会被列两次（不同 nlc id，
 *    实测 10 组，如 煎饼 nlc:1202/1222）。以前这种情况会**插入重复行**，因为
 *    `ON CONFLICT (source_ref)` 对两个不同 id 不生效。现在先查同作用域同名行，
 *    命中就**并入**（只补空缺字段，不覆盖），并记进 dupSkipped 明细。
 *  - **不改动手工数据**：只在「同名 + 公共库 + 无 source_ref + source=china_table」
 *    时原地接管（adopt）；household 私有食材一律不碰（去重 SQL 里另用
 *    "有 household_id 的优先保留" 的规则处理跨作用域同名，见 apps/web/.perf/dedupe-food.sql）
 *  - **礼貌抓取**：串行 + 固定间隔，不并发轰炸
 *
 * 用法（建议走 package.json 的 import:foods）：
 *   node --env-file=../../.env scripts/import-china-food-table.ts
 *   node --env-file=../../.env scripts/import-china-food-table.ts --dry-run
 *   node --env-file=../../.env scripts/import-china-food-table.ts --limit 50 --delay 300
 */

import { Client } from 'pg';
import {
  NLC_SOURCE,
  nlcSourceRef,
  parseChinaFoodRow,
  type ChinaFoodRecord,
} from '@ash/core';
import { createPgClient, formatMs } from './_lib.ts';

/* ----------------------------- 站点常量 ----------------------------- */

const ORIGIN = 'https://nlc.chinanutri.cn/fq';
const LIST_URL = `${ORIGIN}/FoodInfoQueryAction!queryFoodInfoList.do`;
const HEADERS = {
  'content-type': 'application/x-www-form-urlencoded',
  'user-agent': 'ai-sports-health/0.1 (personal, non-commercial; +local dev)',
  referer: `${ORIGIN}/`,
};

/** 来源每页条数（站点固定） */
const PAGE_SIZE = 8;

/* ----------------------------- 参数 ----------------------------- */

interface CliOptions {
  dryRun: boolean;
  limit: number | null;
  delayMs: number;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { dryRun: false, limit: null, delayMs: 120 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--limit' && next) opts.limit = Number(next);
    else if (arg === '--delay' && next) opts.delayMs = Number(next);
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    }
  }
  return opts;
}

function printHelp(): void {
  console.log(`
中国食物成分表导入器

  --dry-run      只抓取与解析，不写库；输出统计与前若干条样例
  --limit <n>    最多导入 n 条（调试用）
  --delay <ms>   每次请求之间的间隔，默认 120
`);
}

/* ----------------------------- HTTP ----------------------------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface QueryResponse {
  list?: unknown[][];
  totalPages?: string | number;
  currentPage?: string | number;
}

async function queryFoodPage(
  categoryOne: number,
  categoryTwo: number,
  pageNum: number,
): Promise<QueryResponse> {
  const body = new URLSearchParams({
    categoryOne: String(categoryOne),
    categoryTwo: String(categoryTwo),
    foodName: '0',
    pageNum: String(pageNum),
    field: '0',
    flag: '0',
  }).toString();

  const res = await fetch(LIST_URL, { method: 'POST', headers: HEADERS, body });
  if (!res.ok) throw new Error(`列表接口 HTTP ${res.status}（${categoryOne}/${categoryTwo} 第 ${pageNum} 页）`);
  const text = await res.text();
  try {
    return JSON.parse(text) as QueryResponse;
  } catch {
    throw new Error(`列表接口返回了非 JSON（${categoryOne}/${categoryTwo} 第 ${pageNum} 页）：${text.slice(0, 120)}`);
  }
}

interface CategoryNode {
  id: number;
  name: string;
}

interface CategoryTree {
  /** 主类 id → 名称 */
  mains: Map<number, string>;
  /** 亚类：pid 指向主类 */
  subs: Array<{ id: number; pid: number; name: string }>;
}

/** 抓首页解析分类树（`data_id` / `data_pid`，主类的 pid 为 0） */
async function fetchCategoryTree(): Promise<CategoryTree> {
  const res = await fetch(`${ORIGIN}/`, { headers: { 'user-agent': HEADERS['user-agent'] } });
  if (!res.ok) throw new Error(`首页 HTTP ${res.status}`);
  const html = await res.text();

  const tags = html.match(/<a\b[^>]*>/g) ?? [];
  const nodes: Array<{ id: number; pid: number; name: string }> = [];
  let cursor = 0;

  for (const tag of tags) {
    const id = /data_id="(\d+)"/.exec(tag);
    const pid = /data_pid="(\d+)"/.exec(tag);
    const at = html.indexOf(tag, cursor);
    if (at < 0) continue;
    cursor = at + tag.length;
    if (!id || !pid) continue;
    const name = (html.slice(cursor).match(/^([^<]*)/)?.[1] ?? '').trim();
    nodes.push({ id: Number(id[1]), pid: Number(pid[1]), name });
  }

  const mains = new Map<number, string>();
  for (const n of nodes) if (n.pid === 0) mains.set(n.id, n.name);
  const subs = nodes.filter((n) => n.pid !== 0 && mains.has(n.pid));

  if (mains.size === 0) throw new Error('分类树解析失败：首页没有找到 data_pid="0" 的分类锚点');
  return { mains, subs };
}

/** 抓一个 (主类, 亚类) 范围下的全部页 */
async function fetchScope(
  categoryOne: number,
  categoryTwo: number,
  counter: { requests: number },
  delayMs: number,
): Promise<{ rows: unknown[][]; pages: number }> {
  const first = await queryFoodPage(categoryOne, categoryTwo, 1);
  counter.requests++;
  const totalPages = Math.max(1, Number(first.totalPages ?? 1));
  const rows: unknown[][] = [...(first.list ?? [])];

  for (let p = 2; p <= totalPages; p++) {
    if (delayMs > 0) await sleep(delayMs);
    const r = await queryFoodPage(categoryOne, categoryTwo, p);
    counter.requests++;
    rows.push(...(r.list ?? []));
  }
  if (delayMs > 0) await sleep(delayMs);
  return { rows, pages: totalPages };
}

/* ----------------------------- 写库 ----------------------------- */

const UPSERT_SQL = `
  INSERT INTO food (
    name, category, kcal_100g, protein_100g, fat_100g, saturated_fat_100g,
    carbs_100g, sugar_100g, fiber_100g, sodium_100g, cholesterol_100g,
    nutrients, source_ref, source, confidence, household_id
  ) VALUES (
    $1, $2, $3, $4, $5, $6,
    $7, $8, $9, $10, $11,
    $12::jsonb, $13, $14, 'confirmed', NULL
  )
  ON CONFLICT (source_ref) DO UPDATE SET
    name               = EXCLUDED.name,
    category           = EXCLUDED.category,
    kcal_100g          = EXCLUDED.kcal_100g,
    protein_100g       = EXCLUDED.protein_100g,
    fat_100g           = EXCLUDED.fat_100g,
    saturated_fat_100g = EXCLUDED.saturated_fat_100g,
    carbs_100g         = EXCLUDED.carbs_100g,
    sugar_100g         = EXCLUDED.sugar_100g,
    fiber_100g         = EXCLUDED.fiber_100g,
    sodium_100g        = EXCLUDED.sodium_100g,
    cholesterol_100g   = EXCLUDED.cholesterol_100g,
    nutrients          = EXCLUDED.nutrients,
    deleted_at         = NULL
  RETURNING id, (xmax = 0) AS inserted
`;

/** 同名、公共库、无 source_ref、source=china_table 的旧行 → 原地接管，避免重复 */
const ADOPT_LOOKUP_SQL = `
  SELECT id FROM food
   WHERE name = $1 AND household_id IS NULL AND source = 'china_table' AND source_ref IS NULL
   LIMIT 1
`;

const ADOPT_UPDATE_SQL = `
  UPDATE food SET
    category = $2, kcal_100g = $3, protein_100g = $4, fat_100g = $5, saturated_fat_100g = $6,
    carbs_100g = $7, sugar_100g = $8, fiber_100g = $9, sodium_100g = $10, cholesterol_100g = $11,
    nutrients = $12::jsonb, source_ref = $13, deleted_at = NULL
  WHERE id = $1
  RETURNING id
`;

/**
 * 同名、公共库、**已经带 source_ref** 的行。
 *
 * 为什么需要这一步（2026-10-31 修复，根因）：
 * 中国食物成分表数据集里**同一食物被列了两次**（不同 nlc id），实测 10 组：
 *   煎饼 = nlc:1202 / nlc:1222 · 月饼(豆沙) = nlc:1227 / nlc:1231 ·
 *   燕麦片 = nlc:1274 / nlc:1286 · 芝麻酱 = nlc:1528 / nlc:1534 · 麦片 = nlc:1273 / nlc:1284 …
 * 而原来的去重只有 ADOPT_LOOKUP_SQL 一条路，且它**只匹配 source_ref IS NULL** 的旧行。
 * 于是第二条同名记录落进 `INSERT ... ON CONFLICT (source_ref)` —— 两条 source_ref 不同
 * → 不冲突 → **静默插入重复行**，用户就看到「鸡胸肉 / 燕麦片」各两条。
 *
 * 现在的规则：同作用域（公共库）内**一个名字只留一行**。
 *   · `(source_ref IS NULL) DESC`：优先接管种子/老行（与 ADOPT 的语义一致）；
 *   · 其次 `id ASC`：同分取更早创建的，**结果与导入顺序无关、可复现**。
 */
const SAME_NAME_LOOKUP_SQL = `
  SELECT id, source_ref FROM food
   WHERE name = $1
     AND household_id IS NULL
     AND source = 'china_table'
     AND deleted_at IS NULL
   ORDER BY (source_ref IS NULL) DESC, id ASC
   LIMIT 1
`;

/**
 * 合并进已有行：**只填空缺，绝不覆盖已有值**（每个字段都是 COALESCE(现值, 新值)）。
 *
 * 为什么不覆盖：两条 nlc 记录的营养值并不相同（例：芝麻酱 623.6 vs 689.3 kcal），
 * 说不清哪个"对"。覆盖会让**结果取决于导入顺序**（重跑一次数字就变）；
 * "先到先得 + 只补空缺"至少可复现，也不会冲掉已经人工核对过的值。
 * 被忽略的 nlc id 记进 dupSkipped，导入结束打印出来便于人工抽查。
 */
const MERGE_MISSING_SQL = `
  UPDATE food SET
    category           = COALESCE(category,           $2),
    kcal_100g          = COALESCE(kcal_100g,          $3),
    protein_100g       = COALESCE(protein_100g,       $4),
    fat_100g           = COALESCE(fat_100g,           $5),
    saturated_fat_100g = COALESCE(saturated_fat_100g, $6),
    carbs_100g         = COALESCE(carbs_100g,         $7),
    sugar_100g         = COALESCE(sugar_100g,         $8),
    fiber_100g         = COALESCE(fiber_100g,         $9),
    sodium_100g        = COALESCE(sodium_100g,        $10),
    cholesterol_100g   = COALESCE(cholesterol_100g,   $11),
    nutrients          = COALESCE(nutrients,          $12::jsonb)
  WHERE id = $1
  RETURNING id
`;

const ALIAS_SQL = `INSERT INTO food_alias (food_id, alias) VALUES ($1, $2) ON CONFLICT (food_id, alias) DO NOTHING`;

function upsertParams(mainCategory: string | null, rec: ChinaFoodRecord): unknown[] {
  const c = rec.columns;
  return [
    rec.name,
    mainCategory,
    c.kcal100g ?? null,
    c.protein100g ?? null,
    c.fat100g ?? null,
    c.saturatedFat100g ?? null,
    c.carbs100g ?? null,
    c.sugar100g ?? null,
    c.fiber100g ?? null,
    c.sodium100g ?? null,
    c.cholesterol100g ?? null,
    JSON.stringify(rec.panel),
    nlcSourceRef(rec.sourceId),
    'china_table',
  ];
}

interface WriteStats {
  inserted: number;
  updated: number;
  adopted: number;
  /** 同名已存在 → 合并进已有行（不再插入重复行） */
  merged: number;
  aliases: number;
  /** 被合并掉（=没有单独成行）的 nlc 条目，导入结束打印出来便于抽查 */
  dupSkipped: string[];
}

async function writeRecord(
  client: Client,
  mainCategory: string | null,
  rec: ChinaFoodRecord,
  stats: WriteStats,
): Promise<void> {
  const params = upsertParams(mainCategory, rec);

  // 先看有没有「同名 + 公共库 + 无 source_ref」的旧行（种子数据那一批），有就原地接管。
  // 注意：带 source_ref 的同名行不会被这里匹配到，会走下面的 ON CONFLICT 更新。
  const adopt = await client.query(ADOPT_LOOKUP_SQL, [rec.name]);

  let foodId: string;
  if (adopt.rowCount! > 0) {
    const row = adopt.rows[0] as { id: string };
    const update = await client.query(ADOPT_UPDATE_SQL, [
      row.id,
      mainCategory,
      ...params.slice(2, 11),
      JSON.stringify(rec.panel),
      nlcSourceRef(rec.sourceId),
    ]);
    foodId = (update.rows[0] as { id: string }).id;
    stats.adopted++;
  } else {
    // 同名、同作用域、**已带 source_ref** 的行存在时，不要再 INSERT —— 数据集里同一个
    // 食物可能对应两条不同 nlc 记录（nlc:1202 / nlc:1222），旧逻辑在这里会插入重复行。
    const same = await client.query(SAME_NAME_LOOKUP_SQL, [rec.name]);
    if ((same.rowCount ?? 0) > 0) {
      const row = same.rows[0] as { id: string; source_ref: string | null };
      await client.query(MERGE_MISSING_SQL, [row.id, ...params.slice(1, 12)]);
      foodId = row.id;
      stats.merged++;
      stats.dupSkipped.push(`${rec.name}（保留 ${row.source_ref ?? '无 source_ref'}，并入 ${nlcSourceRef(rec.sourceId)}）`);
    } else {
      const upsert = await client.query(UPSERT_SQL, params);
      foodId = (upsert.rows[0] as { id: string }).id;
      // `xmax = 0`：Postgres 上刚插入的行 xmax 为 0，冲突更新则不是
      const inserted = (upsert.rows[0] as { inserted: boolean }).inserted;
      if (inserted) stats.inserted++;
      else stats.updated++;
    }
  }

  for (const alias of rec.aliases) {
    const r = await client.query(ALIAS_SQL, [foodId, alias]);
    if ((r.rowCount ?? 0) > 0) stats.aliases++;
  }
}

/* ----------------------------- 主流程 ----------------------------- */

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const started = Date.now();

  const counter = { requests: 0 };

  console.log('▸ 抓取分类树…');
  const tree = await fetchCategoryTree();
  counter.requests++;
  console.log(`  主类 ${tree.mains.size} 个，亚类 ${tree.subs.length} 个`);

  // 1) 按亚类抓：顺带拿到「主类 / 亚类」分类
  const records = new Map<string, { main: string | null; rec: ChinaFoodRecord }>();
  let parseFailures = 0;
  let pagesFetched = 0;

  for (const sub of tree.subs) {
    const main = tree.mains.get(sub.pid)!;
    const { rows, pages } = await fetchScope(sub.pid, sub.id, counter, opts.delayMs);
    pagesFetched += pages;
    for (const row of rows) {
      const rec = parseChinaFoodRow(row, { categorySub: sub.name });
      if (!rec) { parseFailures++; continue; }
      if (!records.has(rec.sourceId)) records.set(rec.sourceId, { main, rec });
    }
  }
  console.log(`▸ 分类抓取完成：${pagesFetched} 页，累计 ${records.size} 条（失败 ${parseFailures} 行）`);

  // 2) 全量列表兜底：捞出不属于任何亚类的条目（实测有 2 条）
  const allFirst = await queryFoodPage(0, 0, 1);
  counter.requests++;
  const allPages = Math.max(1, Number(allFirst.totalPages ?? 1));
  const stragglers: unknown[][] = [];
  for (let p = 1; p <= allPages; p++) {
    const r = p === 1 ? allFirst : await queryFoodPage(0, 0, p);
    if (p > 1) counter.requests++;
    for (const row of r.list ?? []) {
      const id = typeof row[0] === 'number' ? String(row[0]) : String(row[0] ?? '').trim();
      if (id && !records.has(id)) stragglers.push(row);
    }
    if (opts.delayMs > 0) await sleep(opts.delayMs);
  }
  if (stragglers.length > 0) {
    console.log(`▸ 全量列表补回 ${stragglers.length} 条无分类条目`);
    for (const row of stragglers) {
      const rec = parseChinaFoodRow(row, {});
      if (!rec) { parseFailures++; continue; }
      if (!records.has(rec.sourceId)) records.set(rec.sourceId, { main: null, rec });
    }
  }

  let queue = [...records.values()];
  if (opts.limit != null) queue = queue.slice(0, opts.limit);

  const warningRows = queue.filter((q) => q.rec.warnings.length > 0);
  console.log(`▸ 待写入 ${queue.length} 条（${warningRows.length} 条有解析告警，前 3 条如下）`);
  for (const w of warningRows.slice(0, 3)) {
    console.log(`  · ${w.rec.name}: ${w.rec.warnings.join('；')}`);
  }

  if (opts.dryRun) {
    const sample = queue.slice(0, 3).map((q) => ({
      name: q.rec.name,
      category: q.main,
      sourceRef: nlcSourceRef(q.rec.sourceId),
      kcal100g: q.rec.columns.kcal100g,
      saturatedFat100g: q.rec.columns.saturatedFat100g,
      panelKeys: Object.keys(q.rec.panel.values).length,
      aliases: q.rec.aliases,
    }));
    console.log('\n=== dry-run 样例 ===');
    console.dir(sample, { depth: null });
    console.log(`\n共 ${queue.length} 条，请求 ${counter.requests} 次，未写库，耗时 ${formatMs(Date.now() - started)}`);
    return;
  }

  // 3) 写库：分批事务
  const client = createPgClient();
  await client.connect();
  const stats: WriteStats = { inserted: 0, updated: 0, adopted: 0, merged: 0, aliases: 0, dupSkipped: [] };
  const BATCH = 100;

  try {
    for (let i = 0; i < queue.length; i += BATCH) {
      const batch = queue.slice(i, i + BATCH);
      await client.query('BEGIN');
      for (const item of batch) {
        await writeRecord(client, item.main, item.rec, stats);
      }
      await client.query('COMMIT');
      const done = Math.min(i + BATCH, queue.length);
      process.stdout.write(`\r▸ 写入 ${done}/${queue.length}…`);
    }
    process.stdout.write('\n');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }

  const total = await (async () => {
    const c2 = createPgClient();
    await c2.connect();
    const r = await c2.query(`SELECT count(*)::int AS n FROM food WHERE source = 'china_table' AND source_ref IS NOT NULL`);
    await c2.end();
    return (r.rows[0] as { n: number }).n;
  })();

  console.log(`
=== 导入完成（${formatMs(Date.now() - started)}）===
  来源条目      ${queue.length}
  新增          ${stats.inserted}
  更新          ${stats.updated}
  接管旧行      ${stats.adopted}
  同名合并      ${stats.merged}
  新增别名      ${stats.aliases}
  解析失败行    ${parseFailures}
  HTTP 请求     ${counter.requests}
  库内 nlc 食材 ${total}
`);

  // 同名合并的明细：这些 nlc 条目没有单独成行，被并进了同名的第一行。
  // 数量应该是「数据集里重复的食物个数」，不是错误，但值得人眼过一遍。
  if (stats.dupSkipped.length > 0) {
    console.log(`▸ 同名合并明细（${stats.dupSkipped.length} 条，最多列 20 条）：`);
    for (const line of stats.dupSkipped.slice(0, 20)) console.log(`  · ${line}`);
    if (stats.dupSkipped.length > 20) console.log(`  … 其余 ${stats.dupSkipped.length - 20} 条略`);
  }
}

main().catch((err) => {
  console.error('\n导入失败：', err);
  process.exit(1);
});
