# GSAP 官方技能包 · 学习与落地手册

> 本文档基于**逐字读完** GSAP 官方 skill 仓库的 8 个 `SKILL.md`（合计约 92 KB），
> 并对照本仓库 `ai-sports-health` 的真实现状（代码、令牌、门禁脚本、已安装包）写成。
>
> **凡标「实测」的数字，都是在本机用 Node `zlib.gzipSync(level:9)` + esbuild 0.25.12
> 跑出来的**，与 `apps/web/scripts/check-bundle.mjs` 的口径一致，可以直接和 167.2 KB 基线相加。
> 未实测的一律写「未实测」，不猜。
>
> 编写时间：2026-10-22　·　对应 gsap `3.15.0` / `@gsap/react` `2.1.2`

---

## 0. 先读这一节：一个必须先解决的口径冲突

**本仓库现有文档明确写着「不引 GSAP」，但依赖已经装上了。** 这是事实，不是我的判断：

| 证据 | 内容 |
| --- | --- |
| `docs/视觉升级方案-v2.md:76` | ❌ 不引 GSAP / motion / anime（`effects-manifest §2` 已说明 lockfile 锁死） |
| `docs/视觉升级方案-v2.md:254` | ❌ 不为动画引入 GSAP / motion / anime |
| `docs/视觉升级方案.md:112` / `:148` | 同上（v1 的记录） |
| `docs/提示词-S14-一碗光.md:63,701` | 「仓库里**没有** drei / postprocessing / gsap / framer-motion / animejs」 |
| `apps/web/package.json:25,40`（实测） | `@gsap/react: ^2.1.2`、`gsap: ^3.15.0` **已在 dependencies** |
| `pnpm-lock.yaml:151,196,2597`（实测） | gsap 与 @gsap/react 均已进 lockfile |
| 全仓 `src` grep（实测） | **零处** `from 'gsap'` —— 装了但一行没用 |

两条禁令的**原始理由已经失效**：

1. 「lockfile 锁死，`pnpm install` 无法同步」——现在 `gsap@3.15.0` 与 `@gsap/react@2.1.2`
   都已在 `pnpm-lock.yaml` 里，lockfile 已经同步过了，这条理由不成立。
2. 「`motion` 依赖零引用」——`motion` 仍在（`pnpm-lock.yaml` 有 `motion: 12.43.0`），
   但那是**另一件事**；GSAP 不是 motion 的替代品，二者禁令当初是被同一句话顺带写的。

**因此本文的定位是**：不推翻禁令，而是把「要不要解禁、解禁到什么程度」变成
**可用数字裁决的决策**（见 §5 包体积账）。在 Lead 明确改口之前，
本文所有方案都按「**只允许 dynamic 懒加载、零首屏增量**」的最保守档位给出。

> ⚠️ 需要另行修改（本次任务限定只写本文一个文件，故未动）：
> `docs/effects-manifest.md §2` 的 motion 行、`docs/视觉升级方案-v2.md §3.3 / §8` 的两条禁令。
> 建议 Lead 在决策后用一次 commit 统一措辞，否则下一个人会照旧文档拒绝 GSAP。

---

## 1. 技能包地图

### 1.1 八个 skill 各自负责什么

| skill | 一句话职责 | 体量（`SKILL.md`） | 什么时候加载 |
| --- | --- | --- | --- |
| `gsap-core` | 引擎本体：`to/from/fromTo/set`、ease、stagger、`autoAlpha`、变换别名、`gsap.matchMedia()` | 14.8 KB | **永远第一个**。任何 tween 都从这里出发 |
| `gsap-timeline` | 多步编排：`position` 参数、labels、嵌套、播放控制 | 4.4 KB | 有 ≥2 个动作需要按顺序/并行时 |
| `gsap-scrolltrigger` | 滚动驱动：`trigger/start/end`、`scrub`、`pin`、`batch`、refresh/cleanup | 18.4 KB | 一旦动效与滚动位置挂钩 |
| `gsap-plugins` | 插件册：注册方式 + 20 个插件的 API 与坑 | 21.6 KB | 需要 core 之外的能力时（FLIP / 文字拆分 / SVG 描边…） |
| `gsap-utils` | 纯函数工具箱：`clamp/mapRange/normalize/interpolate/snap/wrap/pipe/toArray` | 12.1 KB | 要做数值映射、节流、网格吸附时 |
| `gsap-react` | React 集成：`useGSAP` + `scope` + `contextSafe` + SSR | 6.6 KB | **本项目必读**，所有组件级动效 |
| `gsap-performance` | 性能铁律：只动 transform/opacity、`will-change`、批量读写、`quickTo` | 4.1 KB | 写完之后的自查，以及评审 |
| `gsap-frameworks` | Vue/Svelte/Nuxt 的生命周期与清理 | 10.6 KB | **本项目用不到**（React 走 `gsap-react`）；但其「Mount 建 / Unmount 杀」的表格与 React 同构，可作交叉校验 |

### 1.2 调用顺序（来自 `llms.txt` + 各 SKILL.md 的 “Related skills”）

各 SKILL.md 的 “Related skills” 段给出了一张有向图，依赖关系是**从具体到基础**：

```
gsap-core  ──┬─→ gsap-timeline ──┬─→ gsap-scrolltrigger ──→ gsap-plugins(ScrollSmoother/ScrollTo)
             │                    │
             ├─→ gsap-react ──────┘
             ├─→ gsap-plugins
             ├─→ gsap-utils
             └─→ gsap-performance
```

**实际加载顺序建议（本项目）**：

1. `gsap-core`（tween 心智模型 + `matchMedia`）
2. `gsap-react`（怎么在 Next 16 里安全地跑起来 —— 这是最容易踩坑的一环）
3. `gsap-timeline`（只有真需要编排时才读；本项目大量场景不需要）
4. `gsap-scrolltrigger`（**最后再考虑**，见 §2.3 的否决理由）
5. `gsap-performance`（收尾自查，逐条过）
6. `gsap-plugins` / `gsap-utils`：按需查表，不要通读

`gsap-frameworks` 可以直接跳过。它对 React 只说一句「用 gsap-react」。

### 1.3 三条贯穿全部 skill 的元规则

这三条在每个 SKILL.md 里都以不同措辞重复出现，是本技能包真正的「宪法」：

1. **作用域**：选择器字符串必须带 scope（`useGSAP(..., { scope })` / `gsap.context(fn, scope)`），
   否则 `.box` 会打到组件外面去。
2. **清理**：`useGSAP` 自动 revert；手写 `useEffect` 必须 `return () => ctx.revert()`。
3. **降级**：`prefers-reduced-motion` 用 `gsap.matchMedia()` 处理，动画停掉或时长归零。

---

## 2. 本项目该用 / 不该用 GSAP 的判据

### 2.1 判据（不是拍脑袋，是 `gsap-core` 自己给的清单 + 本项目约束）

`gsap-core` 明确列出「什么时候该用 GSAP 而不是 CSS」：
timeline 编排、运行时控制（pause/reverse/seek）、复杂缓动、滚动驱动、JS 计算出来的动态值。

反过来，本项目的硬约束会**再筛掉一半**：

| 判据 | 满足则 GSAP 有价值 | 本项目额外约束 |
| --- | --- | --- |
| 需要**中断/反向/seek** | ✅ 这是 CSS 动画做不到的（CSS 只能整段重播） | 无 |
| 需要**多元素按时间轴编排** | ✅ 手写 `setTimeout` 链条会失控 | 无 |
| 需要**运行时才知道的数值** | ✅ 如「从当前值滚到新值」 | 无 |
| 只是**一次性进场淡入** | ❌ CSS `@keyframes` 零 JS 更划算 | 首屏预算 262 KB |
| 只是**hover / focus 过渡** | ❌ CSS `transition` 完胜 | 无 |
| 滚动驱动 | ⚠️ 本项目**已有 CSS 原生方案**，见 §2.3 | 必须停帧 / 无常驻 rAF |
| 需要 WebGL | ❌ 归 `packages/three`，与 GSAP 无关 | 一页一个 WebGL 上下文 |

### 2.2 值得迁移的（按性价比排序）

#### ✅ 第 1 名：`CountUp` —— `apps/web/src/features/dashboard/activity-rings.tsx:118`

这是全仓**唯一一处手写 rAF 数字滚动**，也是 GSAP 收益最明确的地方。看现状：

```ts
// activity-rings.tsx:127-139（现状）
let raf = 0;
let start: number | null = null;
const tick = (t: number) => {
  if (start == null) start = t;
  const p = Math.min(1, (t - start) / duration);
  const eased = 1 - Math.pow(1 - p, 3);      // ← 手写 easeOutCubic
  setDisplay(Math.round(from + (value - from) * eased));
  if (p < 1) raf = requestAnimationFrame(tick);
};
```

**为什么值得迁**：它每帧 `setDisplay()` → **每帧触发一次 React 重渲染**（60fps × 1.1s ≈ 66 次渲染）。
GSAP 直接写 DOM 文本，不经过 React 调和。这不是「代码好看」的问题，是**实打实的性能问题**。

**收益**：`value` 变化时（今日热量结余变动）可以平滑地从当前值滚到新值，而现状是**从 0 重新滚**
（`const from = 0` 写死）—— 这是个已存在的行为缺陷。

