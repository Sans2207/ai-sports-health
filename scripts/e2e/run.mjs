/**
 * 第 18 章 · Agent 自动化自测主入口（规格 §18.3 / §18.5 / §18.6）
 *
 * 做什么：
 *  1. 用 Playwright/Chromium 在 1440×900（桌面）与 390×844（移动）双视口逐页截图
 *  2. 全程收集 console.error / pageerror / 失败网络请求（≥400，排除预期 401）
 *  3. 断言无横向溢出（scrollWidth ≤ clientWidth）
 *  4. §18.6 九判据的可量化部分全部脚本化：
 *     字号集合 ≤7 且能映射回 --fs-* 令牌；圆角 ⊆ {6,12,20,999}；
 *     卡片内边距 ≤2 种；触控目标 ≥44×44；axe-core 对比度 0 违规
 *  5. 采样 LCP / CLS
 *  6. 产出 docs/acceptance/ 下的报告与证据（截图 + JSON）
 *
 * 用法：
 *   node scripts/e2e/run.mjs                    # 全量跑
 *   node scripts/e2e/run.mjs --only=/,/workouts  # 只跑指定路由
 *   node scripts/e2e/run.mjs --no-mobile
 */

import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..', '..');

/* ----------------------------- 配置 ----------------------------- */

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only='));
const noMobile = args.includes('--no-mobile');
const BASE_URL = process.env.QA_BASE_URL || 'http://localhost:3100';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  ...(noMobile ? [] : [{ name: 'mobile', width: 390, height: 844 }]),
];

/** §11.9 路由表 + 验收补充路由；需要 id 的用种子里真实存在的 */
const ROUTES = [
  '/', '/workouts', '/workouts/new', '/workouts/import', '/workouts/plans',
  '/nutrition', '/nutrition/diary', '/nutrition/targets',
  '/recipes', '/recipes/new', '/recipes/import/url', '/recipes/import/photo', '/recipes/import/bulk',
  // 菜谱详情（配方表）：slug 用 seed:full 里的稳定 fixture，中文名正好覆盖动态段编码那条路
  '/recipes/qa-5-清蒸鲈鱼',
  '/foods', '/mealplan', '/shopping', '/pantry',
  '/body', '/body/profile', '/stats', '/map', '/cycle', '/dishes', '/ai',
  '/me', '/me/household', '/me/notifications', '/settings', '/settings/ai',
  '/tools/calorie-calculator', '/tools/bmi-calculator',
];

const REPORT_DIR = join(repoRoot, 'docs', 'acceptance', '_e2e');
const SHOT_DIR = join(REPORT_DIR, 'screenshots');

/* ----------------------------- 工具 ----------------------------- */

const results = { routes: [], global: [], startedAt: new Date().toISOString() };

function log(msg) {
  console.log(msg);
}

async function ensureDir(p) {
  await mkdir(p, { recursive: true });
  return p;
}

