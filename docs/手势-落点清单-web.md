# 手势落点清单 · Web（apps/web）

> **一句话总结**：`apps/web/src/app/**` 共 **39 个 `page.tsx`**（`(app)` 36 + `(auth)` 2 + `(console)` 1）、拆出 **80 个交互实体**；其中 **27 页的交互实体本身就在 `apps/web/src/features/**` 里被 `apps/android-app/src/pages/**` 直接 import（改 Web 即自动继承）**，**11 页需要在 android-app 侧再改一次**（页面壳体被重写过），**1 页（`/console`）在 App 里根本没有路由**。全仓**没有任何触摸手势层**（无 `onTouchStart`/`onPointerMove` 手势、无长按、无 `scroll-snap`），交互只有「点击 / `<Link>` 跳转 / `<button>`」，唯一的拖拽是两处 HTML5 `draggable`（餐单、拍照导入），唯一的指针拖动是图表十字准星。

- 产出日期：2026-11-03
- 只读调查，**未改动任何源码、未跑构建、未重启服务**
- 行号全部来自实际 `read` 结果（各文件行数为该次读取的 `total lines` 口径）
- 效果编号照 `docs/视觉特效方案-v3.md` §4B（E20/E21/E57/E61/E63/E64/E66/E68/E69/E70/E72/E76/E78/E80/E81/E82/E84）与 §L2/§L3（E22/E24/E26/E51/E54/E65/E35）

---

## 0. 全局现状（先把「现在到底有什么」钉死）

| 事实 | 证据 |
| --- | --- |
| 全仓**没有**触摸手势层：`onTouchStart/onTouchMove/onTouchEnd/onPointerDown(手势用途)/长按/scroll-snap` 全部缺失 | 全仓 grep `onTouchStart|onTouchMove|onTouchEnd|onPointerDown|onPointerMove|onPointerUp|onMouseDown|onDragStart|onDragOver|scroll-snap|onLongPress|onContextMenu` → **仅 13 处命中**，全部是下面这 4 类 |
| ① 图表十字准星（唯一的指针拖动） | `apps/web/src/features/charts/cartesian-chart.tsx:386-388`（`onPointerDown/onPointerMove/onPointerUp`），`:318` 注释说明「关键在 `setPointerCapture`」 |
| ② 记一餐按钮的**预热**（不是手势，只是 `prime()` 被挂到多个事件上） | `apps/web/src/features/foods/quick-log-sheet.tsx:96-99`（`onPointerEnter/onFocus/onPointerDown/onTouchStart` 全指向同一个幂等 `prime`） |
| ③ 两处 **HTML5 `draggable`**（鼠标 DnD，触屏浏览器基本不可用） | `apps/web/src/features/recipes/mealplan-planner.tsx:242-247`（菜谱 pill 可拖）、`:308/:373`（放下目标 `onDragOver`）；`apps/web/src/features/recipes/import-photo.tsx:322-325` |
| ④ 已有的「按压感」原语（**这是全站唯一的手势基础设施**） | `packages/ui/src/press.tsx:31` `haptic()`（`navigator.vibrate`，10/20/35ms 三档，静默失败）、`:60` `usePress()`；CSS 落在 `apps/web/src/styles/controls.css:318-360`（`.fx-pressable`）、`:331` `touch-action: manipulation` |
| 图表绘图区**已经**限制纵向手势 | `apps/web/src/styles/dataviz.css:34` `touch-action: pan-y`（在 `.fx-chart__plot` 上），`:172` 注释「手机上竖向滚动不受影响」 |
| 页面滚动**走 window**（不是内部滚动容器）→ 下拉刷新只能挂 window/`main` | `apps/web/src/app/(app)/layout.tsx:76` `<main>` 无 `overflow`；`:46` 外壳 `min-h-dvh`；每页导航用 `apps/web/src/app/(app)/template.tsx:15` 的 `.route-enter` 重挂载 |
| 没有滚动位置记忆（E82 完全没做） | 全仓 grep `scrollRestoration|sessionStorage` → **0 命中** |
| 没有 Haptics 插件（E84 只有 `navigator.vibrate` 兜底） | `press.tsx:14` 注释「需 `@capacitor/haptics`，当前未装」；`package.json` 侧只有 `@capacitor/core` / `@capacitor-community/bluetooth-le` / `@capacitor/filesystem`（`apps/web/src/lib/band/*` 里的动态 import 可证） |
| 已经有「珠滑动」分段（E51，**键盘可达**） | `apps/web/src/features/controls/bead-segmented.tsx`（213 行，`role=group/tablist/radiogroup` + `onKeyDown` 方向键 `:110-115`）；消费面 `apps/web/src/features/workouts/charts.tsx:33-56`（`SegmentedControl` 包装） |
| 横向溢出条已有 5 处（**但都是浏览器原生滚动，无 snap、无边缘遮罩**） | `apps/web/src/components/section-nav.tsx:121`；`apps/web/src/app/(app)/recipes/page.tsx:244`、`:267`；`apps/web/src/features/recipes/mealplan-planner.tsx:237`；`apps/web/src/features/foods/food-library.tsx:269`；`apps/web/src/app/(console)/console/page.tsx:49`、`:263` |
| 长按/边缘返回/拖拽排序/撤销窗/日期条横滑：**全未实现** | 上表逐条 grep 无命中 |

**结论（给落地的人）**：手势不是"往每个页面加一段代码"，而是**先建一层手势原语**，再在下面 20 个高价值页面上接线。建议新增（本清单不含实现，只指落点）：

```
apps/web/src/lib/gesture/use-long-press.ts     # E21/E69/E78：pointerdown → 260ms → cancel on move>10px / pointerup / scroll
apps/web/src/lib/gesture/use-swipe-row.ts      # E63：水平轴判定（|dx|>|dy|*1.2 且 |dx|>12）→ 跟手 translateX + 橡皮筋 + 阈值吸附
apps/web/src/lib/gesture/use-pull-to-refresh.ts# E64/E20：window scrollY===0 时的下拉 translateY=min(dy*.35,64)
apps/web/src/lib/gesture/use-drag-reorder.ts   # E70：长按抬起 + FLIP 让位（复用 lib/motion/flip.ts:getFlipState/playFlip）
apps/web/src/lib/gesture/use-sheet-drag.ts     # E66：浮层 translateY 跟手 + 速度/位移阈值关闭
apps/web/src/lib/gesture/edge-back.tsx         # E80：左缘 20px 起手 + 0.4× 跟手（仅移动端，且必须让 iOS 原生边缘手势优先）
```

⚠️ **通用红线**（后面每节都会引用）：① 手势层一律 `'use client'`；② 手势挂在 `<Link>` 上时必须用「位移 > 8px 就 `preventDefault` + 吞掉随后那次 click」，否则滑动会误触跳转；③ 手势不能在 `touch-action: pan-y` 的图表区反着来；④ `prefers-reduced-motion` 已被 `styles/controls.css:430-442` 与 `motion.css` 全局闸门接管，手势动画同样走这套，不要另开条件。

---

## 1. 总表（39 页）

图例：**client** = `page.tsx` 里是否有 `'use client'`（不是指它渲染的子组件）。**App 继承** = 该页的交互实体是否被 `apps/android-app/src/pages/**` 直接 import。

