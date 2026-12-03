# CSS 所有权与层叠契约（批次 0a）

> 依据：`docs/视觉特效方案-v3.md` §13.2（v3.4）。
> 这份文件是**并发写手的法律**。动 CSS 之前先在这里确认"这个文件是不是我的"。

## 1. 为什么需要这份契约

`globals.css` 是 2,804 行单文件。多个 agent 同时往里写，必然在合并后产生不可预测的层叠
—— 而本方案（材质 / 玻璃 / 珠）**成败全在层叠**。

但**不做**"把 2,804 行搬来搬去"的重构（那是零用户价值的纯风险）。批次 0 的取舍是：

> **存量规则原地不动；新效果的 CSS 全部写进新的分层文件。**
> 这样既有零回归，又拿到文件级不相交。

## 2. 文件所有权（严格不相交）

| 文件 | 负责什么 | owner | 可否并发 |
| --- | --- | --- | --- |
| `apps/web/src/app/globals.css` | `@tailwind` 三句 · `@layer base` · `:root` 全部令牌 · **全部 `.lg*` 玻璃** | **Lead 独占** | ❌ 任何人不得改 |
| `apps/web/src/styles/material.css` | 材质：hairline / 顶光 / 颗粒 / 层级工具类（E07–E15） | M | ✅ |
| `apps/web/src/styles/controls.css` | 控件：珠 / 按压 / 分段 / 开关 / 滑块 / 弹层（E51–E84） | C | ✅ |
| `apps/web/src/styles/motion.css` | 运动：进场 / 揭示 / 转场工具类（E16–E27） | A | ✅ |
| `apps/web/src/styles/dataviz.css` | 数据可视化：图表 / 刻度 / 数值胶囊（E28–E39） | D | ✅ |
| `apps/web/src/styles/toast.css` | Toast 胶囊（E42，已替代 sonner） | **Lead 独占** | ❌ |
| `packages/ui/src/*` | 组件（`bead.tsx` / `press.tsx` / `card.tsx` / …） | 见任务表 | 按文件 |
| `packages/ui/src/effects.ts` | 84 条效果登记表（唯一真源） | **Lead 独占** | ❌ |

**`.lg*` 全部归 Lead** —— 玻璃是最高危资产（backdrop root 约束，方案 §2.2），不接受并发修改。

## 3. 层叠顺序（头号风险，必须遵守）

### 3.1 为什么要小心

`.lg` 之所以不被 Tailwind 工具类覆盖，靠的是**"未分层 + 写在文件末尾"**。
`globals.css` 里有明文注释说明这一点。

**所以：不要用 `@import` 引入分层文件。** `@import` 必须放在文件最前，
那样分层文件会跑到 `@tailwind utilities` **之前**，`rounded-pill` / `shadow-*` 会开始赢，
`.lg lg--pill rounded-pill` 这类组合会成片变形。

### 3.2 正确做法

在 `apps/web/src/app/layout.tsx` 里**按固定顺序** `import`（顺序即层叠顺序）：

```ts
import './globals.css';        // ① 令牌 + @tailwind + .lg*
import '@/styles/material.css'; // ② 材质
import '@/styles/controls.css'; // ③ 控件
import '@/styles/dataviz.css';  // ④ 图表
import '@/styles/motion.css';   // ⑤ 运动（允许覆盖前三者的过渡）
import '@/styles/toast.css';    // ⑥ Toast 胶囊（独立层，避免与 controls 抢类名）
```

**这条顺序是契约。** 想改顺序 = 改层叠 = 必须 Lead 批准 + 全站截图复核。

### 3.3 分层文件里能写什么

| 允许 | 禁止 |
| --- | --- |
| 原生 CSS、选择器、`var(--*)` | ❌ `@apply`（见 §4） |
| `@layer components { … }`（可选，便于统一优先级） | ❌ `@tailwind` / `@import` |
| 引用**已有**令牌 | ❌ 新增/覆盖 `:root` 令牌（那是 Lead 的） |
| 新增自己的局部变量（前缀 `--fx-`，且限定在某个类内） | ❌ 重新定义 `.lg*` 或覆盖玻璃 |
| `@media`（reduced-motion / forced-colors / 指针） | ❌ `!important`（除 reduced-motion 兜底） |

## 4. 禁 `@apply`（会静默失效）

`apps/web/postcss.config.mjs` 只有 `tailwindcss` + `autoprefixer`，**没有装 `postcss-import`**。
一旦把规则放进新的 CSS 文件，里面的 `@apply` **不会被 Tailwind 处理**，会整块失效
（`globals.css` 现有 11 处 `@apply`，那些在 `globals.css` 内是好的）。

分层文件只写 `var()` 与原生 CSS。CI 检查：

```powershell
Select-String -Path apps\web\src\styles\*.css -Pattern '@apply'   # 必须无匹配
```

## 5. 令牌纪律

**只增不改，且只有 Lead 能加。**

| 令牌 | 状态 |
| --- | --- |
| `--d-quick: 180ms` | 🆕 批次 0 新增（T2） |
| `--d-lay: 320ms` | 🆕 批次 0 新增（T4） |
| `--fs-450: 1.25rem`（20px） | 🆕 批次 0 新增（中文长标题） |
| `--r-*` / `--sh-*` / `--fs-*` / `--d-fast·med·slow·cinema` / `--ease-*` / `--c-*` / `--sp-*` / `--z-*` | ✅ 已有，**不得改值** |

**不得新增** `--elev-*` / `--hairline-*`（`--sh-*`、`--c-hairline` 已存在）。
**不得把弹簧写成 CSS 变量**（`stiffness/damping` 是 JS 参数，CSS 会静默丢声明）——
弹簧只在 `apps/web/src/lib/motion/springs.ts`，由 GSAP 消费。

## 6. 写手自检清单（提交前逐条过）

1. 我改的文件**只**在我的作用域内（`git` 不可用，用文件时间戳＋`Select-String` 确认）
2. 分层文件里没有 `@apply`、没有 `@tailwind`、没有 `:root` 令牌
3. 时长只用了六档之一：`--d-fast 120` / `--d-quick 180` / `--d-med 240` / `--d-lay 320` / `--d-slow 400` / `--d-cinema 720`
   （环境循环例外：46s / 58s / 4.2s / 1.6s / 1.4s / 2.8s，需显式注释 `/* ambient */`）
4. 缓动只用四条之一：`--ease-out` / `--ease-inout` / `--ease-cinema` / `--ease-spring`
5. 没有新增颜色（要新色先提给 Lead，并在注释写出对比度）
6. 写了 `prefers-reduced-motion` 分支，且**降级后信息不丢**
7. `tsc --noEmit` 0 错
8. 自己起了 `next dev --port 300X` 肉眼看过了（不得占用 4173、不得写 `.next-final`）