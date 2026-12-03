# 视觉特效实现简报（所有写手必读）

> 这是 `docs/视觉特效方案-v3.md`（v3.4）的**执行版**。方案是"为什么"，
> 本文件是"怎么做 + 不许做什么"。冲突时：**本文件 > 方案 > 你的直觉**。

## 0. 你已经在什么基础上干活

批次 0（Lead 已完成并验证）：

| 已就绪 | 位置 |
| --- | --- |
| 4 个分层 CSS 文件（已接进 layout，顺序即层叠） | `apps/web/src/styles/{material,controls,dataviz,motion}.css` |
| 3 个新令牌 | `--d-quick:180ms` / `--d-lay:320ms` / `--fs-450:1.25rem`（在 `globals.css` 的 `:root`） |
| 84 条效果登记表 | `packages/ui/src/effects.ts`（**自动生成，不要手改**） |
| 两个原语 | `packages/ui/src/bead.tsx`（BeadTrack/BeadSlot）· `press.tsx`（Press/usePress/haptic） |
| 契约 | `docs/css-ownership.md` |

**基线已验证**：`tsc` 0 错、构建通过、8 页 × 亮暗**像素完全一致**。
你的改动必须保持前两条不破。

## 1. 五条铁律（违反即驳回）

1. **不另造尺度**。圆角只用 `--r-xs/sm/md/lg/xl/2xl/pill`；阴影只用 `--sh-1..4/float/inset/glow/inner-light`；
   字号只用 `--fs-nano/75/100/200/300/400/450/500/num/hero/display`；间距只用 `--sp-1..9`。
   **不许出现裸 `border-radius: 10px`、裸 `box-shadow`、裸 `color: #xxx`。**
2. **时长只许六档**：`--d-fast 120` / `--d-quick 180` / `--d-med 240` / `--d-lay 320` / `--d-slow 400` / `--d-cinema 720`。
   环境循环例外（须注释 `/* ambient */`）：46s / 58s / 4.2s / 1.6s / 1.4s / 2.8s。
3. **缓动只许四条**：`--ease-out` / `--ease-inout` / `--ease-cinema` / `--ease-spring`。
   ⚠️ **不许改这四个令牌的值**（全站 41 处引用）。
4. **弹簧不是 CSS**。`stiffness/damping` 只写在 `apps/web/src/lib/motion/springs.ts`，由 GSAP 消费。
   CSS 里写弹簧会**静默失效**。
5. **每个动效必须给 `prefers-reduced-motion` 分支，且降级后信息不能丢**
   （环和数字要给终值，不能停在 0）。

## 2. 已经有的，不要重造

| 想做什么 | 已经有什么 |
| --- | --- |
| 列表阶梯进场 | `packages/ui` 的 `RevealGroup`（IntersectionObserver + `--fx-i` 55ms） |
| FLIP 重排 | `src/lib/motion/flip.ts`（GSAP Flip，动态 import） |
| 珠/滑动指示器 | `packages/ui` 的 `BeadTrack`（从底栏 `.lg-drop` 提取） + `.lg-drop` 本体（底栏在用，别动） |
| 按压反馈 | `packages/ui` 的 `Press` / `usePress` |
| 骨架微光 / 心跳点 / 呼吸 | `globals.css` 里已有 `skeleton-sweep` / `hr-beat` / `breathe` |
| 玻璃 | `.lg*` 全在 `globals.css`，**归 Lead，你不得修改或覆盖** |

**`motion`（framer-motion）与 ScrollTrigger 在本仓库被明文否决过**（`lib/motion/gsap.ts` 有理由）。
不要引入。滚动驱动用 CSS `animation-timeline: scroll()`（`globals.css` 已有范式）。

## 3. 玻璃的 backdrop root 陷阱（会静默毁掉效果）

`filter` / `opacity<1` / `mask` / `clip-path` / `will-change` / `view-transition-name`
**任意一条**出现在祖先链上，就会新建 backdrop root，玻璃只能在该子树内采样 ——
表现是"玻璃一直是平的"（看不出折射）。

**所以：玻璃元素不得是上述任一元素的子孙。**
已知雷区：E29 面积图的 `mask`、E65 弹层 scrim 的 blur、任何带 `will-change` 的父容器。

## 4. 交互的硬要求（无障碍，会被检查）

- 任何"只在手势里出现"的动作 = bug，必须有 44×44 可聚焦按钮等价物
- 命中区 ≥ 44×44（`--tap-min`），相邻间距 ≥ 8px
- `:focus-visible` 必须有可见环；`scroll-padding` 让出顶栏/底栏/Toast
- 状态消息要有 `role`：成功 `status`、失败 `alert`；同屏同时只有 1 条 live
- `disabled` 用 α **≥.55** + `aria-disabled`，**不许只靠 `opacity`**、不许灰度滤镜
- 不许只靠颜色传达信息（红绿箭头必须带文字或形状）

## 5. 你的开发环境

```powershell
cd apps\web
corepack pnpm exec tsc --noEmit          # 必须 0 错（你提交前跑一次）
corepack pnpm exec next dev --port 300X  # 300X 是你自己的端口，肉眼看效果
```

- ❌ **不许跑 `pnpm build`**（Lead 独占，会抢 `.next-final`）
- ❌ **不许占 4173 / 4174**
- ❌ 不许改 `globals.css`、`layout.tsx`、`tailwind.config.ts`、`effects.ts`（都是 Lead 的）
- ✅ 线上预览：`http://127.0.0.1:4174`（批次 0 的产物，改前基线）

## 6. 交付格式（报告给 Lead 时照这个写）