| # | 路由 | 页面文件（相对 `apps/web/src/`） | 是否 client | 主要交互实体（组件文件:行） | 现在有什么交互（证据行） | 建议手势（E 编号） | App 侧自动继承? |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `/` | `app/(app)/page.tsx` | 否（`async` `:54`） | 深色叙事卡 3 胶囊 `:134-141`（`QuickLogButton` + `DarkAction :292`）／三环 `activity-rings.tsx:146`／今日训练行 `:194-206`／肌肉图 `muscle-map-lazy.tsx:282` | 点击、`<Link>`、CountUp、Reveal | E20 E57 E63 E68 E82 E84 | **部分**（`pages/today.tsx` 重写，但 3 个实体共用） |
| 2 | `/ai` | `app/(app)/ai/page.tsx` | 否（`async` `:16`） | `features/ai/ai-chat-panel.tsx`（696 行） | 按钮、textarea、Enter 发送 `:495`、粘贴图片 `:501`、语音 | E78 E66 | **自动** |
| 3 | `/band` | `app/(app)/band/page.tsx` | **是**（`:1`） | `band-direct-card.tsx`／`phone-relay-card.tsx`／`xiaomi-protocol-card.tsx`／`one-click-test-card.tsx`／`band-today-card.tsx` | 按钮、`<select>` `:236/:281`、日志 `<ul>` `:348` | （不建议；仅 E64 折叠区） | **部分**（5 卡共用，页面壳体重写） |
| 4 | `/body` | `app/(app)/body/page.tsx` | 否（`async` `:108`） | 摘要 `Metric :64`／`WeightTrendCard`+`CompositionCard`（`body-charts.tsx`，含 `SegmentedControl`）／`DeficitScatter` `:323`／`BodyLogForm` `:25` | 分段切换（E51 已有）、行内展开表单 `body-log-form.tsx:77` | E61 E64 E68 E82 | **部分**（`pages/me-profile/body.tsx` 重写） |
| 5 | `/body/profile` | `app/(app)/body/profile/page.tsx` | 否（`async` `:18`） | `features/body/profile-form.tsx`（`<select>` `:136/:161/:181/:194/:204/:214`） | 表单输入 + sticky 保存 | **不建议**（见 §4） | **自动** |
| 6 | `/cycle` | `app/(app)/cycle/page.tsx` | 否（`async` `:17`） | `features/cycle/cycle-tracker.tsx`（记录行、流量三按钮 `:256`） | 按钮、`<input type=date>` `:247/:250` | E63 E81 E57 | **自动** |
| 7 | `/dishes` | `app/(app)/dishes/page.tsx` | 否（`async` `:16`） | `features/dishes/dish-board.tsx`（行 `:346`、状态按钮 `:369-375`） | 分段按钮 `:307`、状态推进 `:375`、FLIP `:20` | E70 E63 E68 E81 | **自动** |
| 8 | `/foods` | `app/(app)/foods/page.tsx` | 否（`async` `:55`） | `features/foods/food-library.tsx`（行 `:355-382`、展开区 `:384-416`） | 原地展开 `:359`、编辑 `:401`、删除 `window.confirm` `:218` | E63 E69 E81 E68 E57 | **自动** |
| 9 | `/map` | `app/(app)/map/page.tsx` | 否（`async` `:29`） | `features/map/heatmap-panel.tsx`／轨迹记录行 `:134-159` | 点击、`<Link>` `:139` | E80 E64 | **部分**（`pages/workout-plans/map.tsx` 重写；`HeatmapPanel` 共用） |
| 10 | `/me` | `app/(app)/me/page.tsx` | 否（`async` `:31`） | 封面 `<Link> :45`／`settings/setting-list.tsx` 三组行 `:75-102` | 点击跳转（`SettingsLinkRow :67`） | E21 E69 E82 | **部分**（`pages/me.tsx` 重写） |
| 11 | `/me/household` | `app/(app)/me/household/page.tsx` | 否（`async` `:35`） | `features/household/visibility-editor.tsx`（5 个 `<select>` `:81`） | 下拉 + 保存 `:102` | **不建议** | **自动** |
| 12 | `/me/notifications` | `app/(app)/me/notifications/page.tsx` | 否（`async` `:23`） | `features/notifications/notification-center.tsx`（行按钮 `:149-166`） | 珠分段 `:129`、点行标已读 `:151`、全部已读 `:112` | **E63 E68 E64 E82** | **自动** |
| 13 | `/mealplan` | `app/(app)/mealplan/page.tsx` | 否（`async` `:13`） | `features/recipes/mealplan-planner.tsx`（菜谱 pill `:238-257`、周格 `:370-395`、选菜卡 `:425`） | **`draggable` `:242`**、`onDragOver :308/:373`、点击 `:247` | **E70** E63 E57 E76 | **自动** |
| 14 | `/nutrition` | `app/(app)/nutrition/page.tsx` | 否（`async` `:73`） | 热量卡 `:128`／宏量卡 `:168`／体重卡 `:205`／餐次行 `:262-283`／`WaterSection` `:289`／厨房入口 `:292-307`／目标行 `:310` | `<Link>`、`QuickLogButton` `:256/:277`、`+200/300/500` `meal-water-section.tsx:64-77` | E21 E57 E63 E66 E61 E84 | **部分**（`pages/nutrition.tsx` 重写） |
| 15 | `/nutrition/diary` | `app/(app)/nutrition/diary/page.tsx` | 否（`async` `:16`） | `features/foods/nutrition-diary.tsx`（日期区 `:141-177`、行 `<li> :221`） | 前后一天按钮 `:143/:149`、`<input type=date>` `:160` | **E72 E64 E82** E63 E68 | **自动** |
| 16 | `/nutrition/targets` | `app/(app)/nutrition/targets/page.tsx` | 否（`async` `:16`） | `features/foods/nutrition-targets-form.tsx`（`<select>` `:64/:100`，GET 表单） | GET 提交 + 服务端试算 | **不建议** | **自动** |
| 17 | `/pantry` | `app/(app)/pantry/page.tsx` | 否（`async` `:12`） | `features/foods/pantry-board.tsx`（行 `:164-214`） | `NumberInput :181`、出库 `:193`、入库 `:207`、删除确认 | **E57 E63 E68 E81** | **自动** |
| 18 | `/recipes` | `app/(app)/recipes/page.tsx` | 否（`async` `:84`） | 网格 `:329-333`（`features/recipes/recipe-card.tsx:306`）／筛选 pill 两行 `:242-299`／排序 Link `:308-322` | `<Link>`（pill 改 URL）、GET 表单搜索 `:213`、加载更多 `:339` | **E21 E69 E63 E82** E22 | **部分**（`pages/nutrition-lib/recipes-list.tsx` 重写；`RecipeCard` 共用） |
| 19 | `/recipes/[slug]` | `app/(app)/recipes/[slug]/page.tsx` | 否（`async` `:100`） | `features/recipes/recipe-detail.tsx`：ViewMode `:770`／CookMode `:1655`／`StepList :1546`／`NutritionCard :1105`（份数步进 `:1160-1166`） | 收藏 `:864`、烹饪模式 `:876`、份数 ±、步骤勾选 `:1780-1802`、餐次 `<select>` `:887` | **E21 E57 E61 E80 E68 E66** | **自动** |
| 20 | `/recipes/new` | `app/(app)/recipes/new/page.tsx` | 否 | `features/recipes/recipe-editor.tsx`（`<select>` `:301/:360`） | 表单输入、分段、保存 | **不建议** | **自动** |
| 21 | `/recipes/import/bulk` | 同上目录 `import/bulk/page.tsx` | 否 | `features/recipes/import-bulk.tsx` | 文本域 + 预览 + 保存 | **不建议** | **自动** |
| 22 | `/recipes/import/photo` | `import/photo/page.tsx` | 否 | `features/recipes/import-photo.tsx`（`draggable :321`） | 上传、选择 `:299`、拖动排序（HTML5） | （已有拖拽；不建议叠加） | **自动** |
| 23 | `/recipes/import/url` | `import/url/page.tsx` | 否 | `features/recipes/import-url.tsx` | 输入 → 抓取 → 保存 | **不建议** | **自动** |
| 24 | `/settings` | `app/(app)/settings/page.tsx` | 否（`async` `:29`） | `general-settings-form.tsx` 三组／`setting-list.tsx` 行组 | 珠分段、`<select>` `general-settings-form.tsx:192/:206/:220`、下载 `<a>` | E81（危险操作） | **部分**（`pages/me-tools/settings.tsx` 重写） |
| 25 | `/settings/ai` | `app/(app)/settings/ai/page.tsx` | 否 | `features/settings/ai-settings-form.tsx`（`<select>` `:213/:227`） | 表单 | **不建议** | **自动** |
| 26 | `/shopping` | `app/(app)/shopping/page.tsx` | 否（`async` `:11`） | `features/recipes/shopping-list.tsx`（行按钮 `:267-274`、自写分段 `:200-220`） | 勾选乐观更新 `:94`、分段 `:215` | **E63 E68 E70 E81 E82** E76 | **自动** |
| 27 | `/stats` | `app/(app)/stats/page.tsx` | 否（`async` `:39`） | `features/workouts/stats-panel.tsx`（珠分段 `:86`、动作 `<select>` `:100`）／`load-surface-card.tsx:178` | 珠分段（E51 已有）、下拉 | E76 E61 E82 | **自动**（两个实体都共用；页面锚点行 `:165-176` 属页面级） |
| 28 | `/tools` | `app/(app)/tools/page.tsx` | 否 | 两行 `<Link> :23` | 点击跳转 | （不加） | **需改** `pages/me-tools/tools.tsx`（无共用组件） |
| 29 | `/tools/bmi-calculator` | `…/tools/bmi-calculator/page.tsx` | 否（`async` `:12`） | `features/body/bmi-calculator.tsx` | 数字输入、刻度 | E61 | **自动** |
| 30 | `/tools/calorie-calculator` | `…/tools/calorie-calculator/page.tsx` | 否（`async` `:15`） | `features/body/calorie-calculator.tsx`（`<select>` `:111/:123/:136`） | 表单 | **不建议** | **自动** |
| 31 | `/workouts` | `app/(app)/workouts/page.tsx` | 否（`async` `:45`） | 今日三环 `:110-151`／本周概览 `:154-166`／肌肉图 `:171`／ACWR `:174-200`／心率区间 `:203-238`／最近记录 `:241-268`（`WorkoutRow :264`）／手环行 `:271` | `<Link>`、`Badge`、`Progress` | **E21 E63 E64 E57 E82** | **部分**（`pages/workouts.tsx` 重写） |
| 32 | `/workouts/[id]` | `app/(app)/workouts/[id]/page.tsx` | 否（`async` `:29`） | `workout-sets-panel.tsx`（两个 `range` `:119/:134`）／`WorkoutRoutePanel`／`ElevationProfile` `elevation-profile.tsx` | 滑块圈选、图表十字准星、`Morph` 反向转场 | **E80 E57 E61 E68** | **部分**（`pages/workout-records/detail.tsx` 重写；两块图表共用） |
| 33 | `/workouts/all` | `app/(app)/workouts/all/page.tsx` | 否（`async` `:22`） | `features/workouts/all-workouts-view.tsx`：珠分段 `:157`／摘要卡 `:168`／类型卡 `:241-246`／列表 `WorkoutRow :285`／纪录卡 `extraSections :305` | 珠分段、类型筛选 `:245`、`<Link>` | **E64 E82 E63 E70** E76 | **自动** |
| 34 | `/workouts/import` | `app/(app)/workouts/import/page.tsx` | 否 | `features/workouts/import-panel.tsx` | 上传 + 预览表 `:211` | （不建议） | **自动** |
| 35 | `/workouts/new` | `app/(app)/workouts/new/page.tsx` | 否（`async` `:22`） | `features/workouts/workout-wizard.tsx`（组行 `:337-404`、`NumberInput` 密集） | 数字输入、加/删组 `:396/:404`、复制上次 `:307` | **E57 E70 E76** | **自动** |
| 36 | `/workouts/plans` | `app/(app)/workouts/plans/page.tsx` | 否（`async` `:22`） | `features/workouts/plan-board.tsx`（日行 `:564`、动作行 `:619-676`、展开控件 `:678-745`、选动作抽屉 `:841`、浮动保存 `:481`） | 展开/收起 `:630`、抽屉、`NumberInput`、`order: index+1` 提交 `:217` | **E70 E57 E63 E66 E81** | **自动** |
| 37 | `/login` | `app/(auth)/login/page.tsx` | 否（`async` `:9`） | `features/auth/auth-form.tsx` | 表单 | **不建议** | **自动** |
| 38 | `/register` | `app/(auth)/register/page.tsx` | 否（`async` `:9`） | 同上 | 表单 | **不建议** | **自动** |
| 39 | `/console` | `app/(console)/console/page.tsx` | 否（`async` `:36`） | `console-tabs.tsx`（tab `:40`）／`table-browser.tsx`（表清单 `:220`、网格 `:380-466`、单元格编辑 `:420-461`）／`console-actions.tsx`／`phone-simulator.tsx` | 点击切表、单元格就地编辑（**E77 已有**）、分页 | E82 E63（低优先） | **不继承**（App 无此路由） |

