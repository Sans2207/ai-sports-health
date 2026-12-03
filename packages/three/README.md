# @ash/three —— 3D 增强层

> 规格出处：《ai运动健康-完整规格说明 v1.2》第 16 章「超高级 3D 效果设计指南」，
> 以及第 5.4 节「为 3D 增强预留的架构（现在就要遵守的约束）」。

## 一句话

3D 是这个项目的**增强层**，不是核心。它全部挂在 Feature Flag 后面、默认关闭、
设备不支持时自动降级为 2D —— 记账这条主链路永远不依赖它。

## 已经落实的 6 条架构约束（规格 §5.4）

| # | 约束 | 落实方式 |
| --- | --- | --- |
| ① | 3D 独立分包，绝不进首屏 bundle | 本包**不 import `next/dynamic`**（保持框架无关）；由 apps/web 用 `next/dynamic(..., { ssr: false })` 包 `@ash/three/client`，CI 的 262KB 首屏断言守门 |
| ② | 资产管线统一 | 本包不加载外部模型文件（几何体全部程序化生成），将来接 glTF 时走对象存储 + CDN |
| ③ | 能力探测三档降级 | `src/capability.ts`：WebGL 探测 → 软件渲染识别 → 内存/核心数 → 四档 `high/medium/low/none` |
| ④ | Feature Flag | `src/flag.ts`：默认关；`NEXT_PUBLIC_ENABLE_3D=1` 或设置页开关打开 |
| ⑤ | 数据与渲染分离 | `src/types.ts` 定义 `VisualDataSet`，3D **只消费它**，不读库、不调 API |
| ⑥ | 全站唯一滚动轴 | 本包不自己监听滚动；需要滚动联动的场景由宿主页面的 Lenis `rail` 注入 |

## 文件结构

```
src/
├── index.ts                 服务端安全入口（纯逻辑，不 import three）
├── client.tsx               客户端入口：懒加载 3D + 组合组件 VisualProgressCard
├── capability.ts            图形能力探测与四档分类（含单测）
├── flag.ts                  Feature Flag（localStorage > env > 默认关）
├── plate-summary.ts         片数换算（服务端与客户端共用同一套口径）
├── types.ts                 标准化数据接口 VisualDataSet + 16 肌群字典
├── DumbbellProgress3D.tsx   S1 场景：配重哑铃（片数 = 今日热量完成度）
├── MuscleMap2D.tsx          2D 降级：肌肉热力图（纯 SVG，零 WebGL）
├── arcs/
│   └── macro-arc.ts         S3 纯计算：占比归一化 / 分档 / 弧长 / 环厚（不 import three）
└── scenes/
    ├── converge.ts          收敛插值（demand 模式"何时停 invalidate"的判据）
    ├── food-gaps.ts         S2 纯计算：幽灵比例 / 分档 / 炸开布局 / 引线
    ├── FoodGap3D.tsx        S2 场景：食材拆解（缺口线框幽灵）
    ├── MacroRing3D.tsx      S3 场景：营养三层环（弧长=占比、环厚=克数）
    ├── load-surface.ts      S5 纯计算：负荷归一化 / 分档 / heightfield 顶点
    ├── LoadSurface3D.tsx    S5 场景：训练负荷曲面（隆起=高负荷日）
    ├── camera-choreography.ts  S6 纯计算：关键帧序列 + 采样 + 缓动
    └── CameraRelay3D.tsx    S6 场景：相机接力（单 Canvas 内切换场景）
```

**分层原则**：凡是不需要 WebGL 就能算的，全部放进不带 `.tsx` 的纯函数文件
（`arcs/*.ts`、`scenes/converge.ts`、`scenes/food-gaps.ts`、`scenes/load-surface.ts`、
`scenes/camera-choreography.ts`）。它们**不 import three、不 import React**，
于是能被 `node --test` 直接跑（见下文「测试」）。`.tsx` 只负责把算出来的数
喂给 three 的几何体与材质。

## S1 场景的设计决定（规格 §16.2 S1）