**代价**：`gsap.core` 27.0 KB gzip（实测）。若这个组件在首屏（首页 `/` 确实在），
这 27 KB **必须计入 262 KB**。裁决见 §5.3。

#### ✅ 第 2 名：`ActivityRings` 的入场 —— 同文件 `:45-58`

现状是「双 rAF 等一帧 → 改 state → 触发 CSS transition」，配合 `:99-101` 的
`transition: stroke-dashoffset 1100ms ... ${i * STAGGER_MS}ms`。

**为什么值得迁**：`stroke-dashoffset` 的错峰是靠**在每个元素上写死 CSS 延迟**实现的。
一旦环的数量变化（营养素 3 环 / 活动 3 环 / 未来 4 环），延迟是硬编码的，没法动态算。
GSAP 的 `stagger` 能按实际元素数量自动分布 —— 这正是 `gsap-performance` 说的
「用 stagger 而不是手写一堆 delay」。

**但也可以不迁**：它现在是**零 JS**、一次性、只动 `stroke-dashoffset`（合成友好）。
迁移动机只有「元素数量会动态变」+「要和 CountUp 共用同一条时间轴」。
**结论：与 CountUp 绑定决策 —— 如果 CountUp 上了 GSAP，就一起迁（省一条时间轴）；否则不动。**

#### ⚠️ 第 3 名：`Reveal` / `RevealGroup` —— `packages/ui/src/motion.tsx`

**结论：不迁。** 这是本文档最重要的一条否定意见。

理由（`motion.tsx` 的注释其实已经论证过了，我复核确认成立）：

- 它已经是 **1 个 IntersectionObserver + 纯 CSS 过渡**，滚动时**零监听、零 rAF**。
- 它的降级做得比 GSAP 方案更稳：`.reveal` 的初始态被包在
  `@media (scripting: enabled) and (prefers-reduced-motion: no-preference)` 里
  （`globals.css:668`）——**JS 没跑、reduced-motion 时元素初始就是可见的**。
  换成 GSAP `gsap.from({autoAlpha:0})` 反而要自己再写一遍这套 `immediateRender` 兜底，
  写漏了就是「JS 挂了 → 内容永久不可见」。
- 换成 ScrollTrigger 会引入 **17.2 KB gzip（实测）+ 一套滚动监听**，换来的能力
  （scrub、反向播放）在这个场景**用不到**。

**唯一可以动的**：`motion.tsx:36` 的 `delay` 属性现在是逐元素手填的
（`--reveal-delay`），如果哪天需要「一组子元素自动错帧」，
`RevealGroup`（`:94`，目前 **0 处引用**，实测）已经实现了 —— 用它，不要上 GSAP。

#### ❌ 明确不迁的清单

| 现状 | 位置 | 为什么不迁 |
| --- | --- | --- |
| `.route-enter` 路由进场 | `app/(app)/template.tsx` + `globals.css:641` | 纯 CSS、零 JS、每次导航重挂载即播。GSAP 要额外挂 `useGSAP` + 监听 pathname，收益为负 |
| `.blur-fade-in` / `.shimmer-btn` | `globals.css:518,536`；用在 `(auth)/layout.tsx:28`、`auth-form.tsx:112` | 纯 CSS；且 `.blur-fade-in` 动 `filter: blur` —— **换成 GSAP 只会更贵**（GSAP 动 filter 同样是逐帧重绘） |
| `.hr-beat` / `.breathe` / `.stage-breathe` | `globals.css:570,598,764` | 无限循环小元素动画，CSS 合成层成本最低。GSAP 版本要常驻 ticker，**违反「不允许常驻 rAF」** |
| `scroll-progress` / `scroll-hero` | `globals.css:843-869`，用在 `app-header.tsx:87`、`(app)/page.tsx:258` | **已是 CSS 原生 scroll-driven**（`animation-timeline: scroll(root)`）。这是比 ScrollTrigger **更优**的方案：浏览器原生、零 JS、零监听。见 §2.3 |
| hover 抬起 `.lift` / `.surface` | `globals.css:350-356,431` | 单属性过渡，CSS 完胜 |

### 2.3 ScrollTrigger 在本项目怎么用才不踩坑

**先说结论：本项目绝大多数场景不该用 ScrollTrigger，因为已经有更便宜的方案在跑。**

`globals.css:836-870` 已经在用 **CSS Scroll-Driven Animations**
（`animation-timeline: scroll(root)` + `@supports` 包裹），这是 2026 年的正解：

| 维度 | CSS scroll-driven（现状） | ScrollTrigger |
| --- | --- | --- |
| JS 成本 | **0 KB** | +17.2 KB gzip（实测） |
| 常驻 rAF | **无**（浏览器合成线程驱动） | ticker 常驻（虽然会 `autoSleep`，见 §6.4） |
| 滚动监听 | 无 | 全局 scroll/resize/touch 一堆监听 |
| 支持度 | Chrome 115+ / Safari 26+，**不支持时自动降级为静态**（`@supports` 天然兜底） | 全绿 |
| 能力 | 只能做「进度 → 样式」的线性映射 | scrub/pin/snap/batch/回调 |

**所以判据是**：

- ✅ 用 CSS `animation-timeline`：**纯进度映射**（进度条、hero 下沉淡化）—— 现状就是对的，别动。
- ✅ 用 ScrollTrigger：需要**离散事件回调**（进入视口做某事）、**pin 住一段**、**snap 到格点**、
  或需要**程序化 seek**（如「点导航跳到第 3 屏」）。
  本项目里符合的是：`/stats`、`/body` 这类长页面的「章节化叙事」——**但目前没有这个需求**。

**如果确实要上 ScrollTrigger，双形态（移动优先 PWA + 桌面）的四个具体坑**：

1. **移动端地址栏伸缩会疯狂触发 resize → refresh**。
   桌面浏览器没有这个问题，移动端每次上下滑都会触发。**必须设**
   `ScrollTrigger.config({ ignoreMobileResize: true })`。
   实测依据：`ScrollTrigger.js:397` 的判断式里，
   `_ignoreMobileResize` 为真时只在「宽度变了，或高度变化超过 25%」才 refresh ——
   正好过滤掉地址栏那几十像素。
2. **refresh 的 debounce 是 200 ms，不是 0**。实测：`ScrollTrigger.js:2135`
   `_resizeDelay = gsap.delayedCall(0.2, _refreshAll).pause()`。
   所以不要自己再叠一层 debounce，会变成 400ms 的迟钝。
3. **PWA 冷启动 / 从后台恢复时布局已变，必须手动 `ScrollTrigger.refresh()`**。
   `visibilitychange` 那套自动刷新只覆盖「文档可见性」，
   不覆盖「PWA 从内存快照恢复、字体已换、图片已定尺寸」这几种情况。
4. **一个页面里 ScrollTrigger 的创建顺序必须是从上到下**，
   否则 pin 的占位会把后面的 start/end 全算错（`refreshPriority` 兜底，见 §6.3）。

还有一条本项目专属的：**别在 `calm` 档建 ScrollTrigger**。
`packages/three/src/richness.ts:56` 的 `resolveRichness()` 已经裁定 calm，
calm 的含义是「不动的静态构图」—— 建了 ScrollTrigger 再 revert 是浪费，
建了不 revert 就直接违反了 reduced-motion 契约。

---

## 3. Next.js 16 + React 19 落地范式

### 3.1 五个必须知道的机制（都是我实测确认过的，不是文档转述）

#### ① GSAP 在 SSR 下**不会崩**，但**插件不会生效**

在纯 Node 环境（`typeof window === 'undefined'`）实测：

| 操作 | 结果 |
| --- | --- |
| `import { gsap } from 'gsap'` | ✅ 成功，version 3.15.0 |
| `gsap.to({v:0}, {v:1})` （纯对象） | ✅ 成功 |
| `gsap.utils.clamp/mapRange/normalize/wrap` | ✅ 全部正确（100 / 250 / 0.5 / 10） |
| `gsap.context(() => {})` + `revert()` | ✅ 成功 |
| `gsap.registerPlugin(ScrollTrigger)` | ⚠️ **不抛错，但也什么都没做** |
| 之后 `ScrollTrigger.create(...)` | ❌ `_context is not a function`，同时 stderr 打印 `Please gsap.registerPlugin(ScrollTrigger)` |
| `gsap.matchMedia()` | ✅ 可创建 |
| `gsap.matchMedia().add("(min-width:800px)", fn)` | ❌ `Cannot read properties of undefined (reading 'matchMedia')`（没有 `window`） |
| `gsap.to(".box", ...)` （选择器字符串） | ❌ `Cannot read properties of undefined (reading 'querySelectorAll')` |

**机制**（读源码确认）：`gsap-core.js:1043-1055` 的 `_createPlugin` 里，
只有当 `_windowExists() || config.headless` 为真才真正初始化插件，
否则把插件 **push 进 `_registerPluginQueue`**（`:1052`），等 `ticker.wake()` 时再补（`:1333`）。
在 Node 里 ticker 永远不 wake，所以插件永远停在队列里。

实测各插件的 `headless` 标记：

