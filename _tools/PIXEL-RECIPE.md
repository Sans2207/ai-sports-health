# 像素级复刻配方（本地 App ↔ 产品站）

> 目标：本地 App（APK 里的界面）与产品站 `apps/web` 在 **360×740** 下**逐页像素差 < 1%**。
> 这不是"看着像"，是算出来的数。判据命令见文末。

---

## 0. 为什么不能"照着手搓"

2026-11-02 实测：手搓版今日页与产品站像素差 **25.77%**。原因不是数据错，而是：

| 项 | 产品站 | 手搓版 |
|---|---|---|
| 三环卡 | 只有圆环 + 3 行数值 | 自己加了标题「三环 / 热量 / 运动 / 步数」 |
| 今日训练卡 | `CardHeader(title, action=全部)` + 虚线「+ 开始训练」 | 一行「今天还没有训练记录」 |
| 入场动效 | 每块包 `Reveal` | 没有 |
| 页脚 | `MEDICAL_DISCLAIMER` | 漏了 |
| 数字/圆环 | `CountUp` / `ActivityRings` | 用了另一套实现，尺寸线宽全不同 |

**结论：界面必须照抄产品页的 JSX。** 只允许改三件事：①`await xxx()` → `useApi(...)`；②加载/错误态；③注释。

`apps/android-app/src/pages/today.tsx` 是**参考实现**：照抄后实测 **0.00%**。动手前先读它。

---

## 1. 配方（每页三步）

### 第 1 步：在服务端把"页面要的数据"整页算好

新建 `apps/web/src/app/api/mobile/<页名>-view/route.ts`：

```ts
import { guarded, ok } from '@/lib/api';
// ① 照抄产品 page.tsx 顶部那几个 import（getXxx 数据函数）
import { getDashboardData, getMuscleLoad } from '@/lib/data';
import { buildTodayView } from '@/lib/views/today';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return guarded(async () => {
    // ② 逐行照抄产品 page.tsx 里 `await` 那几行，顺序别改
    const data = await getDashboardData();
    const [view, muscleLoad] = await Promise.all([buildTodayView(data), getMuscleLoad(7)]);
    // ③ 把页面用到的都返回
    return ok({ view, muscleLoad, dataSource: data.dataSource });
  });
}
```

要点：
- **必须调产品同一个函数**（`@/lib/data`、`@/lib/views/*`、`@ash/core/*`），不许自己写第二套算式。
- 返回 `ok({...})`；客户端 `apiGet` 会自动拆掉 `{ data }` 外壳。
- 先 `Invoke-WebRequest http://localhost:3500/api/mobile/<x>-view` 确认 200 且字段齐。

### 第 2 步：本地页面 = 照抄 JSX

`apps/android-app/src/pages/<页>.tsx`：

```tsx
// ① import 与产品页一致（注意 Link 用 next/link —— App 里已 alias 到本地路由）
import Link from 'next/link';
import { Card, CardHeader, Reveal, cn } from '@ash/ui';
import { apiGet } from '../lib/api';
import { useApi } from '../lib/use-api';

export function XxxPage() {            // ← 命名导出，routes/entry.routes.tsx 按名引用
  const { data, loading, error } = useApi<Payload>(() => apiGet<Payload>('/api/mobile/xxx-view'), []);

  if (loading && !data) return <骨架屏>;   // 产品由 Suspense 承担，这里必须自己给
  if (error && !data) return <错误提示>;

  const { /* 解构，与产品页一字不差 */ } = data;
  const /* 派生变量，与产品页一字不差 */;

  return ( /* ↓↓↓ 从这里开始，逐字照抄产品 page.tsx 的 JSX ↓↓↓ */ );
}
```

### 第 3 步：量出来

```powershell
cd 'D:\baiduwangpandl\personalWork\软件\ai-sports-health'
$env:APP_URL='http://localhost:418X'
node '_tools\pixdiff2.mjs' <slug>
```