- **片数 = 今日热量完成度**：达成 60% 就是 6 片里实心 3–4 片
- **未达成的片是"幽灵"**：半透明深灰，一眼看出"还差多少"
- **唯一 Canvas**（规格 §16.4①）：一个页面只会有一个 `<Canvas>`
- **`frameloop="demand"`**：不常驻渲染；动画在自己的 `useFrame` 里判断"是否收敛"，
  收敛后停止 `invalidate()`，浏览器不空转
- **明确放弃 `EffectComposer` 后期链**（规格 §16.4：与 View 多视口互斥，本项目选 View）
- **不用 drei 整包**（规格 §5.4①：逐项 import）：灯光、网格用原生 three 原语，
  只为 2 个用得到的小工具引 `@react-three/fiber`

## S2 / S3 / S5 / S6 的设计决定（规格 §16.2）

四个场景共用 S1 立下的那套规矩，这里只说各自**特有**的决定。

### S2 食材拆解 · 缺口线框幽灵

- **`ghostRatio = 1 − clamp01(achieved)`**：一份食材拆成"实体层 + 缺口层 + 满高线框幽灵"
  三层。规格 §16.1 的「**缺失 ≠ 零**」就落在缺口层上 —— 缺的部分画成
  "满高框里没填满的那一段"，而不是画成 0 或留空
- **炸开距离正比于缺口**：缺得多的先被扒开，用户第一眼看到的就是最该补的那一样
- **排序按缺口降序**（同缺口按 label 排，保证逐帧稳定不抖）
- **不用 GLB**：规格 §16.3 要求 glTF 管线必须 `--join false` 才能按节点名取件，
  缺了这个前提拆解动画会**静默失效且不报错**。在没有可靠外部资产的前提下，
  用参数化立方体表达"每份食材一个部件"更稳。将来接 GLB 时只需替换 `FoodPart` 的几何体，
  `food-gaps.ts` 的布局计算可以原样复用
- **中文标签用画布外的 HTML 图例**，不用 drei 的 `<Html>`：`<Html>` 要给每个标签建 DOM
  并每帧同步 transform，在 demand 模式下反而是负担。图例与画布由**同一份节点数据**驱动，
  所以永远不会说错话
- 超过 `maxNodes`（默认 12）的食材不进画面，但会如实告诉用户"另有 N 份未显示"

### S3 营养三层环 · 弧长 = 占比，环厚 = 克数

- **两个量分开表达**（规格原话「环厚=克数、弧长=占比」）：
  弧长严格 = `share × 2π`，环厚 = 克数比例映射到 `[minTube, maxTube]`
- **弧长不做任何修正**：曾经想给每层留一个角度间隙让分层更明显，但那样
  30% 的占比就量出 28% 的弧 —— **数值上不诚实**。分层靠半径差（`layerGap`），
  本来就不会糊在一起
- **三层同心而不是挤在一个平面**：一根环上三段颜色容易读错"哪段是我的"；
  拆成同心三层后，每层弧长仍是自己的占比，但"这是蛋白"由半径唯一确定
- **占比全 0 不均分成 1/3**：均分会凭空造出一顿不存在的饭，比画空环更糟
- **不需要"Bloom 感"就上后期链**——用材质自身的 `emissive` 近似（§16.4② 已放弃 composer）
- 克数是**等效克数比例**（`share ÷ kcal/g` 再归一化）：本包拿不到总热量，
  但这样"同样占比下脂肪环更薄"这个物理事实仍然成立（9 vs 4 kcal/g）

### S5 训练负荷曲面 · 隆起 = 高负荷日

- **归一化用窗口内峰值**，理由与 `normalizeMuscleLoad` 同源：轻量级用户和
  举重运动员看到的必须是同一张"形状图"，而不是一个人全是平原、一个人全是尖峰
- **休息日是真的 0，不插值补齐**：规格 §16.1 的"缺失画幽灵"针对的是食材缺口与
  未达成配重片；训练负荷里"那天没练"就是一个真实的 0（休息日本来就该是平的），
  补齐反而在骗人
