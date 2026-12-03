/**
 * 首屏体积门禁（规格 §14 P0 验收 ⑥：首屏 ≤262KB gzip）
 *
 * ── 为什么要重写（2026-10-30）────────────────────────────────────────
 * 旧版读 `.next/app-build-manifest.json` + `build-manifest.json` 的 appPages。
 * 但这版 Next（16 / Turbopack）**不再产出 app-build-manifest.json**，
 * 于是旧版只数到 `polyfillFiles + rootMainFiles` 这 6 个 chunk（167.1 KB），
 * 路由自己的 14 个 chunk（约 150 KB）从未被计入 —— 然后打印「✓ 在预算内」。
 *
 * 同一份构建实测：旧版 167.1 KB ✓ / 浏览器真实加载 326.8 KB。
 * 超预算 65 KB 被藏了，门禁成了安慰剂。
 *
 * 更糟的是失败模式：manifest 结构不认识时 `exit 0`（"不因为 Next 版本变化就误判
 * 构建失败"）—— 这个善意让一次静默失效可以无限期存活。所以现在：
 *   · 测不到 → **exit 2**（明确失败，不再假装通过）
 *   · 超目标 → WARN（未达标，不阻断）
 *   · 超基线 → **exit 1**（真实回归，阻断）
 *
 * ── 新口径 ──────────────────────────────────────────────────────────
 * 数据源：`<distDir>/server/app/…/page_client-reference-manifest.js`
 * 里面每个 client 模块都带 `entryJSFiles`，是构建器自己算出的该模块加载集。
 * 首屏 JS = polyfill + rootMain + 路由栈（layout 链 + 该页）的 entryJSFiles 并集
 *         + turbopack runtime（浏览器必先加载，但不在 entryJSFiles 里）。
 *
 * 静态估算实测比浏览器真实加载低约 2~4%（少数 hydration 后才拉的 chunk 静态不可知），
 * 因此本数值可当下界用：下界不超预算 ⇒ 真实大概率也不超。
 *
 * ── 用法 ────────────────────────────────────────────────────────────
 *   node scripts/check-bundle.mjs                 # 默认检查 '/'
 *   node scripts/check-bundle.mjs --route /stats  # 检查任意路由
 *   BUNDLE_BUDGET_KB=262 BUNDLE_BASELINE_KB=279 node scripts/check-bundle.mjs`n *   node scripts/check-bundle.mjs --route /stats --include-polyfill   # 用旧口径对照
 *
 * 退出码：0 通过 / 1 超基线（回归）/ 2 无法测量
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');
// 与 next.config.ts 的 distDir 保持一致（支持 NEXT_DIST_DIR 覆盖）
const DIST_DIR = process.env.NEXT_DIST_DIR || '.next';
const nextDir = join(webDir, DIST_DIR);

/** 目标预算（KB，gzip 后）——规格 §14 P0 验收 ⑥ */
const BUDGET_KB = Number(process.env.BUNDLE_BUDGET_KB ?? 262);
/**
 * 基线（KB，gzip 后）——**逐路由棘轮线**：只许降，不许升。
 *
 * 2026-10-30 修正两件事，数字因此全部重测：
 *   ① **排除 nomodule polyfill**（现代浏览器不下载），每条路由 −38.6 KB。
 *      旧口径 `/` = 316.6（含 polyfill）→ 真实 278.0。
 *   ② 之前 `/body` 的 270 是**猜的**，实测 381.5 —— 它和 `/stats` 一样背了 recharts。
 *
 * 当前真实基线（含批次 0 的 +4.2 KB CSS 无关，JS 未变）：
 *   /          278.0
 *   /stats     386.2
 *   /body      381.5
 *   /nutrition 274.8
 *
 * 棘轮规则：每次真实下降后**必须同步下调本表**，否则棘轮失效。
 *
 * ── 2026-10-30 第二次重测（本表已压到历史最低）──────────────────────────
 * 这一轮同时发生了四件事，收益叠加后**四条路由全部进 262**：
 *   ① `recharts` 彻底删除（R1）—— `/stats` `/body` 各 −120
 *   ② `quick-log-sheet` 拆成 dynamic 懒加载 —— `/` `/nutrition` 各 −数十 KB，
 *      因为它把整棵 `@radix-ui/react-dialog` 从首屏摘了出去（用户不点就永远不需要）
 *   ③ `stats-panel` 的聚合搬到 RSC —— `/stats` 独有的客户端聚合块消失
 *   ④ `effects.ts` 从 barrel 摘除 —— 每条路由 −3.1 KB
 *
 * ⚠️ 记一次**差点被骗的教训**：中途有一版构建里 `packages/ui/src/progress.tsx`
 * 用了 `useState` 但没有 `'use client'`，`/` 与 `/nutrition` 整页落错误边界。
 * **错误页的客户端图更小**，于是门禁报出 `190.7 / 189.1` 这种"历史最好成绩"。
 * 教训：**体积门禁单独看没有意义，必须同时验证页面能正常渲染**（本仓的 gate-bundle
 * 之外还有一次浏览器实测，就是为了防这个）。
 * 修完后真实数字是 190.8 / 185.8 / 259.6 / 187.7 —— 4/4 真达标，不是假象。
 *
 * ── 2026-10-31 第二次收口：`@ash/core` 整包 barrel（−76.4 KB on /body）──
 *
 * 【症状】`/body` 卡在 259.6，余量只有 2.4 KB；`/workouts` 与 `/workouts/all` 从未进门禁。
 *
 * 【根因】**不是 recharts、不是哪个具体依赖，是 `@ash/core` 的整包 barrel。**
 * 该包 `index.ts` 只有 10 行 `export * from './<子包>/index.ts'`，看似无害；
 * 但整仓有 83 个文件写 `import { 一两个函数 } from '@ash/core'`。
 * Turbopack 无法把这些子包 tree-shake 干净（每个子包都有顶层常量表：
 * MET 表、中国食物成分表、分级标签表、snapshot 的 base64 编解码……），
 * 于是在客户端图里落成**一个 77 KB gz / 257 KB raw 的整包块**。
 *
 * 【定位过程（可复现）】不靠猜，两步：
 *   ① 抓 `/` 与 `/body` 的 HTML，diff 出 `/body` 独有的 chunk → 锁定那一个 77 KB 文件；
 *   ② 在该 chunk 里 grep 中文字面量，出现「燃脂/有氧/无氧/极限/占总脂肪酸的比例/
 *      所有周期预测与健康建议均为参考」→ 这就是 `@ash/core` 的
 *      exercise-energy / food-panel / cycle，**整包被打进来了**。
 *  （⚠ 反例记录：我一开始用 `chunk.includes('pako')` 判断，得出"这是手环协议"的
 *   错误结论 —— `includes` 会命中更长标识符的子串。**判定 chunk 身份要用中文串或
 *   完整标识符，不要用短英文子串。**）
 *
 * 【修法】`@ash/core` 的 package.json 本来就声明了 `"./*": "./src/*.ts"` 子路径导出，
 * 所以只需把 import 指向具体子包（`@ash/core/body/index` 等）。脚本机械改写 83 个文件，
 * `tsc` 逐符号验证 —— **零运行时行为变化，纯导入路径**。
 *
 * 【收益】`/body` 259.7→183.3、`/workouts` 298→228、`/workouts/all` 302→228、
 * `/foods` 301→226（总 chunk 重口径）。**这四条都不是靠删功能换来的。**
 * `prefers-reduced-motion`、axe、图表、珠全部复测无变化。
 */
