import { chromium } from "playwright";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
const p = await ctx.newPage();
let navs = 0;
p.on("framenavigated", (f) => { if (f === p.mainFrame()) navs++; });
const errs = [];
p.on("pageerror", (e) => errs.push(e.message.slice(0, 120)));
await p.goto("http://localhost:3501/", { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => console.log("goto:", e.message.slice(0, 60)));
await p.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
let settled = false;
for (let i = 0; i < 40; i++) {
  await p.waitForTimeout(500);
  const st = await p.evaluate(() => ({ skel: document.querySelectorAll(".animate-pulse").length, len: (document.querySelector("main")?.innerText || "").trim().length })).catch(() => null);
  if (st && st.skel === 0 && st.len > 0) { settled = true; console.log(`  第 ${(i + 1) * 0.5}s 稳定: ${st.len}字`); break; }
}
console.log(`  settled=${settled} 导航次数=${navs} 报错=${errs.length}`);
for (const e of errs.slice(0, 3)) console.log("    " + e);
await p.addStyleTag({ content: "nextjs-portal{display:none!important}" }).catch(() => {});
await p.screenshot({ path: "D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix\\_dev-today.png" });
await b.close();