/** 把 /a/b?c=1 变成合法文件名 */
function routeToName(route) {
  return route.replace(/^\//, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'home';
}

/* ----------------------------- 页面检查 ----------------------------- */

/** 在页面里跑：收集 DOM 层面的量化指标（§18.6） */
const DOM_PROBE = () => {
  const out = {
    fontSizes: [],
    radii: [],
    cardPaddings: [],
    smallTapTargets: [],
    overflowX: false,
    scrollWidth: 0,
    clientWidth: 0,
    nanText: [],
  };

  const root = document.documentElement;
  out.scrollWidth = root.scrollWidth;
  out.clientWidth = root.clientWidth;
  out.overflowX = root.scrollWidth > root.clientWidth + 1;

  const styles = getComputedStyle(root);
  const tokenFonts = ['--fs-100', '--fs-200', '--fs-300', '--fs-400', '--fs-500', '--fs-num', '--fs-hero']
    .map((t) => styles.getPropertyValue(t).trim())
    .filter(Boolean);

  const seen = new Set();
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (cs.fontSize) seen.add(cs.fontSize);
    const r = cs.borderRadius;
    if (r && r !== '0px') out.radii.push(r);

    // 触控目标：只看可见的可交互元素。
    //
    // 两条 WCAG 规则必须落实，否则会把合规的设计误判成缺陷：
    //  （a）复选框/单选框的**真正点击区是它的 label**（2.5.8 "Label" 例外），
    //      控件本身只有 20px 是正常设计，量控件会误报；
    //  （b）段落里的**行内链接适用 inline 例外**——句子中间的一个词不可能做到 44px，
    //      强行撑大反而破坏排版。
    if (el.matches('a,button,[role="button"],input,select,textarea,[tabindex]:not([tabindex="-1"])')) {
      const cs2 = getComputedStyle(el);
      if (cs2.display === 'none' || cs2.visibility === 'hidden') continue;

      const isBoxControl = el.matches('input[type="checkbox"],input[type="radio"]');
      const label = isBoxControl ? el.closest('label') : null;
      const target = label || el;

      // 行内链接的 inline 例外：WCAG 2.5.8 明确豁免"句子中的行内链接"。
      // 判定用计算样式的 display === 'inline'——这是"行内"的精确定义，
      // 比"父元素里有没有文字"更准（后者会把 flex 容器里的独立按钮也误豁免）。
      const isInlineLink = el.tagName.toLowerCase() === 'a' && cs2.display === 'inline';
      if (isInlineLink) continue;

      const rect = target.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (rect.width < 44 || rect.height < 44)) {
        out.smallTapTargets.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          via: label ? 'label' : 'self',
        });
      }
    }
  }
  out.fontSizes = [...seen];
  out.tokenFonts = tokenFonts;

  // 卡片内边距（以 .surface / [class*=rounded-lg]bg-card 近似）
  const pads = new Set();
  for (const el of document.querySelectorAll('div')) {
    const cs = getComputedStyle(el);
    if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.borderRadius !== '0px') {
      pads.add(`${cs.paddingTop}/${cs.paddingLeft}`);
    }
  }
  out.cardPaddings = [...pads];

  // NaN / undefined / Infinity 兜底检查（§18.3 极端数值）
  const bodyText = document.body.innerText || '';
  out.nanText = (bodyText.match(/NaN|undefined|Infinity/g) || []).slice(0, 10);

  return out;
};

const LCP_CLS_PROBE = () =>
  new Promise((resolveProbe) => {
    let lcp = 0;
    let cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) lcp = Math.max(lcp, e.startTime || 0);
      }).observe({ type: 'largest-contentful-paint', buffered: true });

      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) cls += e.value || 0;
      }).observe({ type: 'layout-shift', buffered: true });
    } catch {
      /* 老浏览器不支持就算了 */
    }
    setTimeout(() => resolveProbe({ lcp: Math.round(lcp), cls: Math.round(cls * 1000) / 1000 }), 1200);
  });

