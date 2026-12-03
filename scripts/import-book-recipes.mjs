#!/usr/bin/env node
/**
 * 《现代主义烹调》第6卷 · 厨房手册 —— 书稿菜谱导入器
 * ----------------------------------------------------------------------------
 * 唯一实现依据：ai-sports-health/docs/菜谱库-导入与界面-实施规格.md §0 / §1
 *   - JSON 源：菜谱提取工具/全卷_打标.json（12.9MB / 411 页 / 620 配方）
 *   - 目标库：Docker `ash-postgres-dev` → ai_sports_health（householdId=1, authorId=11）
 *
 * 用法：
 *   node scripts/import-book-recipes.mjs                 # 全量导入（620 条）
 *   node scripts/import-book-recipes.mjs --dry-run       # 只解析 + 统计，不写库
 *   node scripts/import-book-recipes.mjs --limit 20      # 冒烟：只导前 20 条
 *   node scripts/import-book-recipes.mjs --json-out x.json   # 统计结果另存
 *
 * 铁律（本脚本刻意不做的事）：
 *   - 不跑 `prisma generate` / `db push` / 任何 DDL（生成物被 Next dev 占用，Windows 上必失败；
 *     schema 也不许改）—— 只用 packages/db/generated/client 这条已生成的 client。
 *   - 不调 computeAndSaveNutrition（会按 food 匹配重算，把书稿口径覆盖成低覆盖率估算）。
 *   - 不创建 food 行、不做可疑模糊匹配。
 *   - 不物理删除任何行（旧 QA 配方只软删）。
 *
 * 幂等：同一份 JSON 跑两次，recipe/ingredient/step/nutrition 行数完全一致
 *   （每条配方一个事务：upsert recipe 前先清掉全部子表与关联，再重建）。
 */

import { readFileSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// 路径与常量
// ---------------------------------------------------------------------------
const HERE = dirname(fileURLToPath(import.meta.url)); // ai-sports-health/scripts
const APP_ROOT = resolve(HERE, '..'); // ai-sports-health
const REPO_ROOT = resolve(APP_ROOT, '..'); // 仓库根（软件）

const JSON_PATH = resolve(REPO_ROOT, '菜谱提取工具/全卷_打标.json');
const SCAN_PUBLIC_DIR = resolve(APP_ROOT, 'apps/web/public/recipe-scans');
const ENV_PATH = resolve(APP_ROOT, '.env');
const PRISMA_CLIENT = resolve(APP_ROOT, 'packages/db/generated/client/index.js');

const HOUSEHOLD_ID = 1n; // 「我家」
const AUTHOR_ID = 11n; // test-owner@ash.local（DEFAULT_USER_EMAIL 指向的账号）
const SOURCE = 'book';
const EDITION = '第6卷 · 厨房手册';
const BOOK_NAME = '《现代主义烹调》';
const GRAM_UNIT_NAME = '克';

/** §1.2 机械噪声行：名称命中这些词视为版面标记而非原料 */
const NOISE_NAMES = new Set(['操作程序', '步骤', '要求', '原料', '用量', '比例']);
const RE_PURE_NUMBER = /^\d+(\.\d+)?$/;
const RE_CROSS_VOLUME_REF = /^来自第.版?卷?\s*第?\d+\s*页/;

/** §1.8 ⑤ 运动用途：只取这几个 key 的末段 */
const SPORT_USE_KEYS = new Set(['high_protein', 'low_carb', 'high_carb', 'recovery']);
/** §1.8 ④ 饮食结论：只取这些前缀开头的名字 */
const DIETARY_PREFIXES = ['含', '无麸质', '素食', '纯素', '高钠'];

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = { dryRun: false, limit: null, jsonOut: null, quiet: false, fix: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--fix-notes-and-matching') args.fix = true;
    else if (a === '--limit') args.limit = Number.parseInt(argv[++i], 10);
    else if (a.startsWith('--limit=')) args.limit = Number.parseInt(a.slice(8), 10);
    else if (a === '--json-out') args.jsonOut = argv[++i];
    else if (a.startsWith('--json-out=')) args.jsonOut = a.slice(11);
    else if (a === '--quiet') args.quiet = true;
    else if (a === '--help' || a === '-h') {
      console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    } else {
      throw new Error(`未知参数：${a}`);
    }
  }
  if (args.limit != null && (!Number.isFinite(args.limit) || args.limit <= 0)) {
    throw new Error(`--limit 需要正整数，收到 ${args.limit}`);
  }
  return args;
}

// ---------------------------------------------------------------------------
// 环境变量（自己解析 .env，不依赖 dotenv 包；也不依赖 node --env-file）
// ---------------------------------------------------------------------------
function loadEnv() {
  if (!existsSync(ENV_PATH)) throw new Error(`找不到 .env：${ENV_PATH}`);
  const text = readFileSync(ENV_PATH, 'utf8');
  let loaded = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    let val = m[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
      loaded++;
    }
  }
  if (!process.env.DATABASE_URL) throw new Error(`${ENV_PATH} 里没有 DATABASE_URL`);
  return { loaded };
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const toNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const toInt = (v) => {
  const n = toNum(v);
  return n == null ? null : Math.round(n);
};
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const trimmedOrNull = (v) => {
  const s = str(v).trim();
  return s === '' ? null : s;
};

/** 食材名归一化：全半角（NFKC）+ 去空白 + 去尾部「的」+ 小写 */
function normalizeName(s) {
  return str(s)
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/的+$/, '')
    .toLowerCase();
}

/** 按 weight 降序（稳定：weight 相同保留原顺序） */
function byWeightDesc(list) {
  return (list || [])
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const wa = toNum(a.item?.weight) ?? 0;
      const wb = toNum(b.item?.weight) ?? 0;
      return wb - wa || a.i - b.i;
    })
    .map(({ item }) => item);
}

// ---------------------------------------------------------------------------
// §1.2 机械噪声行判定
// ---------------------------------------------------------------------------
function noiseReason(ing) {
  if (ing.isNoise === true) return 'isNoise';
  const name = str(ing.name);
  const squash = name.replace(/\s+/g, '');
  if (RE_PURE_NUMBER.test(squash)) return 'pureNumber';
  if (NOISE_NAMES.has(squash)) return 'keyword';
  if (RE_CROSS_VOLUME_REF.test(squash)) return 'crossVolumeRef';
  if (name.trim() === '' && str(ing.amount).trim() === '') return 'emptyNameAndAmount';
  return null;
}