| 插件 | `headless: true`？ |
| --- | --- |
| `CustomEase` | ✅ 是（SSR 下 `CustomEase.create()` 实测可用） |
| `PixiPlugin` | ✅ 是 |
| **`ScrollTrigger` / `SplitText` / `Flip` / `DrawSVG` / `Observer` / 其余全部** | ❌ 否 |

**结论**：SSR 期间**不要调用** `registerPlugin` 之外的任何插件 API，也不要写选择器字符串。
本项目的 `page.tsx` 全是 Server Component，天然不会执行这些 —— 但**任何在模块顶层
写 `gsap.to('.x')` 的 `'use client'` 文件，在 SSR 期间依然会被 Node 执行**，
所以这条必须守住。

#### ② `useGSAP` 不是 `useEffect`，是 `useLayoutEffect` + `gsap.context`

读 `@gsap/react@2.1.2` 源码（`node_modules/@gsap/react/src/index.js`）确认：

```js
let useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;
// ...
const context = useRef(_gsap.context(() => {}, scope))   // ← 首次渲染就建 context
```

含义：动画在 **layout 阶段**（浏览器绘制前）创建，所以不会有「先闪一下再动」。
副作用是：**它会在 SSR 阶段被 `useEffect` 顶替，且 `gsap.context(...)` 在
`useRef` 的初始化参数里就被调用了**。所以 `scope` 必须是**首帧就存在**的 ref，
不能是条件渲染出来的元素。

#### ③ `matchMedia` 在 `useGSAP` 内部会**自动被 revert**

`gsap-core.js:4049`：`MatchMedia` 构造函数里 `_context && _context.data.push(this)`。
`Context.kill(revert)`（`:3996-4008`）遍历 `data`，非 Tween/Timeline 且有 `.revert` 的就调它。
`MatchMedia.revert` → `kill` → 每个子 context `kill(revert, true)`。

**所以**：`useGSAP(() => { const mm = gsap.matchMedia(); mm.add(...) }, { scope })`
在组件卸载时会自动清理，**你不需要手动 `mm.revert()`**。
（但 `gsap-core` SKILL.md 提醒：**不要在 matchMedia 里再嵌 `gsap.context()`**，
matchMedia 内部已经建了 context。）

#### ④ `scope` 支持 ref 对象本身（不用 `.current`）

`gsap-core.js:676`：`var el = value.current || value.nativeElement || value;`
所以 `{ scope: containerRef }` 和 `{ scope: containerRef.current }` 等价，
**传 ref 对象**（前者）更安全 —— 后者在首帧可能是 `null`。

#### ⑤ 动态 import 控包体的正确姿势

`gsap` 的 `package.json` 有 `"sideEffects": false`（实测），所以 tree-shaking 是可靠的。
但**插件必须在客户端注册**，所以「懒加载插件」只能这么写：

```ts
// 在 useEffect / useGSAP 里（此时一定在客户端）
const { ScrollTrigger } = await import('gsap/ScrollTrigger');
gsap.registerPlugin(ScrollTrigger);
```

⚠️ **`gsap` 本体不要 lazy import**。原因：`@gsap/react` 的 `useGSAP` 在
`import` 阶段就 `import gsap from "gsap"` 了（源码第 14 行），
你把 `gsap` 藏进动态 import 也**照样会进 bundle**，只是多了一层 await。
**要省包体，唯一有效的做法是「这个组件本身用 `next/dynamic` 懒加载」**。

### 3.2 可直接粘贴的模板 A：客户端组件 + useGSAP + scope + reduced-motion

```tsx
// apps/web/src/features/<feature>/<name>-motion.tsx
'use client';

/**
 * <一句话说清这个动效的语义>
 *
 * 四要素登记（docs/effects-manifest.md §19.1④）：
 *   挂载点  ：<哪个页面的哪块>
 *   数据语义：<动效对应哪个真实数据；没有就写"无（纯氛围层）">
 *   代价    ：<几个 tween / 是否常驻>
 *   降级替身：calm / reduced-motion → <静态构图是什么>
 */

import * as React from 'react';
import { useGSAP } from '@gsap/react';
import { gsap } from 'gsap';

// 只注册一次（模块作用域天然只执行一次）；useGSAP 本身也要注册
gsap.registerPlugin(useGSAP);

export interface NumberRollProps {
  /** 目标值（变化时从当前值滚到新值，而不是从 0 重来） */
  value: number;
  /** 时长（秒），默认 0.9 */
  duration?: number;
  className?: string;
}

export function NumberRoll({ value, duration = 0.9, className }: NumberRollProps) {
  const scope = React.useRef<HTMLSpanElement>(null);
  const numberRef = React.useRef<HTMLSpanElement>(null);
  // 用 ref 存"当前显示值"，避免把它塞进依赖数组导致每帧重跑 effect
  const shown = React.useRef(value);

  useGSAP(
    () => {
      const el = numberRef.current;
      if (!el) return;

      // gsap.matchMedia() 负责"环境级"条件（视口 / 系统偏好），
      // 它会在条件不再匹配时自动 revert 本次创建的所有动画。
      const mm = gsap.matchMedia();

      mm.add(
        {
          reduceMotion: '(prefers-reduced-motion: reduce)',
          isDesktop: '(min-width: 800px)',
        },
        (context) => {
          const { reduceMotion } = context.conditions as {
            reduceMotion: boolean;
            isDesktop: boolean;
          };

          // reduced-motion：直接落终值，一帧都不动
          if (reduceMotion) {
            shown.current = value;
            el.textContent = String(Math.round(value));
            return;
          }

          // 正常路径：从"上一次显示的值"滚到新值
          const proxy = { v: shown.current };
          const tween = gsap.to(proxy, {
            v: value,
            duration,
            ease: 'power2.out', // 等价 CSS cubic-bezier(0.22,1,0.36,1) 的观感
            onUpdate: () => {
              el.textContent = String(Math.round(proxy.v));
              shown.current = proxy.v;
            },
            onComplete: () => {
              // 收敛后把精确终值写死，避免浮点误差
              el.textContent = String(Math.round(value));
              shown.current = value;
            },
          });

          // 返回 tween 不是必须的；matchMedia 会通过 context 自动回收。
          // 但显式返回能让"条件切换"时立刻停掉，语义更清楚。
          return () => tween.kill();
        },
      );

      // 不需要 mm.revert()：它建在 useGSAP 的 context 里，卸载时自动 revert
      // （见 gsap-core.js:4049 —— MatchMedia 构造时会 push 进 _context.data）
    },
    { scope, dependencies: [value, duration] },
  );

  return (
    <span ref={scope} className={className}>
      <span
        ref={numberRef}
        // 无障碍：读屏读的是稳定的终值，不是滚动中的中间值
        aria-label={String(Math.round(value))}
        // tabular-nums 防止数字宽度变化引起抖动
        style={{ fontVariantNumeric: 'tabular-nums' }}
      >
        {Math.round(value)}
      </span>
    </span>
  );
}
```

**这个模板里每个决定的理由**：

| 写法 | 为什么 |
| --- | --- |
| `gsap.registerPlugin(useGSAP)` 在模块顶层 | `gsap-plugins` 明确要求「register once at app level，不要放在每次渲染都跑的组件体里」 |
| `dependencies: [value, duration]` | 值变化要重播；`revertOnUpdate` 默认 false，所以旧的 tween 不会被强杀 —— 配合 `onUpdate` 里读 `shown.current` 实现「从当前值继续」 |
| `aria-label` 放终值 | 否则读屏可能读到一个中间态数字。本项目 axe 必须 0 违规 |
| `return () => tween.kill()` | 条件切换时立即停，不留悬挂 tween |
| **没有** `mm.revert()` | 依赖 useGSAP 的 context 自动回收，手写反而可能重复 revert |

### 3.3 可直接粘贴的模板 B：动态 import 控包体（护住 262 KB）

这是本项目**必须**用的形态 —— 照抄仓库里已经验证过的 `ai-core-card.tsx:31` 模式：

```tsx
// apps/web/src/features/<feature>/<name>-card.tsx
'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';

/**
 * 宿主组件：只做「定档 + 懒加载」，不含任何动效实现。
 *
 * 为什么这样分：GSAP 的 core 是 27.0 KB gzip（实测）。
 * 把它放进宿主组件 = 直接进首屏；放进被 dynamic 的组件 = 只在需要时下载。
 * 这正是 effects-manifest §3.7「calm 档连 chunk 都不下载」的同一套做法。
 */

/** 真正的动效实现：只有非 calm 档才会被渲染 → 才会下载 gsap */
const HeavyMotion = dynamic(() => import('./number-roll.js').then((m) => m.NumberRoll), {
  ssr: false, // 硬要求：动效依赖 DOM，SSR 阶段无意义（也避免 layout 阶段闪烁）
  loading: () => (
    // 占位必须与最终形态同高，否则会跳版（本仓库 .stage-skeleton 的思路）
    <span className="inline-block h-[1em] w-[3ch] animate-pulse rounded-sm bg-line" aria-hidden />
  ),
});

export interface NumberRollCardProps {
  value: number;
  /** 由调用方传入的档位（来自 resolveRichness，见 §4） */
  tier: 'full' | 'standard' | 'calm';
  className?: string;
}

export function NumberRollCard({ value, tier, className }: NumberRollCardProps) {
  // calm 档：不下载 chunk，直接给静态终值（"少的是动效，不是信息"）
  if (tier === 'calm') {
    return (
      <span className={className} style={{ fontVariantNumeric: 'tabular-nums' }}>
        {Math.round(value)}
      </span>
    );
  }

  return <HeavyMotion value={value} className={className} />;
}
```

