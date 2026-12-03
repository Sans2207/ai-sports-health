'use client';

/**
 * 手机模拟器（设计见 docs/console-design.html §4）
 *
 * 关键点：**同源 iframe**。里面加载的就是项目页面原文，页面一行没改，
 * 所以"手机里看到的样子"与真机完全一致（布局全由媒体查询按视口宽度决定）。
 *
 * 形态：整栏是**满视口高度**（`h-dvh`，由控制台把它固定在右侧），
 * 手机舞台用 `flex-1` 吃满整栏高度 → 一进页面手机屏就从浏览器顶顶到底，面积最大。
 * 控件收进右上角的**浮动面板**（默认收起，不占高度）。
 *
 * 能力：机型预设 / 旋转 / 缩放 / 路由快捷 / 地址栏同步 / 刷新 / 新标签打开 / 清缓存 / 手指光标。
 * 限制：iframe 里拿不到 DevTools 协议，无法注入真实 touch 事件（鼠标 = 单指点击）。
 */

import * as React from 'react';
import { ExternalLink, Minus, Plus, RefreshCw, RotateCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Button, cn } from '@ash/ui';

interface DevicePreset {
  id: string;
  label: string;
  w: number;
  h: number;
}

/** 常见机型（逻辑像素） */
const DEVICES: DevicePreset[] = [
  { id: 'iphone-14-pro', label: 'iPhone 14 Pro', w: 390, h: 844 },
  { id: 'iphone-se', label: 'iPhone SE', w: 375, h: 667 },
  { id: 'pixel-7', label: 'Pixel 7', w: 412, h: 915 },
  { id: 'iphone-15-pro-max', label: 'iPhone 15 Pro Max', w: 430, h: 932 },
  { id: 'ipad-mini', label: 'iPad mini', w: 744, h: 1133 },
];

/** 路由快捷（取自规格 §11.9 路由表，只放常用的） */
const QUICK_ROUTES: Array<[string, string]> = [
  ['/', '今日'],
  ['/workouts', '运动'],
  ['/nutrition', '饮食'],
  ['/recipes', '菜谱'],
  ['/recipes/new', '新建菜谱'],
  ['/foods', '食材库'],
  ['/mealplan', '备餐'],
  ['/map', '地图'],
  ['/stats', '统计'],
  ['/body', '身体'],
  ['/cycle', '经期'],
  ['/ai', '助手'],
  ['/me', '我的'],
  ['/settings', '设置'],
];

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 1.5;
const ZOOM_STEP = 0.05;
/** 手机外框留给屏幕的边距（px）：为了让缩放后的占位尺寸算得准 */
const BEZEL = 12;
/** 舞台内边距（px），必须与舞台元素上的 `p-2` 保持一致 */
const STAGE_PAD = 8;
/**
 * 初始缩放（挂载后立刻会被 `fitZoom` 按实际盒子重算）。
 * 取 1 是为了"先按原生尺寸渲染一帧"，随后自动适配到"整机完整可见且尽量大"。
 */
const DEFAULT_ZOOM = 1;

/**
 * 手指光标：鼠标移到手机界面上时，光标变成一根手指（模拟触摸）。
 * 用 SVG data-URI 做，不依赖任何图片资源。
 */
const FINGER_CURSOR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24">' +
  '<path d="M11 2.5c1.1 0 2 .9 2 2V11h.5V6.5c0-1.1.9-2 2-2s2 .9 2 2V14c0 4.4-3.6 8-8 8h-.6C7.5 22 6 20.4 6 18.4c0-.7.2-1.3.6-1.9l1.9-2.8V4.5c0-1.1.9-2 2-2Z" ' +
  'fill="#ffffff" stroke="#111827" stroke-width="1.4" stroke-linejoin="round"/></svg>';

const TOUCH_STYLE_ID = 'ash-console-touch-feel';

/**
 * 注入到 iframe 文档里的样式（**不碰项目代码**，只在这个模拟器内生效）：
 *  - 全站换手指光标；输入框保留文本光标，否则打字没手感
 *  - 按下时在触点画一圈涟漪，像真机的触摸反馈
 */