// ---------------------------------------------------------------------------
// §1.1–1.4 / §1.7–1.8：一条 JSON 配方 → 待写入结构（纯函数，不碰数据库）
// ---------------------------------------------------------------------------
function buildRecipePlan(pageEntry, recipeIdx, usedSlugs, existingForeignSlugs) {
  const r = pageEntry.recipes[recipeIdx];
  const page = Number(pageEntry.page);
  const idx = recipeIdx + 1; // 页内配方下标，从 1 起（与 preview_img 文件名一致）
  const tags = r.tags || {};

  // ---- §1.4 slug ----
  const base = str(r.title).trim();
  if (!base) throw new Error(`第 ${page} 页第 ${idx} 条配方没有 title，无法生成 slug`);
  let slug = base;
  let slugConflict = null;
  if (usedSlugs.has(slug)) {
    slug = `${base}-p${page}r${idx}`;
    slugConflict = 'title';
  }
  if (existingForeignSlugs.has(slug)) {
    // 已存在的非书稿配方占用了同名 slug：绝不允许覆盖它
    slug = `${base}-p${page}r${idx}-book`;
    slugConflict = (slugConflict ? slugConflict + '+' : '') + 'foreign';
  }
  usedSlugs.add(slug);

  // ---- §1.2 食材（跨组连续 order）----
  const sections = Array.isArray(r.sections) ? r.sections : [];
  const ingredients = []; // 落库行（已过滤噪声）
  const noiseRows = []; // 丢弃记录（逐条可查）
  const sectionMeta = []; // { n, firstIngredientIndex(全局 0 基), keptCount }
  let order = 0;
  const emptySectionsInJson = [];
  const emptiedByNoise = [];

  sections.forEach((section, si) => {
    const n = si + 1; // 「组块 N」——空组也占位（编号绝不跳号）
    const raw = Array.isArray(section.ingredients) ? section.ingredients : [];
    if (raw.length === 0) emptySectionsInJson.push(n);
    const meta = { n, firstIngredientIndex: null, keptCount: 0 };
    let droppedHere = 0;

    for (const ing of raw) {
      const reason = noiseReason(ing);
      if (reason) {
        droppedHere++;
        noiseRows.push({
          recipe: r.title,
          page,
          idx,
          section: `组块 ${n}`,
          name: str(ing.name),
          amount: str(ing.amount),
          reason,
        });
        continue;
      }
      order += 1;
      if (meta.firstIngredientIndex == null) meta.firstIngredientIndex = ingredients.length;
      meta.keptCount++;
      ingredients.push({
        section: `组块 ${n}`,
        originalText: str(ing.name),
        amountText: trimmedOrNull(ing.amount),
        quantity: toNum(ing.amountG),
        note: deriveNote(ing),
        isRatioBase: ing.isRatioBase === true,
        order,
      });
    }
    if (raw.length > 0 && droppedHere === raw.length) emptiedByNoise.push(n);
    sectionMeta.push(meta);
  });

  // ---- §1.3 步骤（原文一字不改；linked = 该组块第一行食材）----
  const steps = [];
  let stepIdx = 0;
  sections.forEach((section, si) => {
    const list = Array.isArray(section.steps) ? section.steps : [];
    const linked = sectionMeta[si].firstIngredientIndex; // 可能为 null
    for (const text of list) {
      stepIdx += 1;
      steps.push({
        idx: stepIdx,
        title: null,
        text: str(text), // 圈号/温度/时长原样
        image: null,
        linkedIngredientIndex: linked, // 写入时再换算真实 ingredient.id
      });
    }
  });

  // ---- §1.8 字典项 ----
  const categories = byWeightDesc(tags.dishForm)
    .slice(0, 3)
    .map((t) => trimmedOrNull(t.name))
    .filter(Boolean);
  const tools = byWeightDesc(tags.equipment)
    .slice(0, 4)
    .map((t) => trimmedOrNull(t.name))
    .filter(Boolean);
  const { tags: selectedTags, groups: tagGroups } = selectRecipeTags(tags);

  // ---- §1.1 标量字段 ----
  const src = r.source || null;
  const volume = src ? toInt(src.volume) : null;
  const bookPage = src ? toInt(src.page) : null;
  const attribution =
    volume != null && bookPage != null ? `${BOOK_NAME}第${volume}卷第${bookPage}页` : null;

  const scanFile = `p${page}_${idx}.png`;
  const scanUrl = `/recipe-scans/${scanFile}`;
  const coverImage = existsSync(resolve(SCAN_PUBLIC_DIR, scanFile)) ? scanUrl : null;

  const cuisineTop = byWeightDesc(tags.cuisine)[0];
  // §1.1：servings = tags.portion.portions ?? 1（严格按契约，不拿 r.portions 兜底）
  const portions = toNum(tags.portion?.portions);

  const footnotes = [];
  for (const note of r.notes || []) {
    const text = str(note);
    if (text.trim()) footnotes.push({ marker: '注', text });
  }
  // 书稿自述出处（如「灵感源自托马斯·凯勒」）——attribution 列被严格格式占用（§1.1），
  // 这段原文不能丢，作为脚注保留（marker 用「出处」），详情页可见。
  if (trimmedOrNull(r.attribution)) footnotes.push({ marker: '出处', text: String(r.attribution) });

  const nutritionRaw = tags.nutrition?.perServing || {};
  const nutrition = {
    perServingKcal: toNum(nutritionRaw.kcal),
    protein: toNum(nutritionRaw.protein),
    fat: toNum(nutritionRaw.fat),
    carbs: toNum(nutritionRaw.carb), // carb → carbs
    fiber: toNum(nutritionRaw.fiber),
    sugar: toNum(nutritionRaw.sugar),
    sodium: toNum(nutritionRaw.sodium),
    totalWeightG: toNum(r.yieldWeightG),
    missingFoodIds: [], // 营养不依赖 food 匹配
  };

  const recipe = {
    householdId: HOUSEHOLD_ID,
    authorId: AUTHOR_ID,
    name: str(r.title), // 原样
    slug,
    aliases: [],
    coverImage,
    images: coverImage ? [coverImage] : [],
    servings: portions ?? 1,
    prepMin: null, // 书里没有拆分，不编
    cookMin: toInt(tags.time?.totalMinutes) ?? null,
    difficulty: null,
    cuisine: cuisineTop ? trimmedOrNull(cuisineTop.name) : null,
    tasteTags: (tags.flavorProfile || []).map((t) => trimmedOrNull(t.name)).filter(Boolean),
    description: trimmedOrNull(r.creationNote),
    source: SOURCE,
    sourceUrl: null,
    attribution, // 严格《现代主义烹调》第{vol}卷第{page}页
    yieldWeightG: toNum(r.yieldWeightG),
    edition: EDITION,
    footnotes, // Json 列
    deletedAt: null,
  };

  // 步骤绑定口径统计（§1.3）：绑到本组块第一行 / 退到整条配方第一行 / 整条无食材 → 空
  const linkStat = { toSectionFirst: 0, toRecipeFirst: 0, empty: 0 };
  for (const s of steps) {
    if (s.linkedIngredientIndex != null) linkStat.toSectionFirst++;
    else if (ingredients.length) linkStat.toRecipeFirst++;
    else linkStat.empty++;
  }

  return {
    key: `${page}:${idx}`,
    name: recipe.name,
    page,
    idx,
    scanFile,
    slugConflict,
    recipe,
    ingredients,
    steps,
    nutrition,
    categories,
    tools,
    tags: selectedTags,
    tagGroups: tagGroups,
    meta: {
      sections: sections.length,
      emptySectionsInJson,
      emptiedByNoise,
      attributionNull: attribution == null,
      coverImageNull: coverImage == null,
      footnotesNonEmpty: footnotes.length > 0,
      noIngredients: ingredients.length === 0,
      nutritionAllNull:
        nutrition.perServingKcal == null &&
        nutrition.protein == null &&
        nutrition.fat == null &&
        nutrition.carbs == null &&
        nutrition.fiber == null &&
        nutrition.sugar == null &&
        nutrition.sodium == null,
      linkStat,
    },
    noiseRows,
  };
}