> **注意**：`number-roll.js` 里必须有 `'use client'` 且 `export function NumberRoll`。
> 若目标文件是 `.tsx`，`import('./number-roll')` 不带扩展名即可（Next 解析）。
> 本仓库源码内部相对导入带 `.ts/.tsx` 后缀是给 `node --test` 用的，
> 但 `next/dynamic` 的 import 路径走 bundler 解析，**不带后缀更稳**。

### 3.4 SSR 三条红线（违反即白屏或水合不一致）

1. **不要在模块顶层调用任何插件 API**。
   `registerPlugin` 可以（它在 Node 下会静默排队，实测不抛错），
   但 `ScrollTrigger.create()` / `SplitText.create()` 绝对不行。
2. **不要在服务端组件里 import 任何动效模块**。
   本仓库 38 个 `page.tsx` 中 **37 个是 Server Component**，只有 `(app)/band/page.tsx`
   一个带 `'use client'`（实测：另有 1 个 `template.tsx`、74 个 `'use client'` 文件）。
3. **首帧不要依赖 JS 才能看见内容**。
   本仓库 `.reveal` 已经做对了（初始可见，JS 只负责加 `.is-in`）。
   任何 GSAP 方案都要保持这个性质：**`gsap.from()` 的初始态会把元素变不可见**，
   必须配 `immediateRender: false` + CSS 兜底，或者干脆用 `gsap.to()` 从显式初值开始。

---

## 4. reduced-motion 与项目 calm 档的统一做法

### 4.1 先认清：本项目已经有**两个**不同维度的开关，不要造第三个

| 开关 | 文件 | 回答的问题 | 生命周期 |
| --- | --- | --- | --- |
| `GraphicsTier` = `high/medium/low/none` | `packages/three/src/capability.ts` | 这台机器**能不能**跑 WebGL | 客户端探测一次（`detectCapability()`） |
| `RichnessTier` = `full/standard/calm` | `packages/three/src/richness.ts:36` | 能跑的话，**华丽到什么程度** | 由 `resolveRichness()` 合成 |
| `prefers-reduced-motion` | 浏览器的媒体查询 | 用户**要不要**动 | **会实时变化**（用户随时可改系统设置） |

`resolveRichness()` 的签名（实测，`richness.ts:41-62`）：

```ts
export interface RichnessInput {
  flagOn: boolean;                    // is3dEnabled()
  tier: GraphicsTier;                 // detectCapability().tier
  reducedMotion?: boolean;            // prefersReducedMotion()
}
export function resolveRichness(input: RichnessInput): RichnessTier
// 任一不过 → 'calm'（flag 关 / tier 是 none|low / reducedMotion）
```

### 4.2 GSAP 侧的正确接法：matchMedia 只负责「会变的环境」，定档仍归 `resolveRichness`

**核心原则：不要在 GSAP 里再写一遍 `if (reducedMotion) ...`，
而是把 matchMedia 的结果喂回 `resolveRichness()`，让定档函数保持唯一。**

```tsx
// apps/web/src/features/<feature>/gsap-tier.ts  （纯逻辑，可单测）
import { resolveRichness, type RichnessTier } from '@ash/three';

export interface GsapTierInput {
  /** 来自 gsap.matchMedia() 的 context.conditions.reduceMotion */
  reduceMotion: boolean;
  /** 来自 detectCapability()，只探测一次 */
  capabilityTier: 'high' | 'medium' | 'low' | 'none';
  /** 来自 is3dEnabled() */
  flagOn: boolean;
}

/**
 * 动效档位 = 项目定档函数的**唯一出口**。
 *
 * 为什么不让 GSAP 自己判：effects-manifest §0 写死「定档函数只有一份」。
 * 如果 GSAP 组件里再写一个 `if (reduceMotion) return`，
 * 就会出现"3D 已降级为 calm，但 DOM 动效还在跑"的矛盾状态。
 */
export function resolveGsapTier(input: GsapTierInput): RichnessTier {
  return resolveRichness({
    flagOn: input.flagOn,
    tier: input.capabilityTier,
    reducedMotion: input.reduceMotion,
  });
}
```

然后在组件里：

```tsx
useGSAP(
  () => {
    const mm = gsap.matchMedia();

    mm.add(
      {
        reduceMotion: '(prefers-reduced-motion: reduce)',
        isDesktop: '(min-width: 800px)',
        isMobile: '(max-width: 799px)',
      },
      (context) => {
        const { reduceMotion, isDesktop } = context.conditions as {
          reduceMotion: boolean;
          isDesktop: boolean;
          isMobile: boolean;
        };

        // ← 关键：不自己写 switch，喂给定档函数
        const tier = resolveGsapTier({
          reduceMotion,
          capabilityTier: capability.tier, // 外层探测一次，传进来
          flagOn: is3dEnabled(),
        });

        if (tier === 'calm') {
          // 静态构图：把元素设成终态，然后什么都不做
          gsap.set(containerRef.current, { clearProps: 'all' });
          return;
        }

        // standard：有限时长，跑完自己停（不申请常驻帧）
        // full：允许循环类动效
        const tl = gsap.timeline({
          defaults: {
            duration: tier === 'full' ? 1.1 : 0.7,
            ease: 'power2.out',
          },
        });
        tl.to('.ring-a', { strokeDashoffset: 0 }, 0)
          .to('.ring-b', { strokeDashoffset: 0 }, tier === 'full' ? 0.12 : 0)
          .to('.ring-c', { strokeDashoffset: 0 }, tier === 'full' ? 0.24 : 0);

        return () => tl.kill();
      },
    );
  },
  { scope: containerRef },
);
```

### 4.3 与现有 CSS 闸门的边界（别打两场仗）

`globals.css:319-328` 有一个**全局** reduced-motion 闸门：

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

**它管不到 GSAP。** GSAP 是直接写内联 `style.transform` 的，不走 CSS transition/animation。
所以：

| 层 | 谁负责降级 |
| --- | --- |
| CSS 动画/过渡 | `globals.css:319` 全局闸门（已生效，无需再管） |
| **GSAP 动画** | **`gsap.matchMedia()` + `resolveRichness()`（本文 §4.2）** |
| WebGL | `packages/three` 的 `resolveRichness()` + `frameloop="demand"` |

**不要**试图用 CSS 的 `!important` 闸门去关 GSAP —— 关不掉，且会造成「以为降级了其实没有」。
这是本项目最容易出的事故：`calm` 档验证时页面看起来静止了，
实际 GSAP ticker 还在跑（只是被 CSS 压在下面看不见）。

### 4.4 验收口径（与项目现有基线对齐）

| 检查项 | 判据 | 怎么做 |
| --- | --- | --- |
| calm 档无 GSAP | DevTools Performance 录制，`requestAnimationFrame` 调用为 0 | 开 `prefers-reduced-motion: reduce` 再录 |
| 收敛后停帧 | 动效结束后 2 秒内无新 rAF 帧 | Performance 面板看帧轨道 |
| chunk 未下载 | Network 里没有 `gsap` 相关 chunk | calm 档 + 首屏，看 Network |
| axe = 0 | 与现状一致（`effects-manifest §5` 基线 violations = 0） | 画布类仍要 `role="img" + aria-label` |

---

## 5. 包体积账（全部实测）

### 5.1 测量方法（可复现）

```
工具：esbuild 0.25.12（仓库 node_modules/.pnpm 里现成的）+ Node zlib.gzipSync(level: 9)
输入：apps/web/node_modules/gsap@3.15.0
方式：每个插件单独 entry → bundle + minify + format:esm → 对产物 gzip
口径：与 apps/web/scripts/check-bundle.mjs:43 完全一致（level 9 gzip、按 chunk 求和）
```

### 5.2 gsap 本体 + 单插件（实测，esbuild bundle 后 gzip）

| 打包内容 | minified | **gzip** | 相对 core 的增量 |
| --- | --- | --- | --- |
| **`gsap` core（含 CSSPlugin）** | 69.1 KB | **27.0 KB** | — |
| + `ScrollTrigger` | 112.5 KB | **44.2 KB** | **+17.2 KB** |
| + `Observer` | 78.3 KB | 30.7 KB | +3.6 KB |
| + `SplitText` | 76.3 KB | 30.0 KB | +3.0 KB |
| + `Flip` | 93.6 KB | 35.6 KB | +8.6 KB |
| + `DrawSVGPlugin` | 73.1 KB | 28.6 KB | +1.6 KB |
| + `CustomEase` | 76.0 KB | 30.1 KB | +3.1 KB |
| + `ScrollToPlugin` | 72.8 KB | 28.4 KB | +1.3 KB |
| + `ScrollSmoother` | 81.9 KB | 32.0 KB | +4.9 KB |
| + `Draggable` | 104.0 KB | 39.4 KB | +12.4 KB |
| + `MorphSVGPlugin` | 89.5 KB | 35.7 KB | +8.7 KB |
| + `MotionPathPlugin` | 89.9 KB | 35.6 KB | +8.6 KB |
| + `@gsap/react`（`useGSAP`） | 1.3 KB | **0.8 KB** | +0.8 KB |

