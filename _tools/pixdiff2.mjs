/**
 * 像素级对照台 v2：产品站（Next 生产构建，3500）vs 本地 App（dist，4173）。
 *
 * 口径（两边**完全一致**，否则比出来的差异不可信）：
 *   · 视口 360×740、DPR 1（比 DPR3 快 9 倍，差异位置完全一样）
 *   · 桌面 UA、`serviceWorkers: 'block'`（生产构建会注册 SW，必须挡掉）
 *   · 注入 `* { animation: none !important; transition: none !important }`
 *     —— 两边都关，避免抓到动画中间帧造成假差异
 *   · 等「骨架屏消失 + 字体就绪」再截，而不是死等固定秒数
 *
 * 输出：差异率 + 差异包围盒 + **逐 20px 行的差异集中区**（指出差在页面哪一段）
 *       + diff 图（红=产品站独有、蓝=App 独有、紫=都有但像素不同）
 *
 * 用法：
 *   node _tools/pixdiff2.mjs                # 全部
 *   node _tools/pixdiff2.mjs today workouts # 名字过滤
 */

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL || 'http://localhost:3500';
const APP = process.env.APP_URL || 'http://localhost:4173';
const OUT = 'D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix';
mkdirSync(OUT, { recursive: true });

const VIEWPORT = { width: 360, height: 740 };
const SETTLE_TIMEOUT = Number(process.env.SETTLE_TIMEOUT || 20000);

const ROUTES = [
  ['/', 'today'],
  ['/workouts', 'workouts'],
  ['/nutrition', 'nutrition'],
  ['/me', 'me'],
  ['/workouts/all', 'workouts-all'],
  ['/workouts/new', 'workouts-new'],
  ['/workouts/plans', 'workouts-plans'],
  ['/workouts/import', 'workouts-import'],
  ['/workouts/531', 'workout-detail'],
  ['/stats', 'stats'],
  ['/map', 'map'],
  /* 手环 2026-11 从「我的 → 手环」移到「运动」二级导航，并整页改版。
     漏了这一条就意味着手环页改坏了像素对照台也抓不到（2026-11-03 补）。 */
  ['/band', 'band'],
  ['/nutrition/diary', 'nutrition-diary'],
  ['/nutrition/targets', 'nutrition-targets'],
  ['/recipes', 'recipes'],
  ['/recipes/new', 'recipes-new'],
  ['/foods', 'foods'],
  ['/pantry', 'pantry'],
  ['/shopping', 'shopping'],
  ['/mealplan', 'mealplan'],
  ['/dishes', 'dishes'],
  ['/body', 'body'],
  ['/body/profile', 'body-profile'],
  ['/cycle', 'cycle'],
  ['/tools', 'tools'],
  ['/tools/bmi-calculator', 'bmi'],
  ['/tools/calorie-calculator', 'calorie'],
  ['/settings', 'settings'],
  ['/settings/ai', 'settings-ai'],
  ['/me/notifications', 'notifications'],
  ['/me/household', 'household'],
  ['/ai', 'ai'],
  /* (auth) 分组：另一套壳（无顶栏底栏，居中卡片 + 登录背景） */
  ['/login', 'login'],
  ['/register', 'register'],
];

const filter = process.argv.slice(2);
const targets = filter.length
  ? ROUTES.filter(([r, s]) => filter.some((f) => s.includes(f) || r === f))
  : ROUTES;

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: VIEWPORT,
  deviceScaleFactor: 1,
  hasTouch: true,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  serviceWorkers: 'block',
  reducedMotion: 'reduce',
});

const KILL_ANIM = [
  /* 动效全关：两边都关，否则会截到动画中间帧 */
  `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`,
  /* Next dev 的浮层（开发指示器/错误覆盖层）不能进截图 —— 基准站现在是 dev 模式。
     它只存在于产品站一侧，不藏掉会被算成"产品站独有"的红块。 */
  `nextjs-portal{display:none!important}`,
].join('\n');