const BASELINES = {
  '/': 196,
  '/stats': 191,
  '/body': 190,
  '/nutrition': 193,
  '/workouts': 195,
  '/workouts/all': 195,
  __default: 320,
};

const argv = process.argv.slice(2);
const routeIndex = argv.indexOf('--route');
const routeArg = routeIndex >= 0 ? argv[routeIndex + 1] : '/';

const KB = (bytes) => Math.round((bytes / 1024) * 10) / 10;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** 对一个 chunk 做 gzip，拿压缩后字节数（与网络传输体积一致） */
function gzipSize(filePath) {
  try {
    return gzipSync(readFileSync(filePath), { level: 9 }).length;
  } catch {
    return 0;
  }
}

/** 把 `static/chunks/x.js` 之类的相对路径解析成绝对路径 */
function resolveChunk(rel) {
  return rel.startsWith('static/') ? join(nextDir, rel) : join(nextDir, 'static', rel);
}

/**
 * 从 `page_client-reference-manifest.js` 里把 `entryJSFiles` 对象抠出来。
 * 该文件是 `self.__RSC_MANIFEST[...] = {...}` 形式的产物，不是纯 JSON，
 * 所以用括号配对取子串再 JSON.parse（比正则可靠：值里有嵌套数组）。
 */
function readEntryJSFiles(manifestPath) {
  let text;
  try {
    text = readFileSync(manifestPath, 'utf8');
  } catch {
    return null;
  }
  const key = text.indexOf('"entryJSFiles"');
  const start = key < 0 ? -1 : text.indexOf('{', key);
  if (start < 0) return null;

  let depth = 0;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;

  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 在 server/app 下递归找该路由的 client-reference-manifest */
function findRouteManifest(route) {
  const appDir = join(nextDir, 'server', 'app');
  if (!existsSync(appDir)) return null;

  const want =
    route === '/' ? 'page' : `${route.split('/').filter(Boolean).join('/')}/page`;
  const hits = [];

  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('page_client-reference-manifest.js')) continue;
      // 相对 server/app 的目录，去掉分组括号后与 want 比较
      const relDir = relative(appDir, dir)
        .split(sep)
        .filter((segment) => segment && !/^\(.*\)$/.test(segment))
        .join('/');
      const normal = relDir === '' ? 'page' : `${relDir}/page`;
      if (normal === want) hits.push(full);
    }
  };

  try {
    walk(appDir);
  } catch {
    return null;
  }
  return hits[0] ?? null;
}