组合场景（实测）：

| 组合 | gzip |
| --- | --- |
| core + ScrollTrigger + Observer | **44.2 KB**（Observer 被 ScrollTrigger 复用，增量 0） |
| core + ScrollTrigger + SplitText + DrawSVG | **48.9 KB** |
| core + Flip + ScrollTrigger | **52.8 KB** |

> 备注：`Observer` 单独加是 +3.6 KB，但**跟 ScrollTrigger 一起加是 +0**——
> 因为 `ScrollTrigger.js:1` 就 `import { Observer, ... } from "./Observer.js"`（读源码确认）。
> 这是个反直觉的结论：**用了 ScrollTrigger 就白送 Observer**。

另附一份「不打包、直接 gzip dist 里现成 min.js」的对照（口径不同，数字接近，可交叉验证）：

| 文件 | raw | gzip |
| --- | --- | --- |
| `dist/gsap.min.js` | 71.2 KB | 27.7 KB |
| `dist/ScrollTrigger.min.js` | 43.5 KB | 17.6 KB |
| `dist/SplitText.min.js` | 7.6 KB | 3.6 KB |
| `dist/Flip.min.js` | 24.9 KB | 9.5 KB |
| `dist/DrawSVGPlugin.min.js` | 4.2 KB | 2.2 KB |
| `dist/Observer.min.js` | 9.8 KB | 4.2 KB |
| `dist/ScrollSmoother.min.js` | 13.1 KB | 5.4 KB |
| `dist/GSDevTools.min.js` | 60.7 KB | 22.4 KB |

### 5.3 放进 262 KB 预算里算

**基线**：`effects-manifest.md:150` + `README.md:123` 记录首屏 **167.2 KB / 262 KB**，
余量 **94.8 KB**。（说明：本机 `.next` 目录当前只有 turbopack 缓存、
没有 `build-manifest.json`，所以 `check:bundle` 实测输出是
「⚠️ 未找到 build-manifest.json，跳过体积断言」—— 167.2 这个数取自文档记录，非本次实测。）

| 方案 | 首屏 JS | 占预算 | 余量 | 裁决 |
| --- | --- | --- | --- | --- |
| 只加 `gsap` core（进首屏） | 194.2 KB | 74.1% | 67.8 KB | ⚠️ 可行但吃掉 28% 余量 |
| core + ScrollTrigger（进首屏） | 211.4 KB | 80.7% | 50.6 KB | ⚠️ 余量只剩一半，后续任何需求都紧 |
| core + ScrollTrigger + SplitText + DrawSVG | 216.0 KB | 82.4% | 46.0 KB | ❌ 不推荐 |
| core + ScrollTrigger + SplitText + DrawSVG + Flip | 224.6 KB | 85.7% | 37.4 KB | ❌ 危险 |
| **全部走 `next/dynamic`（calm 档不下载）** | **167.2 KB（不变）** | 63.8% | 94.8 KB | ✅ **本项目的正确解** |

### 5.4 首屏准入清单

**可以进首屏（如果确实需要）**：

| 项 | gzip | 理由 |
| --- | --- | --- |
| `gsap` core | 27.0 KB | 唯一"进首屏还说得过去"的项。但**先问：真的需要吗？** |
| `@gsap/react` | 0.8 KB | 只要用 `useGSAP` 就得有它，成本可忽略 |
| `DrawSVGPlugin` | 1.6 KB | 增量极小，若确实要做 SVG 描边动画可接受 |
| `ScrollToPlugin` | 1.3 KB | 同上 |

**必须 dynamic 懒加载**：

| 项 | gzip | 理由 |
| --- | --- | --- |
| `ScrollTrigger` | **+17.2 KB** | 吃掉余量的 18%；且本项目已有 CSS scroll-driven 替代 |
| `Flip` | +8.6 KB | 只在列表/网格重排的页面需要 |
| `SplitText` | +3.0 KB | 只在标题动效需要 |
| `Draggable` + `Inertia` | +12.4 KB | 只在交互页需要 |
| `ScrollSmoother` | +4.9 KB | **本项目应直接否决**（见 §8） |
| `GSDevTools` | 22.4 KB | **绝对不进生产**（`gsap-plugins` 明令） |
| `MorphSVG` / `MotionPath` | +8.7 / +8.6 KB | 只有图标变形/路径跟随才用 |

**推荐的默认策略（写进 review 清单）**：

> 任何 GSAP 相关 import 出现在首屏可达路径上，必须在 PR 描述里给出
> `pnpm --filter @ash/web build && pnpm --filter @ash/web run check:bundle` 的实测数字。
> 没有数字的 PR 不予合并。

---

## 6. 性能铁律（逐条对应本项目场景）

### 6.1 来自 `gsap-performance` 的硬性条目

| # | 铁律（原文要点） | 本项目对应场景 | 具体做法 |
| --- | --- | --- | --- |
| P1 | 只动 **transform / opacity**，不动 `width/height/top/left/margin/padding` | 卡片 hover 抬起（`globals.css:350` 的 `.surface` 已经只动 `transform/shadow`） | GSAP 里用 `x/y/scale/rotation`，**永远不要**用 `left/top` 做位移 |
| P2 | `will-change` **只给真正会动的元素**，不要"以防万一"全加上 | 本项目 3D 画布 + 多个常驻 CSS 动画（`.hr-beat`/`.breathe`/`.stage-breathe`）已在消耗合成层 | GSAP 动效**不要**再叠加 `will-change`；一旦 `.hr-beat` 和 GSAP 同时作用于同一元素，合成层会翻倍 |
| P3 | 用 `stagger` 而不是手写一堆 `delay` | `ActivityRings` 现状正是手写 `i * STAGGER_MS`（`:100`） | 迁移后用 `stagger: 0.12` |
| P4 | 高频更新的属性用 `gsap.quickTo()` | **本项目暂无鼠标跟随**；`Spotlight`（`spotlight.tsx`）是手写 rAF + CSS 变量，**且已正确节流到一帧一次** | 若将来做「跟随指针的光斑/3D 视差」，优先 `quickTo` 而不是每帧 `gsap.to` |
| P5 | `scrub` 用小数值（如 `scrub: 1`）降低滚动期工作 | 若上 ScrollTrigger 再考虑 | 但注意 §6.3 的移动端坑 |
| P6 | `pin` 会提升图层；只 pin 必要的 | 本项目**没有 pin 场景** | 不建议为了 pin 而上 ScrollTrigger |
| P7 | 只在布局真变了时 `refresh()`，能 debounce 就 debounce | PWA 从后台恢复、字体加载完成 | 见 §6.3 |
| P8 | 离屏/不可见时 pause 或 kill | 3D 画布已有 `frameloop="demand"` + calm 档不建画布 | GSAP 侧：组件卸载靠 `useGSAP` 自动 revert；**标签页隐藏时**要 `gsap.ticker.sleep()` 或 `document.hidden` 分支 |
| P9 | 清理，别留悬挂 tween / ScrollTrigger | 见 `gsap-react` 的 Do Not | 手写 `useEffect` 必须 `ctx.revert()` |

### 6.2 本项目专属的三条补充铁律

**P10 · 不允许常驻 rAF。**
`effects-manifest.md:111-112` 写死了 `frameloop="demand"` 纪律：动效收敛后必须停帧。
GSAP 的 ticker 有 `autoSleep: 120`（实测 `gsap-core.js:16`），
机制在 `:2683-2692`：每 120 帧检查一次，如果全局时间轴没有活跃子节点
**且 ticker 的监听器少于 2 个**，就 `_ticker.sleep()`。

⚠️ **两个会让它睡不着的情形**（读源码确认，这是最容易踩的坑）：
1. 任何 `gsap.ticker.add(...)` —— 立刻让 `_listeners.length ≥ 2`，**永不 autoSleep**。
2. `ScrollTrigger.normalizeScroll()` 在 iOS 上会 `gsap.ticker.add(_passThrough)`
   （`ScrollTrigger.js:2624`，注释原话就是 “prevent the ticker from sleeping”）。

**所以**：本项目**禁止** `normalizeScroll()`；**禁止**无脑 `ticker.add`；
动效一律「有限时长跑完自停」，或显式 `gsap.ticker.sleep()`。

**P11 · 一页最多一个「帧来源」。**
`effects-manifest.md:115-117` 要求「同帧 rAF ≤1」。
GSAP ticker 也是 rAF。所以：**同一个页面里不要既有 3D 的常驻帧、又有 GSAP 的常驻帧**。
full 档的 3D 场景（相机环绕）已经占用常驻帧 —— 那些页面上的 GSAP 动效必须是一次性的。

**P12 · `stroke-dashoffset` 属于「可接受但要注意」的类目。**
`ActivityRings` 动的是 `stroke-dashoffset`。它**不是** layout 属性（不触发重排），
但也不是纯合成属性（需要重绘 SVG）。对本项目这种小尺寸 SVG 环可以接受。
GSAP 迁移时保持这个属性不变即可（不要改成 `width` 之类）。

### 6.3 ScrollTrigger 的 refresh / cleanup 陷阱（逐条对应）

