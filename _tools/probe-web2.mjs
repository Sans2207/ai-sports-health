import { chromium } from "playwright";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("  PAGEERROR", e.message.slice(0, 140)));
p.on("console", (m) => { if (m.type() === "error") console.log("  CONSOLE", m.text().slice(0, 140)); });
const t0 = Date.now();
await p.goto("http://localhost:3500/", { waitUntil: "domcontentloaded", timeout: 60000 });
let resolved = -1;
for (let i = 0; i < 30; i++) {
  await p.waitForTimeout(1000);
  const st = await p.evaluate(() => ({
    skel: !!document.querySelector(".animate-pulse"),
    text: (document.querySelector("main")?.innerText || "").replace(/\s+/g, " ").trim(),
  }));
  if (!st.skel && st.text.length > 10) { resolved = i + 1; console.log(`  第 ${resolved}s 出内容: ${st.text.slice(0, 70)}`); break; }
}
if (resolved < 0) {
  const st = await p.evaluate(() => (document.querySelector("main")?.innerText || "").slice(0, 200));
  console.log("  30s 仍无内容，当前文本:", JSON.stringify(st));
}
console.log(`  总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
await p.screenshot({ path: "D:\\baiduwangpandl\\personalWork\\软件\\_shots\\pix\\_web-today.png" });
await b.close();
