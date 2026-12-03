# 验收证据 · 自动化自测（第 18 章）

- 执行时间：2026-10-15T03:03:13.174Z → 2026-10-15T03:08:19.212Z
- 目标环境：http://localhost:3100
- 路由数：62（每条双视口各一张全页截图）
- 截图数：62

## 全局门禁

| 编号 | 判据 | 结果 | 明细 |
| --- | --- | --- | --- |
| G1 | 全部路由无 console error / pageerror | ✅ | — |
| G2 | 全部路由无失败网络请求（≥400，401 除外） | ✅ | — |
| G3 | 全部路由无横向溢出 | ✅ | — |
| G4 | 触控目标 ≥44×44 | ✅ | — |
| G5 | 无 NaN/undefined/Infinity 文本 | ✅ | — |
| G6 | 正文对比度 ≥4.5:1（axe） | ✅ | — |
| G7 | 单视口字号集合 ≤7（最大 7） | ✅ | 2 处 |
| G8 | 字号能映射回 --fs-* 令牌 | ✅ | 7 处 |
| G9 | 圆角仅来自 --r-*（实测 5 种） | ✅ | 5 处 |

## 逐路由结果

| 路由 | 视口 | 耗时 | 截图 | console | 网络 | 溢出 | 触控<44 | 脏值 | 对比度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| / | desktop | 9234ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts | desktop | 3368ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/new | desktop | 3021ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/import | desktop | 2824ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/plans | desktop | 2681ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition | desktop | 2903ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition/diary | desktop | 2823ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition/targets | desktop | 2815ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes | desktop | 2965ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/new | desktop | 2681ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/url | desktop | 2758ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/photo | desktop | 2699ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/bulk | desktop | 2827ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /foods | desktop | 2804ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /mealplan | desktop | 2965ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /shopping | desktop | 2894ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /pantry | desktop | 2825ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /body | desktop | 3033ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /body/profile | desktop | 2647ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /stats | desktop | 2734ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /map | desktop | 2697ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /cycle | desktop | 2583ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /dishes | desktop | 2559ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /ai | desktop | 2722ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me | desktop | 3177ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me/household | desktop | 2579ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me/notifications | desktop | 2587ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /settings | desktop | 2734ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /settings/ai | desktop | 2713ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /tools/calorie-calculator | desktop | 2699ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /tools/bmi-calculator | desktop | 2681ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| / | mobile | 2948ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts | mobile | 2744ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/new | mobile | 2629ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/import | mobile | 2586ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /workouts/plans | mobile | 2624ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition | mobile | 2948ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition/diary | mobile | 2677ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /nutrition/targets | mobile | 2859ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes | mobile | 2983ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/new | mobile | 2619ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/url | mobile | 2784ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/photo | mobile | 2622ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /recipes/import/bulk | mobile | 2636ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /foods | mobile | 2610ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /mealplan | mobile | 2677ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /shopping | mobile | 2548ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /pantry | mobile | 2650ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /body | mobile | 2765ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /body/profile | mobile | 2575ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /stats | mobile | 2654ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /map | mobile | 2611ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /cycle | mobile | 2537ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /dishes | mobile | 2530ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /ai | mobile | 2617ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me | mobile | 2887ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me/household | mobile | 2622ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /me/notifications | mobile | 2551ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /settings | mobile | 2601ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /settings/ai | mobile | 2734ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /tools/calorie-calculator | mobile | 2625ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |
| /tools/bmi-calculator | mobile | 2601ms | 有 | 0 | 0 | ✅ | 0 | 0 | 0 |

> 截图存于 `screenshots/`，命名规则：`<路由>-<视口>.png`