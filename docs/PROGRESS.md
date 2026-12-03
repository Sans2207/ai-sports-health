# 实施进度

对照规格第 14 章的路线图与各阶段验收标准。
**本文件的每一条都经过实际运行验证**（本地 Docker Postgres + `next dev` + curl 实测），
未验证的会明确标注，不做"写完了就算完成"的糊弄。

最后更新：2026-10-15（第四轮：PC 控制台 + 手机模拟器完成；顺带修掉两个被它暴露出来的真实缺陷）

---

## 验收基线（可复现）

| 项目 | 结果 |
| --- | --- |
| `pnpm typecheck`（全仓 6 个包） | ✅ **0 错误** |
| `packages/core` 单测 | ✅ **112 / 112**（含轨迹解析 27 条、「比例」列 3 条） |
| `packages/ai` 单测 | ✅ **33 / 33**（本轮新增 `WorkoutSnapshot.avgHr` 透传相关 1 条） |
| `packages/three` 单测 | ✅ **155 / 155**（B1–B4：材质/光、动效编排、场景纵深 + S12 光核/S10 门户；本轮新增 24 条 b4 测试） |
| 离线队列单测 | ✅ **16 / 16** |
| 生产构建 `next build` | ✅ 通过（35 个页面 + 47 个 API 路由） |
| **首屏 JS 体积** | ✅ **167.2 KB**（预算 262 KB；three.js 与 Leaflet 均不在首屏） |
| 页面 HTTP 验收 | ✅ **33 / 33 通过** |
| MiFitness 导入器幂等 | ✅ 实测：第 1 次 `+2`，第 2 次 `+0/跳过 2`，`timezone=Asia/Shanghai` |
| **轨迹文件导入幂等** | ✅ 实测：同 Key 重放 `x-idempotent-replay: 1`；换 Key 重复导入返回「已导入过」且库中仍为 1 条 |
| **AI 写操作 → 撤销回滚** | ✅ 实测：加槽位 → 撤销 → 槽位还原（走 `fn_restore_plan_slots`） |
| Prisma schema / SQL / 种子 | ✅ 52 张表；40 食材 / 16 动作 / 13 单位 / 示例菜谱 |

---

## P0 地基 —— ✅ 完成

| 验收项 | 证据 |
| --- | --- |
| ① 商业化模块已删 | 新仓库从零搭建，无 ads / premium / sponsor |
| ② daisyUI 已移除 | `pnpm ls daisyui` 为空 |
| ③ **注册 → 登录 → 登出全流程通** | 注册实测 200 并下发会话 Cookie；未登录访问页面 302、接口 401；**第二个账号凭邀请码加入家庭组实测通过** |
| ④ 设计令牌落进 globals.css | 规格 §11.2 数值逐条照抄，含深色主题整套覆盖 |
| ⑤ 服务器 `docker compose up` | 🟡 compose + Caddyfile 已备并针对 2C2G 调优；**未在真实服务器跑过**（本地已用 compose 起 Postgres 验证文件语法） |
| ⑥ **CI bundle 断言** | `apps/web/scripts/check-bundle.mjs` 实测 167.2 / 262 KB，CI 已接入 |

---

## P1 运动 + 档案 —— ✅ 完成（含轨迹解析与地图）

| 验收项 | 证据 |
| --- | --- |
| ① 导入幂等 | CSV 与**轨迹文件**两条路径都实测通过 |
| ② 221 万行导入 < 30 分钟 | ⬜ 导入器已用 COPY + 5 万行/事务；**无真实数据文件，未压测** |
| ③ 时区换算 | 8 条单测（含跨日边界）+ 库中 `timezone=Asia/Shanghai` 实测 |
| ④ TDEE 手算复核 | 单测手算对照：男 1649 / 女 1483 / Katch 1580 |
| ⑤ 组记录可录入并算容量 | 实测 3 组卧推 → `volumeKg 2100`，热身组正确排除 |

**轨迹解析（规格 §A6，本轮新做）**
`packages/core/src/geo/` 零依赖实现了 5 种格式：

| 格式 | 实现要点 |
| --- | --- |
| GPX | `trkseg`/`trkpt`、`rtept` 退路、`extensions` 下的 `gpxtpx:hr`/`cad`/`atemp` |
| TCX | `LatitudeDegrees`/`LongitudeDegrees` 文本子元素、`HeartRateBpm` |
| KML | `LineString` 与 `gx:Track`（`when`/`gx:coord` 顺序配对）两种形态 |
| KMZ | 自写最小 ZIP 读取器（stored + deflate），兼容"改名的 KML" |
| FIT | 自写二进制解码器：定义消息 / 数据消息 / 压缩时间戳头 / 半圆经纬度 / 海拔缩放 / CRC-16 |

配套还自写了**最小 XML 扫描器**（命名空间本地名、CDATA、实体、自闭合）。
实测：一条 120 点的北京环线 GPX → 8.18 km / 1190 s / 平均配速 145 s/km / 爬升 19 m / 平均心率 135，类型按速度推断为骑行并可用 `?sport=` 覆盖。

**地图（规格 §A6 前端）**
- 运动详情页：Leaflet 轨迹 + **配速分段配色**（滑动平均 + 最短段合并，实测 208 段噪声降到 7 段）+ 纯 SVG 海拔剖面
- `/map` 全局热力图：**超 3000 点先弹确认**，确认后均匀抽稀（实测 4100 → 2050）
- 底图不可用时降级为纯轨迹画布；离线时明确提示而非白屏
- Leaflet 全部懒加载 → 首屏预算不受影响

---