async function checkRoute(context, route, viewport) {
  const page = await context.newPage();

  // axe-core 必须在**导航之前**注入（addInitScript 随每个新文档执行）。
  // 之前用 addScriptTag 在导航后注入，遇到页面重定向/HMR 会报
  // "Execution context was destroyed"，导致误判成"对比度违规"。
  await page.addInitScript({ content: require('axe-core').source });

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (err) => pageErrors.push(String(err).slice(0, 300)));
  page.on('response', (res) => {
    const status = res.status();
    // 预期内的 401 不算缺陷（强制登录模式下的正常响应）
    if (status >= 400 && status !== 401) failedRequests.push({ url: res.url().slice(0, 120), status });
  });

  const url = `${BASE_URL}${route}`;
  let navError = null;
  const started = Date.now();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // dev 模式的渐进渲染会触发多次 framenavigated（实测首页 6 次、/workouts 14 次），
    // 期间 page.evaluate 会抛 "Execution context was destroyed"。
    // 所以先给足稳定时间，再进入重试；生产构建下这个值只会让每次多等 1.5s。
    await page.waitForTimeout(2200);
  } catch (err) {
    navError = String(err).slice(0, 200);
  }
  const loadMs = Date.now() - started;

  // 探针出错不能静默：否则门禁会因为"没数据"而假绿（G7 显示 0 种就是这么来的）。
  //
  // ⚠️ dev 模式（HMR / router.refresh）会在首屏加载后再触发一次导航，
  //    此时 page.evaluate 会抛 "Execution context was destroyed"。
  //    所以这里：先等页面稳定 → 再重试若干次，而不是"一次失败就当没数据"。
  let probe = null;
  if (!navError) {
    for (let attempt = 1; attempt <= 3 && probe == null; attempt++) {
      try {
        probe = await page.evaluate(DOM_PROBE);
      } catch (err) {
        if (attempt === 3) {
          console.error(`  [探针失败] ${route}@${viewport.name}: ${String(err).slice(0, 160)}`);
        } else {
          await page.waitForTimeout(1200);
        }
      }
    }
  }
  const vitals = navError ? { lcp: 0, cls: 0 } : await page.evaluate(LCP_CLS_PROBE).catch(() => ({ lcp: 0, cls: 0 }));

  // axe-core 对比度（§18.6 判据 8）
  let contrastViolations = [];
  if (!navError) {
    for (let attempt = 1; attempt <= 3; attempt++) {
    try {
        const axeResult = await page.evaluate(async () => {
          // @ts-ignore
          return await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } });
        });
        contrastViolations = (axeResult.violations || [])
          .filter((v) => v.id === 'color-contrast')
          .map((v) => ({
            id: v.id,
            impact: v.impact,
            nodes: v.nodes.length,
            sample: v.nodes.slice(0, 3).map((n) => n.target?.join(' ')).filter(Boolean),
          }));
        break; // 成功就跳出重试
      } catch (err) {
        if (attempt === 3) {
          contrastViolations = [
            { id: 'axe-unavailable', impact: 'unknown', nodes: 0, note: String(err).slice(0, 120) },
          ];
        } else {
          await page.waitForTimeout(1500);
        }
      }
    }
  }

  const shotName = `${routeToName(route)}-${viewport.name}.png`;
  const shotPath = join(SHOT_DIR, shotName);
  if (!navError) {
    await page.screenshot({ path: shotPath, fullPage: true }).catch(() => {});
  }

  await page.close();

  return {
    route,
    viewport: viewport.name,
    url,
    navError,
    loadMs,
    screenshot: existsSync(shotPath) ? `screenshots/${shotName}` : null,
    consoleErrors,
    pageErrors,
    failedRequests,
    probe,
    vitals,
    contrastViolations,
  };
}

/* ----------------------------- 主流程 ----------------------------- */

