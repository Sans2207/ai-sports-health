import { chromium } from "playwright";
const b = await chromium.launch();
for (const cfg of [
  { name: "dpr1-noMobile", isMobile: false, dpr: 1 },
  { name: "dpr3-isMobile", isMobile: true, dpr: 3 },
]) {
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: cfg.dpr, isMobile: cfg.isMobile, hasTouch: true, locale: "zh-CN" });
  const p = await ctx.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message.slice(0, 120)));
  await p.goto("http://localhost:3500/", { waitUntil: "domcontentloaded", timeout: 45000 });
  await p.waitForTimeout(6000);
  const info = await p.evaluate(() => ({
    innerW: innerWidth, innerH: innerHeight, dpr: devicePixelRatio,
    docW: document.documentElement.clientWidth,
    hasSkeleton: !!document.querySelector(".animate-pulse"),
    text: (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ").slice(0, 90),
    scrollH: document.documentElement.scrollHeight,
  }));
  const file = `D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix\\_probe-${cfg.name}.png`;
  await p.screenshot({ path: file });
  console.log(`  ${cfg.name}: ${JSON.stringify(info)} errs=${errs.length}`);
  for (const e of errs.slice(0, 3)) console.log(`     ${e}`);
  await ctx.close();
}
await b.close();