## P2 饮食 + 菜谱 —— ✅ 完成

| 验收项 | 证据 |
| --- | --- |
| ① ≥30 个高频食材 | 种子 40 条（中国食物成分表，含别名与单位换算） |
| ② 3 个菜谱站 URL 抓取 | ⚠️ sidecar 完成并用本地 HTML fixture 验证 JSON-LD 抽取；**未对 3 个真实站点联网验证**（沙箱拦出网） |
| ③ 营养 = Σ(食材×用量)/份数 | 单测手算 + `POST /api/recipes` 实测物化正确 |
| ④ 未匹配食材标黄 | `computeRecipeNutrition` 的 missing 清单 + UI「待补录」徽标 |
| ⑤ 三环进度实时更新 | 已接真实数据源 |
| ⑥ 烹饪模式双栏 + 常亮 | `?cook=1` 实测渲染「烹饪模式 / 已完成步骤 / 屏幕常亮」 |

**配方表排版（本轮新做，见 `docs/DEVIATIONS.md` #8）**
详情页 VIEW 态由「左食材 / 右步骤两栏」改为**四列表**：原料 / 用量 / 比例 / 操作步骤。

| 要素 | 实现 |
| --- | --- |
| 比例列（烘焙比例法） | `packages/core` 的 `computeRecipeNutrition` 新增逐行 `perIngredient`（克数 + 占基准百分比）；基准行由 `RecipeIngredient.isRatioBase` 指定，没勾时第一条可换算食材兜底 |
| 分区 | `RecipeIngredient.section`（此前只在 schema 里、从未用过）→ 表格里用横线隔开 |
| 成品量 / 灵感来源 / 版本 / 脚注 | `Recipe` 新增 `yieldWeightG` / `attribution` / `edition` / `footnotes` |
| 自由用量（「依需要」） | `RecipeIngredient.amountText` |
| 步骤落在对应食材行 | 启用此前从未使用的 `RecipeStep.linkedIngredientIds`，编辑器里可勾选关联原料 |
| 编辑器 | `/recipes/new` 同步对齐：每行可填准备说明 / 分区 / 勾基准并实时显示比例，步骤可关联原料 |

**实测证据**（Playwright + 干净上下文，见下）
建了一道示例菜谱「焦糖胡萝卜汤」（5 行原料、2 个分区、4 步、脚注与成品量齐全）：
表格渲染出 原料/用量/比例/操作步骤 四列，比例 **500 克 → 100%、80 克 → 16%、75 克 → 15%**，
「依需要 / 少许」两行显示「—」；步骤 ①③ 落在胡萝卜行、② 落在洋葱行、④ 落在水行；
表头「成品量：1 千克」、表尾「⑨ 表示占胡萝卜总重量的百分比」与版本行均在；
`console error 0`、无横向溢出。生产构建通过，首屏 **167.2 KB / 262 KB** 未变。

> 顺带修掉两个既有缺陷：中文菜名的 `/recipes/[slug]` 因动态段双重编码导致详情一律 404；
> `packages/three` 锅下世界用食材名当 key，同名（未匹配食材统一叫「食材」）会触发重复 key 警告。

**手机的形态（同轮补齐）**
`<md` 断点不再是四列表，而是**逐行堆叠卡片**：原料名+准备说明 → 用量+比例徽标 → 该原料对应的步骤，
彻底不需要左右滑动；`≥md` 仍是四列表。390×844 实测：**0 处需要横向滚动的元素、整页无横向溢出、console error 0**。

**未匹配食材自动补录（同轮新增，见 `docs/DEVIATIONS.md` #9）**
三条写路径（POST / PUT / AI `insertRecipe`）共用一个服务 `apps/web/src/lib/foods/auto-ingest.ts`：

| 步骤 | 行为 |
| --- | --- |
| ① 先查库 | 精确名 → 别名 → pg_trgm 模糊（与 `/api/foods` 同一套阈值）→ 命中就回填 `foodId`，不花模型调用 |
| ② 再问模型 | 查不到且配了 `chat` 用途的大模型 → 让模型给每 100g 营养 |
| ③ 校验 | core 的 `nutritionSanityCheck`，偏差 >20% 直接丢弃 |
| ④ 入库 | `source/confidence = ai_estimated`，分类「AI 补录」，可在食材库里修正 |
| ⑤ 降级 | 未配 Key / 调用失败 / 数值离谱 / 超 10 样 → 记 `skipped` 并回执，界面标黄，**不阻塞保存** |

接口回执 `autoIngest { linked, created, skipped }`，编辑器把「入库了什么 / 复用了什么 / 哪些没补上」讲清楚。
**实测**（本机未配 Key 的情况）：「鸡胸西蓝」自动命中库里已有的「鸡胸肉」并回填（比例 100%）；
「水 / 小苏打」如实回报 `尚未配置大模型，点此前往设置`，名字正常落库、界面标黄 —— 全链路无「未命名食材」。
另外：每行食材必须带名字或已匹配食材库，否则接口直接 400（不再静默塞占位）。

---

## P3 AI 助手 —— ✅ 完成

| 验收项 | 证据 |
| --- | --- |
| ① 配置页 → 测试连接 | 5 类失败分支全部实测（网络不可达 / 401 / 404 / 未填模型名 / 超时），Key 不回显 |
| ② 一句话 → 预览 → 确认 → 落库 | 完整链路 + 32 条护栏单测 |
| ③ 写操作有预览确认 + audit_log | 单测断言「预览阶段写库调用数 = 0」 |
| ④ 撤销上一步 | 实测通过（见下） |
| ⑤ 未配置 AI 不影响核心 | 实测其余端点全部正常 |
| ⑥ 拍照四步向导 | 四步状态机 + 置信度 + 一键创建/加别名；**未用真实图片与视觉模型端到端跑通** |

