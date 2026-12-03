/**
 * 网页端截图小工具（Lead 验收用）
 *
 * 为什么单独写：这个项目的菜谱页是 Next 服务端组件，只能通过真实浏览器看
 * 像素结果（curl 只能证明 200，证明不了"清晰美观高级"）。Playwright 已在
 * 依赖里、chromium 也已安装，所以直接复用，不引入新依赖、不启动新服务器。
 *
 * 用法：
 *   node _tools/shoot-web.mjs <url> <out.png> [--w=390] [--h=844] [--dark] [--full]
 *   例：node _tools/shoot-web.mjs "http://localhost:3500/recipes" _shots/recipe-import/web-list.png --w=1440 --h=1000
 */
import { chromium } from 'playwright';

const [, , url, out, ...rest] = process.argv;
if (!url || !out) {
  console.error('usage: node _tools/shoot-web.mjs <url> <out.png> [--w=390] [--h=844] [--dark] [--full]');
  process.exit(2);
}

const arg = (name, dflt) => {
  const hit = rest.find((r) => r.startsWith(`--${name}=`));
  return hit ? Number(hit.split('=')[1]) : dflt;
};
const flag = (name) => rest.includes(`--${name}`);
const width = arg('w', 390);
const height = arg('h', 844);
const dark = flag('dark');
const full = flag('full');

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width, height },
  deviceScaleFactor: 2,
  colorScheme: dark ? 'dark' : 'light',
});
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const res = await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
// 等字体与图片稳定
await page.waitForTimeout(700);
await page.screenshot({ path: out, fullPage: full });
console.log(JSON.stringify({ url, out, status: res?.status(), width, height, dark, full, errors }, null, 2));
await browser.close();