**统计**：39 页 / 80 个交互实体 / 27 页自动继承 / 11 页需 App 侧再改 / 1 页 App 不存在。

---

## 2. 高价值页面逐页展开

### 2.1 `/` 今日（`app/(app)/page.tsx` · 服务端组件 · 299 行）

**交互实体**
| 实体 | 位置 | 现在只有 |
| --- | --- | --- |
| 深色卡三胶囊 | `page.tsx:134-141`（`QuickLogButton :135`、`DarkAction :139`/`:140`） | 点击（一个开弹层、两个 `<Link>`），`:292-299` 的 `DarkAction` 就是 `<Link>` |
| 三环 | `page.tsx:146` `<ActivityRings>` | 纯展示 + `Reveal` 入场 |
| 今日训练行 | `page.tsx:194-206`（`<Link> :197`） | 点击整行跳详情 |
| 今日饮食 / 体重卡 | `:210-241` / `:243-274` | `<Link>`（`:214` `/nutrition`、`:247` `/body`） |
| 本周肌肉图 | `:282` `<MuscleMapCardLazy loads moreHref="/workouts">` | 点击 |

**插在哪里**
1. **E57 长按连续触发**（记一餐/记运动/问 AI 之外的"补录"语义）→ 不改这三个胶囊，而是**新增一个长按入口**：在 `今天训练` 卡的空态 `:186-192` 那颗 `<Link href="/workouts/new">开始训练` 上做长按 260ms → 浮出「快速记 1 组 / 语音记」的 `E78` 菜单。**为什么放这里**：这三个胶囊是深色卡里唯一的"拇指区"，但三种动作都很重（都要开页面），长按是唯一能塞进"更轻的第三种"的位置；放在 `<Link>` 上必须自己吞 click（见 §0 红线②）。
2. **E21/E69 长按预览**（列表行）→ 插在 `:194-206` 的 `<li>` 上，长按 260ms → 该行 `scale 1.02` + 阴影升档 + scrim 0.12，松手进 `/workouts/{id}`。**为什么成立**：这一页只有 ≤2 行，长按预览不会和滚动抢手势；而且它是唯一"点进去要等页面"的入口，预览能省一次导航。
3. **E63 滑动行操作** → **不建议**（见 §4.1：首页行位于深色叙事卡下方的窄卡，左滑会与浏览器的"后退"横滑冲突，且只有 2 行，收益远小于冲突）。
4. **E68 撤销时间窗** → 挂在 `:135` 的 `QuickLogButton` 提交成功后（Toast 由 `@ash/ui` 提供，E42 已有 `apps/web/src/styles/toast.css`）。**为什么在这一页最值**：这是全 App 最高频的写入点，"记错一餐"就发生在这里；撤销比"去饮食日记删"短 3 步。
5. **E20 手势回弹 + E82 滚动位置记忆** → 挂在 `app/(app)/layout.tsx:76` 的 `<main>`（**全站一次改，39 页共享**），不要逐页加。
6. **E84 触觉** → 与 1/2 同点触发，三档映射：轻=长按起振、中=落定、重=撤销。

**冲突化解**：① 长按与 `QuickLogButton` 的 `onTouchStart=prime`（`quick-log-sheet.tsx:99`）**不冲突**（那是预热，不截断事件）但如果手势层在 `document` 上 `preventDefault` 会打断它 → 手势层只能在自己 `ref` 上监听，且只在 `|dx|>8` 后才 `preventDefault`。② 三环（`:146`）不可手势化——它是 `ActivityRings` 的纯 SVG，包一层会破坏 E47 的倾斜与玻璃采样。
**App**：`pages/today.tsx` 只 import 了 `ActivityRings`（`:40`）、`QuickLogButton`（`:41`）、`MuscleMapCardLazy`（`:42`）。→ 改这三个组件 = 自动继承；改 `page.tsx:194-206` 的行 = **必须在 `apps/android-app/src/pages/today.tsx` 再写一次**。

---

### 2.2 `/workouts` 运动概览（`app/(app)/workouts/page.tsx` · 服务端 · 288 行）

**交互实体**：今日三环 `:110-151`；本周概览 `:154-166`；肌肉图 `:171`；恢复与疲劳 `:174-200`；心率区间 `:203-238`；最近记录 `:241-268`（`WorkoutRow :264`）；手环 `:271`。

**插在哪里**
1. **E21 长按预览** → `WorkoutRow`（`apps/web/src/features/workouts/workout-row.tsx:69-114`，`MorphLink` 内含 `Morph` 图标瓦片 `:73-77`）。**必须在组件里做，不在页面里做**，因为同一个组件被 `/workouts` 和 `/workouts/all` 两处消费（组件头注释 `:8-12` 已警告）。长按后先给 `scale 1.02`，**松手才导航** —— 但 `MorphLink` 已经在做 E16 共享元素转场，两者叠加时禁止同时起动画：长按时要把 `Morph` 的 `prefetch` 暂缓（`lib/motion/morph.tsx:89-111` 的 `arm()` 由 `onPointerEnter/onPointerDown` 触发）。
2. **E63 滑动行操作** → 同 `WorkoutRow`。左滑露出一个动作：**"删除"**（走 E68 撤销窗）。**为什么这一页成立**：这是唯一"删错了很难找回"的列表；现在删运动记录只能进详情页（而详情页 `[id]/page.tsx` 里**根本没有删除按钮**）。⚠️ 冲突：`MorphLink` 是 `<a>`，`<a>` 上挂滑动手势在 iOS 会与系统"按住链接预览"打架 → 解法是 `<li>` 上挂手势、`<a>` 只保留点击；滑动开始后 `pointer-events: none` 临关 `<a>`。
3. **E64 下拉刷新** → 挂在全站 `<main>`（见 2.1 第 5 条），**这一页是最需要它的一页**（手环同步后要重拉）。
4. **E57 长按连续触发** → 心率区间卡 `:219-235` 的那三行是纯文本，没有可连续触发的控件 → **不插**。真正的落点是 `/workouts/new`（见 2.5 的向导）与 `/pantry`。
5. **E82 滚动位置记忆** → 与 E64 同层（`<main>` + `sessionStorage`），这一页列表 ≤5 行，收益在 `/workouts/all`。

**App**：`pages/workouts.tsx` import 了 `ActivityRings :50`、`MuscleMapCardLazy :51`、`HrZoneBar :52`、`DeviceRow :53`、`WorkoutRow :54` → **改 `WorkoutRow` 自动继承**；页面级的卡（`:110-151` 三环卡等）是 App 侧重写的，需另改。

---

### 2.3 `/workouts/all` 全部记录（`app/(app)/workouts/all/page.tsx` 服务端 → `features/workouts/all-workouts-view.tsx` 客户端 309 行）

**插在哪里**（**这是全站 E63/E64/E82 的最优落点**）
1. **E63 滑动行操作** → `WorkoutRow`（同上，一处改两页受益）。
2. **E82 滚动位置记忆** → `all-workouts-view.tsx:154` 的外层 `<div className="space-y-3 lg:space-y-4">`。**为什么必须在这里而不是 `<main>`**：这一页最多渲染 `MAX_ROWS=300` 行（`:62`），从详情页返回后"回到我滑到的那一行"是这一页唯一的导航成本；而且它的数据是 RSC 一次性下发的，不会二次加载导致位置漂移。恢复瞬间必须 `scroll-behavior: auto`（方案 §E82 明文要求）。
3. **E64 下拉刷新** → 同层。⚠️ 这一页是 **server 组件喂 props**（`all/page.tsx:31-37`），客户端没有 `router.refresh` 的直接入口 → 下拉刷新需要 `useRouter().refresh()` + `useTransition`，并在刷新期保留旧列表（不要退回 `ListSkeleton`，否则下拉的跟手位移会瞬间被替换掉）。
4. **E70 拖拽排序** → **不建议**：这一页的顺序是"新→旧"（时间序），用户没有任何理由重排它。真正的 E70 落点是 `/mealplan`、`/workouts/plans`、`/shopping`。
5. **E76 Tab 方向感** → 分段 `:157` 的 `SegmentedControl`（周/月/年/全部）。**这里已经有珠滑动（E51）**，E76 指的是"内容按方向 ±12px 交叉"；因为珠和内容是同一个容器，建议只做**非相邻跳跃时**的交叉（`week → all`），相邻切换只保留珠（避免两套位移叠加）。