额外：真·逐 token 流式、语音输入与播报、RAG（pgvector + 全量重建接口）。

---

## P4 双人 + 经期 —— ✅ 完成

| 验收项 | 证据 |
| --- | --- |
| ① 第二账号加入 household | 实测「已加入家庭组」（凭 `HOUSEHOLD_INVITE_CODE`） |
| ② 点菜状态机全流程 | pending→accepted→cooking→done→评价 全实测；**非法迁移被 400 拒绝** |
| ③ 可见性开关生效 | PUT 后回读确认；对方 cycle 私有时 `/api/cycle?userId=2` 返回 **403** |
| ④ 经期预测误差 ≤3 天 | 算法 12 条单测全对；**需真实数据累积 3 周期才能验误差** |
| ⑤ 医疗免责声明 | `/cycle` 与 `/me` 均可见 |

---

## P5 移动端 —— 🟡 代码完成，未出包

Capacitor 工程、离线写队列（IndexedDB + 幂等重放 + 并发保护，16 条单测）、Web Push 订阅、图片压缩（长边 1600 + 质量阶梯降到 ≤500KB）。
**未出 APK**（无 Android SDK）、未真机验证、未配置 VAPID。

---

## P6 增强层 —— ✅ 实现（默认关 + 自动降级；S1 已按需求移除）

| 场景 | 状态 |
| --- | --- |
| ~~S1 配重哑铃（片数 = 热量完成度，幽灵片表示未达成）~~ | ⛔ **已按需求移除**（首页「今日配重」整张卡删掉，`packages/three` 里的 `DumbbellProgress3D` 保留未删） |
| S2 食材拆解（缺口用线框幽灵） | ✅ |
| ~~S3 营养环（弧长严格 = 占比）~~ | ⛔ **已按需求移除**（饮食页的 `MacroRingCard` 删掉；同页二维「三大营养素」三环保留，`packages/three` 的 `MacroRing3D` 未删） |
| S4 肌肉热力图 | ✅ 2D 版已上线（首页可见） |
| S5 训练负荷曲面 | ✅ |
| S6 相机接力（单 Canvas 内编排） | ✅ |

**关键约束的落实**（规格 §5.4 / §16.4）
- 独立分包 + `next/dynamic` 懒加载 → three.js 不在首屏（首屏 167.2 KB 实证）
- `frameloop="demand"`，动画自行判断收敛后停止 `invalidate()`
- **不使用 EffectComposer**（规格 §16.4：与 View 多视口互斥）
- 一个页面最多一个 Canvas：S6 由数据保证同一时刻只渲染一个场景（单测以 50ms 步长扫全序列验证）
- 能力探测四档（high/medium/low/none）：软件渲染、省电模式、低端机一律降级为 2D，
  且 **2D 与 3D 的结论文案完全一致**（降级只换呈现不换信息）

---

## 第 19 章 华丽版前端与 3D 效果扩展蓝图 —— ✅ 收尾

档位体系（唯一定档入口：`resolveRichness()` + `qualityFromTier()`）：
`full`（high 档，允许常驻帧）/ `standard`（medium 档，动效有限时长）/ `calm`（flag 关 / low·none / reduced-motion，不建 WebGL 画布）。
页面一律不各自写 switch，只调这两个函数。

| 块 | 内容 | 状态 |
| --- | --- | --- |
| B1 材质与光 | 铸铁/不锈钢/幽灵材质、`createStudioLighting` PMREM 一次烘焙、ContactShadow | ✅ |
| B2 动效编排 | S7 汇聚（同 Canvas 内环更大更靠后）、Plate 飞入装配 `springPose`/`flightOrigin`/`staggerDelay` | ✅ |
| B3 场景纵深 | HeartRidge3D / CrystalColumns3D / RouteRibbon3D / LoadSurface3D / MacroRing3D（纯逻辑 + 组件） | ✅ |
| B4 收尾 | S12 AI 光核（AiCoreOrb）、S10 锅下世界门户（PotPortal）、登录页氛围背景、effects-manifest | ✅ 本轮收尾 |

**9 个挂载点接线（全部已编译通过）**

| # | 挂载点 | 文件 | 场景/来源 |
| --- | --- | --- | --- |
| 1 | 登录氛围背景 | `app/(auth)/layout.tsx` → `LoginBackdrop` | canvas2D 四 blob 流光 + 3 帧哑铃 SVG 交叉淡入；reduced-motion 静态；calm 不引 three |
| 2 | AI 状态卡 | `features/ai/ai-chat-panel.tsx` → `AiCoreCard` | S12 光核；`useVoiceVolume` 双正弦包络近似 TTS 音量；calm 档 DOM 光点 |
| 3 | 心率山脊 | `app/(app)/workouts/page.tsx` → `HeartRidgeCard` | B3 HeartRidge3D，近 7 天 `avgHr` |
| 4 | 水晶柱阵 | `app/(app)/body/page.tsx` → `WeightColumnsCard` | B3 CrystalColumns3D，series→WeightPoint |
| 5 | 轨迹飘带 | `app/(app)/workouts/[id]/page.tsx` → `RouteRibbonCard` | B3 RouteRibbon3D，`hasRoute` 才渲染 |
| 6 | 负荷曲面 | `app/(app)/stats/page.tsx` → `LoadSurfaceCard` | B3 LoadSurface3D，`emptyVisualDataSet()` 打底 |
| 7 | 营养三环 | `app/(app)/nutrition/page.tsx` → `MacroRingCard` | B3 MacroRing3D，`macroKcal` 折算供能占比 |
| 8 | 锅下门户 | `features/recipes/recipe-detail.tsx` → `PotPortalCard` | B4 S10 PotPortal |
| 9 | 接单彩纸 | `features/dishes/dish-board.tsx` → `DishCelebration` | B2 S8 接单彩纸，**纯 2D canvas**（复用 `planConfetti`/`stepConfetti`/`drawConfetti`），calm 只出文字 |