/**
 * §1.2 note（备料说明）—— 必须永远是**原文的忠实片段**
 *
 * v1 直接用打标版的 prepDesc，而 prepDesc 是「拔掉数字/单位后」的产物：
 *   「韭菜，切成5厘米/2英寸的段」→ 「切成 / 的段」（数字被拔走，只剩空格与斜杠）
 *   「蛋黄，在69℃/156°℉的」      → 「在 / ℉的」
 * 所以改为从 originalText 切：
 *   1) 第一个逗号/顿号之后的部分（「切成5厘米/2英寸的段」）
 *   2) prepDesc —— 仅当它「干净」（不含 ' / ' 与连续空格）时兜底
 *   3) ref（跨卷引用）
 */
function deriveNote(ing) {
  const original = str(ing.name);
  const tail = tailAfterTopLevelComma(original);
  if (tail) return tail;
  const prep = Array.isArray(ing.prepDesc) ? ing.prepDesc.map(str).filter((s) => s.trim()) : [];
  if (prep.length) {
    const joined = prep.join('，').trim();
    if (joined && !isDirtyNote(joined)) return joined;
  }
  return trimmedOrNull(ing.ref);
}

/** 找**括号外层**的第一个逗号/顿号，返回其后的片段（括号内的逗号不算分隔符） */
function tailAfterTopLevelComma(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '（' || ch === '(') depth++;
    else if (ch === '）' || ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === '，' || ch === ',' || ch === '、')) {
      const tail = text.slice(i + 1).trim();
      return tail || null;
    }
  }
  return null;
}

/** 畸形判定：含 ' / '（数字被拔空留下的孤斜杠）或连续空格 */
function isDirtyNote(note) {
  const s = str(note);
  return /\s\/\s|\s{2,}/.test(s);
}

/** §1.8 recipe_tag 精选 ≤12：技法≤4 → 时长≤2 → 份量1 → 饮食结论≤5 → 运动用途≤3 */
function selectRecipeTags(tags) {
  const out = [];
  const groups = { technique: 0, timeTag: 0, portionTag: 0, dietary: 0, sportUse: 0 };
  const push = (v, group) => {
    const s = trimmedOrNull(v);
    if (!s || out.includes(s)) return;
    out.push(s);
    if (group) groups[group]++;
  };
  byWeightDesc(tags.technique)
    .slice(0, 4)
    .forEach((t) => push(t.name, 'technique'));
  byWeightDesc(tags.timeTag)
    .slice(0, 2)
    .forEach((t) => push(t.name, 'timeTag'));
  byWeightDesc(tags.portionTag)
    .slice(0, 1)
    .forEach((t) => push(t.name, 'portionTag'));
  byWeightDesc(tags.dietary)
    .filter((t) => DIETARY_PREFIXES.some((p) => str(t.name).startsWith(p)))
    .slice(0, 5)
    .forEach((t) => push(t.name, 'dietary'));
  byWeightDesc(tags.sportUse)
    .filter((t) => SPORT_USE_KEYS.has(str(t.key).split('.').pop()))
    .slice(0, 3)
    .forEach((t) => push(t.name, 'sportUse'));
  return { tags: out.slice(0, 12), groups };
}

// ---------------------------------------------------------------------------
// §1.6 食材 ↔ 食物库匹配（v2：可解释的三条规则，命中即止，其余一律 NULL）
//
// 收紧原因（Lead 实测）：v1 用 entity / 名字首段做降级，3125 条匹配里 970 条
// （31%）的「食物名根本不出现在原料原文里」——蘑菇酱→白蘑菇、鹅肝脂肪→猪肝、
// 芜菁→白萝卜、香菜子→鲜香菜。错配比不匹配更糟：不匹配只是缺数据，错配是错数据。
//
// 规则（顺序即优先级）：
//   R1 同名     归一化(原文核心名) === 归一化(food.name)
//               或 === 归一化(core(food.name))            core = 第一个 [ / （ / ( 之前
//   R2 核心名包含 归一化(core(food.name)) 是 归一化(原文全名) 的子串，且 core 长度 ≥ 2
//   R3 精确别名  归一化(food_alias.alias) === 归一化(原文核心名)，且别名长度 ≥ 2
// 明确移除：entity/entityClass 降级、名字首段模糊、任何长度 <2 的子串。
//
// R2 闸门（不跨加工形态）：若 food core 在原文里「出现的每一处」都紧跟着一个
//   加工/派生字（酱 汁 汤 粉 膏 泥 油 脂 卤 露 浆 霜 沫 渣 籽 子），说明原文讲的是
//   它的**制成品/籽/脂肪**，不是它本身 → 判为不同物，落 NULL（继续试下一条 core）。
//   实测这条闸门正是 Lead 举例里的真错配：蘑菇酱→蘑菇、鹅肝脂肪→鹅肝、香菜子→香菜。
//   例：香菜子→香菜 ✘（子=种子）、蘑菇酱→蘑菇 ✘（酱=制品）、泰国红辣椒→辣椒 ✔（辣椒在词尾）
const DERIVATIVE_CHARS = new Set(['酱', '汁', '汤', '粉', '膏', '泥', '油', '脂', '卤', '露', '浆', '霜', '沫', '渣', '籽', '子']);