| 陷阱 | 源码依据（实测） | 本项目应对 |
| --- | --- | --- |
| resize 自动 refresh 有 **200ms** debounce | `ScrollTrigger.js:2135`：`_resizeDelay = gsap.delayedCall(0.2, _refreshAll).pause()` | 不要再自己 debounce；需要立刻刷新就显式 `ScrollTrigger.refresh()` |
| **移动端地址栏伸缩**会误触发 refresh | `:397` 的判断式，`_ignoreMobileResize` 为真时才按「宽度变 或 高度变 >25%」过滤 | **必设** `ScrollTrigger.config({ ignoreMobileResize: true })` |
| `autoRefreshEvents` 可整体关掉某些事件 | `:2179`：`_ignoreResize = (vars.autoRefreshEvents+"").indexOf("resize") === -1` | PWA 场景可考虑只留必要事件 |
| 创建顺序影响 pin 占位 | SKILL.md 的 refreshPriority 条目 | 页面从上到下创建，或显式 `refreshPriority`（第一个 section 数字最小） |
| 动态内容（图片/字体/图表）加载后位置变了但不会自动刷新 | SKILL.md Do Not | 图表（recharts，6 个文件实测用到）渲染完 → `ScrollTrigger.refresh()` |
| SPA 换页后旧 trigger 跑在已卸载元素上 | SKILL.md | React 走 `useGSAP` 自动 revert；**本项目 38 个路由**，这是高频风险 |
| `markers: true` 忘删 | SKILL.md 明令 | 加一条 lint/PR 检查：`grep "markers: true"` 必须为空 |

### 6.4 一条容易被忽略的：`ScrollTrigger` 的全局监听

实测 `ScrollTrigger.js` 在 enable 时会挂这些监听（`:2040,2082,2120,2123,2126,2128,1805,1807`）：
`window wheel` / `document scroll` / `document touchcancel` / `body touchstart` /
`document pointerdown,touchstart,mousedown` / `document pointerup,touchend,mouseup` /
scroller `resize` / scroller `scroll`。

**这些都发生在「只要有一个 ScrollTrigger 存在」时**，与 trigger 数量无关。
对移动端 PWA 来说，`touchstart`/`touchmove` 的被动监听 + 滚动监听会持续占用主线程事件。
这是「17.2 KB + 全局监听」相比 CSS `animation-timeline`（零监听）的真实差距。

---

## 7. 反例清单

### 7.1 官方 8 个 SKILL.md 的 "Do Not" 全量汇总

**`gsap-core`**

- ❌ 能用 transform 别名时去动 layout 属性（`width/height/top/left`）
- ❌ 同一 SVG 元素同时用 `svgOrigin` 和 `transformOrigin`（只有一个生效）
- ❌ 对同一属性叠多个 `from()`/`fromTo()` 时依赖默认 `immediateRender: true`（后来的要设 `false`）
- ❌ 用不存在/拼错的 ease 名
- ❌ 忘了 `gsap.from()` 是以元素**当前状态**为终点，初值会立刻应用

**`gsap-timeline`**

- ❌ 用 `delay` 链式串动画，而不是用 timeline + position 参数
- ❌ 多个子 tween 共享时长/缓动时不传 `defaults`
- ❌ 以为 timeline 构造函数的 `duration` 等于子 tween 的 duration（timeline 时长由子项决定）
- ❌ 把带 ScrollTrigger 的动画嵌套进父 timeline

**`gsap-scrolltrigger`**

- ❌ 把 ScrollTrigger 放在 timeline 的**子 tween** 上（只能放 timeline 或顶层 tween）
- ❌ 布局变化后忘了 `refresh()`（viewport resize 自动处理，动态内容不会）
- ❌ 把 ScrollTrigger 动画嵌套进父 timeline
- ❌ 忘了 `gsap.registerPlugin(ScrollTrigger)`
- ❌ 同一个 trigger 上同时用 `scrub` 和 `toggleActions`（scrub 会赢）
- ❌ `containerAnimation` 场景用了非 `"none"` 的 ease
- ❌ 乱序/异步创建 ScrollTrigger 却不设 `refreshPriority`
- ❌ 生产环境留着 `markers: true`

**`gsap-plugins`**

- ❌ 没 `registerPlugin` 就用插件
- ❌ 把 GSDevTools 或开发期插件发布到生产

**`gsap-utils`**

- ❌ 以为 `mapRange`/`normalize` 处理单位（它们只处理数字，单位用 `getUnit`/`unitize`）
- ❌ 依赖未文档化的行为

**`gsap-react`**

- ❌ 用选择器却不带 scope
- ❌ 用可能匹配到组件外元素的选择器字符串
- ❌ 跳过清理（不 revert context / 不 kill）
- ❌ 在 SSR 期间跑 GSAP 或 ScrollTrigger

**`gsap-performance`**

- ❌ 能用 `x/y/scale` 时去动 `width/height/top/left`
- ❌ 给每个元素都加 `will-change` / `force3D`
- ❌ 不做低端机测试就堆几百个重叠 tween / ScrollTrigger
- ❌ 忽略清理

**`gsap-frameworks`**（本项目不适用，但原则同构）

- ❌ 组件未挂载就建 tween/ScrollTrigger
- ❌ 选择器不带 scope
- ❌ 跳过 `ctx.revert()`
- ❌ 在每次渲染都会跑的组件体里注册插件

### 7.2 本项目最容易犯的 3 条

按「踩中概率 × 后果严重度」排序：

#### 🥇 第 1 名：以为 `calm` 档已经降级了，其实 GSAP 还在跑

**为什么最容易犯**：本项目已有的降级链是围绕 **WebGL** 设计的
（`resolveRichness` → `allowsCanvas` → calm 不建画布）。
`globals.css:319` 的全局 reduced-motion 闸门只关 CSS，**关不掉 GSAP**。

**具体事故形态**：开发时开 `prefers-reduced-motion: reduce` 验证，页面看起来静止，
于是判定「降级通过」。实际上 ticker 仍在跑，在 3D 已停帧的页面上**独占了 rAF**，
中端安卓上表现为掉电/发热 —— 而这正是 `effects-manifest §19.1③` 要防的事。

**防线**：
1. 组件里**只允许**通过 `resolveGsapTier()`（§4.2）决定要不要动，禁止手写 `if (reducedMotion) return`。
2. 验收时用 DevTools Performance 数 rAF 帧，**不看肉眼**。
3. `calm` 分支必须**连 chunk 都不下载**（照抄 `ai-core-card.tsx:64` 的 calm 早返回）。

#### 🥈 第 2 名：把 GSAP 静态 import 进首页，悄悄吃掉 27 KB

**为什么最容易犯**：`gsap` 已经在 `package.json` 里了，
`import { gsap } from 'gsap'` 写起来毫无摩擦，
而且 **`gsap` 的 `sideEffects: false` 只保证 tree-shaking，不阻止它进首屏**。
首页 `(app)/page.tsx` 是 Server Component，但 `Reveal`/`CountUp` 在 `'use client'` 叶子里 ——
一个不小心 `import` 就落进首屏 chunk。

**具体事故形态**：本地 `next dev` 无感，CI 的 `check-bundle` 报
「✗ 首屏 JS 超出预算」，但没人知道是哪个改动引入的（该脚本只报总量，不报 diff）。

**防线**：
1. 首屏路径上的 GSAP 一律走 §3.3 的 `next/dynamic` + calm 早返回。
2. PR 必须贴 `check:bundle` 的实测数字（§5.4 已写成规则）。
3. **记账**：core 27.0 KB = 余量的 28.5%。任何"就加一点点"的说法都要先看这个百分比。

#### 🥉 第 3 名：`useEffect` 里裸用 `gsap.to`，换页后 tween 打在不存在的节点上

**为什么最容易犯**：本仓库有 **38 个路由**（实测），全部走 App Router 客户端导航。
而 `Reveal`/`Spotlight` 的现有写法是「`useEffect` + 手动 `return cleanup`」——
这个模式**已经在仓库里存在**（`motion.tsx:40-67`、`spotlight.tsx:48-77`），
新人照着抄到 GSAP 上就会漏掉 `ctx.revert()`。

**具体事故形态**：控制台报 `Cannot read properties of null`，
或者更糟 —— 上一个页面的 tween 还在跑，把新页面的同名 class 元素一起动了
（因为选择器没 scope）。

**防线**：
1. 一律用 `useGSAP({ scope })`，不要手写 `useEffect`。
2. 确实需要 `useEffect`（比如依赖 `pathname`）时，**必须** `const ctx = gsap.context(...); return () => ctx.revert()`。
3. 事件回调里创建的 tween **必须**包 `contextSafe`（`gsap-react` 的 `badRef/goodRef` 例子就是照抄模板）。

---

## 8. 插件清单与本项目相关性

> **前置事实**（`gsap-plugins:15-20` + `llms.txt:5`）：GSAP 自 Webflow 收购后
> **全部插件免费，含商用**。不需要 Club 会员、不需要 `.npmrc` auth token、
> 不需要私有 registry。`npm install gsap` 装完所有插件都在，
> 按 `gsap/SplitText` 这样的路径 import 即可。**本文所有性能/体积结论与授权无关。**

### 8.1 逐个评估