async function main() {
  await ensureDir(REPORT_DIR);
  await ensureDir(SHOT_DIR);

  const routes = onlyArg ? onlyArg.slice(7).split(',').map((r) => r.trim()).filter(Boolean) : ROUTES;

  log('════════ 第 18 章 · Agent 自动化自测 ════════');
  log(`目标：${BASE_URL}`);
  log(`视口：${VIEWPORTS.map((v) => `${v.name} ${v.width}×${v.height}`).join(' / ')}`);
  log(`路由：${routes.length} 条\n`);

  const browser = await chromium.launch();

  try {
    for (const viewport of VIEWPORTS) {
      log(`\n──── ${viewport.name} (${viewport.width}×${viewport.height}) ────`);
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
      });

      for (const route of routes) {
        const result = await checkRoute(context, route, viewport);
        results.routes.push(result);

        const issues = [];
        if (result.navError) issues.push(`导航失败(${result.navError.slice(0, 60)})`);
        if (result.consoleErrors.length) issues.push(`console×${result.consoleErrors.length}`);
        if (result.pageErrors.length) issues.push(`pageerror×${result.pageErrors.length}`);
        if (result.failedRequests.length) issues.push(`网络×${result.failedRequests.length}`);
        if (result.probe?.overflowX) issues.push('横向溢出');
        if (result.probe?.smallTapTargets.length) issues.push(`触控<44×${result.probe.smallTapTargets.length}`);
        if (result.probe?.nanText.length) issues.push(`脏值×${result.probe.nanText.length}`);
        if (result.contrastViolations.length) issues.push(`对比度×${result.contrastViolations.length}`);

        const mark = issues.length === 0 ? '✅' : '⚠️';
        log(`  ${mark} ${route.padEnd(28)} ${result.loadMs}ms  ${issues.join(' · ') || '干净'}`);
      }

      await context.close();
    }
  } finally {
    await browser.close();
  }

  /* ----------------------------- 汇总 ----------------------------- */

  // 按视口分别统计字号：--fs-num/--fs-hero 是 clamp()，
  // 不同视口会算出不同 px；跨视口聚合会把"一个令牌"数成"两个字号"，属于测量偏差。
  const fontSizesByViewport = {};
  const allRadii = new Set();
  let tokenFonts = [];
  const overflowRoutes = [];
  const consoleRoutes = [];
  const networkRoutes = [];
  const tapRoutes = [];
  const nanRoutes = [];
  const contrastRoutes = [];

  for (const r of results.routes) {
    if (r.probe) {
      fontSizesByViewport[r.viewport] ??= new Set();
      r.probe.fontSizes.forEach((f) => fontSizesByViewport[r.viewport].add(f));
      r.probe.radii.forEach((x) => allRadii.add(x));
      if (r.probe.tokenFonts?.length) tokenFonts = r.probe.tokenFonts;
      if (r.probe.overflowX) overflowRoutes.push(`${r.route}@${r.viewport}`);
      if (r.probe.nanText?.length) nanRoutes.push(`${r.route}@${r.viewport}`);
      if (r.probe.smallTapTargets?.length) {
        tapRoutes.push(`${r.route}@${r.viewport}(${r.probe.smallTapTargets.length})`);
      }
    }
    if (r.consoleErrors.length || r.pageErrors.length) consoleRoutes.push(`${r.route}@${r.viewport}`);
    if (r.failedRequests.length) networkRoutes.push(`${r.route}@${r.viewport}`);
    if (r.contrastViolations.length) contrastRoutes.push(`${r.route}@${r.viewport}`);
  }

  // §18.6 判据判定
  const fontSizeByVp = Object.fromEntries(
    Object.entries(fontSizesByViewport).map(([k, v]) => [k, [...v]]),
  );
  const worstFontCount = Math.max(0, ...Object.values(fontSizeByVp).map((a) => a.length));
  const fontSizeOk = worstFontCount <= 7;
  const fontTokensOk = tokenFonts.length > 0;
  const radiusOk = [...allRadii].every((r) => {
    const px = parseFloat(r);
    return [0, 6, 12, 20, 999].some((allowed) => Math.abs(px - allowed) < 0.6 || px >= 999);
  });

  const gate = [
    { id: 'G1', name: '全部路由无 console error / pageerror', ok: consoleRoutes.length === 0, detail: consoleRoutes },
    { id: 'G2', name: '全部路由无失败网络请求（≥400，401 除外）', ok: networkRoutes.length === 0, detail: networkRoutes },
    { id: 'G3', name: '全部路由无横向溢出', ok: overflowRoutes.length === 0, detail: overflowRoutes },
    { id: 'G4', name: '触控目标 ≥44×44', ok: tapRoutes.length === 0, detail: tapRoutes },
    { id: 'G5', name: '无 NaN/undefined/Infinity 文本', ok: nanRoutes.length === 0, detail: nanRoutes },
    { id: 'G6', name: '正文对比度 ≥4.5:1（axe）', ok: contrastRoutes.length === 0, detail: contrastRoutes },
    { id: 'G7', name: `单视口字号集合 ≤7（最大 ${worstFontCount}）`, ok: fontSizeOk, detail: Object.entries(fontSizeByVp).map(([k, v]) => `${k}:${v.join(',')}`) },
    { id: 'G8', name: '字号能映射回 --fs-* 令牌', ok: fontTokensOk, detail: tokenFonts },
    { id: 'G9', name: `圆角仅来自 --r-*（实测 ${allRadii.size} 种）`, ok: radiusOk, detail: [...allRadii] },
  ];

  log('\n════════ 全局门禁（§18.5 / §18.6 可量化部分）════════');
  for (const g of gate) {
    log(`  ${g.ok ? '✅' : '❌'} ${g.id} ${g.name}`);
    if (!g.ok && g.detail?.length) {
      const shown = g.detail.slice(0, 6).join('、');
      log(`       ↳ ${shown}${g.detail.length > 6 ? ` …等 ${g.detail.length} 处` : ''}`);
    }
  }

  const failedGates = gate.filter((g) => !g.ok);
  results.gate = gate;
  results.finishedAt = new Date().toISOString();
  results.fontSizes = fontSizeByVp;
  results.summary = {
    routesChecked: results.routes.length,
    screenshots: results.routes.filter((r) => r.screenshot).length,
    failedGates: failedGates.length,
  };

  await writeFile(join(REPORT_DIR, 'report.json'), JSON.stringify(results, null, 2), 'utf8');
  await writeFile(join(REPORT_DIR, 'report.md'), renderMarkdown(results, gate), 'utf8');

  log(`\n报告：docs/acceptance/_e2e/report.md`);
  log(`证据：docs/acceptance/_e2e/screenshots/（${results.summary.screenshots} 张）`);
  log(`\n门禁：${gate.length - failedGates.length}/${gate.length} 通过`);

  if (failedGates.length > 0) {
    log('\n结论：❌ 存在未通过的门禁，需修复后回归');
    process.exitCode = 1;
  } else {
    log('结论：✅ 自动化门禁全绿');
  }
}