const TOUCH_STYLE = [
  // 兜底：万一浏览器不接受下面的 SVG 光标（data-URI 被拒时整条声明会被丢弃），
  // 至少还留着标准的「手形指针」——语义上也是手指，不会退回箭头。
  'html, body, body * { cursor: pointer !important; }',
  `html, body, body * { cursor: url("data:image/svg+xml,${encodeURIComponent(FINGER_CURSOR_SVG)}") 12 2, pointer !important; }`,
  'input, textarea, [contenteditable="true"] { cursor: text !important; }',
  // 真机是没有可见滚动条的（移动端都是覆盖式滚动条、且自动隐藏）——
  // 把 iframe 里的滚动条一并藏掉，更像真机；**滚动本身照旧可用**，只是不显示条。
  'html, body { scrollbar-width: none; -ms-overflow-style: none; }',
  'html::-webkit-scrollbar, body::-webkit-scrollbar, *::-webkit-scrollbar { width: 0; height: 0; display: none; }',
  '@keyframes ash-touch-ripple { from { transform: translate(-50%,-50%) scale(.35); opacity:.5 } to { transform: translate(-50%,-50%) scale(1); opacity:0 } }',
  '.ash-touch-ripple { position: fixed; width: 56px; height: 56px; border-radius: var(--r-pill, 999px); background: var(--c-accent-2, #3b82f6); opacity: .35; pointer-events: none; z-index: 2147483647; animation: ash-touch-ripple .5s ease-out forwards }',
].join('\n');

/** 给 iframe 的 document 挂个标记，避免同一次加载重复绑事件 */
type TouchAwareDocument = Document & { __ashTouchBound?: boolean };

