import { chromium } from "playwright";
const b = await chromium.launch();
const mk = async (label) => {
  const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce", serviceWorkers: "block" });
  const p = await ctx.newPage();
  await p.addInitScript(() => { try { localStorage.setItem("theme", "dark"); } catch {} });
  return { ctx, p };
};
const out = [];
for (const [name, url] of [["web", "http://localhost:3500/"], ["app", "http://localhost:4173/#/"]]) {
  const { ctx, p } = await mk(name);
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  await p.addStyleTag({ content: "nextjs-portal{display:none!important}*,*::before,*::after{animation:none!important;transition:none!important}" }).catch(() => {});
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(400);
    const st = await p.evaluate(() => ({ s: document.querySelectorAll(".animate-pulse").length, t: (document.querySelector("main")?.innerText || "").trim().length })).catch(() => null);
    if (st && st.s === 0 && st.t > 0) break;
  }
  const info = await p.evaluate(() => ({
    theme: document.documentElement.getAttribute("data-theme"),
    bg: getComputedStyle(document.body).backgroundColor,
    canvas: getComputedStyle(document.documentElement).getPropertyValue("--c-canvas").trim(),
  }));
  console.log(`  ${name}: theme=${info.theme} bodyBg=${info.bg} --c-canvas=${info.canvas}`);
  await p.screenshot({ path: `D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix\\_dark-${name}.png` });
  await ctx.close();
}
await b.close();