/**
 * 等页面**真正稳定**再截图。
 *
 * ## 为什么不能用「骨架屏消失 + main 有文字」当判据（2026-11-02 修正）
 *
 * 两边"稳定"的物理过程不一样，用弱判据会制造**假差异**，两个队友各自独立踩到了：
 *
 * · **产品站是 SSR**：HTML 一落地 `main` 里就有完整文字、也没有 `.animate-pulse`，
 *   所以旧判据**立刻**返回 —— 此时 React 还没 hydrate，`ActivityRings` 的弧、
 *   `CountUp` 的数字、`Reveal` 的可见性都还没跑。产品那张图是"空环"。
 * · **App 是客户端取数**：必须等自己的骨架屏消失，于是截到的是"数据齐、动画已完"。
 *
 * 结果：同一个页面，产品站空环 vs App 满环 → 差异率虚高，还找不到"页面写错了"在哪。
 * 反向也有：`NutritionDiary` 首帧先出空态、effect 里再 `setLoading(true)` 变骨架，
 * 旧判据会截到空态那一帧，冷启动能报出 9.4% 的假差异。
 *
 * ## 现在的判据（三条同时满足，两边同款）
 *
 *   ① `.animate-pulse / .animate-spin` 归零（骨架屏已走）；
 *   ② `main` 的文本长度**连续 3 次读数完全相同**（还在变化的页面不算稳定）；
 *   ③ 距 `goto` 至少 `MIN_MS`（2.5s）—— 给"SSR 已出文字但还没 hydrate"的那一侧留时间；
 *   另外再补等 `SETTLE_TAIL_MS`（1.5s）让环形扫入（720ms）/数字滚动（900ms）走完。
 *   这两段固定等待对两边完全一样，所以不会偏向任何一方。
 */
const MIN_MS = Number(process.env.MIN_MS || 2500);
const SETTLE_TAIL_MS = Number(process.env.SETTLE_TAIL_MS || 1500);

async function settle(page) {
  const t0 = Date.now();
  let lastText = -1;
  let stable = 0;
  while (Date.now() - t0 < SETTLE_TIMEOUT) {
    const st = await page
      .evaluate(() => ({
        skel: document.querySelectorAll('.animate-pulse, .animate-spin').length,
        text: (document.querySelector('main')?.innerText || '').replace(/\s+/g, ' ').trim().length,
      }))
      .catch(() => null);
    if (st) {
      if (st.skel === 0 && st.text > 0 && st.text === lastText) stable += 1;
      else stable = 0;
      lastText = st.text;
      if (stable >= 2 && Date.now() - t0 >= MIN_MS) {
        /* 让扫入/滚动这类"不是 CSS 动画、setStyle 直接改"的效果走完 */
        await page.waitForTimeout(SETTLE_TAIL_MS);
        return true;
      }
    }
    await page.waitForTimeout(400);
  }
  return false;
}

async function shot(url, file) {
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(`PAGEERROR ${e.message.slice(0, 200)}`));
  const failedReq = [];
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.includes('localhost:3500') || u.includes('localhost:4173')) failedReq.push(u.slice(0, 140));
  });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    errs.push(`GOTO ${e.message.slice(0, 100)}`);
  }
  await page.addStyleTag({ content: KILL_ANIM }).catch(() => {});
  const ok = await settle(page);
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.addStyleTag({ content: KILL_ANIM }).catch(() => {});
  await page.waitForTimeout(400);
  const text = await page
    .evaluate(() => (document.querySelector('main')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120))
    .catch(() => '');
  const buf = await page.screenshot({ path: file }).catch(() => null);
  await page.close();
  return { buf, errs, failedReq, settled: ok, text };
}