**App**：`pages/workout-records/all.tsx` import `AllWorkoutsView` → **该页全部手势自动继承**（这是全仓最划算的一页）。

---

### 2.4 `/workouts/[id]` 运动详情（`app/(app)/workouts/[id]/page.tsx` · 服务端 · 265 行）

**交互实体**：组数据面板 `features/workouts/workout-sets-panel.tsx`（两个原生 `range` `:119`/`:134`，表格 `:156-196`）；轨迹 `workout-route-panel.tsx`；海拔 `elevation-profile.tsx`（无 `'use client'`）。

**插在哪里**
1. **E80 手势边缘返回** → `[id]/page.tsx:242` 的根 `<div>`（或全站挂在 `<main>`，用 `pathname` 匹配"详情页"）。**为什么只在详情页**：方案 §E80 明确"仅移动端 + 不接管 iOS 原生边缘手势"；详情页是唯一"后退是最自然动作"的地方，而且 `workout-row.tsx` 那端的 `Morph` 反向转场（`section-nav.tsx:144-146` 的白名单 `MORPH_BACK_TARGETS`）已经确保返回 `/workouts/all` 不会丢上下文 —— 手势返回要和这条白名单对齐，否则只给"后退按钮"做了 morph，手势返回却没有。
2. **E57 长按连续触发** → `workout-sets-panel.tsx:171-193` 的表格行**不适合**（只读表）。真正的落点是"改圈选"：把 `:119/:134` 两个 `range` 换成一个**双拇指滑块**（E61 拇指生长 + 拖动时值气泡升起）。**为什么**：现在是两个独立滑块，手机上要拖两次才能框一段；双拇指是同一件事的一次动作。⚠️ 冲突：`range` 是原生控件，`touch-action` 由浏览器接管；自绘双拇指必须**保留原生 `range` 作为无障碍后备**（方案 §E70/E63 的可达性一章明确"滑动只是快捷方式"）。
3. **E61 滑块拇指生长** → 同上（拖动时拇指 `scale 1→1.18` + 值气泡）。
4. **E68 撤销时间窗** → 这一页现在**没有删除入口**；如果加上（配合 §2.2 的滑动删除），撤销窗必须挂在这里的 Toast。
5. **E21 长按预览** → 不适用（详情页没有列表）。

**App**：`pages/workout-records/detail.tsx` import 了 `WorkoutSetsPanel :45`、`WorkoutRoutePanel :46`、`ElevationProfile :47` → **改这两个组件自动继承**；页面级（摘要卡、心率区间卡）需另改。

---

### 2.5 `/workouts/plans` 训练计划（`features/workouts/plan-board.tsx` · 客户端 · 895 行）

**交互实体**：日行（`:564` 标题 + `:600` 加动作）；动作行 `:619-676`（`<button>` 展开 `:627-676`）；展开后的控件 `:678-745`（两个 `NumberInput` + 一个原生 `<select> :711`）；选动作抽屉 `:841`；浮动保存胶囊 `:481`。

**插在哪里**
1. **E70 拖拽排序（最高优先）** → 插在 `:618` 的 `<ul className="mt-2 space-y-1.5">` 上，item 是 `:626` 的 `<li>`。**为什么绝对成立**：提交 payload 本来就是 `order: index + 1`（`:217`），所以"列表顺序 = 服务端顺序"，拖动只需要改本地数组顺序 —— **不需要动 API、不需要动 DB**。跨日拖动（周一 → 周三）也能表达（把 slot 从一个 day 的数组移到另一个）。
   - 触发：长按 260ms（`:627` 那颗 `<button>` 已经绑定 `onClick`，长按必须自己吞 click）。
   - 视觉：抬起 `scale 1.03` + 阴影 e3 + 源位置留 6% α 占位（方案 §E70 原文），其它行 FLIP 让位 → **复用 `apps/web/src/lib/motion/flip.ts`**（`getFlipState/playFlip`，`dish-board.tsx:20` 已在用）。
   - 键盘等价（方案 §9 硬要求）：`Space` 拾起 → `↑/↓` 移动 → `Space` 落定 → `Esc` 取消，与拖动**共用同一个 `moveSlot(from,to)`**。
2. **E57 长按连续触发** → `:683-692`（目标组数）与 `:698-707`（步长）两个 `NumberInput` 旁各加一对 `−/+`，长按后 400ms 起以 60ms/步加速。**为什么**：这是全站唯一"要连按十几次"的控件（步长 2.5kg 要按到 100kg）；`NumberInput` 现在是纯输入框，手机上调数字必须切键盘。
3. **E63 滑动行操作** → 动作行 `:626` 左滑露出「移除」（`:57` 已 import `Trash2`，删除逻辑在展开区里）。**冲突**：这一行本身可点击展开，滑动与点击的判定必须用 `|dx| > |dy|*1.2 且 |dx| > 12px`（否则纵向滚动时误触）。
4. **E66 弹层拖拽关闭** → 选动作抽屉 `:841-843`（`lg:` 断点下是居中模态）。**为什么**：抽屉里有一个 `overflow-y-auto` 列表 `:866`，下拉关闭与列表滚动同向 → 只在 `scrollTop === 0` 时接管，否则放行。
5. **E81 二次点击确认** → 删除动作不用长按确认：点「移除」后文案变"再点一次确认"，**并按方案 §9 的 2026-10-30 修订保持 8s（不是 3s）**。
6. **E76 Tab 方向感** → 不适用（没有 Tab）。

**App**：`pages/workout-plans/plans.tsx` import `PlanBoard` → **全部自动继承**（组件头注释 `:40-42` 已声明"电脑端与手机端行为逐字一致"）。

---

### 2.6 `/nutrition` 饮食今日（`app/(app)/nutrition/page.tsx` · 服务端 · 325 行）

**交互实体**：热量卡 `:128-165`；宏量卡 `:168-194`（3 条 `Progress`）；体重卡 `:205-248`；餐次卡 `:252-284`（4 行 + 每行 `QuickLogButton :277`）；饮水 `:289`；厨房 4 入口 `:292-307`；目标行 `:310-320`。

**插在哪里**
1. **E57 长按连续触发** → **饮水三颗按钮**（`meal-water-section.tsx:64-77`，`+200/+300/+500`）。**为什么这一页最值**：水是唯一"一天点 8 次"的量；长按 400ms 起以 60ms/次自动累加（每次仍走 `POST /api/water` 会打爆接口 → **本地累加 + 松手只发一次**，`addWater` 当前是"一次点击一次请求"，手势层要攒一个 `pending` 再提交）。
2. **E21/E69 长按预览** → 不适用（餐次行没有详情页）。
3. **E63 滑动行操作** → 餐次行 `:262-283`：左滑露出「记一餐 / 查看日记」。**冲突较大**：这一行右侧已经有两颗按钮（`:277` `+`），左滑会与 `+` 的点击区重叠 → 建议**只对行内文本区**（`:265-270`）生效，右侧按钮区排除。
4. **E66 弹层拖拽关闭** → 这是全站唯一"真正的底部弹层"：`features/foods/quick-log-sheet-body.tsx:233-269`，`Dialog.Content` 在 `:239`，类名 `:248` 是 `fixed inset-x-0 bottom-0 ... max-h-[88dvh] overflow-y-auto rounded-t-xl`。**插在 `Dialog.Content` 的标题栏 `:254-264` 上**（不是整个内容区：内容区里有表单，下拉会与输入冲突）。关闭走 `onClose`（`:233` props）+ `Dialog.Close`（`:258`）。⚠️ 桌面端（`sm:` 断点 `:251` 变成居中模态）必须禁用拖拽关闭。
5. **E61 滑块拇指** → 宏量卡 `:185-190` 的 `Progress` 是只读的 → **不插**。真正的 E61 落点是 `/nutrition/targets`（但它整体不建议，见 §4）与 `/tools/bmi-calculator`。
6. **E84 触觉** → 饮水 +200 的落定用"中"档，撤销用"重"。
7. **E68 撤销** → 记一餐成功后（`quick-log-sheet-body.tsx:180` 表单提交）给"撤销删除这条 meal_log"。

**App**：`pages/nutrition.tsx` import `QuickLogButton`（`:55`）、`WaterSection`（`:56`）→ **E57 饮水、E66 弹层两个手势自动继承**；页面级的卡（`:128-165` 等）是 App 侧重写，需另改。

---

### 2.7 `/nutrition/diary` 饮食历史（`features/foods/nutrition-diary.tsx` · 客户端 · 251 行）

**这是 E72 日期条横滑唯一的天然落点。**