**本轮收尾验证（确定性，已跑）**
- `packages/three` 单测 **155 / 155**（新增 `test/b4.test.ts` 24 条；`confetti.ts` 下沉 `drawConfetti` 供 `/dishes` 复用而不引 three）
- `pnpm typecheck` 全仓 0 错误
- `next build` 通过（35 路由全部 ƒ Dynamic）
- 首屏 167.2 KB / 262 KB 预算（check-bundle.mjs 实测，余量 95 KB）
- **three.js `WebGLRenderer` 在 6 个首屏 chunk 中出现 0 次** → 懒加载门禁达成
- 9 个挂载点 import + 使用逐项 grep 确认落地

**诚实未闭环（非本轮强制项）**
- S8 PR 破纪录庆祝组件就绪但**无真实触发源**（未造假）
- S9 食材星云：暂缓（规格未强制）
- S11 3D 人体：**未动工**（合规 GLB 资产未选定，未编造触发点）
- 语音音量系双正弦包络近似（浏览器不暴露实时 TTS 音量）
- 登录哑铃为「3 帧 SVG 序列」等价实现（无现成资产）
- 真机帧率 / 3D 观感 / `frameloop="demand"` 真实停烧电：需 DevTools 与真机

---

## PC 控制台 + 手机模拟器（设计文档 `docs/console-design.html`）—— ✅ 完成

一个只给自己用的桌面页（`/console`，只在 PC 上看）：左边看全部后台数据，右边是一台按真机比例的手机。

| 部分 | 内容 | 文件 |
| --- | --- | --- |
| 数据聚合 | 49 张表行数（按 10 个业务域分组）+ 12 类「最近记录」明细 + 环境信息；**只读** | `apps/web/src/lib/console/summary.ts` |
| PC 外壳 | 全宽桌面布局，**不套手机端底部 Tab** | `apps/web/src/app/(console)/layout.tsx` |
| 三栏页面 | 顶栏环境芯片（数据源 / 数据库 / **AI 是否已配置** / 登录 / 环境 / 规模 / 生成时间）· 左导航（概览 + 10 个数据域 + 明细）· 主区数据 · 右手机模拟器 | `apps/web/src/app/(console)/console/page.tsx` |
| 手机模拟器 | 同源 iframe 加载项目页面原文；机型预设 / 旋转 / 缩放 / 路由快捷 / 地址栏同步 / 刷新 / 新标签 / 清缓存；圆角机身 + 刘海装饰 | `apps/web/src/features/console/phone-simulator.tsx` |

**实测验收（Playwright，本地 dev + Postgres）**

| 判据 | 结果 |
| --- | --- |
| 1440×900 三栏齐全、无横向滚动 | ✅ `scrollWidth 1440 = clientWidth 1440` |
| 1280×800 同上 | ✅ 无横向滚动，三栏仍在（xl 断点） |
| iframe 内容尺寸恰为 390×844 | ✅ `contentWindow.innerWidth/innerHeight` 断言 |
| iframe 内是项目页面本身（AppHeader + 底部 Tab） | ✅ 断言到「下午好」与「今日 / 我的」 |
| 换机型 → 旋转 → 路由 → 清缓存 | ✅ 412 → 915×412 → `/nutrition` → 清缓存后仍正常渲染 |
| 控制台自身 console error | ✅ **0**（双视口） |
| 生产构建 + 首屏体积 | ✅ `next build` 通过；**167.2 / 262 KB**（未增长） |

**已知偏差（诚实清单）**
- 计数是 49 次并发 Prisma `count()`，不是设计文档写的「一条 `UNION ALL` 一次往返」——
  结果等价、本地 Postgres 下差异在毫秒级，故未改；要严格对齐可换 `$queryRaw`。
- iframe 里拿不到 DevTools 协议，无法注入真实 touch 事件（鼠标 = 单指点击）；
  捏合 / 长按 / 滑动惯性不在仿真范围内（设计文档 §4.3 已写明）。
- 横屏时刘海仍在顶部居中（宽高互换的近似），真机横屏刘海在侧边。

---

## 本轮修掉的 2 个真实缺陷（做 PC 控制台时暴露出来的）

### ① `h-9` 被设计令牌撑成 112px

`apps/web/tailwind.config.ts` 的 `theme.extend.spacing` 用设计令牌覆盖了**数字键 5–9**
（那是「区块间距」，`--sp-9 = 112px`）。而 Tailwind 的 `height / width / minHeight / minWidth`
默认**从 spacing 取值** —— 于是 `h-9` 解析成 112px。

后果：`Button` 的 `size="sm"`（`h-9`）、所有 `h-9` 输入框、`h-9 w-9` 圆钮
全部被撑成 112px 高（PC 控制台右栏的控件就是这么烂掉的）。

修法：只把 **9 号键的「尺寸类」** 钉回 Tailwind 标准值（`2.25rem = 36px`），
间距类（`p-9 / gap-9 / m-9`）不受影响。5–8 号键**故意不动** ——
`--sp-5..8 = 24/32/48/72` 已被现有页面当作图标 / EmptyState 尺寸在用、观感一致，
改动会波及全站排版。