/** 把原文按标点切成「词段」再归一化（中文无空格，靠标点定词界） */
function splitSegments(text) {
  return str(text)
    .split(/[，,、;；:：。.!！?？（）()\[\]【】「」“”"'/\s]+/)
    .map((s) => normalizeName(s))
    .filter(Boolean);
}

/**
 * R2 闸门：三段判定
 *  - 'match'：core 落在某个词段的词首/词尾，且其后不是派生字
 *  - 'derivative'：core 出现在**词首**但紧跟派生字（蘑菇酱 / 土豆汁 / 鹅肝脂肪）
 *                  → 原文说的是这个食材的**制成品**，判为不同物，立即停止（返回 NULL）
 *                  （不再往下试更短的 core，否则「土豆汁」会被「豆汁」这类词抢走）
 *  - 'none'：不构成匹配
 */
function r2Verdict(segments, coreNorm) {
  let derivative = false;
  for (const seg of segments) {
    let from = 0;
    for (;;) {
      const at = seg.indexOf(coreNorm, from);
      if (at < 0) break;
      const endsAt = at + coreNorm.length;
      const next = seg[endsAt];
      const isDeriv = next != null && DERIVATIVE_CHARS.has(next);
      const aligned = at === 0 || endsAt === seg.length;
      if (aligned && !isDeriv) return 'match';
      if (at === 0 && isDeriv) derivative = true;
      from = at + 1;
    }
  }
  return derivative ? 'derivative' : 'none';
}
// ---------------------------------------------------------------------------

/** food.name 的 core：第一个 `[` / `（` / `(` 之前的部分（如「白萝卜[莱菔]」→「白萝卜」） */
function foodCore(name) {
  return str(name).split(/[[（(]/)[0].trim();
}

/** 原料原文的「核心名」：第一个逗号/顿号/分号/括号之前的部分 */
function ingredientCoreName(originalText) {
  return str(originalText).split(/[，,、;；[（(]/)[0].trim();
}

function buildFoodIndex(foods, aliases) {
  const byName = new Map(); // R1a：归一化(food.name)
  const byCore = new Map(); // R1b：归一化(core(food.name))
  const aliasExact = new Map(); // R3：归一化(alias)（仅长度 ≥2）
  const cores = []; // R2：{ norm, id }
  for (const f of foods) {
    const name = str(f.name);
    const key = normalizeName(name);
    if (key && !byName.has(key)) byName.set(key, f.id);
    const core = foodCore(name);
    const coreKey = normalizeName(core);
    if (coreKey && !byCore.has(coreKey)) byCore.set(coreKey, f.id);
    if (coreKey.length >= 2) cores.push({ norm: coreKey, id: f.id, raw: core });
  }
  // R2 命中多个时取最长（最具体）的 core，等长取 food.id 最小 —— 确定性
  cores.sort((a, b) => b.norm.length - a.norm.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const a of aliases) {
    const alias = str(a.alias);
    if (alias.trim().length < 2) continue;
    const key = normalizeName(alias);
    if (key && !aliasExact.has(key)) aliasExact.set(key, a.foodId);
  }
  return { byName, byCore, aliasExact, cores };
}

/**
 * 返回 { id, rule, matchedName } | null
 * rule ∈ R1name / R1core / R2contains / R3alias
 */
function matchFood(originalText, index) {
  const coreRaw = ingredientCoreName(originalText);
  const coreNorm = normalizeName(coreRaw);
  if (!coreNorm) return null;

  // R1 同名
  const r1a = index.byName.get(coreNorm);
  if (r1a != null) return { id: r1a, rule: 'R1name' };
  const r1b = index.byCore.get(coreNorm);
  if (r1b != null) return { id: r1b, rule: 'R1core' };

  // R2 核心名包含（core 长度 ≥2，取最长命中；core 是 food 的规范核心名，不是任意子串）
  //    闸门：词段词首/词尾对齐 + 不紧跟派生字，否则跳过试下一条 core
  const segments = splitSegments(originalText);
  const fullNorm = normalizeName(originalText);
  for (const c of index.cores) {
    if (!fullNorm.includes(c.norm)) continue;
    const verdict = r2Verdict(segments, c.norm);
    if (verdict === 'match') return { id: c.id, rule: 'R2contains' };
    if (verdict === 'derivative') return null; // 制品形态 → 不同物，不再往下找
  }

  // R3 精确别名
  const r3 = index.aliasExact.get(coreNorm);
  if (r3 != null) return { id: r3, rule: 'R3alias' };

  return null;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const t0 = Date.now();
  const args = parseArgs(process.argv.slice(2));
  const { loaded } = loadEnv();

  // ---- 读 JSON ----
  if (!existsSync(JSON_PATH)) throw new Error(`找不到书稿 JSON：${JSON_PATH}`);
  const jsonBytes = statSync(JSON_PATH).size;
  const pages = JSON.parse(readFileSync(JSON_PATH, 'utf8'));
  if (!Array.isArray(pages)) throw new Error('JSON 顶层不是数组（期望按页的数组）');

  const { PrismaClient } = await import(pathToFileURL(PRISMA_CLIENT).href);
  const prisma = new PrismaClient();

  try {
    // ---- 预读：food + food_alias（一次性进内存，§1.6）----
    const [foods, aliases, unit克] = await Promise.all([
      prisma.food.findMany({ where: { deletedAt: null }, select: { id: true, name: true }, orderBy: { id: 'asc' } }),
      prisma.foodAlias.findMany({ select: { foodId: true, alias: true } }),
      prisma.unit.findUnique({ where: { name: GRAM_UNIT_NAME }, select: { id: true } }),
    ]);
    const foodIndex = buildFoodIndex(foods, aliases);

    // ---- 预读：已有非书稿 slug（防止覆盖）、字典表（避免唯一冲突，§1.8）----
    const foreignRecipes = await prisma.recipe.findMany({
      where: { NOT: { source: SOURCE } },
      select: { slug: true },
    });
    const existingForeignSlugs = new Set(foreignRecipes.map((x) => x.slug));

    // ---- 构建写入计划 ----
    const usedSlugs = new Set();
    const plans = [];
    let pageCount = 0;
    let pagesWithRecipes = 0;
    for (const pageEntry of pages) {
      pageCount++;
      const recipes = Array.isArray(pageEntry?.recipes) ? pageEntry.recipes : [];
      if (recipes.length) pagesWithRecipes++;
      for (let i = 0; i < recipes.length; i++) {
        plans.push(buildRecipePlan(pageEntry, i, usedSlugs, existingForeignSlugs));
      }
    }

    // ---- 匹配 + 汇总统计 ----
    const stats = {
      dryRun: args.dryRun,
      limit: args.limit,
      source: {
        json: JSON_PATH.replace(REPO_ROOT + '\\', '').replace(REPO_ROOT + '/', ''),
        bytes: jsonBytes,
        pages: pageCount,
        pagesWithRecipes,
        envLoadedKeys: loaded,
      },
      plan: {
        recipes: plans.length,
        sections: 0,
        ingredientRowsRaw: 0,
        noiseRowsDropped: 0,
        ingredientRowsKept: 0,
        steps: 0,
        emptySectionsInJson: 0,
        sectionsEmptiedByNoise: 0,
        blocksWithRows: 0,
      },
      noiseByReason: { isNoise: 0, pureNumber: 0, keyword: 0, crossVolumeRef: 0, emptyNameAndAmount: 0 },
      noiseByRecipe: {},
      noiseRows: [],
      match: { total: 0, matched: 0, ratePct: 0, byRule: { R1name: 0, R1core: 0, R2contains: 0, R3alias: 0 }, unmatchedSample: [] },
      fields: {
        attributionNull: 0,
        coverImageNull: 0,
        nutritionAllNull: 0,
        footnotesNonEmpty: 0,
        slugSuffixed: 0,
      },
      stepLink: { toSectionFirst: 0, toRecipeFirst: 0, empty: 0 },
      tagGroupUsage: { technique: 0, timeTag: 0, portionTag: 0, dietary: 0, sportUse: 0 },
      recipesWithoutIngredients: [],
      recipesWithEmptySections: [],
      dict: { categories: 0, tags: 0, tools: 0 },
      written: { recipes: 0, ingredients: 0, steps: 0, nutritions: 0, categoryLinks: 0, tagLinks: 0, toolLinks: 0 },
      softDeleted: 0,
      durMs: 0,
    };

    const slugsByTitle = new Map();
    for (const p of plans) {
      stats.plan.sections += p.meta.sections;
      stats.plan.sectionsEmptiedByNoise += p.meta.emptiedByNoise.length;
      stats.plan.emptySectionsInJson += p.meta.emptySectionsInJson.length;
      stats.plan.steps += p.steps.length;
      stats.plan.ingredientRowsKept += p.ingredients.length;
      stats.plan.ingredientRowsRaw += p.ingredients.length + p.noiseRows.length;
      stats.plan.noiseRowsDropped += p.noiseRows.length;
      if (p.slugConflict) stats.fields.slugSuffixed++;
      if (p.meta.attributionNull) stats.fields.attributionNull++;
      if (p.meta.coverImageNull) stats.fields.coverImageNull++;
      if (p.meta.nutritionAllNull) stats.fields.nutritionAllNull++;
      if (p.meta.footnotesNonEmpty) stats.fields.footnotesNonEmpty++;
      if (p.meta.noIngredients) stats.recipesWithoutIngredients.push(`${p.name} (p${p.page}_${p.idx})`);
      if (!p.meta.attributionNull) {
        // attribution 严格格式自检：/第(\d+)卷第(\d+)页/
        if (!/第(\d+)卷第(\d+)页/.test(p.recipe.attribution)) {
          throw new Error(`attribution 格式自检失败：${p.name} → ${p.recipe.attribution}`);
        }
      }
      for (const [g, n] of Object.entries(p.tagGroups)) stats.tagGroupUsage[g] += n;
      stats.stepLink.toSectionFirst += p.meta.linkStat.toSectionFirst;
      stats.stepLink.toRecipeFirst += p.meta.linkStat.toRecipeFirst;
      stats.stepLink.empty += p.meta.linkStat.empty;
      if (p.meta.emptiedByNoise.length) {
        stats.recipesWithEmptySections.push({
          recipe: `${p.name} (p${p.page}_${p.idx})`,
          sections: p.meta.emptiedByNoise.map((n) => `组块 ${n}`),
        });
      }
      for (const nr of p.noiseRows) {
        stats.noiseByReason[nr.reason] = (stats.noiseByReason[nr.reason] || 0) + 1;
        stats.noiseByRecipe[nr.recipe] = (stats.noiseByRecipe[nr.recipe] || 0) + 1;
      }
      stats.noiseRows.push(...p.noiseRows);
      // 有行的组块数（section 标签实际落库的不同取值数）
      const withRows = new Set(p.ingredients.map((x) => x.section));
      stats.plan.blocksWithRows += withRows.size;
      slugsByTitle.set(`${p.name}`, (slugsByTitle.get(p.name) || 0) + 1);

      for (const ing of p.ingredients) {
        stats.match.total++;
        const hit = matchFood(ing.originalText, foodIndex);
        if (hit) {
          stats.match.matched++;
          stats.match.byRule[hit.rule]++;
          ing.foodId = hit.id;
          ing.matchRule = hit.rule;
        } else {
          ing.foodId = null;
          ing.matchRule = null;
          if (stats.match.unmatchedSample.length < 30) {
            stats.match.unmatchedSample.push({
              recipe: p.name,
              name: ing.originalText,
              core: ingredientCoreName(ing.originalText),
            });
          }
        }
      }
    }
    stats.match.ratePct = stats.match.total ? Number(((stats.match.matched / stats.match.total) * 100).toFixed(2)) : 0;

    const limit = args.limit ?? plans.length;
    const batch = plans.slice(0, limit);

    // 字典表所需的全部名字（先全量 findMany 建 Map，再补建，避免唯一冲突）
    const needCategories = [...new Set(batch.flatMap((p) => p.categories))];
    const needTags = [...new Set(batch.flatMap((p) => p.tags))];
    const needTools = [...new Set(batch.flatMap((p) => p.tools))];

    const dict = await ensureDictionaries(prisma, {
      categories: needCategories,
      tags: needTags,
      tools: needTools,
      dryRun: args.dryRun || args.fix, // fix 模式只该 UPDATE 两列，不新建字典行
      gramUnitId: unit克 ? unit克.id : null,
    });
    stats.dict = { categories: dict.categoryMap.size, tags: dict.tagMap.size, tools: dict.toolMap.size };
    stats.dictNeeded = {
      categories: needCategories.length,
      tags: needTags.length,
      tools: needTools.length,
    };

    // ---- 只修 note + foodId（幂等小补丁；不重建任何行）----
    if (args.fix) {
      await runFixMode(prisma, batch, args, stats, t0, foodIndex, foods);
      return;
    }

    if (args.dryRun) {
      stats.plan.recipes = plans.length;
      stats.plan.batch = batch.length;
      stats.durMs = Date.now() - t0;
      printStats(stats, { plan: batch });
      await prisma.$disconnect();
      return;
    }

    // ---- 写库 ----
    if (dict.gramUnitId == null) {
      const u = await prisma.unit.create({ data: { name: GRAM_UNIT_NAME, isMetric: true }, select: { id: true } });
      dict.gramUnitId = u.id;
    }
    const gramUnitId = dict.gramUnitId;

    let done = 0;
    for (const p of batch) {
      await prisma.$transaction(
        async (tx) => {
          const scalar = { ...p.recipe };

          // 1) upsert recipe（按 householdId + slug）
          const found = await tx.recipe.findUnique({
            where: { householdId_slug: { householdId: HOUSEHOLD_ID, slug: scalar.slug } },
            select: { id: true },
          });
          let recipeId;
          if (found) {
            // 已存在 → 先清掉全部子表与关联，再重建（幂等）
            await tx.recipeIngredient.deleteMany({ where: { recipeId: found.id } });
            await tx.recipeStep.deleteMany({ where: { recipeId: found.id } });
            await tx.recipeNutrition.deleteMany({ where: { recipeId: found.id } });
            const updated = await tx.recipe.update({
              where: { id: found.id },
              data: { ...scalar, categories: { set: [] }, tags: { set: [] }, tools: { set: [] } },
              select: { id: true },
            });
            recipeId = updated.id;
          } else {
            const created = await tx.recipe.create({ data: scalar, select: { id: true } });
            recipeId = created.id;
          }

          // 2) 食材（逐条 create 以拿到 id 供步骤绑定）
          const ingredientIds = [];
          for (const ing of p.ingredients) {
            const row = await tx.recipeIngredient.create({
              data: {
                recipeId,
                foodId: ing.foodId ?? null,
                unitId: gramUnitId,
                quantity: ing.quantity,
                amountText: ing.amountText,
                note: ing.note,
                originalText: ing.originalText,
                section: ing.section,
                isRatioBase: ing.isRatioBase,
                order: ing.order,
                substitutes: [],
                isSubRecipe: false,
              },
              select: { id: true },
            });
            ingredientIds.push(row.id);
          }

          // 3) 步骤（linked = 该组块第一行；无 → 全recipe第一行；全无 → 空）
          const recipeFirstIngredientId = ingredientIds.length ? ingredientIds[0] : null;
          const stepRows = p.steps.map((s) => {
            const li =
              s.linkedIngredientIndex != null && ingredientIds[s.linkedIngredientIndex] != null
                ? ingredientIds[s.linkedIngredientIndex]
                : recipeFirstIngredientId;
            return {
              recipeId,
              idx: s.idx,
              title: s.title,
              text: s.text,
              image: s.image,
              linkedIngredientIds: li == null ? [] : [li],
            };
          });
          if (stepRows.length) await tx.recipeStep.createMany({ data: stepRows });

          // 4) 营养（直接用打标版结果，不重算）
          await tx.recipeNutrition.create({
            data: { recipeId, ...p.nutrition, computedAt: new Date() },
          });

          // 5) 连接字典
          const categoryIds = p.categories.map((n) => dict.categoryMap.get(n)).filter((x) => x != null);
          const tagIds = p.tags.map((n) => dict.tagMap.get(n)).filter((x) => x != null);
          const toolIds = p.tools.map((n) => dict.toolMap.get(n)).filter((x) => x != null);
          if (categoryIds.length || tagIds.length || toolIds.length) {
            await tx.recipe.update({
              where: { id: recipeId },
              data: {
                categories: categoryIds.length ? { connect: categoryIds.map((id) => ({ id })) } : undefined,
                tags: tagIds.length ? { connect: tagIds.map((id) => ({ id })) } : undefined,
                tools: toolIds.length ? { connect: toolIds.map((id) => ({ id })) } : undefined,
              },
            });
          }
          stats.written.recipes++;
          stats.written.ingredients += ingredientIds.length;
          stats.written.steps += stepRows.length;
          stats.written.nutritions++;
          stats.written.categoryLinks += categoryIds.length;
          stats.written.tagLinks += tagIds.length;
          stats.written.toolLinks += toolIds.length;
        },
        { maxWait: 30_000, timeout: 120_000 },
      );

      done++;
      if (!args.quiet && (done % 50 === 0 || done === batch.length)) {
        console.log(
          `[${String(done).padStart(3)}/${batch.length}] ${p.name} (p${p.page}_${p.idx}) ` +
            `食材 ${p.ingredients.length} / 步骤 ${p.steps.length} — 累计 ${stats.written.recipes} 条`,
        );
      }
    }

    // ---- §1.10 收尾：软删除旧 QA/种子配方（只在全量运行时做）----
    if (!args.limit) {
      const soft = await prisma.$executeRawUnsafe(
        `update recipe set deleted_at = now() where coalesce(source,'') <> '${SOURCE}' and deleted_at is null`,
      );
      stats.softDeleted = Number(soft);
    }

    // ---- 收尾统计：直接读库（真实行数，不用估算）----
    stats.dbAfter = await readDbStats(prisma);
    stats.plan.recipes = plans.length;
    stats.plan.batch = batch.length;
    stats.durMs = Date.now() - t0;
    printStats(stats, {});
  } finally {
    await prisma.$disconnect();
  }
}

// ---------------------------------------------------------------------------
// --fix-notes-and-matching
//
// 只 UPDATE `recipe_ingredient.note` 与 `recipe_ingredient.food_id` 两列，
// 不动 recipe / step / nutrition，也不重建任何行。可重复执行（第二次 0 变更）。
//
// 目的（Lead 实测的两个数据质量问题）：
//   1) 旧匹配把「蘑菇酱」接到「白蘑菇」、「香菜子」接到「鲜香菜」之类，
//      3125 条里 970 条的食物名根本不在原料原文里 → 收紧成 R1/R2/R3（见 matchFood）。
//   2) note 直接取打标版 prepDesc，而 prepDesc 是「拔掉数字/单位」的产物，
//      产生「切成 / 的段」这种畸形 → 改为从 originalText 原文切片（见 deriveNote）。
// ---------------------------------------------------------------------------
async function runFixMode(prisma, batch, args, stats, t0, foodIndex, foods) {
  const foodNameById = new Map(foods.map((f) => [String(f.id), str(f.name)]));
  const foodCoreById = new Map(foods.map((f) => [String(f.id), normalizeName(foodCore(f.name))]));
  const normOf = (s) => normalizeName(s);
  /** 语义口径：匹配到的 food 核心名是否真的出现在原料原文里 */
  const coreInOrig = (foodId, originalText) => {
    const core = foodCoreById.get(String(foodId));
    return !!core && normOf(originalText).includes(core);
  };

  // 读库里现有书稿食材行（按 slug + order 与计划对齐；order 在一条配方内唯一）
  const rows = await prisma.$queryRawUnsafe(
    `select i.id as id, r.slug as slug, i."order" as ord,
            i.original_text as original_text, i.note as note, i.food_id as food_id
       from recipe_ingredient i
       join recipe r on r.id = i.recipe_id
      where r.source = '${SOURCE}'
      order by r.id, i."order"`,
  );
  const rowByKey = new Map(rows.map((r) => [`${r.slug}\u0000${Number(r.ord)}`, r]));

  const before = {
    rows: rows.length,
    matched: rows.filter((r) => r.food_id != null).length,
    noteDirty: rows.filter((r) => isDirtyNote(r.note)).length,
    namesNotInOrig: 0,
    coresNotInOrig: 0,
  };
  for (const r of rows) {
    if (r.food_id == null) continue;
    const name = foodNameById.get(String(r.food_id));
    if (!name) continue;
    if (!normOf(r.original_text).includes(normOf(name))) before.namesNotInOrig++;
    if (!coreInOrig(r.food_id, r.original_text)) before.coresNotInOrig++;
  }

  const updates = [];
  const noteChanges = [];
  const foodChanges = [];
  const removedWrong = []; // 旧匹配错、现已剔除（旧 food core 不在原文里）
  const removedMaybeRight = []; // 旧匹配其实对、但新规则剔除了（潜在误伤，供判断是否松规则）
  const changedTarget = []; // 旧食物 → 另一个食物（闸门跳过后落到别的 core）
  const missing = [];
  let after = { matched: 0, noteDirty: 0, namesNotInOrig: 0, coresNotInOrig: 0 };

  for (const p of batch) {
    for (const ing of p.ingredients) {
      const row = rowByKey.get(`${p.recipe.slug}\u0000${ing.order}`);
      if (!row) {
        missing.push({ slug: p.recipe.slug, order: ing.order });
        continue;
      }
      const oldFoodId = row.food_id == null ? null : String(row.food_id);
      const newFoodId = ing.foodId == null ? null : String(ing.foodId);
      const oldNote = row.note == null ? null : String(row.note).trim();
      const newNote = ing.note == null ? null : String(ing.note).trim();

      // after 口径统计
      if (newFoodId != null) {
        after.matched++;
        const name = foodNameById.get(newFoodId);
        if (name && !normOf(ing.originalText).includes(normOf(name))) after.namesNotInOrig++;
        if (!coreInOrig(newFoodId, ing.originalText)) after.coresNotInOrig++;
      }
      if (isDirtyNote(newNote)) after.noteDirty++;

      const noteDiff = oldNote !== newNote;
      const foodDiff = oldFoodId !== newFoodId;
      if (noteDiff) noteChanges.push({ recipe: p.name, slug: p.recipe.slug, order: ing.order, originalText: ing.originalText, before: oldNote, after: newNote });
      if (foodDiff) {
        foodChanges.push({
          recipe: p.name,
          originalText: ing.originalText,
          before: oldFoodId == null ? null : foodNameById.get(oldFoodId) ?? null,
          after: newFoodId == null ? null : foodNameById.get(newFoodId) ?? null,
          rule: ing.matchRule ?? null,
        });
        if (oldFoodId != null && newFoodId == null) {
          const oldName = foodNameById.get(oldFoodId) ?? '';
          const item = { recipe: p.name, originalText: ing.originalText, oldFood: oldName };
          // 语义口径：旧匹配的 core 不在原文里 = 真错配；在原文里 = 潜在误伤
          if (!coreInOrig(oldFoodId, ing.originalText)) removedWrong.push(item);
          else removedMaybeRight.push(item);
        }
      }
      if (foodDiff && oldFoodId != null && newFoodId != null) {
        // 换了另一个食物（R2 闸门跳过后落到别的 core）
        changedTarget.push({
          recipe: p.name,
          originalText: ing.originalText,
          before: foodNameById.get(oldFoodId) ?? null,
          after: foodNameById.get(newFoodId) ?? null,
          rule: ing.matchRule ?? null,
        });
      }
      if (noteDiff || foodDiff) {
        updates.push({ id: row.id, note: newNote, foodId: ing.foodId ?? null });
      }
    }
  }

  // 写库（分批事务；只动 note / food_id）
  let updated = 0;
  if (!args.dryRun && updates.length) {
    const size = 400;
    for (let i = 0; i < updates.length; i += size) {
      const chunk = updates.slice(i, i + size);
      await prisma.$transaction(
        chunk.map((u) =>
          prisma.recipeIngredient.update({
            where: { id: u.id },
            data: { note: u.note, foodId: u.foodId },
            select: { id: true },
          }),
        ),
        { timeout: 120_000 },
      );
      updated += chunk.length;
      if (!args.quiet && updated % 800 < size) console.log(`[fix] 已更新 ${updated}/${updates.length}`);
    }
  }

  stats.fixMode = {
    dryRun: args.dryRun,
    scope: 'only recipe_ingredient.note + recipe_ingredient.food_id',
    rowsScanned: rows.length,
    missingRows: missing.length,
    matchedBefore: before.matched,
    matchedBeforeRatePct: rows.length ? Number(((before.matched / rows.length) * 100).toFixed(2)) : 0,
    matchedAfter: after.matched,
    matchedAfterRatePct: rows.length ? Number(((after.matched / rows.length) * 100).toFixed(2)) : 0,
    namesNotInOrigBefore: before.namesNotInOrig,
    namesNotInOrigBeforePct: before.matched ? Number(((before.namesNotInOrig / before.matched) * 100).toFixed(2)) : 0,
    namesNotInOrigAfter: after.namesNotInOrig,
    namesNotInOrigAfterPct: after.matched ? Number(((after.namesNotInOrig / after.matched) * 100).toFixed(2)) : 0,
    coresNotInOrigBefore: before.coresNotInOrig,
    coresNotInOrigBeforePct: before.matched ? Number(((before.coresNotInOrig / before.matched) * 100).toFixed(2)) : 0,
    coresNotInOrigAfter: after.coresNotInOrig,
    coresNotInOrigAfterPct: after.matched ? Number(((after.coresNotInOrig / after.matched) * 100).toFixed(2)) : 0,
    noteDirtyBefore: before.noteDirty,
    noteDirtyAfter: after.noteDirty,
    noteRowsChanged: noteChanges.length,
    foodRowsChanged: foodChanges.length,
    rowsUpdated: args.dryRun ? 0 : updated,
    removedWrongMatch: removedWrong.length,
    removedMaybeRightMatch: removedMaybeRight.length,
    changedTargetMatch: changedTarget.length,
    removedWrongSamples: removedWrong.slice(0, 8),
    removedMaybeRightSamples: removedMaybeRight.slice(0, 12),
    changedTargetSamples: changedTarget.slice(0, 10),
    noteChangeSamples: noteChanges.slice(0, 12),
    foodChangeSamples: foodChanges.slice(0, 15),
  };

  // 指定三条配方（Lead 要求的 note 前后对照）
  const watch = ['粤式炒饭', '真空压缩甜瓜', '血橙沙巴雍'];
  stats.fixMode.watchNotes = [];
  for (const name of watch) {
    const p = batch.find((x) => x.name === name);
    if (!p) continue;
    for (const ing of p.ingredients) {
      const row = rowByKey.get(`${p.recipe.slug}\u0000${ing.order}`);
      const oldNote = row?.note == null ? null : String(row.note).trim();
      if (oldNote === ing.note) continue;
      stats.fixMode.watchNotes.push({ recipe: name, originalText: ing.originalText, before: oldNote, after: ing.note });
    }
  }

  stats.plan.recipes = batch.length;
  stats.durMs = Date.now() - t0;
  printStats(stats, {});
}

// ---------------------------------------------------------------------------
// 字典表：先 findMany 建 Map，缺的再 create（name 全局唯一）
// ---------------------------------------------------------------------------
async function ensureDictionaries(prisma, { categories, tags, tools, dryRun, gramUnitId }) {
  const pick = (rows) => new Map(rows.map((r) => [r.name, r.id]));
  const [catRows, tagRows, toolRows] = await Promise.all([
    prisma.recipeCategory.findMany({ select: { id: true, name: true } }),
    prisma.recipeTag.findMany({ select: { id: true, name: true } }),
    prisma.recipeTool.findMany({ select: { id: true, name: true } }),
  ]);
  const categoryMap = pick(catRows);
  const tagMap = pick(tagRows);
  const toolMap = pick(toolRows);

  const ensure = async (map, names, delegate, label) => {
    const missing = names.filter((n) => !map.has(n));
    if (dryRun) return { missing: missing.length, created: 0 };
    let created = 0;
    for (const name of missing) {
      try {
        const row = await delegate.create({ data: { name }, select: { id: true } });
        map.set(name, row.id);
        created++;
      } catch (e) {
        // 并发下可能已被别人创建（唯一冲突）→ 回读即可
        if (e?.code === 'P2002') {
          const row = await delegate.findUnique({ where: { name }, select: { id: true } });
          if (row) map.set(name, row.id);
        } else {
          throw new Error(`${label} 写入失败（${name}）：${e?.message || e}`);
        }
      }
    }
    return { missing: missing.length, created };
  };

  const cat = await ensure(categoryMap, categories, prisma.recipeCategory, 'recipe_category');
  const tag = await ensure(tagMap, tags, prisma.recipeTag, 'recipe_tag');
  const tool = await ensure(toolMap, tools, prisma.recipeTool, 'recipe_tool');

  return {
    gramUnitId,
    categoryMap,
    tagMap,
    toolMap,
    created: { categories: cat, tags: tag, tools: tool },
  };
}

// ---------------------------------------------------------------------------
// 写库后真实统计（psql 之外的对照口径，全部来自 select count）
// ---------------------------------------------------------------------------
async function readDbStats(prisma) {
  const [recipes, ingredients, steps, nutritions, blocksRows, blocksDistinct, matched] = await Promise.all([
    prisma.recipe.count({ where: { source: SOURCE, deletedAt: null } }),
    prisma.recipeIngredient.count({ where: { recipe: { source: SOURCE } } }),
    prisma.recipeStep.count({ where: { recipe: { source: SOURCE } } }),
    prisma.recipeNutrition.count({ where: { recipe: { source: SOURCE } } }),
    prisma.$queryRawUnsafe(
      `select count(*)::int as n from recipe_ingredient i join recipe r on r.id = i.recipe_id where r.source = '${SOURCE}' and i.section is not null`,
    ),
    prisma.$queryRawUnsafe(
      `select count(distinct (i.recipe_id, i.section))::int as n from recipe_ingredient i join recipe r on r.id = i.recipe_id where r.source = '${SOURCE}'`,
    ),
    prisma.$queryRawUnsafe(
      `select count(*)::int as n from recipe_ingredient i join recipe r on r.id = i.recipe_id where r.source = '${SOURCE}' and i.food_id is not null`,
    ),
  ]);
  const nonBook = await prisma.recipe.count({ where: { NOT: { source: SOURCE }, deletedAt: null } });
  return {
    recipesBook: recipes,
    ingredients,
    steps,
    nutritions,
    ingredientRowsWithSection: blocksRows[0]?.n ?? null,
    distinctRecipeSection: blocksDistinct[0]?.n ?? null,
    ingredientsMatched: matched[0]?.n ?? null,
    matchRatePct: ingredients ? Number(((Number(matched[0]?.n ?? 0) / ingredients) * 100).toFixed(2)) : 0,
    recipesNonBookAlive: nonBook,
  };
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
function printStats(stats, extra) {
  globalThis.__IMPORT_STATS__ = stats;
  const json = JSON.stringify(stats, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), 2);
  console.log('\n================ 统计（JSON）================');
  console.log(json);
  if (extra?.plan) {
    console.log(
      `\n（dry-run）前 ${extra.plan.length} 条中文名抽样：` +
        extra.plan.slice(0, 10).map((p) => p.name).join(' / '),
    );
  }
}

/** 输出统计 JSON 落盘（--json-out） */
function writeJsonOut(path, stats) {
  writeFileSync(path, JSON.stringify(stats, (_k, v) => (typeof v === 'bigint' ? Number(v) : v), 2), 'utf8');
  console.log(`\n[json-out] ${path}`);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------
const ARGS = (() => {
  const out = { jsonOut: null };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json-out') out.jsonOut = argv[i + 1];
    else if (argv[i].startsWith('--json-out=')) out.jsonOut = argv[i].slice(11);
  }
  return out;
})();

main()
  .then(() => {
    if (ARGS.jsonOut && globalThis.__IMPORT_STATS__) writeJsonOut(ARGS.jsonOut, globalThis.__IMPORT_STATS__);
    process.exitCode = 0;
  })
  .catch((e) => {
    console.error('\n[FAILED]', e?.stack || e?.message || e);
    process.exitCode = 1;
  });