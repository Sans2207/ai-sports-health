/**
 * 全站首屏门禁：逐路由跑 check-bundle.mjs，聚合结果。
 *
 * 2026-10-30 新增（视觉特效方案 v3.4 §8 / §10.4）：
 * 原来的 `check:bundle` 只能一次看一条路由，所以从来没人真的逐页跑过；
 * 而"逐页门禁"正是方案 §8 的硬规则。这个脚本把它变成一条命令。
 *
 * 用法：node scripts/gate-bundle.mjs            # 四个主路由
 *       node scripts/gate-bundle.mjs --all      # 再加 /recipes 等
 *
 * 退出码：0 = 全部在棘轮基线内；1 = 有路由回归（会阻断）
 */

import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');

/**
 * 2026-10-31 扩充：`/workouts` 与 `/workouts/all` 从"可选"提为**必测**。
 *
 * 原因：`@ash/core` 的整包 barrel 修复（见 check-bundle.mjs 基线注释）之前，
 * 这两条路由各背着一个 77 KB 的 core 整包块，而门禁从来没测过它们 ——
 * **"没进门禁的路由"就是"永远不会退步、也永远没人管"的路由。**
 * 修完实测 298→228、302→228（总 chunk 重），才有资格进必测集。
 */
const CORE_ROUTES = ['/', '/stats', '/body', '/nutrition', '/workouts', '/workouts/all'];
const EXTRA_ROUTES = ['/recipes', '/cycle', '/band', '/foods', '/me'];
const routes = process.argv.includes('--all') ? [...CORE_ROUTES, ...EXTRA_ROUTES] : CORE_ROUTES;

const BUDGET = 262;

function run(route) {
  let out = '';
  let code = 0;
  try {
    out = execFileSync('node', ['scripts/check-bundle.mjs', '--route', route], {
      cwd: webDir,
      encoding: 'utf8',
    });
  } catch (err) {
    out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    code = err.status ?? 1;
  }
  const measured = Number(out.match(/实测：([\d.]+) KB/)?.[1] ?? NaN);
  const baseline = Number(out.match(/棘轮基线（本路由）：([\d.]+) KB/)?.[1] ?? NaN);
  const polyfill = Number(out.match(/polyfill：([\d.]+) KB/)?.[1] ?? 0);
  return { route, measured, baseline, polyfill, code, overBudget: measured > BUDGET };
}

console.log(`\n=== 全站首屏门禁（目标 ${BUDGET} KB gzip，不含 nomodule polyfill）===\n`);
console.log('  路由            实测      基线      对目标        状态');
console.log('  ─────────────────────────────────────────────────────────────');

const results = routes.map(run);
let regressions = 0;

for (const r of results) {
  const delta = (r.measured - BUDGET).toFixed(1);
  const deltaText = r.measured > BUDGET ? `+${delta}` : `${delta}`;
  let status = '✓ 达标';
  if (r.code === 1) {
    status = '✗ 回归（超基线）';
    regressions += 1;
  } else if (r.code === 2) {
    status = '✗ 无法测量';
    regressions += 1;
  } else if (r.overBudget) {
    status = '⚠ 超目标';
  }
  console.log(
    `  ${r.route.padEnd(14)} ${String(r.measured).padStart(7)}  ${String(r.baseline).padStart(7)}  ${deltaText.padStart(9)}   ${status}`,
  );
}

const polyfill = results.find((r) => r.polyfill > 0)?.polyfill ?? 0;
console.log('  ─────────────────────────────────────────────────────────────');
console.log(`  （另：nomodule polyfill ${polyfill} KB，现代浏览器不下载，未计入）`);

const achieved = results.filter((r) => !r.overBudget).length;
console.log(`\n达标 ${achieved}/${results.length} 条；回归 ${regressions} 条。`);

if (regressions > 0) {
  console.error('\n✗ 有路由超过棘轮基线 —— 这是真实回归，先找出新引入的依赖。');
  process.exit(1);
}
if (achieved < results.length) {
  console.warn('\n⚠ 还有路由未达 262 KB 目标（不阻断，但必须逐批次递减）。');
}
process.exit(0);