**插在哪里**
1. **E72 日期条横向滑动** → 现在 `:141-177` 是「一颗 ◀ 按钮 + 文本 + 一颗 ▶ 按钮 + 一个 `<input type=date>`」，`shift(days)` 在 `:121-126`。改成：**一行可横滑的日期 pill（前后各 7 天，`scroll-snap-type: x mandatory` + 选中珠），左右另起 24px 渐隐遮罩**，把 `:143`/`:149` 两颗按钮降级为无障碍后备（方案 §9：滑动只是快捷方式）。`<input type=date>` `:160-170` 保留（它是"跳到很久以前"的唯一入口）。
   - **为什么这一页成立**：`date` 是这一页的唯一状态（`:91`），`shift()` 已经封好了；横滑只是换一种调用方式，**零数据层改动**。而且它是"逐日回看"的心智模型 —— 日历条是这个模型最直接的控件。
   - 冲突：`<input type=date>` 在 iOS 上点开会弹系统选择器，如果日期条整块都是手势容器，会把它的点击吞掉 → 手势容器**必须排除** `input` 与按钮。
2. **E64 下拉刷新** → `:139` 根 `<div>`（这一页在 `(app)` 路由里，`<main>` 已有 E64 时不要重复）。
3. **E63 滑动行操作** → `:221` 的 `<li>`（餐次行内）。同样是"删除一餐"，与 `/nutrition` 一致；⚠️ 同一行 `:226-233` 是文本，无按钮重叠，比 `/nutrition` 干净。
4. **E68 撤销时间窗** → 与 3 配套。
5. **E82 滚动位置记忆** → 切换日期后**必须重置到顶部**（否则"从上次的滚动位置开始看新的一天"更怪）；只有"从别的页面返回到本页"才恢复。这是一个容易做错的点，写在落点上。

**App**：`pages/nutrition-log/diary.tsx` import `NutritionDiary`（`:26`）→ **E72/E63 全部自动继承**。

---

### 2.8 `/recipes` 菜谱库（`app/(app)/recipes/page.tsx` · 服务端 · 371 行）

**交互实体**：报头 `:156-209`；搜索 + 筛选 pill 两行 `:212-300`（横滑条 `:244`、`:267`）；排序 Link `:308-322`；网格 `:329-333`（`RecipeCard`）；加载更多 `:336-353`。

**插在哪里**
1. **E21/E69 长按预览** → 卡片网格 `:329-333` → 组件落点 `apps/web/src/features/recipes/recipe-card.tsx`（`<Link>` 从 `:304` 结束，`<Card>` 在其中）。**这是全站最值得做长按预览的地方**：620 道菜，每次点进去都要一个网络往返（详情页是客户端向 `/api/recipes/[slug]` 拉数据，见 `[slug]/page.tsx:6-7`）。长按 260ms → 用**已有的 `initialRecipe` 摘要**（`[slug]/page.tsx:49-98` 的 `getRecipeSummary` 就是为"首屏兜底"写的）渲染一张预览浮层，**松手才真跳**。
   - ⚠️ **关键风险**：`recipe-card.tsx` 现在**没有 `'use client'`**（见文件头 `:1-21`，它是"两端共用的纯展示件"，被 Next 服务端组件和 Vite App 同时渲染）。加手势 = 必须变客户端组件。这**可以接受**（`apps/android-app` 本来就是纯客户端，`'use client'` 在那里是 no-op），但**绝不能顺手 import 任何 `@/lib/data/*`**（文件头 `:10-14` 的警告：会把 prisma 类型拖进 APK 的类型检查）。
2. **E63 滑动行操作** → **不建议**在这个页面：网格是 2 列（`:329` `grid-cols-2`），左滑手势在 2 列网格里方向歧义大，而且卡片是"整块可点"，与 `<Link>` 冲突最重。
3. **E82 滚动位置记忆** → `:148` 根 `<div>`。**这一页最需要**：0.8 屏 ≈ 4 张卡，从详情页返回后从顶上重来 = 白滑一趟。注意这一页是 **URL 分页**（`:340` 换 URL），所以恢复必须在"URL 完全一致"时才生效。
4. **E22 滚动吸附** → 不建议（卡片高度不等，`scroll-snap` 会截断卡片）。
5. **筛选 pill 行** → 已有原生横滑（`:244`/`:267` `overflow-x-auto no-scrollbar`），但**没有边缘渐隐、没有 snap、没有"当前项自动滚入视野"**。方案里 E72 的"边缘 24px 渐隐遮罩"和"选中项居中"可以低成本移植到这里（`section-nav.tsx:99-102` 已经有一份"当前项 `scrollIntoView`"的实现，可复用）。

**App**：`pages/nutrition-lib/recipes-list.tsx` import `RecipeCard`（`:35`）→ **改 `RecipeCard` 自动继承**；`Pill`、搜索表单、排序、加载更多都是页面自己的 JSX（`:32-41` 一组 import 里没有它们）→ **需在 `apps/android-app/src/pages/nutrition-lib/recipes-list.tsx` 再改一次**。

---

### 2.9 `/recipes/[slug]` 菜谱详情 + 烹饪模式（`features/recipes/recipe-detail.tsx` · 客户端 · 1829 行）

**交互实体**：ViewMode `:770`（收藏 `:864`、开始烹饪 `:876`、餐次 `<select> :887`、份数文本 `:899`、写入日志 `:900`）；`SummaryStrip :957`；`NutritionCard :1105`（份数 ± `:1160-1166`）；`RecipeSheet :1281`；`StepList :1546`；`CookMode :1655`（步骤勾选 `:1780-1802`、进度条 `:1733-1740`）。

**插在哪里**
1. **E61 滑块拇指 + E57 长按连续触发** → `NutritionCard` 的份数控件 `:1160-1166`（现在是两颗 `Button` + 一个文本）。这里**是"份数"唯一的输入方式**（ViewMode 里 `:899` 只是只读文本）。建议：`−/+` 支持长按加速（1 份 → 8 份要点 7 次），并在拖动/长按时拇指生长 + 值气泡（E61）。
2. **E68 撤销时间窗** → "写入饮食日志" `:900` 成功后。**为什么这一页最需要**：`logMeal`（`:795-800`）会把整道菜按份数写进 `meal_logs`，写错了要去 `/nutrition/diary` 逐条删。
3. **E21 长按预览** → 不适用（详情页）；**E78 长按菜单**（复制菜名/复制用量）→ 插在 `StepList :1554-1558` 与食材列表 `:1760-1764` 上。**冲突（方案 §4B 硬要求）**：`recipe-detail.tsx` 里若出现原生文本选择（书稿原文有长段落），长按菜单**必须不拦截原生 selection** —— 判定条件是 `window.getSelection()?.toString()` 非空则放行。
4. **E80 边缘返回** → ViewMode 根 `:770` 之后的容器；COOK 模式的"退出烹饪"是 `<Link>` `:1694-1696`，手势返回要和它落到同一个 URL（`/recipes/{slug}`，**不带 `?cook=1`**）。
5. **E66 弹层拖拽关闭** → 这一页没有弹层（`BookScanCard :1016` 是 `<details>` 折叠）→ 不适用。
6. **E70 拖拽排序** → 步骤不可重排（书稿顺序是权威）→ **禁止**。

**App**：`pages/nutrition-lib/recipe-detail.tsx` import `RecipeDetailView`（`:31`）→ **全部自动继承**。

---

### 2.10 `/recipes/new` 新建菜谱（`features/recipes/recipe-editor.tsx` · 客户端 · 572 行）

**结论：这一页不建议加手势**（理由见 §4.1）。仅一条可选：**E70 拖拽排序**（食材行 / 步骤行重排，编辑器里 `ingredients[]`/`steps[]` 是本地区块，重排是纯前端）。若做：挂在食材行列表与步骤行列表上，长按 260ms 抬起 —— 但**必须**确保长按不触发 textarea 的光标/选择（表单行里有 `Textarea`），实现上只能在"行首的拖拽把手"（`⚙`/`⋮⋮` 图标）上起手，不能整行。**风险**：`<select>` `:301/:360` 在 iOS 上是系统滚轮，手势容器包住它会吞掉原生控件。

**App**：`pages/nutrition-lib/recipe-new.tsx` import `RecipeEditor`（`:28`）→ 自动继承。

---

### 2.11 `/foods` 食材库（`features/foods/food-library.tsx` · 客户端 · 661 行）

**插在哪里**
1. **E63 滑动行操作（优先级最高）** → `:355-382` 的行 `<button>`。左滑露出「编辑 / 删除」—— 这两个动作**已经在展开区里**（`:401` 编辑、`:410` 删除），滑动只是把它们提到一级。这与方案 §9 的"每行常驻 44×44 更多按钮"要求一致：滑动是快捷方式，展开区仍是主入口。
2. **E81 二次点击确认** → `:410` 的删除现在是 `window.confirm`（`:218`）—— **这是全站最碍事的一个原生弹窗**，换成"再点一次确认"（8s）能直接消掉一次模态打断。
3. **E68 撤销时间窗** → 与 2 配套（删除后 4.5s 可撤销；服务端是否软删**未读到**，需实现前确认 `remove()` `:217-230` 的接口语义）。
4. **E57 长按连续触发** → 食材编辑器里的营养数字（`:547` 的 `grid-cols-2 sm:grid-cols-4`）是 `NumberInput` → 加 `−/+` 长按加速。**注意**：这属于"表单输入"，只有在"调数值"而非"填文本"时才成立。
5. **E64 下拉刷新** → 这一页数据是客户端 `fetchJson` 拉的，下拉刷新要自己实现重新请求（不是 `router.refresh`）。

**App**：`pages/nutrition-lib/foods.tsx` import `FoodLibrary`（`:31`）→ 自动继承。