| 插件 | gzip 增量（实测） | 本项目用得上吗 | 理由 |
| --- | --- | --- | --- |
| **ScrollTrigger** | +17.2 KB | ⚠️ **目前用不上，未来有条件** | 已有 CSS `animation-timeline` 覆盖「进度映射」场景（§2.3）。只有出现「pin 住一段」「snap 到格点」「离散进视口回调」才值得。**不要为了"有滚动动画"而上它** |
| **Observer** | +3.6 KB（配 ST 则 +0） | ❌ 用不上 | 本项目需要手势的地方是 3D 拖拽（`packages/three` 已有自己的 pointer 处理）。引入会形成第二套手势层 |
| **SplitText** | +3.0 KB | ❌ 用不上 | 见 §8.2 专项。中文字体 + 逐字拆分的成本远高于英文；且必然引入 `aria` 处理负担 |
| **Flip** | +8.6 KB | ⚠️ **有真需求，但先别上** | 见 §8.2 专项 |
| **ScrollSmoother** | +4.9 KB | ❌ **应明确否决** | 见 §8.2 专项 |
| **DrawSVG** | +1.6 KB | ✅ **最有价值的一个** | 见 §8.2 专项 |
| **ScrollToPlugin** | +1.3 KB | ⚠️ 视情况 | 本项目锚点跳转目前用原生 `scroll-behavior: smooth`（`globals.css:326` 在 reduced-motion 下设 `auto`）。**原生方案已经够用**；除非需要「滚到带偏移的固定 header 下方」这种精细控制 |
| **CustomEase** | +3.1 KB | ⚠️ 视情况 | 本项目的缓动令牌（`globals.css:147-150`）都是标准 cubic-bezier，GSAP 内置 ease 能近似（见 §8.3 映射表）。只有当需要「长尾电影感」的精确复刻时才值得（`--ease-cinema` = `cubic-bezier(0.16,1,0.3,1)`，`CustomEase.create("cinema", "0.16,1,0.3,1")` 可 1:1 复刻） |
| **Draggable** | +12.4 KB | ⚠️ 有场景但太重 | 3D 配重台的拖拽已在 `packages/three` 内实现。DOM 侧没有拖拽需求。**+12.4 KB 换不来什么** |
| **InertiaPlugin** | +3.2（配 Draggable 时部分复用） | ❌ | 依赖 Draggable |
| **MorphSVG** | +8.7 KB | ❌ | 本项目图标用 `lucide-react`，没有形状变形需求 |
| **MotionPath** | +8.6 KB | ❌ | 轨迹展示是 3D 飘带（`packages/three` 的 `RouteRibbon`）；DOM 侧无路径跟随 |
| **ScrambleText** | +2.7 KB | ❌ | 与产品调性冲突（健康数据要做「可信」，不做「黑客感」） |
| **TextPlugin** | +1.6 KB | ❌ | 本项目没有打字机需求；且与 `CountUp` 的数字滚动语义冲突 |
| **CustomWiggle / CustomBounce** | +1.2 / +1.1 KB | ❌ | 「弹性」语义在本项目用 `--ease-spring`（`cubic-bezier(0.34,1.56,0.64,1)`）已经表达 |
| **EasePack** | +1.3 KB | ❌ | 内置 ease 够用 |
| **Physics2D / PhysicsProps** | +1.2 / +1.1 KB | ❌ | 彩纸已经是自研 2D canvas（`dish-celebration.tsx` + `@ash/three` 纯函数），换 GSAP 会破坏「同一套逻辑同时服务 3D 与点菜页」的设计 |
| **GSDevTools** | +22.4 KB | ❌ **绝对不进生产** | 开发期调试用。若要临时用，**不能**留在任何 commit 里 |
| **PixiPlugin / EaselPlugin / CSSRulePlugin** | +2.8 / +2.1 / +0.9 | ❌ | 本项目没有 Pixi/Easel；`CSSRulePlugin` 已过时（现代做法是动 CSS 变量） |
| **MotionPathHelper** | +15.0 KB | ❌ | 开发工具，且本项目无 MotionPath |

### 8.2 五个专项评估

#### SplitText —— ❌ 不建议，理由不是体积

体积只要 +3.0 KB，很便宜。真正的理由是**中文 + 无障碍**：

1. **中文逐字拆分的排版问题**：`SKILL.md` 明确提醒
   「避免 `text-wrap: balance`，会干扰拆分」「拆 chars 要做 `font-kerning: none`」。
   中文字符没有 kerning，但**标点避头尾、字间距（`letter-spacing`）**会被拆散。
   本项目标题用了 `tracking-hero` 这类负字距令牌（`app-header.tsx:105`），
   拆成 `<span>` 后字距会逐字重算，视觉上不连续。
2. **`autoSplit` 与字体的配合**：`autoSplit: true` 会在字体加载完后重新拆分 ——
   本项目的中文字体若非子集化，这个「重排 → 重拆」会造成可见的闪动。
3. **无障碍成本**：`aria: "auto"` 会给拆分元素加 `aria-label` + 子元素 `aria-hidden`。
   本项目 axe 必须 0 违规 —— 这多出来的一层语义结构必须逐个复核，
   而它换来的只是「标题逐字浮现」这种**纯装饰**效果。
4. **与现有 `.digit-rise` 重叠**：`globals.css:789-804` 已经有数字翻牌进场的
   keyframes（`.digit-rise`，**目前 0 处引用**，实测）。
   如果真要做标题级进场，**先用这个已有的零 JS 方案**。

**结论**：本项目要"文字动"的场景，用 `.digit-rise` / `.blur-fade-in` 即可。
SplitText 只在「英文标题 + 需要 mask 逐行揭示」时才划算。

#### Flip —— ⚠️ 这是唯一「有真需求」但「先别上」的

**真需求在哪**：本项目的 `dish-celebration` / 点菜页 `/dishes` 有状态机流转
（`pending → accepted`），列表项会重排。`docs/视觉升级方案-v2.md` 里
E4 提到 recharts 图表，`/nutrition` 有折叠展开（截图 `after-nutrition-expanded.png` 可证）。
这些「同一批元素在两种布局间过渡」正是 FLIP 的经典场景，CSS 做不到。

**为什么先别上**：
1. 现有实现是 CSS 过渡 + 条件渲染，**没有 bug**，只是观感一般。FLIP 是「锦上添花」。
2. **+8.6 KB**，且它**不能通过 calm 早返回省掉**（一旦 import 就进 chunk）。
   要省就得整个组件 dynamic，而那会让「点菜页接单」这个高频交互多一次 chunk 请求。
3. Flip 的 `Flip.getState()` 必须在 DOM 变化**前**调用，与 React 的渲染时机强耦合 ——
   需要 `useGSAP` + `contextSafe` 配合，容易在 StrictMode 双渲染下出问题
   （本项目 `next.config.ts:34` 开了 `reactStrictMode: true`）。

**结论**：等 §2.2 的 CountUp 迁移跑通、建立信心和验收流程之后，再单独评估 Flip。
届时必须先做一件事：**在 StrictMode 下验证 `Flip.getState()` 的双调用不会拿到错误快照**。

#### ScrollSmoother —— ❌ 应明确否决

`SKILL.md` 自己写了硬前提：**要求特定 DOM 结构**
（`#smooth-wrapper` > `#smooth-content` 包住全部内容），
并且需要 ScrollTrigger。

本项目的三条否决理由：

1. **结构冲突**：本仓库有 `app/(app)/layout.tsx` + `app/(auth)/layout.tsx` +
   `app/(console)/layout.tsx` 三个分组布局（实测 4 个 `layout.tsx`）。
   要把 `#smooth-wrapper` 插到 `<body>` 和所有内容之间，
   等于**同时改三个布局**，且 `position: fixed` 的顶部/底部导航
   （`app-header.tsx` 用 `sticky top-0`，还有 `glass-bar`）
   必须移到 wrapper 外面 —— 风险极高、收益是「滚动更顺滑」。
2. **PWA 冲突**：移动端 PWA 的原生滚动惯性已经很好。
   ScrollSmoother 是**用 JS 模拟滚动**（`transform` 平移内容），
   会破坏 iOS 的地址栏收缩、下拉刷新、`position: sticky` 行为。
3. **无障碍与性能冲突**：`docs/视觉升级方案-v2.md:78` 已明确
   「❌ 不做整页滚动劫持」—— ScrollSmoother 本质就是滚动劫持。
   而且它需要 ScrollTrigger 常驻（+17.2 +4.9 = 22.1 KB）。

**结论**：不做。若确实要「更顺滑的滚动感」，用 CSS `scroll-behavior: smooth`（已有）。

#### Observer —— ❌ 用不上

它把 pointer/touch/wheel 归一化。本项目需要手势的地方全在 3D 画布里
（配重台拖拽），那套已有自己的实现且与 `frameloop="demand"` 耦合。
在 DOM 层再引一套 Observer 只会造成两套手势语义。

**唯一可能要它的场景**：PWA 的下拉刷新。
但那是浏览器/容器的事，不该由页面抢。

#### DrawSVG —— ✅ **本项目性价比最高的一个插件**

**+1.6 KB gzip**，且本项目**已经有大量 SVG 描边**，是天然的落点：