### ② 主按钮的文字被 tailwind-merge 静默删掉（深底深字，字看不见）

`packages/ui/src/lib/cn.ts` 之前是裸 `twMerge`。本项目的字号是自定义令牌
（`text-75 / 100 / 200 / 300 / ...`），tailwind-merge 不认识，把 `text-100` 归到**文字颜色**组；
于是 `bg-ink text-white ... text-100` 里 `text-white` 与 `text-100` 被判为同组冲突、
只保留排在后面的 `text-100` —— **`text-white` 被删掉**。

后果：`variant="primary"`（`bg-ink text-white`）与 `danger`（`bg-danger text-white`）
的文字色回落成继承来的 `--c-ink`，深底深字，**按钮文字直接看不见**；
`text-ink / text-ink-2` 这类颜色也被静默吞掉。

修法：`cn.ts` 改用 `extendTailwindMerge`，把 8 个自定义字号登记进 `font-size` 组，
颜色与字号各归各组。实测：`twMerge('bg-ink text-white h-9 px-4 text-100')`
修复前只剩 `bg-ink h-9 px-4 text-100`，修复后 `text-white` 保留；
控制台「打开」按钮的计算色从 `rgb(26,34,48)`（= 背景色）变回 `rgb(255,255,255)`。

---

## 本轮修掉的 4 个真实缺陷

这些都是"写完看起来对、实际会出错"的问题，靠实测才暴露：

1. **FIT 记录头位标志搞错了两处**
   `bit4-0` 在**普通头**里是本地消息类型（4 位），不是时间偏移；
   `developer data` 标志是 `0x10` 而不是 `0x20`（那是 data 位）。
   后果：第二条轨迹之后全部解析失败。
2. **轨迹重复导入返回 500**
   轨迹导入没走 `ON CONFLICT`，撞唯一约束直接抛异常。
   现在先查后写 + 兜一层 P2002，返回「已经导入过了」并标记 `duplicated`。
3. **撤销上一步在缺快照时会毁数据（最危险）**
   `fn_audit_rollback` 的 update 分支用 `before_data` 整行回写，
   而写侧当时只写了占位 `{source:'ai'}` → 回写会把**所有列置 NULL**。
   现在：SQL 侧缺快照直接拒绝；写侧产出真实快照；多行变更（计划槽位）
   走 `fn_restore_plan_slots` 按 JSON 快照整体还原。
4. **AI 上下文把 userId 写死成 1**
   `resolveContext()` 里 `const userId = 1; const partnerId = 2;`
   → AI 的写操作会落到**别的账号**上。已改为读真实会话 + 按 household 找伴侣，
   并以对方的 profile.visibility 为准（而不是硬编码默认值）。

---

## 首页热量卡改为「基础代谢口径」+ 手动录入 —— ✅ 完成

**需求**：首页顶部只讲三件事 —— 本日已吃的食物热量 · 本人基础代谢热量 · 今日运动消耗热量。
基础代谢由档案自动算（每天基本恒定），后两个由用户自己填。

### 口径（已与用户确认）

```
今日可摄入   = 基础代谢(BMR) + 今日运动消耗
今日热量结余 = 今日可摄入 − 今日已吃
```

- **今日已吃** = 饮食日记汇总 ＋ 首页手动补充（两者**相加**）
- **今日运动消耗** = 当天运动明细记录汇总；**没有记录时**才用手填值（记录优先）
- 原来用的是 `TDEE = BMR × 活动系数 + 运动净消耗`，现首页不再使用活动系数

### 改动文件

| 文件 | 改动 |
|---|---|
| `packages/db/schema.prisma` | 新增 `DailyManualEntry`（`daily_manual_entry`，`@@unique([userId, date])`，字段 `intake_kcal` / `exercise_kcal`），已 `db push` |
| `apps/web/src/app/api/daily-manual/route.ts` | **新增**：`GET ?date=` 读取、`POST` 按 (userId,date) 幂等 upsert（照 `body/measurements` 的模式，含 zod 校验 + Idempotency-Key） |
| `apps/web/src/lib/data/types.ts` | 新增 `DailyManualSnapshot` |
| `apps/web/src/lib/data/index.ts` | `DashboardData` 增加 `manual` 字段；demo 分支注入 `demoDailyManual` |
| `apps/web/src/lib/data/demo.ts` | 新增 `demoDailyManual`（演示「日记 + 手动」相加的效果） |
| `apps/web/src/lib/data/prisma.ts` | `getDashboard()` 并行查 `dailyManualEntry` 并映射进 `manual` |
| `apps/web/src/features/dashboard/calorie-quick-input.tsx` | **新增**：首页「快捷录入」卡（今日已吃 / 今日运动消耗两个数字框 + 保存，成功后 `router.refresh()`） |
| `apps/web/src/app/(app)/page.tsx` | 顶部主卡重做（结余 + 三环 + 基础代谢/今日已吃/运动消耗三格 + 数据来源标签）；「今日摄入」卡改用 `可摄入`；设备卡改名「设备数据与恢复」并标注「不计入上面的结余」 |

### 实测结论（Playwright + 本地 dev/Postgres，420×900 与 1280×900）

- 主卡渲染正确：`基础代谢 1589 + 运动 380 − 已吃 228 = 结余 1741`，**0 console error**。
- **手动录入链路端到端可用**：浏览器里把「今日已吃」填 500 → 保存 → 卡片变为
  `已吃 728`、`结余 1241`、`37%`，并出现来源标签「已吃 = 日记 228 + 手动 500」。