---

### 2.12 `/pantry` 冰箱库存（`features/foods/pantry-board.tsx` · 客户端 · 248 行）

**插在哪里**
1. **E57 长按连续触发（这一页的第一优先）** → `:188-211` 的出库 `−` / 入库 `+` 两颗按钮。**为什么必须**：现在每颗按钮旁边还有一个 `NumberInput`（`:181-187`）用来选"这次出几份"，操作链是"先填数字，再点按钮"—— 长按连续触发让"连出 5 份"变成按住 400ms。⚠️ 现在 `changeQuantity`（`:90`）是**每次点击一次 PUT**，长按必须本地累加、松手合并成一次请求（同 2.6 的饮水）。
2. **E63 滑动行操作** → `:164` 的行 `<li>`：左滑「全部出库」（把 `quantity` 一次清零）。**为什么**：临期食材的典型动作就是"一次用完"。
3. **E68 撤销时间窗** → 与 2 配套（出库也是最容易点错的操作之一）。
4. **E81 二次确认** → 与 2 配套（全部出库是破坏性的）。
5. **E64 下拉刷新** → 有 `初始 items` 但 `changeQuantity` 后要靠服务端（未读到是否 `router.refresh`）→ 落点放在页面级。

**App**：`pages/nutrition-lib/pantry.tsx` import `PantryBoard`（`:28`）→ 自动继承。

---

### 2.13 `/mealplan` 备餐计划（`features/recipes/mealplan-planner.tsx` · 客户端 · 462 行）

**这一页已经有 HTML5 拖拽，但触屏不可用 —— E70 是"修既有能力的可移植性"，不是新增功能。**

**插在哪里**
1. **E70 拖拽排序（替换而非叠加）** → 现有实现：菜谱 pill `draggable :242` + `onDragStart :243-246`；放下目标 `onDragOver :308`、`:373`。改造：**保留 `draggable` 给鼠标**（桌面不能退步），**新增指针手势给触屏**（长按 260ms 抬起 → 拖动 → 放下）；两条路径共用一个 `assignRecipe(date, mealType, recipeId)`。
2. **E63 滑动行操作** → 已排好的那一行（`:370-395` 的 `weekDayCells` 区域）：左滑露出「移除」。
3. **E57 长按连续触发** → 不适用（没有数字步进）。
4. **E76 Tab 方向感** → 星期 pill 切换（`:370` 一带）有方向性（周一 ↔ 周日）→ 内容按方向 ±12px 交叉成立。
5. **E66** → 无弹层（"就地选菜" `:425` 是页内 Card，不是浮层）→ 不适用。

**App**：`pages/nutrition-log/mealplan.tsx` import `MealplanPlanner`（`:27`）→ 自动继承。

---

### 2.14 `/shopping` 购物清单（`features/recipes/shopping-list.tsx` · 客户端 · 314 行）

**插在哪里**
1. **E63 滑动行操作** → `:267-274` 的行 `<button>`：左滑「勾选 / 取消勾选」（等价于点击，但**跟手 1:1 的滑动比 44px 的小方块更好命中**，这是超市里单手操作的场景）+ 右滑「删除」。
2. **E70 拖拽排序** → **有条件成立**：按货架分组（`GROUP_ORDER :41`）是服务端定的，但**组内顺序**可以本地重排（超市动线是个人化的）。前提是服务端存不存 `order` —— **未读到** `ShoppingItem` 的 order 字段，需实现前确认；若不存，就只能做"会话内重排"，价值打折。
3. **E68 撤销** → 勾选错了（`toggle :94` 已经乐观更新）→ 撤销比"再点一次"更符合"刚点错"的心智。
4. **E81 二次确认** → 「重新生成本周清单」`:187`（会新建一份清单）→ 换文案确认优于 `confirm`。
5. **E76 Tab 方向感** → `:200-220` 是**手写的分段**（不是 `BeadSegmented`），与全站其它分段观感不一致 → 顺手替换成 `BeadSegmented`（这是 E51 的一致性缺口，不是新手势，但建议一起做）。
6. **E82** → `:154` 根 `<div>`。

**App**：`pages/nutrition-lib/shopping.tsx` import `ShoppingListView`（`:19`）→ 自动继承。

---

### 2.15 `/dishes` 点菜（`features/dishes/dish-board.tsx` · 客户端 · 475 行）

**插在哪里**
1. **E70 拖拽排序** → 三段的"待接单"里 `:346` 的 `<li data-flip-id>`。**为什么成立**：这一页已经有 `getFlipState/playFlip`（`:20`，庆祝动效）→ FLIP 基础设施现成；但**服务端是否存 order 未读到**（`DishRequestView` 里没有 order 字段，`:23-40`）→ 只能做会话内重排 → **降级为"低优先"**。
2. **E63 滑动行操作** → `:346` 行左滑露出状态推进按钮（`:369-375` 的 `nextStatuses`）。**这一页最需要**：状态推进按钮现在挤在行下方的一排小按钮里（`:369-375`），行本身可点进入展开（`:412` 有另一个按钮）→ 滑动能让"接单"从"找按钮"变成"甩一下"。
3. **E68 撤销** → 状态推进 `changeStatus :375` 的成功 Toast（方案 §899 已明确"二次确认 8s 内可撤销"）。
4. **E81 二次确认** → 「取消/改天」这类终态推进（`:465` 的 rest 区块）。
5. **E76 Tab 方向感** → `:307` 三段按钮（手写，非 `BeadSegmented`）→ 同样建议顺手统一（待接单 ↔ 已完成 方向明确）。

**App**：`pages/nutrition-log/dishes.tsx` import `DishBoard` → 自动继承。

---

### 2.16 `/me/notifications` 通知中心（`features/notifications/notification-center.tsx` · 客户端 · 175 行）

**这是 E63/E68 的"教科书页"，方案 §4B.2 里 E63 的"用在"第一项就是"通知"。**

**插在哪里**
1. **E63 滑动行操作** → `:148-167` 的 `<li>` / `<button>`。左滑「标为已读」（= 现在的点击行为 `:151`），右滑「删除」（**现在没有删除功能**，需要新接口 → 只是一个建议，先做左滑）；露出区的按钮必须是 44×44 且**与点击等价**（方案 §9 E63 硬要求）。
2. **E68 撤销时间窗** → 与 1 配套（删除通知）。`toast` 已从 `@ash/ui` import（`:12-15`）。
3. **E82 滚动位置记忆** → `:105` 根容器。⚠️ 这一页有一个坑：切换「全部/未读」分段会 `refresh()` 重新拉（`:59-72`）→ 分段切换后**必须重置滚动**，只有"离开再回来"才恢复。
4. **E64 下拉刷新** → 已经有一个显式的"刷新"语义（`:59` `refresh`），下拉刷新是它的手势化版本，零新逻辑。
5. **E76** → 已经是 `BeadSegmented`（`:129`）→ **已有**，只需补"内容 ±12px 交叉"。
6. **E21/E69 长按预览** → 行本身没有详情页（文件头 `:5` "行内不跳详情"）→ **不适用**；但 **E78 长按菜单**（复制通知正文）可以放在 `:158-160` 的 body 上，成本极低。

**App**：`pages/me-profile/notifications.tsx` import `NotificationCenter`（`:20`）→ 自动继承。

---

### 2.17 `/me` 我的（`app/(app)/me/page.tsx` · 服务端 · 107 行）

**插在哪里**
1. **E21/E69 长按预览** → 封面卡 `<Link> :45` → `<NarrativeCard> :46`。**这一页唯一的深色叙事卡**，长按 → `scale 1.02` + 阴影升档 + scrim，松手进 `/body/profile`。**风险**：`NarrativeCard` 是玻璃材质（`glass-scope`，`app/(app)/layout.tsx:37-45`），`scale` 会让带 `backdrop-filter` 的元素每帧重采样 → 必须用 `translateZ(0)` 之外的**非 scale 表达**（或按 `bottom-nav.tsx:88-99` 的既有结论：这类玻璃元素上"不要做 scale 表演"）。
   → **因此这一页的结论是：长按只做 scrim + 阴影，不做 scale**（这是已知的玻璃性能红线，写在落点上）。
2. **E82 滚动位置记忆** → 短页，收益低 → 可跳过。
3. **E81 二次确认** → 「切换账号」`:49` / 「导出全部数据」`:56-67` 都不是破坏性的 → 不适用。
4. **E63 滑动行** → **不建议**（设置式分组列表，滑动会破坏"设置"的稳定感，且行都是跳转，误触代价高）。

**App**：`pages/me.tsx` import 只有 `setting-list`（`:47`）→ 改 `SettingsLinkRow` 会自动继承；**封面卡在 `pages/me.tsx` 里是重写的** → 需另改。

---

### 2.18 `/stats` 统计（`app/(app)/stats/page.tsx` · 服务端 · 183 行）

**插在哪里**
1. **E76 Tab 方向感** → `features/workouts/stats-panel.tsx:86` 的 `BeadSegmented`（30/90/180）。**已有珠（E51）**，只缺内容方向感；三档是"同一序列的三个窗口"（30 ⊂ 90 ⊂ 180），相邻切换的方向语义成立。
2. **E61 滑块拇指** → 不适用（没有滑块）；但**图表十字准星已存在**（`cartesian-chart.tsx:386-388`），可以在拖动时给数值胶囊（E30 已实现）加"拇指生长"式触感。
3. **E82** → 这一页是"看图表"而不是"找条目" → 恢复位置的收益低于列表页。
4. **E70** → 无列表可拖。
5. 注意：`stats/page.tsx` 有**空数据早返回**（`:122-134`）→ 手势组件不能挂在 page 级别，否则空态页也会被包一层。