/** 浏览器内逐像素比，返回差异率 / 包围盒 / 差异集中区 / diff 图 */
async function diff(pngA, pngB, name) {
  const page = await ctx.newPage();
  await page.setContent('<html><body></body></html>');
  const r = await page.evaluate(
    async ({ a, b }) => {
      const load = (src) =>
        new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = rej;
          img.src = src;
        });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const W = Math.min(ia.width, ib.width);
      const H = Math.min(ia.height, ib.height);
      const data = (img) => {
        const cv = document.createElement('canvas');
        cv.width = W;
        cv.height = H;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0);
        return cx.getImageData(0, 0, W, H).data;
      };
      const da = data(ia);
      const db = data(ib);

      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      document.body.innerHTML = '';
      document.body.style.margin = '0';
      document.body.appendChild(cv);
      const cx = cv.getContext('2d');
      const out = cx.createImageData(W, H);

      const T = 26;
      const rowDiff = new Array(Math.ceil(H / 20)).fill(0);
      let diffCount = 0;
      let minX = W;
      let minY = H;
      let maxX = -1;
      let maxY = -1;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(
          Math.abs(da[i] - db[i]),
          Math.abs(da[i + 1] - db[i + 1]),
          Math.abs(da[i + 2] - db[i + 2]),
        );
        const p = i / 4;
        if (d > T) {
          diffCount++;
          const px = p % W;
          const py = (p / W) | 0;
          rowDiff[(py / 20) | 0]++;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          const onlyA = da[i + 3] > 8 && db[i + 3] <= 8;
          const onlyB = db[i + 3] > 8 && da[i + 3] <= 8;
          out.data[i] = onlyA ? 255 : onlyB ? 40 : 190;
          out.data[i + 1] = onlyA ? 40 : onlyB ? 80 : 40;
          out.data[i + 2] = onlyA ? 40 : onlyB ? 255 : 190;
          out.data[i + 3] = 255;
        } else {
          out.data[i] = 236;
          out.data[i + 1] = 236;
          out.data[i + 2] = 236;
          out.data[i + 3] = 255;
        }
      }
      cx.putImageData(out, 0, 0);
      const bands = rowDiff
        .map((n, i) => ({ y: i * 20, n }))
        .filter((b) => b.n > W * 20 * 0.02)
        .sort((x, y) => y.n - x.n)
        .slice(0, 3)
        .map((b) => `y${b.y}(${Math.round((b.n / (W * 20)) * 100)}%)`);
      return {
        w: W,
        h: H,
        total: W * H,
        diff: diffCount,
        ratio: diffCount / (W * H),
        bbox: maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
        bands,
        png: cv.toDataURL('image/png'),
      };
    },
    { a: pngA, b: pngB },
  );
  await page.close();
  writeFileSync(join(OUT, `${name}.diff.png`), Buffer.from(r.png.split(',')[1], 'base64'));
  delete r.png;
  return r;
}

const url = (buf) => `data:image/png;base64,${buf.toString('base64')}`;

const rows = [];
for (const [route, slug] of targets) {
  const w = await shot(`${WEB}${route}`, join(OUT, `${slug}.web.png`));
  const a = await shot(`${APP}/#${route}`, join(OUT, `${slug}.app.png`));
  if (!w.buf || !a.buf) {
    console.log(`  ${route.padEnd(24)} 截图缺失 web=${!!w.buf} app=${!!a.buf}`);
    continue;
  }
  const d = await diff(url(w.buf), url(a.buf), slug);
  rows.push({
    route,
    slug,
    ratio: d.ratio,
    bbox: d.bbox,
    bands: d.bands,
    web: { settled: w.settled, errs: w.errs, text: w.text },
    app: { settled: a.settled, errs: a.errs, text: a.text, failedReq: a.failedReq },
  });

  const flags = [
    !w.settled ? 'web未稳定' : '',
    !a.settled ? 'app未稳定' : '',
    a.errs.length ? `app报错${a.errs.length}` : '',
    w.errs.length ? `web报错${w.errs.length}` : '',
  ].filter(Boolean);
  console.log(
    `  ${route.padEnd(24)} 差异 ${(d.ratio * 100).toFixed(2).padStart(6)}%  bbox ${
      d.bbox ? `${d.bbox.x},${d.bbox.y} ${d.bbox.w}×${d.bbox.h}` : '-'
    }  集中: ${d.bands.join(' ') || '-'}  ${flags.join(' ')}`,
  );
  for (const e of a.errs.slice(0, 2)) console.log(`       ⚠ ${e}`);
  for (const f of a.failedReq.slice(0, 2)) console.log(`       ⚠ 请求失败 ${f}`);
}

rows.sort((x, y) => y.ratio - x.ratio);
writeFileSync(join(OUT, '_report.json'), JSON.stringify(rows, null, 1));
console.log('\n  === 差异最大 10 页 ===');
for (const r of rows.slice(0, 10)) console.log(`    ${(r.ratio * 100).toFixed(2).padStart(6)}%  ${r.route}`);
const avg = rows.reduce((s, r) => s + r.ratio, 0) / Math.max(1, rows.length);
console.log(
  `\n  平均差异 ${(avg * 100).toFixed(2)}%   页数 ${rows.length}   差异<1% 的页 ${
    rows.filter((r) => r.ratio < 0.01).length
  }`,
);
await browser.close();