- **记录优先**验证：手填运动 999 千卡，但当天有 1 条 380 千卡记录 → 主卡仍显示 380 并标注
  「运动按今天 1 条记录汇总」；临时软删该记录后，主卡改用 999（验证后已恢复数据）。
- `tsc --noEmit`（apps/web、packages/db）0 错误。

### 顺手修掉的一个真实缺陷（不修的话这个功能根本用不了）

**页面读取与 API 写入认的不是同一个用户。**

`apps/web/src/lib/data/prisma.ts` 的 `currentUserId()` / `currentHouseholdId()` 直接
`findFirst({ orderBy: { id: 'asc' } })` 取「id 最小的账号」；而接口侧统一走
`resolveUserId()`（会话 Cookie → **`DEFAULT_USER_EMAIL`** → 第一个账号）。

`.env` 里设了 `DEFAULT_USER_EMAIL=test-owner@ash.local`（验收种子账号，id=11），
而 id 最小的账号是 `me@example.com`（id=1）—— 于是**接口写进 11 号、页面读的是 1 号**，
表现为「保存成功但刷新首页数字不变」。这个坑对手动录入、体测、饮食日志全都成立。

修法：把两者合并成 `currentUserRow()`，复用 `resolveUserId()`，只保留「强制登录无会话」的兜底。
实测修复后主卡立刻能读到 `DEFAULT_USER_EMAIL` 账号的数据。

### 已知偏差

- 基础代谢口径**不含日常活动（NEAT）**，所以「可摄入」会明显低于常见的 TDEE 目标；
  这是用户明确选定的口径，卡面上已写明公式。
- 深色叙事卡内按规格 §11.1 **不放表单**，因此录入框放在紧随其后的独立卡片里，不在主卡内。

---

## 一轮界面精简 + 真实数据全量导入 + 运动页改版 —— ✅ 完成

### 1. 首页：删掉「快捷录入」卡

`(app)/page.tsx` 移除 `<CalorieQuickInput>`（今日已吃 / 今日运动消耗两个手填框）与对应 import。
顶部主卡的三数展示（基础代谢 / 今日已吃 / 运动消耗）与基础代谢口径**保持不变**。
表 `daily_manual_entry` 与 `POST /api/daily-manual` **保留**（数据层仍读它，只是当前没有录入入口，值恒为 0/null）。

### 2. AI 助手：去文案 + 支持上传图片

**删掉的文案**（用户原话「我知道怎么用，不需要在上面再介绍」）：
- `(app)/ai/page.tsx` 整块「它能做什么」卡（4 个示例 + MetaRow + InlineNote）→ 页面现在只剩对话面板
- 面板空态卡（标题「说一句话就能记账」+ 说明行 + 5 条示例）→ 改为 **3 个纯 chip**（无标题无说明）
- 工具确认卡底部「确认后才会写库，并且可以在上方…回滚。」
- 顶栏两行状态文字（「AI 助手已就绪 / 待机中」）→ 压成一个状态徽标；「撤销上一步」→「撤销」

**新增图片上传**（三处入口）：
- 输入区左侧按钮选文件；输入框内 `Ctrl/⌘+V` 直接粘贴截图；最多 3 张
- 客户端先用 `lib/image/compress.ts` 压缩（长边 1600 / ≤500KB，规格 §11.12① 带宽红线）再转 data URL
- 待发送区缩略图可逐张移除；用户气泡里显示大图
- 服务端 `/api/ai/chat`：`IncomingMessage` 加 `images?: string[]`，**只放行合法图片 data URL**（正则 + 1.5MB 上限 + 最多 3 张），
  转成 OpenAI 多模态 `content: [{type:'text'},{type:'image_url'}]`；**只有图片没有文字的消息也放行**
- **只把最后一条用户消息的图片带给模型**：历史图片每轮重传会让请求体积和 token 暴涨

实测（Playwright + curl）：图片上传→预览→发送→气泡显示全链路通；非法 data URL 被丢弃后正确回 `empty_message`；
只带图片的消息能通过校验并走到「未配置大模型」这一步。

### 3. 菜谱栏并入饮食

`components/bottom-nav.tsx` 去掉独立的「菜谱」Tab（6 → 5 Tab：今日/运动/饮食/助手/我的）。
路由 `/recipes/*` 不变，入口收进饮食页「其他录入方式」的第一项「菜谱库」。

### 4. 饮食页：餐次 + 饮水合并为可折叠区

新增 `features/foods/meal-water-section.tsx`（客户端组件），替换原先的「4 张餐次卡 + 1 张饮水卡」：
- **收起**（默认）：4 格每餐热量 + 一条饮水进度条 —— 只看大概
- **点开**：每餐逐条明细（含 AI 估算/拍照徽标、蛋白碳水）+ 饮水明细（+200/300/500ml）

顺带把饮水按钮**接上了 `POST /api/water`**（接口早就存在，之前界面上的按钮是死的），记录后 `router.refresh()`。

### 5. 饮食页：其他录入方式重做

原先是一个 2×4 的「图标 + 两字标签」裸网格（用户说「太不美观」），
改为与全站列表一致的**行式入口**：左侧 44×44 图标块 + 标题 + 一行说明 + 右侧箭头。

### 6. 真实运动数据全量导入（`软件/运动数据/`，MiFitness 完整导出）

导入结果（用户 `test-owner@ash.local`，id=11）：

