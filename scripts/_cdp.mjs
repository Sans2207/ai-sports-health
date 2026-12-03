/**
 * 手机 WebView 的 CDP 客户端（Lead 验收用）
 *
 * ## 为什么需要它
 *
 * 1. `adb shell input tap` 在这台 vivo（OriginOS）上**对 WebView 不可靠**：
 *    实测点击多数被丢弃（页面无反应），而 `input swipe` 却能滚动 —— 说明
 *    MotionEvent 到了窗口，但 Chrome 的 gesture 检测把"零位移、零时长"的 tap 吃掉了。
 *    验收不能靠这种渠道。
 * 2. WebView 的 devtools socket 在 debug 包里是开着的
 *    （`/proc/net/unix` 里的 `@webview_devtools_remote_<pid>`），
 *    `adb forward tcp:9223 localabstract:...` 之后就能用 CDP。
 * 3. 有了 CDP 就能：直接改 hash 路由（不依赖 tap）、读 DOM 里的真实文案与尺寸
 *    （把"手机上看到的是不是同一份数据"变成可断言的事实）、以及按 CSS 像素截真图。
 *
 * ## 用法
 *
 *   node _tools/cdp.mjs eval "<js 表达式>"          # 求值并打印 JSON
 *   node _tools/cdp.mjs goto "#/recipes?q=%E9%B8%A1" # 改 hash 路由并等 1.2s
 *   node _tools/cdp.mjs shot <out.png>               # 按 DPR 截整页图
 *   node _tools/cdp.mjs tap <cssX> <cssY>            # 用 CDP 发可信触摸（CSS 像素）
 *
 * 端口/目标自动探测：先 `/json/list` 找 type=page。
 */

import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';

const PORT = Number(process.env.CDP_PORT ?? 9223);
const BASE = `http://127.0.0.1:${PORT}`;

async function pickTarget() {
  const res = await fetch(`${BASE}/json/list`);
  const list = await res.json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('没有可用的 WebView 页面目标：' + JSON.stringify(list));
  return page;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function connect() {
  const target = await pickTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Runtime.enable');
  return { cdp, ws, target };
}

async function evaluate(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails));
  }
  return r.result?.value;
}

const [, , cmd, ...rest] = process.argv;
const { cdp, ws } = await connect();

try {
  if (cmd === 'eval') {
    console.log(JSON.stringify(await evaluate(cdp, rest.join(' ')), null, 2));
  } else if (cmd === 'goto') {
    const hash = rest[0] ?? '#/';
    await evaluate(cdp, `location.hash = ${JSON.stringify(hash)}; 'ok'`);
    await sleep(1400);
    console.log(
      JSON.stringify({ hash, now: await evaluate(cdp, 'location.hash') }, null, 2),
    );
  } else if (cmd === 'shot') {
    const out = rest[0];
    const shot = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
    });
    writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log(JSON.stringify({ out }));
  } else if (cmd === 'tap') {
    const x = Number(rest[0]);
    const y = Number(rest[1]);
    const base = { x, y, radiusX: 8, radiusY: 8, force: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [base] });
    await sleep(60);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(900);
    console.log(JSON.stringify({ tapped: { x, y }, hash: await evaluate(cdp, 'location.hash') }));
  } else {
    console.error('用法: node _tools/cdp.mjs eval|goto|shot|tap ...');
    process.exitCode = 2;
  }
} finally {
  ws.close();
}