**App**：`pages/workout-plans/stats.tsx` import `StatsPanel`（`:34`）、`LoadSurfaceCard`（`:33`）→ 自动继承。

---

### 2.19 `/map` 全局热力图（`app/(app)/map/page.tsx` · 服务端 · 215 行）

**插在哪里**
1. **E80 边缘返回** → 这一页从 `/workouts/[id]` 的轨迹卡进来（或从列表），是"深链落点"→ 详情型的边缘返回成立。
2. **E63 滑动行** → `:134-159` 的轨迹记录 `<li>`：现在整行是 `<Link> :139` → 低优先（这一页主内容是地图，列表只是附属）。
3. **E64** → 地图数据靠 `getDashboardData` + prisma（`:188`）→ 下拉刷新需要 `router.refresh()`；⚠️ 地图是 `HeatmapShell`（`components/map/heatmap-shell.tsx` 客户端懒加载），刷新后**会重建 Leaflet 实例** → 下拉刷新必须 debounce，否则一次刷新手势可能实例化两次。
4. **图上的双指缩放/拖动** → 由 Leaflet 自己接管 → **不要在外面包手势容器**（会吞掉地图手势）。

**App**：`pages/workout-plans/map.tsx` import `HeatmapPanel`（`:53`）→ 改热力图面板自动继承；页面级列表需另改。

---

### 2.20 `/console` PC 控制台（`app/(console)/console/page.tsx` · 服务端 · 308 行 + `features/console/*`）

**结论：这是全站唯一不建议大改手势的复杂页面（PC 专用、鼠标环境）。** 仅两条：

1. **E82 滚动位置记忆** → `features/console/table-browser.tsx` 的网格 `:327`（`overflow-auto`）。**为什么**：改一个单元格后 `load()` 重拉（`:315` `onDone`），滚动位置会跳回顶部 —— 这是这一页最疼的体验问题，而它不是"手势"而是"滚动记忆"，正好属于 E82。
2. **E63 滑动行操作** → 放弃了，改用**已有的行复选框批量选择**（`:388-404`）+ `ConsoleActionPanel`（`:310`）。**理由**：触屏手势在这个页面没有用户（手机上不会打开控制台），方案 §4B 也明确"控制件跟随控件"，不必在纯桌面页堆触屏交互。

**App**：**不继承** —— `apps/android-app/src/routes/**` 里没有任何 console 路由（`routes/index.ts` 的导出里也没有）。若将来要把控制台搬进 App，需要新建 `pages/console/*`。

---

## 3. 其余页面（简写）

| 路由 | 交互实体 | 现在的交互 | 建议 | App |
| --- | --- | --- | --- | --- |
| `/ai` | `ai-chat-panel.tsx`（消息列表 `:323`、输入区 `:492`） | 发送/回车/粘贴/语音/滚动 | **E78 长按复制 AI 回答**（`:323` 的 `overflow-y-auto` 列表里，仅对 `<p>` 生效，不拦截 selection）；**E66** 不适用（全屏不是浮层） | 自动继承（`pages/me-tools/ai-chat.tsx:37`） |
| `/band` | 5 张连接卡 + 日志 `<ul> :348` | 按钮、`<select>`、日志滚动 | **不加手势**（调试页，误触代价高）；仅日志区 `max-h-60 overflow-y-auto` 保持原生 | 部分（5 卡共用；`pages/band.tsx:9-12`） |
| `/body` | `body-charts.tsx` 两张卡 + `DeficitScatter` + `BodyLogForm` | 珠分段（已有）、行内展开表单、图表准星 | **E61**（体脂/围度卡的分段可升级为可拖动阈值）；**E64** 走全站；**E82** 收益中 | 部分（`pages/me-profile/body.tsx` 重写） |
| `/body/profile` | `profile-form.tsx`（6 个 `<select>` + 数字输入） | 表单 | **不加**（§4） | 自动（`pages/me-profile/profile.tsx:22`） |
| `/cycle` | `cycle-tracker.tsx`（记录行、流量三按钮 `:256`） | 按钮、日期输入 | **E63** 记录行左滑（编辑/删除）；**E81** 删除记录二次确认 | 自动（`pages/me-profile/cycle.tsx:23`） |
| `/me/household` | `visibility-editor.tsx`（5 个 `<select>` `:81`） | 下拉 + 保存 | **不加**（§4） | 自动（`pages/me-profile/household.tsx:19`） |
| `/nutrition/targets` | `nutrition-targets-form.tsx`（GET 表单 + 2 个 `<select>`） | 提交后整页重算 | **不加**（§4） | 自动（`pages/nutrition-log/targets.tsx`） |
| `/settings` | `general-settings-form.tsx` / `setting-list.tsx` | 珠分段、`<select>`、下载 | **E81**：只在"清空数据/退出登录"这类行（若存在） | 部分（`pages/me-tools/settings.tsx:` 重写） |
| `/settings/ai` | `ai-settings-form.tsx` | 表单 | **不加**（§4） | 自动（`pages/me-tools/settings-ai.tsx:8`） |
| `/tools` | 两行 `<Link> :23` | 跳转 | 不加（只有 2 行） | **需改** `pages/me-tools/tools.tsx`（无共用组件） |
| `/tools/bmi-calculator` | `bmi-calculator.tsx` | 数字输入 + 刻度 | **E61**（把 BMI 刻度做成可拖动拇指，拖动时实时改身高/体重）；这是全站最适合 E61 的地方之一 | 自动（`pages/me-tools/bmi.tsx:22`） |
| `/tools/calorie-calculator` | `calorie-calculator.tsx`（3 个 `<select>`） | 表单 | **不加**（§4） | 自动（`pages/me-tools/calorie.tsx:24`） |
| `/workouts/import` | `import-panel.tsx` | 上传 + 预览表 | 不加（一次性向导） | 自动（`pages/workout-import.tsx`） |
| `/workouts/new` | `workout-wizard.tsx`（组行 `:337-404`） | 数字输入、加/删组、复制上次 | **E57**（重量/次数步进的 `−/+` 长按加速）；**E70**（动作块拖拽重排，`entries` 是本地数组 `:98-127`，纯前端可做） | 自动（`pages/workout-records/new.tsx`） |
| `/login` `/register` | `auth-form.tsx` | 表单 | **不加**（§4） | 自动（`pages/auth.tsx:23`） |
| `/recipes/import/{bulk,photo,url}` | 三个 import 组件 | 输入/上传/预览 | **不加**（§4）；photo 已有 HTML5 拖拽（`:321`） | 自动（`pages/nutrition-lib/recipe-import-*.tsx`） |

---

## 4. 不建议加手势的地方（含理由）

### 4.1 表单输入类（原生控件优先）
`<input>` / `<textarea>` / `<select>` / `type="date"` 上的任何手势都是**净损失**：它们已被浏览器赋予了选择、光标、滚轮、系统选择器等手势语义，外面再包一层手势容器只会吞事件。清单（带证据行）：

- `/body/profile` → `features/body/profile-form.tsx:136/161/181/194/204/214`（6 个 `<select>`）
- `/settings/ai` → `features/settings/ai-settings-form.tsx:213/227`
- `/settings` → `features/settings/general-settings-form.tsx:192/206/220`
- `/me/household` → `features/household/visibility-editor.tsx:81`（5 个 `<select>`）
- `/nutrition/targets` → `features/foods/nutrition-targets-form.tsx:64/100`（GET 表单，提交即整页重算，"拖"没有中间态可展示）
- `/tools/calorie-calculator` → `features/body/calorie-calculator.tsx:111/123/136`
- `/recipes/new` → `features/recipes/recipe-editor.tsx:301/360`
- `/recipes/import/photo` → `features/recipes/import-photo.tsx:299`
- `/nutrition/diary` 的日期选择器 → `nutrition-diary.tsx:160`（**注意**：E72 日期条横滑在第 1 条 pill 行做，`:160` 的 `<input type=date>` 必须原样保留并排除在手势容器外）
- `/band` → `app/(app)/band/page.tsx:236/281`
- `/workouts/plans` 的「递进方式」→ `plan-board.tsx:711`（原生 `<select>`，**不要**换成手势轮盘；它只有 3 个选项，换手势反而更难选）

### 4.2 原生滚动区 / 第三方接管区
- **图表绘图区**：`styles/dataviz.css:34` 已设 `touch-action: pan-y`（`.fx-chart__plot`），`cartesian-chart.tsx:386-388` 已用 `setPointerCapture` 做横向准星 → **不要**再叠手势（会双写 pointer 事件）。
- **Leaflet 地图**：`components/map/heatmap-shell.tsx` + `leaflet-heatmap.tsx` / `leaflet-route-map.tsx` → 双指缩放/拖动归 Leaflet；外面套 E63/E64 会互相抢。
- **长列表内部滚动**：`plan-board.tsx:866`（选动作抽屉内的 `overflow-y-auto`）、`ai-chat-panel.tsx:323`、`console-actions.tsx:283/555`、`table-browser.tsx:215` → E66 下拉关闭只能在这些容器的 `scrollTop === 0` 时接管。
- **`<details>` 折叠区**：`dish-board.tsx:458`、`console/page.tsx:300` → 原生 toggle，不要手势化。
- **底部导航 / 顶栏 / 二级导航（玻璃元素）**：`bottom-nav.tsx`、`app-header.tsx`、`section-nav.tsx:117-121` → 已有液滴/滚入行为；`backdrop-filter` 元素上做 `scale` 会每帧重建 backdrop root（`bottom-nav.tsx:88-99` 的既有结论），**禁止**在玻璃上做 E21 的 `scale 1.02`。