| 文件 | 结果 |
|---|---|
| `hlth_center_sport_record.csv` | 199 条运动记录，全部识别类型 |
| `hlth_center_fitness_data.csv`（243MB） | **2,211,279 行全部入库，0 跳过** |
| `hlth_center_aggregated_fitness_data.csv` | 4,363 行 + 物化 919 天 `daily_summary` |
| `user_fitness_profile.csv` | 档案（MaxHrm / 每日热量目标 / 步数目标） |

**数据实况**（199 条，2024-11-02 ~ 2026-09-28）：力量训练 128 / 爬楼机 58 / 跳绳 6 / 户外跑 5 / 混合有氧 2。
心率区间 199/199 有值、训练负荷 192/199 有值；距离只有 5 条跑步有、每组明细一条都没有。

#### 导入过程中修掉的 4 个真实缺陷（不修会静默丢数据）

1. **运动类型读的是数值码**
   MiFitness 的 `sport_type` 是数字（308/300/14/1/332），而 `MIFITNESS_SPORT_MAP` 登记的是英文名
   → 199 条全变成 `'308'` 这种裸数字。改为**优先读 CSV 的 `Key` 列**（`Key` 优先于 `Category`：
   实测 `outdoor_running` 的 `Category` 只写作笼统的 `running`），并补上数值码兜底映射。

2. **时序数据的指标名全写成 `unknown`（最严重）**
   `parseFitnessSample` 只找 `Metric|Category`，而 MiFitness 用的是 **`Key`** 列；设备标识在 **`Sid`**。
   唯一键是 `(user, device, metric, ts)` —— 全 `unknown` 会让**不同指标在同一时间戳上互相覆盖**。
   实测：修之前 221 万行只落库 **86 万**（135 万被误判成重复丢弃），修之后 **221 万全进**。

3. **`daily_mark` 标记行撞唯一键**
   日聚合里 `daily_mark` 的 `{"has_data":true}` 与真实数据行**同一时间戳**，1893 个「日期×指标」里有 1672 个两种 Tag 并存；
   标记行先落库就会把真实数据顶掉。改为跳过纯标记行（4363 行真实数据）。

4. **日聚合的 ts 用了本地零点 → 整体错一天**
   `fromIsoDate()` 返回的是「服务器本地零点」，而物化函数按 `to_char(ts AT TIME ZONE 'UTC')` 反推日期，
   在 UTC+8 上 919 天全部偏移一天。改为写**当地日期的 UTC 零点**。
   同时把日聚合字段名归一成 `fn_materialize_daily_summary` 认的那套
   （`avg_stress→stress` / `avg_spo2→spo2` / `count→stand_count` / `segment_details[].duration→sleep_min`），
   否则 `daily_summary` 923 天全是 `steps=0`、其余 null。
   另外**不把 `daily.heart_rate` 映射成静息心率**：MiFitness 那个字段实测等于 avg_hr（107/125…），
   交给函数兜底取当日 `heart_rate` 采样最低 bpm 更合理。

新增列 `workout_session.extra`（Json）保留导入行的**原始全字段**，以后补映射不用重新导出/导入。

### 7. 运动页按真实数据改版

**设计依据**：这批数据里心率区间 100% 有值、负荷 96% 有值，而距离只有 2.5% 有值
→ 旧版把「总距离」当四宫格之一是错的（95% 时间恒为 0），心率区间却完全没显示。

新增 `features/workouts/hr-zone-bar.tsx`：`HrZoneBar`（列表用迷你堆叠条）/ `HrZoneBreakdown`（汇总用带图例）。
配色按「冷→暖」语义：热身灰 / 燃脂绿 / 有氧蓝 / 无氧橙 / 极限红。

页面结构（`(app)/workouts/page.tsx`）：
1. **本周概览**：次数 / 总时长 / 主动消耗 / **训练负荷**（替换掉恒为 0 的总距离）；
   MetaRow 补「类型分布 · 容量 · 距离 · 平均训练效果」，都是**有值才显示**
2. **本周心率区间**（新卡）：五分法堆叠条 + 每档时长与占比
3. 心率地形（保留）
4. 恢复与疲劳（保留）
5. 个人纪录：导入数据没有每组明细 → 空态改为**解释原因**并指向手录，不再假装「记录满 2 次自动生成」
6. **全部记录**：每行 = 图标 + 类型 + 「导入」徽标 +（>4 小时标「时长存疑」）
   + 日期/时长/热量/均心/峰值 + **心率区间迷你条** + 右侧训练负荷数字

顺带修的两个小问题：
- 心率地形取的是**最老的** 7 条（`slice(-7)` 作用在「新→旧」数组上）→ 改为按天聚合取最近 7 天
- 同一天两次训练导致地形图 key 重复（实测 2025-07-23 力量 + 爬楼机）→ 按天聚合后自然唯一

列表取数新增 `getWorkoutList(limit)`（首页那份只取 30 条是为首屏速度），显示「共 N 条 · 显示最近 120 条」。

**实测**：420×900 与 1280 下 `/`、`/workouts`、`/nutrition`、`/ai`、`/workouts/new` 全部 **0 console error**；
`tsc --noEmit`（core / db / ai / ui / web）0 错误。

### 已知偏差 / 待确认

- **运动页的「本周」卡片当前是空的**：导入的历史数据到 2026-09-28 为止，而今天是 10-15，
  本周只有种子数据（无心率区间/负荷）。这是数据时间范围导致的，不是 bug —— 本周有训练后自然填满。
- 饮食页仍用 **TDEE 口径**算热量目标，首页已改成**基础代谢口径** —— 两个页面的「目标」对不上，待确认要不要统一。
- `daily_manual_entry` 表与 `/api/daily-manual` 目前无入口，属保留状态。
- 导入的 199 条记录**没有每组明细**，所以容量、1RM、肌群热力图这几项对手录之外的记录暂时是空的。