`<slug>` 见 `_tools/pixdiff2.mjs` 里的 `ROUTES`（如 `workouts-all`、`recipes`）。
输出 `差异 0.00%` 才算过；`<1%` 可接受（字体子像素差）；**≥1% 就还有结构差异，继续查**。

diff 图在 `D:\baiduwangpandl\personalWork\软件\_shots\pix\<slug>.diff.png`：
灰=一致，**红=只有产品站有，蓝=只有 App 有，紫=两边都有但像素不同**。打开它就知道差在哪。

---

## 2. 硬性约束（违反会连累别人）

1. **不要改 `apps/web` 的产品页面**（`app/(app)/**/page.tsx`、`features/**`、`components/**`）。
   只能**新增** `apps/web/src/app/api/mobile/**` 下的路由文件。
2. **不要改** `apps/android-app` 的公共文件：`App.tsx`、`main.tsx`、`styles.css`、`lib/**`、
   `routes/index.ts`、`routes/entry.routes.tsx`。只改 `src/pages/**` 里属于你的文件。
3. **不要 import web 侧的类型**（`import type { X } from '@/lib/views/...'`）。
   一旦 import，tsc 会用 App 的 tsconfig 去检查整个 `apps/web/src`，
   冒出 `@ash/ai` 缺导出之类**与 App 无关**的报错，把真正的错误淹掉。
   → 在页面文件里**本地写一遍 payload 的 interface**（见 `pages/today.tsx` 的 `TodayView`）。
4. 每个队友用**自己的端口**跑 `vite dev`，不要动别人的 dist：
   `node node_modules\vite\bin\vite.js --port 418X --strictPort`（在 `apps/android-app` 下）
5. 交付前必须两个都过：
   - `cd apps/android-app && npx tsc --noEmit --incremental false` → 0 错
   - 你那几页的 `pixdiff2` 差异 < 1%
6. 服务端 3500 是 **dev 模式**，你新增的 API 路由**即时生效**，不用重启。

---

## 3. 已备好的环境

| 项 | 值 |
|---|---|
| 产品站（像素基准 + API 服务器） | `http://localhost:3500`（dev） |
| 手机真机 | `adb reverse tcp:3500 tcp:3500` 已建 |
| 面板尺寸 | 360×740，DPR 1（与手机 CSS 视口一致） |
| 仓库 | `D:\baiduwangpandl\personalWork\软件\ai-sports-health` |
| 参考实现 | `apps/android-app/src/pages/today.tsx`（0.00%）|

CORS 已放通 `localhost:4180-4188`，所以 `vite dev` 起的页面能直接调 3500 的接口。

---

## 4. 常见坑

- **`useApi` 之后不能提前 return 再调用 hook** —— 所有 hook 必须在任何 `return` 之前。
  加载态/错误态用 `if (loading && !data) return ...` 是安全的（`useApi` 已在上面调过）。
- **产品页里的 `dynamic(() => import(...), { ssr: false })`** 在 App 里也支持（`next/dynamic` 已 alias）。
- **`searchParams`**：产品页从 `params`/`searchParams` 拿的东西，App 里用
  `new URLSearchParams(location.search)` 或 `useLocation()` 拿，别写死。
- **客户端组件里 `Math.random()` / `Date.now()`** 会造成水合不一致；产品页里如果有，
  照抄时注意它是不是包在 `useEffect` 里。
- **`Reveal` 入场动效**照抄即可，pixdiff 会关掉动画（`animation:none`），
  所以**不要**为了让截图好看而删掉动效 —— 用户明确要求"特效一个不能漏"。
- 差异集中在**顶栏/底栏**说明是壳的问题，不要在你的页面里改壳，报给 Lead。
- 差异集中在**一整块**且是纯色块 → 大概率是你多包/少包了一个 `Card`（卡片有边框+投影+玻璃）。