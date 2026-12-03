/**
 * 菜谱列表页 v2 交互自检（一次性调试脚本，不属于交付物）
 *
 *   node _tools/verify-recipes.mjs
 *
 * 覆盖：
 *   ① 手机抽屉：默认展开菜型 / 高度自适应 / 勾选后 URL + 两个计数（底部按钮 + 列表内计数）都变
 *   ② 交叉第二个维度 → 数字再变；0 计数选项置灰仍可见
 *   ③ Esc 关闭；焦点回到触发按钮
 *   ④ 桌面左栏：勾选 → 计数与网格变化
 *   ⑤ 0 结果筛选 → 空态（200，不是报错）
 */
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:3500';
const browser = await chromium.launch();
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/** 去掉 Next dev 错误浮层（别的 agent 正在改详情页，那个语法错误与本页无关） */
async function hideDevOverlay(page) {
  await page.evaluate(() => {
    document.querySelectorAll('nextjs-portal').forEach((el) => el.remove());
  });
}

const clean = (text) => text.replace(/\s+/g, ' ').trim();

/* ── 手机 ─────────────────────────────────────────────────────── */
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && !text.includes('recipe-detail')) errors.push(text);
  });

  await page.goto(`${BASE}/recipes`, { waitUntil: 'networkidle' });
  await hideDevOverlay(page);

  const trigger = page.getByRole('button', { name: /筛选/ }).first();
  await trigger.click();
  await hideDevOverlay(page);
  const dialog = page.getByRole('dialog');
  check('抽屉打开', await dialog.isVisible());

  // ① 默认展开「菜型」：它的选项行一打开就该在 DOM 里可见
  check(
    '抽屉默认展开菜型',
    await dialog.getByRole('checkbox', { name: /汤\/羹/ }).isVisible(),
  );

  const panelBox = await dialog.boundingBox();
  const heightAtCap = panelBox.height >= 0.87 * 844;

  /*
    ② 高度自适应：把菜型收起后应明显变矮（不是固定满屏留白）。
    注意这一步必须在**没有已选维度的页面上**做：任何已选中的组都会自动展开，
    那些组的选项本身就会把抽屉顶到 88vh —— 那时高度不变是正确的行为，
    不是 bug（我第一版测试就是在 flavor=辣 的页面上测的，误判了一次）。
  */
  await dialog.locator('button[aria-expanded]').filter({ hasText: '菜型' }).first().click();
  await page.waitForTimeout(600);
  const collapsedBox = await dialog.boundingBox();
  check(
    '抽屉高度随内容自适应（≤88vh 且收起后变矮）',
    collapsedBox.height <= 0.88 * 844 && collapsedBox.height < panelBox.height,
    `展开 ${Math.round(panelBox.height)}px${heightAtCap ? '(达上限)' : ''} → 收起 ${Math.round(collapsedBox.height)}px`,
  );

  // ③ 重新展开菜型 + 展开热量组，记下热量档的计数（无筛选时的全量计数）
  await dialog.locator('button[aria-expanded]').filter({ hasText: '菜型' }).first().click();
  await dialog.locator('button[aria-expanded]').filter({ hasText: '热量' }).first().click();
  const kcalRow = dialog.getByRole('checkbox', { name: /350–500 千卡/ });
  const kcalBefore = clean(await kcalRow.innerText());
  const footer = dialog.locator('footer button');
  const footerBefore = clean(await footer.innerText());

  // ④ 勾选「汤/羹」
  await dialog.getByRole('checkbox', { name: /汤\/羹/ }).click();
  await page.waitForTimeout(1400);
  await hideDevOverlay(page);

  const url1 = new URL(page.url());
  const kcalAfter = clean(await kcalRow.innerText());
  const footerAfter = clean(await footer.innerText());
  check('勾选后 URL 带 form', url1.searchParams.get('form') === '汤/羹', url1.search);
  check('底部「查看 X 道」跟着变', footerBefore !== footerAfter, `${footerBefore} → ${footerAfter}`);
  check(
    '列表内选项计数也跟着变（不是只变按钮）',
    kcalBefore !== kcalAfter,
    `${kcalBefore} → ${kcalAfter}`,
  );
  check('抽屉仍然开着', await dialog.isVisible());
  const chipText = clean(await dialog.locator('ul').first().innerText());
  check('chip 显示已选', chipText.includes('汤/羹'), chipText);

  // ⑤ 再勾第二个维度（挑一个当前还有结果的份量档：交叉后可能只剩几档）
  await dialog.locator('button[aria-expanded]').filter({ hasText: '份量' }).first().click();
  const enabledPortion = dialog
    .locator('[role="checkbox"]:not([aria-disabled="true"])')
    .filter({ hasText: /份/ })
    .first();
  const portionName = clean(await enabledPortion.innerText()).replace(/\s*\d+$/, '');
  await enabledPortion.click();
  await page.waitForTimeout(1400);
  const url2 = new URL(page.url());
  const footerSecond = clean(await footer.innerText());
  check(
    '第二维写进 URL',
    url2.searchParams.get('portion') === portionName,
    `${url2.search}（点了「${portionName}」）`,
  );
  check('交叉后数字再变', footerSecond !== footerAfter, `${footerAfter} → ${footerSecond}`);

  // ⑥ 0 计数选项仍然渲染、置灰、可读
  await dialog.locator('button[aria-expanded]').filter({ hasText: '菜系' }).first().click();
  await page.waitForTimeout(300);
  const zeroRows = await dialog.locator('[role="checkbox"][aria-disabled="true"]').count();
  check('0 计数选项仍渲染且置灰', zeroRows > 0, `aria-disabled 行 ${zeroRows} 个`);

  // ⑦ 底部按钮固定：滚动列表后它还在原处
  const listScroller = dialog.locator('div.overflow-y-auto').first();
  const footerBeforeScroll = await footer.boundingBox();
  await listScroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await page.waitForTimeout(300);
  const footerAfterScroll = await footer.boundingBox();
  check(
    '滚动列表时底部按钮固定不动',
    Math.abs(footerBeforeScroll.y - footerAfterScroll.y) < 2,
    `y ${Math.round(footerBeforeScroll.y)} → ${Math.round(footerAfterScroll.y)}`,
  );
  await page.screenshot({ path: '_shots/r2/mobile-drawer-scrolled.png' });

  // ⑧ Esc 关闭 + 焦点回到触发按钮
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  check('Esc 关闭抽屉', !(await dialog.isVisible().catch(() => false)));
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? '');
  check('关闭后焦点回到「筛选」入口', focused.includes('筛选'), clean(focused).slice(0, 20));

  await page.screenshot({ path: '_shots/r2/mobile-after-filter.png' });
  check('手机无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

/* ── 桌面 ─────────────────────────────────────────────────────── */
{
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  await page.goto(`${BASE}/recipes?flavor=辣`, { waitUntil: 'networkidle' });
  await hideDevOverlay(page);
  const countText = () => page.locator('p', { hasText: /道符合条件/ }).first().innerText();
  const before = clean(await countText());

  const rail = page.locator('aside');
  await rail.getByRole('button', { name: /^菜型/ }).click();
  await rail.getByRole('checkbox', { name: /汤\/羹/ }).click();
  await page.waitForTimeout(1400);
  const after = clean(await countText());
  const cards = await page.locator('main a[href^="/recipes/"]').count();
  check('桌面左栏勾选后计数变化', before !== after, `${before} → ${after}`);
  check('桌面临时网格有卡片', cards > 0, `${cards} 张`);
  await page.screenshot({ path: '_shots/r2/desktop-after-filter.png' });
  check('桌面无 JS 错误', errors.length === 0, errors.slice(0, 3).join(' | '));
  await context.close();
}

/* ── 0 结果空态 ───────────────────────────────────────────────── */
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const res = await page.goto(`${BASE}/recipes?flavor=辣&equipment=液氮罐`, {
    waitUntil: 'networkidle',
  });
  await hideDevOverlay(page);
  const body = await page.locator('body').innerText();
  check('0 结果页 HTTP 200', res.status() === 200, String(res.status()));
  check('显示空态文案', /没有找到|没有符合条件/.test(body));
  check('空态页没有报错遮罩', !/Unhandled|Application error/.test(body));
  await page.screenshot({ path: '_shots/r2/mobile-empty.png' });
  await context.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;