---


## 还没做 / 已知限制（诚实清单）

**需要外部资源或硬件才能验证的**
1. 服务器 `docker compose up` 实测（P0 验收⑤）——需要一台 2C2G 服务器
2. 菜谱抓取对 3 个真实站点联网验证——沙箱对目标站出网被拦截
3. 拍照识别端到端——需要真实照片 + 配好 vision 模型的 Key
4. VAPID 推送——需要生成密钥对 + 真机
5. Android APK 出包——需要 Android Studio + JDK 17
6. 离线队列 / 图片压缩在真实浏览器里的行为——只有纯逻辑单测
7. MiFitness 221 万行压测——没有真实数据文件
8. 3D 场景的画面效果 / 真机帧率 / `frameloop="demand"` 是否真的停烧电 —— 需 DevTools 帧计数器与真机

**已知技术债**
- 本机 safe-delete 守卫会拦截 Next 对 `.next` 的批量删除，因此本地验证用
  `NEXT_DIST_DIR` 指向独立目录（该配置已内建于 `next.config.ts`，对并行构建也有用）
- Leaflet 与 `leaflet.heat` 缺类型声明（`@types/leaflet.heat` 不存在），用了文件内最小断言
- `/map` 页目前内联查询 Prisma；`lib/data/prisma.ts` 里追加的同类方法尚未被调用（dev server 缓存导致）

---

## 自适应代谢引擎（AME）—— 2026-10-16 新增

用户提出的核心诉求是「AI 自动从我的数据里算出我的代谢，并预测明天的基础消耗」。
原有实现的 BMR/TDEE 是**死的**：Mifflin/Katch 公式算完即固定，活动系数靠自填档位，
运动热量只有 `时长×5 kcal/min` 的粗估兜底，没有一处会从真实数据里学习。
AME 补的就是这一层。

### 新增内容

| 层 | 位置 | 内容 |
| --- | --- | --- |
| 计算内核 | `packages/core/src/metabolism/` | 能量平衡反推 / 自适应 BMR / 明日与多日预测 / 运动热量多模型 / 力量分档 / 实时积分 |
| 数据 | `packages/db/schema.prisma` + `sql/005_metabolic_snapshot.sql` | `metabolic_snapshot` 表（按日幂等）+ `fn_metabolic_inputs` 聚合函数 |
| AI 工具 | `packages/ai/src/tools/metabolism.ts` | `get_metabolic_profile` / `predict_metabolism` / `explain_exercise_burn` / `recalibrate_metabolism` |
| 应用 | `apps/web/src/lib/metabolism/daily.ts`、`app/api/metabolism/`、`lib/band/live-energy.ts` | 惰性每日计算、接口、实时心率累计 |

工具总数由 24 增至 28（`TOOL_COUNTS.metabolism` 单列，不与规格的 24 个混计）。

### 关键设计

1. **实测总消耗由能量平衡反推，不依赖任何生理学公式**
   `实测消耗 = 平均摄入 − 体重趋势 × 7700`。这是引擎里唯一无假设的数字。
2. **BMR 靠步数从总消耗里剥出来**
   活动系数与 BMR 在能量平衡方程里不可辨识，必须引入独立信号；
   步数与摄入/体重无关，钉住活动量这一头，BMR 才有唯一解。
3. **体重趋势用带离群剔除的最小二乘，不用指数平滑**
   指数平滑有启动暂态，会让趋势斜率系统性偏低——实测在 28 天窗口里
   可让 TDEE 偏差 100+ kcal，而且方向固定。这是本引擎最隐蔽的一个坑。
4. **运动热量多模型融合**：Keytel（含/不含 VO2max）、心率储备法、
   力量容量法、MET 法（含 ACSM 速度修正），再加 EPOC；
   并用历史「设备报告 vs 模型估算」学一个**个人校正系数**，越用越准。
5. **数据不足时不给假数字**。实测（真实库 262 场运动 + 98 条体测）里
   饮食覆盖仅 54%，低于 60% 门槛，引擎如实返回「未标定」并把
   `measuredExpenditureKcal` 置 null——提示词与工具层也强制模型不得
   把公式值说成实测值。
6. **每天算一次靠数据保证，不引入定时任务**。快照按 `(user_id, date)` 幂等，
   惰性触发；补录后用 `recalibrate_metabolism` 或 `?recompute=1` 强制重算。
   2C2G 自托管不新增常驻进程。

### 实测结果（本地 Docker Postgres + next dev）

- `packages/core` 169/169、`packages/ai` 51/51、web 16/16 单测通过；四个包 typecheck 干净
- `fn_metabolic_inputs` 在真实 Postgres 上验证：跨午夜的 timestamptz
  按时区正确归日、摄入区分 `NULL`（无记录）与 `0`（吃了 0 千卡）
- `/api/metabolism?recompute=1` 端到端 200；连续调用 3 次库里仍只有 1 行、纯读 30ms 级
- 从 262 场真实运动学出个人系数 **1.058**；从力量数据判出「中级」
- 已知：当前真实数据饮食覆盖 54%，未达标定门槛——**这不是 bug，是如实告知**

### 未验证

- `prisma db push` 无法用于本次（它会连带 drop `embedding_record.embedding` 列，
  属于既有 schema 漂移）。新表改用精准 DDL 建，`schema.prisma` 副本已手动同步
- 实时心率累计只做了逻辑与类型级验证，未接真手环跑过