- **网格只有 2 行**（`columns = 天数`，`rows = 2`）：规格说的第二个维度就是时间本身，
  再加一维只会得到一张看不懂的网。2 行足够在斜视角下读出"曲面"，且把 draw call 压到最低
- **顶点数据算一次就固定**，动画只对 `scale.y` 做收敛 —— 逐帧重建 BufferAttribute
  会重新上传显存
- **无数据时画休息面 + 明确文案，不画空曲面**（空曲面比没有信息更糟）
- 顶点色直接用 `LoadTier` 色表，与 2D `MuscleMap2D.heatColor` 语义一致（越高越红）

### S6 相机接力 · 一个 Canvas，同一时刻只挂一个场景

**这是四个场景里最需要解释的一个。**

规格 §16.2 写的构成是「唯一 `<Canvas>` portal 到 body + `View` 多视口」。
本项目的实现是**相机路径编排**，理由如下：

- **规格 §16.4① 的真正红线是"全站 1 个 WebGL 上下文"**。为了"同时看到两个场景"
  而开两个 Canvas，等于把这条红线破了，而且多 Canvas 在低端机上必掉帧
- **不用 `View` 多视口**：`View` 要求场景常驻内存以便随时切回，但这四个场景的
  顶点数据都是一次性生成的（弧 / heightfield / 炸开布局），常驻只是白占显存。
  真正的收益是"相机位置连续、不黑帧"，用**一个 Canvas + 一次卸载/挂载**就能拿到，
  代价低得多。**这是一处刻意的规格裁剪，不是漏做**
- **零黑帧怎么保证**：场景切换发生在关键帧的**飞行段内**
  （`sampleChoreography` 在飞行途中就返回目的地场景），React 卸载旧组件、
  挂载新组件与相机插值**在同一帧**完成，Canvas 本身从不销毁 → 没有重建，也就没有黑帧
- **单 Canvas 由数据保证，不靠组件作者记得**：任一时刻 `sampleChoreography().scene`
  唯一确定一个场景（单测里以 50ms 步长扫完整段验证过），组件只渲染它查到的那一个

配套的纯函数（`scenes/camera-choreography.ts`，可完全脱离浏览器单测）：

```ts
buildCameraChoreography(steps)   // → { keyframes, totalDurationMs, scenes }
sampleChoreography(choreo, ms)   // → { scene, pose, keyframeIndex, progress, inFlight, finished }
```

关键帧不变量（全部有单测兜着）：时间从 0 起**严格单调递增**、
第 i 帧的落位位姿**等于**第 i+1 帧的起飞位姿（航线连续无断点）、
`holdUntil ≤ 下一帧起点`、同一时刻只对应一个场景。

## 降级策略（规格 §16.4④）

```
用户开关 关        → 2D
WebGL 不可用       → 2D（理由：不支持 WebGL）
软件渲染（SwiftShader / llvmpipe） → 2D（理由：没有显卡加速会掉帧）
省电 / 省流量模式  → 2D（理由：尊重用户意图）
内存 ≤4GB 或 ≤4 核 → 2D（理由：设备规格偏低）
WebGL1 且规格够    → 3D，medium（DPR ≤1.5、关阴影）
WebGL2 且规格充足  → 3D，high（DPR ≤2、开阴影）
```

**降级不是"少看一个信息"**：2D 与 3D 的结论文案完全一致（都由 `plateSummary()` 生成），
降级只换呈现方式，不换信息量。

## 启用方法

```bash
# 方式一：构建期默认打开
echo 'NEXT_PUBLIC_ENABLE_3D=1' >> .env

# 方式二：运行时在「我的 → 通用设置」里打开开关（localStorage，本机生效）
```

## 场景进度（规格 §16.2 的 S1–S6）