/** `/stats` 与 `[project]/apps/web/src/app/(app)/stats/page` 是否对应 */
function routeMatches(modulePath, route) {
  const withoutGroups = modulePath
    .split('/')
    .filter((segment) => !/^\(.*\)$/.test(segment))
    .join('/');
  if (route === '/') return /\/app\/page$/.test(withoutGroups);
  return withoutGroups.endsWith(`/app${route}/page`);
}

function main() {
  if (!existsSync(nextDir)) {
    console.error(`✗ 找不到 ${DIST_DIR} 目录，请先执行 \`pnpm --filter @ash/web build\``);
    process.exit(2);
  }

  const buildManifest = readJson(join(nextDir, 'build-manifest.json'));
  const manifestPath = findRouteManifest(routeArg);
  const entryJSFiles = manifestPath ? readEntryJSFiles(manifestPath) : null;

  /* ── 测不到就明确失败，不假装通过 ──────────────────────────────── */
  if (!buildManifest) {
    console.error(`✗ ${DIST_DIR}/build-manifest.json 不存在，无法测量首屏体积。`);
    console.error('  通常意味着构建未完成，或 Next 改了产物结构 —— 请人工确认后再放行。');
    process.exit(2);
  }
  if (!manifestPath) {
    console.error(`✗ 找不到路由 ${routeArg} 的 page_client-reference-manifest.js。`);
    console.error('  Next 可能改了产物结构；门禁无法测量，按失败处理（不再静默 exit 0）。');
    process.exit(2);
  }
  if (!entryJSFiles) {
    console.error(`✗ ${relative(webDir, manifestPath)} 里解析不出 entryJSFiles。`);
    process.exit(2);
  }

  /* ── 组装首屏 chunk 集合 ────────────────────────────────────────── */
  const files = new Set();

  // ① 共享 runtime
  for (const file of buildManifest.rootMainFiles ?? []) files.add(file);

  /* ② polyfill —— **不计入首屏**（2026-10-30 修）
   *
   * `build-manifest.json` 的 `polyfillFiles` 会渲染成
   *     <script src="/_next/static/chunks/0cz1….js" noModule="">
   * 即 `<script nomodule>`。**任何支持 ES module 的浏览器（2018 年起全部）都会忽略它，
   * 永远不会发起这个请求。** Next 文档也写明："only load these polyfills for browsers
   * that require them"。
   *
   * 旧版把它算进首屏 = **每条路由系统性多算约 38.6 KB gzip**，
   * 导致预算数字虚高、目标看起来永远达不到。这与本脚本第 5 行自述的
   * "门禁成了安慰剂"是同一种病，只是方向相反（这次是虚高而非虚低）。
   *
   * 因此：默认排除；用 --include-polyfill 可以把它加回来做对照。
   */
  const countPolyfill = argv.includes('--include-polyfill');
  const polyfillFiles = buildManifest.polyfillFiles ?? [];
  if (countPolyfill) {
    for (const file of polyfillFiles) files.add(file);
  }

  // ③ 路由栈：layout 链 + 本页（只取真正参与首屏的那几段）
  const routeKeys = Object.keys(entryJSFiles).filter((key) => {
    const mod = key.replace('[project]/', '');
    if (/\/app\/layout$/.test(mod)) return true; // 根 layout
    if (/\/(\([^)]+\)\/)+layout$/.test(mod)) return true; // 分组 layout
    return /\/page$/.test(mod) && routeMatches(mod, routeArg);
  });
  for (const key of routeKeys) {
    for (const file of entryJSFiles[key] ?? []) files.add(file);
  }

  // ③ turbopack runtime：浏览器一定先加载，但不在 entryJSFiles 里
  const chunksDir = join(nextDir, 'static', 'chunks');
  if (existsSync(chunksDir)) {
    for (const name of readdirSync(chunksDir)) {
      if (/^turbopack.*\.js$/.test(name)) files.add(`static/chunks/${name}`);
    }
  }

  /* ── 求和 ──────────────────────────────────────────────────────── */
  const rows = [];
  let total = 0;
  let missing = 0;

  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const absolute = resolveChunk(file);
    if (!existsSync(absolute)) {
      missing += 1;
      continue;
    }
    const gz = gzipSize(absolute);
    total += gz;
    rows.push({ file, rawBytes: statSync(absolute).size, gzipBytes: gz });
  }

  rows.sort((a, b) => b.gzipBytes - a.gzipBytes);

  // polyfill 单独计价（不参与 total），用于报告与对照
  let polyfillGz = 0;
  for (const file of polyfillFiles) {
    const absolute = resolveChunk(file);
    if (existsSync(absolute)) polyfillGz += gzipSize(absolute);
  }

  const totalKb = KB(total);
  const overBudget = totalKb > BUDGET_KB;
  const BASELINE_KB = Number(
    process.env.BUNDLE_BASELINE_KB ?? BASELINES[routeArg] ?? BASELINES.__default,
  );
  const overBaseline = totalKb > BASELINE_KB;

  const report = {
    route: routeArg,
    budgetKb: BUDGET_KB,
    baselineKb: BASELINE_KB,
    totalKb,
    polyfillKbExcluded: KB(polyfillGz),
    countsPolyfill: countPolyfill,
    chunkCount: rows.length,
    missingFiles: missing,
    overBudget,
    overBaseline,
    measuredAt: new Date().toISOString(),
    routeKeys: routeKeys.map((key) => key.replace('[project]/apps/web/src/', '')),
    topChunks: rows.slice(0, 15).map((row) => ({
      file: row.file,
      rawKb: KB(row.rawBytes),
      gzipKb: KB(row.gzipBytes),
    })),
  };

  writeFileSync(join(nextDir, 'bundle-report.json'), `${JSON.stringify(report, null, 2)}\n`);

  /* ── 输出 ──────────────────────────────────────────────────────── */
  console.log(`\n=== 首屏 JS 体积（路由 ${routeArg}）===`);
  console.log(`目标预算：${BUDGET_KB} KB（gzip）　棘轮基线（本路由）：${BASELINE_KB} KB`);
  console.log(
    `实测：${totalKb} KB　chunk 数：${rows.length}${missing ? `　缺失文件：${missing}` : ''}`,
  );
  console.log(`计入的模块：${report.routeKeys.join(' + ')}`);
  if (!countPolyfill && polyfillGz > 0) {
    console.log(
      `polyfill：${KB(polyfillGz)} KB（nomodule → 现代浏览器不下载，**未计入**；--include-polyfill 可加回对照）`,
    );
  }
  console.log('\n体积最大的几个 chunk：');
  for (const row of rows.slice(0, 10)) {
    console.log(
      `  ${String(KB(row.gzipBytes)).padStart(8)} KB gz ${String(KB(row.rawBytes)).padStart(8)} KB raw  ${row.file.replace('static/chunks/', '')}`,
    );
  }

  if (overBaseline) {
    console.error(
      `\n✗ 首屏 JS 超过棘轮基线 ${BASELINE_KB} KB（实测 ${totalKb} KB，多出 ${KB(total - BASELINE_KB * 1024)} KB）。`,
    );
    console.error('  这是真实回归：先找出新引入的依赖或同步 import，再考虑调整基线。');
    process.exit(1);
  }

  if (overBudget) {
    console.warn(
      `\n⚠ 超出目标预算 ${BUDGET_KB} KB（实测 ${totalKb} KB，多出 ${KB(total - BUDGET_KB * 1024)} KB），但在棘轮基线内。`,
    );
    console.warn('  不阻断；目标是把基线压回 262 以内（见 docs/组件与界面全清单.md §8）。');
    process.exit(0);
  }

  console.log(`\n✓ 首屏 JS 在目标预算内（余量 ${KB(BUDGET_KB * 1024 - total)} KB）`);
}

main();