| 现有资产 | 位置 | DrawSVG 能做什么 |
| --- | --- | --- |
| `ProgressRing` 的 `strokeDasharray/strokeDashoffset` | `packages/ui/src/progress.tsx:209-211,368-370` | 现在靠 CSS `transition: stroke-dashoffset`（`:211`）。DrawSVG 能表达「只画中间 20%~80% 那一段」这种 CSS 做不到的语义 |
| `MultiRingChart`（多环） | `progress.tsx:330-378` | 同上，且多环可共享一条 timeline 做错峰 |
| `GaugeChart` | `progress.tsx:467` | 仪表盘弧线 |
| `ActivityRings` | `activity-rings.tsx:89-101` | 入场的逐环点亮 |
| 登录页哑铃剪影 3 帧交叉淡入 | `login-backdrop.tsx`（`effects-manifest:61`） | 若改成描边绘制，观感会更"贵" |

**但要注意 DrawSVG 的语义陷阱**（`SKILL.md` 特别强调，很多人会误解）：
`drawSVG` 的值描述的是**可见段**（start/end），**不是**「从 A 动到 B」。
`"20% 80%"` = 只在 20%~80% 之间显示，**两端都是缺口**。
如果只是想「从无到有画出来」，用 `gsap.from(el, { drawSVG: 0 })`。

**前提条件**（`SKILL.md` 原文）：元素必须有可见 stroke，
即 `stroke` 和 `stroke-width` 都要设。本项目 `progress.tsx` 的圆环已经满足。

**建议用法**（健康数据可视化里最合适的）：给 `ProgressRing` 做「数据从 0 长到目标值」的
入场，并**只在 `full` 档**启用（`standard` 档直接落终值）：

```tsx
// 只在 full 档执行；standard / calm 一律落终值（resolveRichness 已经分好档）
if (tier === 'full') {
  gsap.from(arcRef.current, {
    drawSVG: '0% 0%',
    duration: 0.9,
    ease: 'power2.out',
    // 关键：让 SVG 的终点状态由 React 的 strokeDashoffset 决定，
    // GSAP 只负责"从 0 画出来"这一段，结束后清掉内联样式交还给 CSS
    clearProps: 'all',
  });
}
```

> `clearProps: 'all'` 是这里的关键（`gsap-core:89` 有讲）：
> 画完之后把内联样式清掉，让 `progress.tsx:211` 的 CSS transition 重新接管，
> 避免「GSAP 的内联 strokeDasharray 和 CSS 的 strokeDashoffset 打架」。
> 这是 SVG + GSAP + React 三者共存时最容易被忽略的一条。

### 8.3 缓动映射表（本项目令牌 → GSAP）

本项目的缓动令牌是标准 cubic-bezier（`globals.css:147-150` 实测），
GSAP 内置 ease 可以直接近似，**不需要 CustomEase**：

| 项目令牌 | CSS 值 | GSAP 等价 | 保真度 |
| --- | --- | --- | --- |
| `--ease-out` | `cubic-bezier(0.22,1,0.36,1)` | `"power2.out"` | 高（这是 CSS 里最常用的近似） |
| `--ease-cinema` | `cubic-bezier(0.16,1,0.3,1)` | `"expo.out"` | 中高（长尾减速）；要精确就用 `CustomEase.create("cinema","0.16,1,0.3,1")` |
| `--ease-spring` | `cubic-bezier(0.34,1.56,0.64,1)` | `"back.out(1.7)"` | 中（都带过冲，但曲线形状不同） |
| `--ease-inout` | `cubic-bezier(0.65,0,0.35,1)` | `"power2.inOut"` | 高 |

**时长映射**：`--d-fast 120ms` → `0.12`；`--d-med 240ms` → `0.24`；
`--d-slow 400ms` → `0.4`；`--d-cinema 720ms` → `0.72`。
GSAP 的 `duration` 单位是**秒**，这是最常见的移植错误。

### 8.4 一句话总结

> 如果本项目只允许引入**一个** GSAP 插件，选 **DrawSVG（+1.6 KB）**。
> 如果只允许引入**core**，用在 **CountUp（`activity-rings.tsx:118`）**。
> 其余插件在 262 KB 预算和「已有 CSS 方案」的双重约束下，**全部不划算**。

---

## 9. 落地路线（建议顺序，每步都可独立回滚）

| 步 | 做什么 | 验收 | 风险 |
| --- | --- | --- | --- |
| 0 | **由 Lead 决策解禁口径**，同步修正 `effects-manifest §2` / `视觉升级方案-v2 §3.3,§8` 的措辞 | 文档里不再出现"仓库没有 gsap" | 无（纯文档） |
| 1 | 抽 `resolveGsapTier()` 纯函数 + 单测（照 `richness.ts` 的风格，进 `packages/three` 或 `packages/ui`） | 单测锁住「reduceMotion → calm」 | 低 |
| 2 | **CountUp 迁移**（`activity-rings.tsx:118`），走 §3.3 的 dynamic + calm 早返回 | ① `check:bundle` 数字不变 ② reduced-motion 下 rAF 为 0 ③ 录屏对比 | 中（首屏预算） |
| 3 | 若步骤 2 达标，再评估 `ActivityRings` 入场迁移（与 CountUp 共用 timeline） | 同上 | 中 |
| 4 | **DrawSVG 试点**：`ProgressRing` 的 full 档入场 | SVG 与 CSS transition 不打架（`clearProps`） | 低 |
| 5 | 最后才考虑 Flip / ScrollTrigger | 必须先有 §2.3 的具体需求（pin / snap / 离散回调） | 高 |

**每一步的必查项**（抄进 PR 模板）：

- [ ] `pnpm --filter @ash/web build && pnpm --filter @ash/web run check:bundle` 贴出实测数字
- [ ] 开 `prefers-reduced-motion: reduce`，DevTools Performance 确认 rAF 帧为 0
- [ ] 确认 `calm` 档没有下载 gsap 的 chunk（Network 面板）
- [ ] axe 仍为 0 violations；新加的画布/图形有 `role="img" + aria-label`
- [ ] 无 `markers: true`、无 `GSDevTools`、无 `console.log`
- [ ] 组件卸载后无悬挂 tween（切换路由 20 次，Performance 里无新增 rAF）

---

## 附录 A：本文所有实测数字的复现方法

```powershell
# 1) 确认版本
(Get-Content "apps/web/node_modules/gsap/package.json" -Raw | ConvertFrom-Json).version   # 3.15.0
(Get-Content "apps/web/node_modules/@gsap/react/package.json" -Raw | ConvertFrom-Json).version # 2.1.2

# 2) 单插件 gzip：esbuild bundle + zlib level 9（与 check-bundle.mjs 同口径）
#    entry 写法：export { gsap } from "gsap"; export { ScrollTrigger } from "gsap/ScrollTrigger";
#    esbuild 参数：bundle:true, minify:true, format:"esm", write:false

# 3) dist 对照（不打包，直接 gzip 现成 min.js）
#    apps/web/node_modules/gsap/dist/*.min.js → zlib.gzipSync(level:9)

# 4) 首屏基线
pnpm --filter @ash/web build
pnpm --filter @ash/web run check:bundle
```

## 附录 B：本文用到的源文件清单

**GSAP 技能包**（全部读完）
`skills/llms.txt` · `skills/gsap-core/SKILL.md` · `skills/gsap-timeline/SKILL.md` ·
`skills/gsap-scrolltrigger/SKILL.md` · `skills/gsap-plugins/SKILL.md` ·
`skills/gsap-utils/SKILL.md` · `skills/gsap-react/SKILL.md` ·
`skills/gsap-performance/SKILL.md` · `skills/gsap-frameworks/SKILL.md` ·
`examples/react/App.jsx` · `examples/vanilla/main.js` · `.github/copilot-instructions.md`

**本项目**
`docs/effects-manifest.md` · `README.md` · `docs/视觉升级方案-v2.md` ·
`docs/视觉升级方案.md` · `apps/web/package.json` · `apps/web/next.config.ts` ·
`apps/web/scripts/check-bundle.mjs` · `apps/web/src/app/globals.css` ·
`apps/web/src/app/(app)/template.tsx` · `apps/web/src/components/app-header.tsx` ·
`apps/web/src/features/dashboard/activity-rings.tsx` ·
`apps/web/src/features/ai/ai-core-card.tsx` ·
`apps/web/src/features/dishes/dish-celebration.tsx` ·
`packages/three/src/richness.ts` · `packages/three/src/scenes/quality.ts` ·
`packages/three/src/capability.ts` · `packages/ui/src/motion.tsx` ·
`packages/ui/src/spotlight.tsx` · `packages/ui/src/progress.tsx` ·
`packages/ui/src/number-stat.tsx` · `pnpm-lock.yaml`

**GSAP 源码（用于验证 SSR / ticker / matchMedia 行为）**
`gsap/gsap-core.js`（`_createPlugin` / `_registerPluginQueue` / `autoSleep` / `MatchMedia` / `Context.kill`）
`gsap/ScrollTrigger.js`（`_resizeDelay` / `_ignoreMobileResize` / `_fixIOSBug` / 全局监听）
`@gsap/react/src/index.js`（`useIsomorphicLayoutEffect` / `context` 初始化时机）