| 场景 | 状态 | 说明 |
| --- | --- | --- |
| S1 配重哑铃主卡 | ✅ 已实现 | 本文档上面 |
| S2 食材拆解（缺口线框幽灵） | ✅ 已实现 | `scenes/FoodGap3D.tsx` + 纯计算 `scenes/food-gaps.ts`；数据来自 `VisualDataSet.foodGaps` |
| S3 营养三层环 | ✅ 已实现 | `scenes/MacroRing3D.tsx` + 纯计算 `arcs/macro-arc.ts`；数据来自 `VisualDataSet.macros` |
| S4 身体/肌肉热力 | 🟡 2D 版已上线 | `MuscleMap2D` 已经在用；3D 版待做（规格 §16.2 S4 本就写明 2D 先行） |
| S5 训练负荷曲面 | ✅ 已实现 | `scenes/LoadSurface3D.tsx` + 纯计算 `scenes/load-surface.ts`；数据来自**新增**的 `VisualDataSet.loadSurface` |
| S6 相机接力 | ✅ 已实现（编排层） | `scenes/CameraRelay3D.tsx` + 纯计算 `scenes/camera-choreography.ts`；单 Canvas 内切换场景，见上文「如何落这条」 |

规格把 3D 整体列为「P6 增强层：持续，暂缓」，所以**每个场景都可独立降级为 2D**：
3D 挂不上时不丢信息，只是换个呈现方式（结论文案由同一份纯函数生成，两边一致）。

## `VisualDataSet` 的新增字段（S5）

```ts
/** 近 N 天训练负荷，驱动 S5 负荷曲面。数组按日期升序，尾部是最近一天 */
loadSurface?: Array<{ date: string; load: number }>;
```

为什么是可选：这是**唯一一个需要历史数据**的场景字段。新装用户前几周没有历史，
S5 会画一个平的"休息面"并明确提示，而不是画一张空曲面。
其余字段的语义一律未改动。

## 测试

```bash
pnpm --filter @ash/three test
# 或直接：node --test "test/*.test.ts"
```

**58 条**，分两个文件：

- `test/capability.test.ts`（原有 14 条）：软件渲染识别、四档分类（含省电模式与低端机）、
  开关组合判定、片数换算（含 NaN 与超出 100%）、16 肌群字典完整性、
  肌群负荷归一化（含全零除零保护）
- `test/scenes.test.ts`（新增 44 条）：
  - **S2**：幽灵比例 = 1 − 达成比例（含 NaN / 负数 / 超出 1）、不变式
    `solid + ghost ≡ 1`、分档、缺口排序、炸开距离与 `maxNodes` 截断、引线非零、空数据
  - **S3**：占比归一化（三项和为 1）、全 0 **不**均分、NaN/负数归零、
    分档阈值、**弧长严格 = 占比 × 2π 且三段合起来恰好一整圈**、
    环厚随克数单调、三层同心、kcal/g 常量、无数据文案
  - **S5**：非法负荷清洗、峰值归一化、全 0 不除零、只取最近 N 天、分档、
    **顶点/索引数量自洽且不越界**、顶点高度 = 归一化 × maxHeight、
    单点不退化、无数据 `hasData=false`
  - **S6**：**关键帧时间严格单调递增**、总时长含停留、**航线连续无断点**
    （第 i 帧落位 = 第 i+1 帧起飞）、停留不侵入下一帧、场景去重、空步骤、
    非法时长归零、采样（飞行/停留/结束）、**同一时刻只对应一个场景**
    （50ms 步长扫全段）、机位插值不瞬移、负时间/NaN 夹到起点、
    缓动两端固定且单调、fov 同步插值、接力文案
  - 收敛插值：不 over-shoot、非法输入吸附、`isConverged` 的容差语义

### 未被单测覆盖的部分（如实说明）

`node --test` 只能验证纯函数。**以下必须在真机/浏览器里才能确认，本次未验证**：

- 三个场景的实际渲染效果（构图、配色对比度、线框是否真的看得清）
- `frameloop="demand"` 下"收敛后真的停烧电"（单测只能验 `isConverged` 的逻辑，
  验不了浏览器是否真的不再出帧）
- 相机接力在实际滚动/切页中的观感与是否真的无黑帧（需要连续帧捕获）
- 真机帧率与低端机表现