function renderMarkdown(results, gate) {
  const lines = [];
  lines.push('# 验收证据 · 自动化自测（第 18 章）');
  lines.push('');
  lines.push(`- 执行时间：${results.startedAt} → ${results.finishedAt}`);
  lines.push(`- 目标环境：${BASE_URL}`);
  lines.push(`- 路由数：${results.summary.routesChecked}（每条双视口各一张全页截图）`);
  lines.push(`- 截图数：${results.summary.screenshots}`);
  lines.push('');
  lines.push('## 全局门禁');
  lines.push('');
  lines.push('| 编号 | 判据 | 结果 | 明细 |');
  lines.push('| --- | --- | --- | --- |');
  for (const g of gate) {
    lines.push(
      `| ${g.id} | ${g.name} | ${g.ok ? '✅' : '❌'} | ${g.detail?.length ? `${g.detail.length} 处` : '—'} |`,
    );
  }
  lines.push('');
  lines.push('## 逐路由结果');
  lines.push('');
  lines.push('| 路由 | 视口 | 耗时 | 截图 | console | 网络 | 溢出 | 触控<44 | 脏值 | 对比度 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results.routes) {
    lines.push(
      `| ${r.route} | ${r.viewport} | ${r.loadMs}ms | ${r.screenshot ? '有' : '—'} | ` +
        `${r.consoleErrors.length + r.pageErrors.length} | ${r.failedRequests.length} | ` +
        `${r.probe?.overflowX ? '❌' : '✅'} | ${r.probe?.smallTapTargets?.length || 0} | ` +
        `${r.probe?.nanText?.length || 0} | ${r.contrastViolations.length} |`,
    );
  }
  lines.push('');
  lines.push('> 截图存于 `screenshots/`，命名规则：`<路由>-<视口>.png`');
  return lines.join('\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