### 4.3 「滑动会与页面横滑冲突」的 2 列网格
- `/recipes` 的封面网格（`recipes/page.tsx:329` `grid-cols-2`）：左滑行操作**不成立** —— 2 列布局里用户无法区分"滑这张卡"和"横向浏览网格"，且卡片整块是 `<Link>`。
- `/nutrition` 的「厨房 4 入口」（`:294` `grid-cols-2`）：同理不成立。
- 结论：**E63 只用于"1 列、行高 ≥44px、整行同质"的列表**（通知、采购、食材、库存、餐次、计划、点菜行）；所有 2 列以上网格改用 **长按预览（E21/E69）**。

### 4.4 一次性向导 / 不可逆的写入
`/workouts/import`、`/recipes/import/*`、`/recipes/new`、`/workouts/new` → 手势的价值在"高频重复"，这些页面一次只走一遍；加手势只会增加误操作。

### 4.5 删除/危险操作的**唯一**入口不能是滑动手势
方案 §9（`docs/视觉特效方案-v3.md:1066-1069`）硬要求：滑动只是快捷方式，每行必须另有常驻可达入口。→ 本清单里所有 E63 都**不删掉**原有的展开区按钮 / 详情页按钮，只做加法。

---

## 5. App 侧继承核对（实证：`apps/android-app/src/pages/**` 的 import 清单）

**自动继承（27 页）** —— Web 侧改共用组件即生效：

| 路由 | Android 页面文件 | import 证据 |
| --- | --- | --- |
| `/ai` | `pages/me-tools/ai-chat.tsx` | `:37 AiChatPanel` |
| `/body/profile` | `pages/me-profile/profile.tsx` | `:22 ProfileForm` |
| `/cycle` | `pages/me-profile/cycle.tsx` | `:23 CycleTracker` |
| `/dishes` | `pages/nutrition-log/dishes.tsx` | `DishBoard` |
| `/foods` | `pages/nutrition-lib/foods.tsx` | `:31 FoodLibrary` |
| `/me/household` | `pages/me-profile/household.tsx` | `:19 VisibilityEditor` |
| `/me/notifications` | `pages/me-profile/notifications.tsx` | `:20 NotificationCenter` |
| `/mealplan` | `pages/nutrition-log/mealplan.tsx` | `:27 MealplanPlanner` |
| `/nutrition/diary` | `pages/nutrition-log/diary.tsx` | `:26 NutritionDiary` |
| `/nutrition/targets` | `pages/nutrition-log/targets.tsx` | `NutritionTargetsForm` |
| `/pantry` | `pages/nutrition-lib/pantry.tsx` | `:28 PantryBoard` |
| `/recipes/[slug]` | `pages/nutrition-lib/recipe-detail.tsx` | `:31 RecipeDetailView` |
| `/recipes/new` | `pages/nutrition-lib/recipe-new.tsx` | `:28 RecipeEditor` |
| `/recipes/import/bulk` | `pages/nutrition-lib/recipe-import-bulk.tsx` | `:17 RecipeImportBulk` |
| `/recipes/import/photo` | `pages/nutrition-lib/recipe-import-photo.tsx` | `:29 RecipeImportPhoto` |
| `/recipes/import/url` | `pages/nutrition-lib/recipe-import-url.tsx` | `:19 RecipeImportUrl` |
| `/settings/ai` | `pages/me-tools/settings-ai.tsx` | `:8 AiSettingsForm` |
| `/shopping` | `pages/nutrition-lib/shopping.tsx` | `:19 ShoppingListView` |
| `/stats` | `pages/workout-plans/stats.tsx` | `:34 StatsPanel` / `:33 LoadSurfaceCard` |
| `/tools/bmi-calculator` | `pages/me-tools/bmi.tsx` | `:22 BmiCalculator` |
| `/tools/calorie-calculator` | `pages/me-tools/calorie.tsx` | `:24 CalorieCalculator` |
| `/workouts/all` | `pages/workout-records/all.tsx` | `AllWorkoutsView` |
| `/workouts/import` | `pages/workout-import.tsx` | `ImportPanel` |
| `/workouts/new` | `pages/workout-records/new.tsx` | `WorkoutWizard` |
| `/workouts/plans` | `pages/workout-plans/plans.tsx` | `PlanBoard` |
| `/login` | `pages/auth.tsx` | `:23 AuthForm` |
| `/register` | `pages/auth.tsx` | `:23 AuthForm` |

**部分继承（11 页）** —— 共用组件的手势自动继承，但**页面级 JSX 的手势要在 android 侧再写一遍**：

| 路由 | Android 重写页 | 已共用的实体 | 需要在哪再改 |
| --- | --- | --- | --- |
| `/` | `pages/today.tsx` | `ActivityRings :40`、`QuickLogButton :41`、`MuscleMapCardLazy :42` | `pages/today.tsx`（今日训练行 / 三张窄卡） |
| `/workouts` | `pages/workouts.tsx` | `ActivityRings :50`、`MuscleMapCardLazy :51`、`HrZoneBar :52`、`DeviceRow :53`、`WorkoutRow :54` | `pages/workouts.tsx`（三环卡、ACWR 卡、心率区间卡） |
| `/nutrition` | `pages/nutrition.tsx` | `QuickLogButton :55`、`WaterSection :56` | `pages/nutrition.tsx`（热量/宏量/体重/餐次/厨房入口） |
| `/body` | `pages/me-profile/body.tsx` | `body-charts :33`、`DeficitScatter :34`、`BodyLogForm :35` | `pages/me-profile/body.tsx`（摘要卡、缺口卡） |
| `/band` | `pages/band.tsx` | `BandDirectCard :9`、`BandTodayCard :10`、`PhoneRelayCard :11`、`XiaomiProtocolCard :12` | `pages/band.tsx`（读数块、日志） |
| `/map` | `pages/workout-plans/map.tsx` | `HeatmapPanel :53` | `pages/workout-plans/map.tsx`（轨迹记录列表） |
| `/me` | `pages/me.tsx` | `setting-list :47` | `pages/me.tsx`（封面叙事卡） |
| `/recipes` | `pages/nutrition-lib/recipes-list.tsx` | `RecipeCard :35` | `pages/nutrition-lib/recipes-list.tsx`（Pill / 搜索 / 排序 / 加载更多） |
| `/settings` | `pages/me-tools/settings.tsx` | `general-settings-form :32`、`setting-list :38`、`OfflineBanner :27` | `pages/me-tools/settings.tsx`（账号/导出/控制台链接） |
| `/workouts/[id]` | `pages/workout-records/detail.tsx` | `WorkoutSetsPanel :45`、`WorkoutRoutePanel :46`、`ElevationProfile :47`、`sportIcon :43`、`Morph :44` | `pages/workout-records/detail.tsx`（摘要卡、心率区间卡） |
| `/tools` | `pages/me-tools/tools.tsx` | **无**（该文件没有任何 `@/` import） | `pages/me-tools/tools.tsx`（两行列表需重写一遍） |

**不继承（1 页）**：`/console` —— `apps/android-app/src/routes/**` 无 console 路由。

> ⚠️ 补充：Android 侧有 `shims/motion-morph.tsx`（`:4` 注释说明"不能用产品那份 `@/lib/motion/morph`"）。→ 若 E70/E63 复用了 `apps/web/src/lib/motion/flip.ts`（`dish-board.tsx:20` 的 `getFlipState/playFlip`），**必须先确认 App 侧 `flip` 的可用性**；不然后续 `/dishes`、`/workouts/plans` 的拖拽在 APK 里会静默退化成"没有让位动画"。本清单**未读到** Android 侧对 `lib/motion/flip` 的 shim —— 需要落地时补。

---

## 6. 落地顺序建议（按"一处改多处受益"排序）

1. **手势原语层**（§0 列的 6 个文件）—— 没有它，后面每一页都会各写一套 `pointerdown/setTimeout`。
2. **`WorkoutRow`**（`workout-row.tsx:69`）—— 一次改动同时命中 `/`、`/workouts`、`/workouts/all`、App 三处（E21/E63）。
3. **`RecipeCard`**（`recipe-card.tsx:306`）—— 命中 `/recipes` + App 菜谱列表（E21）。注意必须变客户端组件且不得引服务端模块。
4. **`all-workouts-view.tsx` + `NutritionDiary` + `NotificationCenter` + `PantryBoard` + `FoodLibrary`** —— E63/E64/E82/E68 的四个"标准列表页"，App 全自动继承。
5. **`PlanBoard`**（E70，payload 已按 `order: index+1`）→ **`MealplanPlanner`**（E70 触屏版）→ **`ShoppingListView`**（E63）。
6. **`QuickLogSheetBody`**（E66，全站唯一底部弹层）+ **`WaterSection`/`PantryBoard` 的 `+`/`−`**（E57）。
7. **`<main>` 级 E64 + E82**（`app/(app)/layout.tsx:76`）—— 最后做：它会和所有页面的局部滚动逻辑交互，必须等各页稳定后再上。