export function PhoneSimulator() {
  const [deviceId, setDeviceId] = React.useState(DEVICES[0]!.id);
  const [custom, setCustom] = React.useState<DevicePreset | null>(null);
  const [rotated, setRotated] = React.useState(false);
  const [zoom, setZoom] = React.useState(DEFAULT_ZOOM);
  const [path, setPath] = React.useState('/');
  const [draft, setDraft] = React.useState('/');
  const [nonce, setNonce] = React.useState(0);
  const [notice, setNotice] = React.useState<string | null>(null);
  /** 浮动控制面板：默认收起，一进页面手机就是最大面积 */
  const [panelOpen, setPanelOpen] = React.useState(false);
  const frameRef = React.useRef<HTMLIFrameElement>(null);

  const device = custom ?? DEVICES.find((d) => d.id === deviceId) ?? DEVICES[0]!;
  const screenW = rotated ? device.h : device.w;
  const screenH = rotated ? device.w : device.h;

  // 手机舞台：flex-1 吃满整栏，所以"盒子高度"就是这栏的可视高度
  const viewportRef = React.useRef<HTMLDivElement>(null);

  /**
   * 自动适配：整机在这栏里**完整可见**，并在放得下的前提下尽量大。
   *
   * 两个方向一起算：宽度别撑出右栏（横屏靠这条缩下来）、高度吃满整栏
   * （栏本身是 h-dvh，所以"吃满"就等于从浏览器顶到浏览器底）。
   * 上限压到 1（原生尺寸）以免放大发虚；想更大可以手动点 `+`。
   */
  const fitZoom = React.useCallback((w: number, h: number) => {
    const el = viewportRef.current;
    if (!el) return;
    const boxW = el.clientWidth;
    const boxH = el.clientHeight;
    if (boxW <= 0 || boxH <= 0) return; // 首帧还没量到，先不动

    const byWidth = (boxW - STAGE_PAD * 2 - BEZEL * 2) / w;
    const byHeight = (boxH - STAGE_PAD * 2 - BEZEL * 2) / h;
    setZoom(clamp(Math.min(1, byWidth, byHeight), MIN_ZOOM, MAX_ZOOM));
  }, []);

  React.useEffect(() => {
    fitZoom(screenW, screenH);
  }, [fitZoom, screenW, screenH]);

  // 窗口尺寸变化时重新适配（栏宽与可视高度都会变）
  React.useEffect(() => {
    const onResize = () => fitZoom(screenW, screenH);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fitZoom, screenW, screenH]);

  /** iframe 内跳转后把地址栏同步过来（同源才能读 location） */
  function syncFromFrame() {
    try {
      const loc = frameRef.current?.contentWindow?.location;
      if (loc?.pathname) {
        const next = `${loc.pathname}${loc.search}`;
        setPath(next);
        setDraft(next);
      }
    } catch {
      // 读不到就保持原样，不影响使用
    }
  }

  /**
   * 给手机里的页面注入"手指感"（同源 iframe 才能做，**项目代码一行没改**）：
   *  - 光标换成手指：鼠标一进手机界面就像有根手指点在屏上
   *  - 按下去在触点画一圈涟漪：真机那种触摸反馈
   *
   * 注意：只加样式与监听，**不 preventDefault**，所以 app 自己的点击/输入/跳转照常工作。
   */
  const attachTouchFeel = React.useCallback(() => {
    try {
      const doc = frameRef.current?.contentDocument as TouchAwareDocument | null;
      if (!doc?.head) return;

      if (!doc.getElementById(TOUCH_STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = TOUCH_STYLE_ID;
        style.textContent = TOUCH_STYLE;
        doc.head.appendChild(style);
      }

      if (!doc.__ashTouchBound) {
        doc.__ashTouchBound = true;
        doc.addEventListener(
          'pointerdown',
          (event) => {
            const ripple = doc.createElement('div');
            ripple.className = 'ash-touch-ripple';
            ripple.style.left = `${event.clientX}px`;
            ripple.style.top = `${event.clientY}px`;
            doc.body?.appendChild(ripple);
            window.setTimeout(() => ripple.remove(), 520);
          },
          true,
        );
      }
    } catch {
      // 跨源文档读不到就安静跳过；本模拟器只用于同源的本项目页面
    }
  }, []);

  /**
   * ⚠️ 光有 iframe 的 onLoad 不够：这个组件是 SSR 出来的，
   *    浏览器往往在 **React 水合之前**就把 iframe 里的页面 load 完了，
   *    而那一次 load 事件 React 不会补发 → 注入永远不执行。
   *    所以挂载后再补几次（每次都幂等：样式/监听只会注入一次）。
   */
  React.useEffect(() => {
    const timers = [0, 600, 2000].map((delay) => window.setTimeout(attachTouchFeel, delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [attachTouchFeel, nonce, path]);

  function go(next: string) {
    const clean = (next.startsWith('/') ? next : `/${next}`).trim() || '/';
    setPath(clean);
    setDraft(clean);
    setNonce((n) => n + 1);
  }

  function pickDevice(id: string) {
    setCustom(null);
    setDeviceId(id);
  }

  function applyCustom(width: number, height: number) {
    const w = clamp(Math.round(width), 240, 1200);
    const h = clamp(Math.round(height), 320, 2400);
    setCustom({ id: `custom-${w}x${h}`, label: `自定义 ${w}×${h}`, w, h });
  }

  /**
   * 注销该源的 Service Worker 并清空 Cache Storage。
   * 这一条是把之前排查「页面卡在骨架屏」的坑做成了按钮：PWA 残留的 SW 会拦请求。
   */
  async function clearCaches() {
    let removed = 0;
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        const done = await Promise.all(regs.map((r) => r.unregister()));
        removed = done.filter(Boolean).length;
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }
      setNotice(`已清空 ${removed} 个 Service Worker 与缓存，重载中`);
    } catch {
      setNotice('清理失败');
    }
    setNonce((n) => n + 1);
  }

  const scaledW = Math.round(screenW * zoom);
  const scaledH = Math.round(screenH * zoom);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* ---------- 浮动控制（默认收起：让手机占满整栏高度） ---------- */}
      <div className="absolute right-2 top-2 z-20 flex flex-col items-end gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen((open) => !open)}
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
          {panelOpen ? '收起' : `控制 · ${Math.round(zoom * 100)}%`}
        </Button>

        {panelOpen ? (
          // 浮在手机框之上的控制面板 = E3（--sh-3）。原来 `shadow-2` 是 Hero 档，
          // 低一档 → 面板看起来"贴"在预览上而不是"浮"在上面。
          // `ring-1 ring-line` 去掉：--sh-3 自带 1px ring，留着就是双描边（方案 §2.3 E1 注）。
          // `fx-toplight`：浮层必须有统一顶光，否则只是一块"更白的白"。
          <div className="fx-elev-3 fx-toplight max-h-[76vh] w-[22rem] max-w-[calc(100vw-2rem)] overflow-auto rounded-lg bg-card p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-100 font-semibold text-ink">手机模拟器</span>
              <span className="tnum text-75 text-ink-3">
                {screenW} × {screenH}
              </span>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={custom ? '' : deviceId}
                  onChange={(e) => (e.target.value ? pickDevice(e.target.value) : undefined)}
                  className="h-9 rounded-md bg-canvas px-2 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                  aria-label="选择机型"
                >
                  {DEVICES.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label} · {d.w}×{d.h}
                    </option>
                  ))}
                  {custom ? <option value="">{custom.label}</option> : null}
                </select>

                <Button variant="outline" size="sm" aria-label="旋转屏幕" onClick={() => setRotated((r) => !r)}>
                  <RotateCw className="h-4 w-4" aria-hidden />
                  旋转
                </Button>

                <span className="flex items-center gap-1 rounded-md bg-canvas px-1 fx-hairline">
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="缩小"
                    onClick={() => setZoom((z) => clamp(z - ZOOM_STEP, MIN_ZOOM, MAX_ZOOM))}
                  >
                    <Minus className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <span className="tnum min-w-12 text-center text-100 text-ink-2">{Math.round(zoom * 100)}%</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="放大"
                    onClick={() => setZoom((z) => clamp(z + ZOOM_STEP, MIN_ZOOM, MAX_ZOOM))}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </span>

                <Button variant="outline" size="sm" aria-label="刷新手机视图" onClick={() => setNonce((n) => n + 1)}>
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  刷新
                </Button>

                <Button variant="outline" size="sm" onClick={() => window.open(path, '_blank', 'noopener')}>
                  <ExternalLink className="h-4 w-4" aria-hidden />
                  新标签
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCustom({ id: 'custom', label: '自定义', w: 390, h: 844 })}
                >
                  自定义尺寸
                </Button>

                {custom ? (
                  <span className="flex items-center gap-1">
                    <input
                      type="number"
                      defaultValue={custom.w}
                      onBlur={(e) => applyCustom(Number(e.target.value), custom.h)}
                      className="h-9 w-16 rounded-md bg-canvas px-2 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                      aria-label="宽"
                    />
                    <span className="text-ink-3">×</span>
                    <input
                      type="number"
                      defaultValue={custom.h}
                      onBlur={(e) => applyCustom(custom.w, Number(e.target.value))}
                      className="h-9 w-16 rounded-md bg-canvas px-2 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                      aria-label="高"
                    />
                  </span>
                ) : null}

                <Button variant="ghost" size="sm" onClick={() => void clearCaches()}>
                  <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />
                  清缓存
                </Button>
              </div>

              {/* 地址栏 */}
              <div className="flex items-center gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') go(draft);
                  }}
                  className="h-9 min-w-0 flex-1 rounded-md bg-canvas px-3 text-100 text-ink shadow-[inset_0_0_0_1px_var(--c-line)] outline-none"
                  aria-label="路径"
                  placeholder="/recipes"
                />
                <Button size="sm" onClick={() => go(draft)}>
                  打开
                </Button>
              </div>

              {/* 路由快捷 */}
              <div className="flex flex-wrap gap-1.5">
                {QUICK_ROUTES.map(([href, label]) => (
                  <button
                    key={href}
                    type="button"
                    onClick={() => go(href)}
                    aria-pressed={path === href}
                    className={cn(
                      'rounded-pill px-2.5 py-1 text-100',
                      path === href
                        ? 'bg-accent-2/15 font-medium text-accent'
                        : 'bg-canvas text-ink-2 shadow-[inset_0_0_0_1px_var(--c-line)]',
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {notice ? <p className="text-100 text-ink-3">{notice}</p> : null}
            </div>
          </div>
        ) : null}
      </div>

      {/* 「舞台」= 深色面。深色面才该有颗粒（浅色面上 3% 噪点读作脏），
          而且必须给相位：`fx-p2` 让这张 tile 的灰点整体偏 43×67px，
          与页面级 `.grain`（0,0 起始）错开，两张噪点叠加不会读成"规则网格"。 */}
      <div
        ref={viewportRef}
        className="fx-grain fx-p2 flex min-h-0 flex-1 overflow-auto rounded-lg bg-deep p-2"
      >
        {/* 外框按缩放后的尺寸占位（transform 不改变占位，所以外层要自己算好）；
            m-auto 而不是居中对齐：放得下时居中，放不下时四边都能滚到、不会被裁掉 */}
        <div
          style={{ width: scaledW + BEZEL * 2, height: scaledH + BEZEL * 2 }}
          className="relative m-auto shrink-0"
        >
          {/* 机身外框：圆角 + 一圈发丝环，纯装饰 */}
          <div
            style={{
              width: screenW + BEZEL * 2,
              height: screenH + BEZEL * 2,
              transform: `scale(${zoom})`,
              transformOrigin: 'top left',
            }}
            // 机身 = 一屏里"最重"的那块深色面 → E2（--sh-2，Hero 档）。
            // `fx-surface` 打包了顶光 + 颗粒，`fx-p3` 是**第二个相位**：
            // 舞台（父层，fx-p2）与机身（子层，fx-p3）在**同一屏**里各自一张噪点，
            // 相位不同才不会把两张 tile 的灰点对齐成网格（这正是 p2/p3 存在的理由）。
            // `ring-1 ring-white/10` 保留：深色面上的边界必须是**白线**，
            // --sh-2 自带的 ring 是暗色 rgba(16,24,40,.04)，压在这个 bg-deep 上等于没有。
            className="fx-elev-2 fx-surface fx-p3 absolute left-0 top-0 rounded-[2.75rem] bg-deep p-3 ring-1 ring-white/10"
          >
            <div className="relative h-full w-full">
              <iframe
                key={`${path}-${screenW}x${screenH}-${nonce}`}
                ref={frameRef}
                src={path}
                title="手机预览"
                width={screenW}
                height={screenH}
                onLoad={() => {
                  syncFromFrame();
                  attachTouchFeel();
                }}
                style={{ width: screenW, height: screenH }}
                className="block rounded-[2.25rem] bg-card"
              />
              {/* 刘海：纯装饰，不参与页面渲染 */}
              <span
                aria-hidden
                className="pointer-events-none absolute left-1/2 top-0 z-10 h-[24px] w-[132px] -translate-x-1/2 rounded-b-[16px] bg-deep"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}
