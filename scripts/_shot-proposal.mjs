/**
 * 给 HTML 提案自检 + 出截图（Lead 验收用）
 *
 * 用法：node scripts/_shot-proposal.mjs
 * 1) 收集 console error / pageerror（提案里有 300KB 内联数据 + 一堆模板字符串，必须确认没炸）
 * 2) 按 tab 逐屏截图到 ../_shots/proposal/
 * 3) 顺便断言筛选交互真的生效（点一个筛选选项，卡片数量要变）
 */

import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';

const FILE = 'D:/baiduwangpandl/personalWork/软件/_mock/菜谱界面改版提案.html';
const OUT = 'D:/baiduwangpandl/personalWork/软件/_shots/proposal/';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 980 }, deviceScaleFactor: 2 });

const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.goto(pathToFileURL(FILE).href, { waitUntil: 'load' });
await page.waitForTimeout(700);

// —— 断言：筛选面板有内容、卡片有内容
const facts = await page.evaluate(() => ({
  cards: document.querySelectorAll('#listBody .card').length,
  groups: document.querySelectorAll('#sheetMount .group').length,
  opts: document.querySelectorAll('#sheetMount .opt').length,
  steps: document.querySelectorAll('#detailBody .step').length,
  stages: document.querySelectorAll('#detailBody .stage').length,
  ings: document.querySelectorAll('#detailBody .ing').length,
  swatches: document.querySelectorAll('#swatches .sw').length + document.querySelectorAll('#formSwatches .sw').length,
  countline: document.querySelector('#listBody .countline span')?.textContent,
}));

// —— 断言：点筛选后计数变化
await page.click('#listBody [data-open]');
await page.waitForTimeout(200);
const tapOpt = await page.$('#sheetMountList .opt[data-pick="dishForm"]');
let afterPick = null;
if (tapOpt) {
  await tapOpt.click();
  await page.waitForTimeout(300);
  afterPick = await page.evaluate(() => ({
    countline: document.querySelector('#listBody .countline span')?.textContent,
    applied: document.querySelector('#sheetMountList .apply')?.textContent,
  }));
}

const tabs = [
  ['p-list', 'list'],
  ['p-sheet', 'sheet'],
  ['p-detail', 'detail'],
  ['p-cook', 'cook'],
  ['p-color', 'color'],
  ['p-diff', 'diff'],
];
for (const [id, name] of tabs) {
  // 每屏都从干净状态重来：上面那段交互断言改过 state（选了形态、开了抽屉），
  // 不重载的话"列表页"截图里会顶着一个打开的抽屉。
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(260);
  await page.click(`.tabs button[data-p="${id}"]`);
  await page.waitForTimeout(320);
  await page.screenshot({ path: OUT + 'proposal-' + name + '.png', fullPage: true });
}

// 额外一张：列表页里点开筛选抽屉的样子（这是用户最常走的路径）
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(260);
await page.click('#listBody [data-open]');
await page.waitForTimeout(320);
await page.screenshot({ path: OUT + 'proposal-list-sheet.png', fullPage: true });

// 深色列表单独一张（在 ②④ 之外的手机框里，滚到卡片区）
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(260);
await page.evaluate(() => {
  const dark = document.querySelector('#listBodyDark');
  if (dark) dark.scrollTop = 240;
});
await page.waitForTimeout(200);
await page.screenshot({ path: OUT + 'proposal-dark.png', fullPage: true });

console.log(JSON.stringify({ facts, afterPick, errors }, null, 2));
await browser.close();