```
已完成：E51 珠滑动（分段控件）· E54 按压 · E53 文字迁移
改了哪些文件：
  - apps/web/src/styles/controls.css（新增 .fx-bead-*）
  - packages/ui/src/bead.tsx（补 noEcho 分支）
  - apps/web/src/features/foods/food-segmented.tsx（接 BeadTrack）
验证：
  - tsc --noEmit：0 错
  - 3001 端口肉眼：选中迁移是"滑过去"的，不是换色
  - reduced-motion：珠不动，选中态靠字重+底色，信息不丢
没做/存疑：
  - E52（珠的挤压）**不做**——用户 2026-10-30 明确否决过抖动
```

## 7. E16 共享元素转场 · 验收清单（2026-10-30 实测沉淀）

> 这一节的存在理由：E16 是**改坏和改对长得几乎一样**的效果 —— 加错了不会报错、
> 不会报 TS、build 也能过，只是"不播"。下面 7 条是这一轮踩出来的全部认知，
> 照着做就不会错；想改之前先读完，尤其第 1、2、6 条。

### 7.1 `next dev` 里**永远**不会 morph

`prefetch` 只在 production 生效（Next 文档：*"Prefetching is only enabled in production"*）。
`next dev` 下没有预取 → 目标路由一定 suspend → 一定没有配对。

- **判据**：dev 里看不到形变**不是 bug**，不要据此改代码。
- **验收必须**：`NEXT_DIST_DIR=<自己的目录> pnpm exec next build` + `next start`，然后看证据（见 7.7）。
- 这是"加了但没播"的**头号误判源**：两个人各自在 dev 里"验证通过/失败"过，都是假的。

### 7.2 判据不是"有没有 `loading.tsx`"，而是"目标是否在同一次 commit 渲染"

Next 原文：*"The morph plays when the destination content renders in the same commit as the
navigation... If the destination suspends into a fallback first, no pair forms."*

本仓 `app/(app)/loading.tsx` 被 **38 个** `(app)` 路由继承，但它**不必删** ——
它修的是"点了没反应"的体感问题，删了是另一种回退。正确做法是把目标路由提前做成
"已缓存"，让它根本不走 fallback（见 7.3）。

### 7.3 动态路由要 **full prefetch**，但不能整条导航都开

- `prefetch="auto"`（默认）对动态路由**只预取到最近的 `loading.js` 边界** → 不够。
- `prefetch={true}` = full route（静态 + 动态都完整预取）→ 够。
- **但不能整条导航都开**：域内导航在每页都可见，全开等于每次进页面就完整预渲染
  5–6 个动态路由（每个都跑 RSC + DB）。那是拿服务端成本换一个转场。
- **当前做法**（`components/section-nav.tsx`）：**仅当当前页是该链接的下级时**才
  `prefetch={true}`，其余保持默认。列表行用另一套：`<MorphLink>` 在**悬停 / 聚焦 /
  按下**时打开 full prefetch（`lib/motion/morph.tsx`），把请求数从 O(行数) 降到
  O(悬停次数)。

### 7.4 两端必须**同名**

`row-${id}` 与 `hero-${id}` 是**两个不同的名字，永远配不上**。
统一用 `morphName(id)`（`lib/motion/morph.tsx`）生成，不要手拼字符串。
"不同的配对之间"才需要换名字（如 E17 主题揭示用 `theme-wipe`）。

### 7.5 morph 的目标**不能是玻璃卡**

被 `view-transition-name` 包住会新建 backdrop root → 卡片/顶栏的 `backdrop-filter`
只能采样自己 → **玻璃当场变平**（与 §3 同一个物理）。
所以落点是**图标瓦片**（列表 44×44 → 详情 56×56），不是 `.ash-card`。
判据：`(app)` 分组下所有卡片都命中 `.glass-scope .ash-card:not(.ash-card--flat)`，
换任何一张卡当 morph 落点都会踩这条。

### 7.6 **不要**按 hover 条件渲染/移除 `<ViewTransition>`

条件渲染会在 `pointerdown` 与 `click` 之间替换 DOM 节点，**有丢点击的风险**
（`click` 的目标节点被卸载时不一定还会派发到祖先链接上）。

**正解：全量挂 + `default="none"`。** React 的 className 解析成 `none` 时，
`applyViewTransitionToHostInstances` **直接跳过、不给节点写 `view-transition-name`**
（已核对 react-dom 源码）→ 零快照、零合成层。所以"300 行都挂组件"的代价只是
300 个 fiber，而真正被命名的元素在任一时刻 **≤1 对**（"每页 ≤2 个"是**运行时**
成立的，不是静态约束）。

### 7.7 证据判据（唯一可信）

```js
// 导航过程中逐帧采样，然后断言名字里出现 hero-*
for (const a of document.getAnimations()) console.log(a.animationName);
// ✅ 期望能看到：-ua-view-transition-group-anim-hero-<id>
//    （以及 -ua-view-transition-fade-out / fade-in 这对 root 交叉）
```

- **不要**拿"看到东西动了"当证据：`route-enter` 之类的进场动画也会动。
  必须是 `hero-<id>` 这个**组动画**名字出现，才证明配对成立。
- `::view-transition-*` 是伪元素树，**不在 DOM 里**，DevTools 元素面板找不到；
  也正因为如此，`pointer-events` / `display` 这类 bug 极难靠肉眼归因。

### 7.8 已知不支持（**不是缺陷，别去"修"**）

| 场景 | 实测结果 | 说明 |
| --- | --- | --- |
| 浏览器后退（back 按钮/手势） | **一次 VT 都没启动**（只有 `route-enter`） | 后退是浏览器原生语义，不带 transition type |
| 反向（详情 → 列表） | 此前配对失败（只有 `fade-out`，无 `hero-*`） | 原因是列表路由只到 loading 边界；修法见 7.3，**状态：待 production 复验** |