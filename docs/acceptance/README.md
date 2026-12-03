# 验收证据目录（第 18 章）

> 铁律：**没有截图与日志佐证的"通过"一律不算通过。**

## 目录约定

```
docs/acceptance/
├── README.md            本文件：怎么跑、证据放哪
├── defects.md           缺陷登记（级别 / 模块 / 证据 / 状态）
├── hard-gate.md         §18.10 上线放行硬门槛打勾表
└── <模块>/
    ├── report.md        §18.11 报告模板
    └── *.png           该模块用例的双视口截图
```

自动化产出的原始证据：

```
docs/acceptance/_e2e/
├── report.md            逐路由结果 + 全局门禁
├── report.json          机器可读结果（供 CI 解析）
└── screenshots/         <路由>-<desktop|mobile>.png
```

## 怎么跑

```bash
# ① 起环境
docker compose -f docker/docker-compose.dev.yml up -d
pnpm --filter @ash/db run push && pnpm --filter @ash/db run sql
pnpm --filter @ash/db run seed:full      # §18.2 完整测试数据集
pnpm --filter @ash/db run seed:verify    # §18.2 种子验收（必须全绿）

# ② 起服务
cd apps/web && NEXT_DIST_DIR=.next-dev npx next dev --port 3100
cd services/recipe-parser && .venv/Scripts/python.exe -m uvicorn app.main:app --port 8000

# ③ 跑自动化自测（双视口截图 + console/网络收集 + §18.6 令牌与无障碍扫描）
pnpm qa
```

`pnpm qa` 会：
- 在 1440×900 与 390×844 两个视口逐路由截全页图
- 收集 `console.error`、`pageerror`、失败网络请求（≥400，401 除外）
- 断言无横向溢出、触控目标 ≥44×44、无 `NaN/undefined/Infinity` 文本
- 用 axe-core 扫正文对比度（§18.6 判据 8）
- 扫字号/圆角是否都来自设计令牌（§18.6 判据 1/2/3）
- 采样 LCP / CLS
- 产出 `report.md` + `report.json`，门禁不过时退出码非 0

## 哪些必须人工补测

自动化只能覆盖"可量化"的部分。以下按 §18.4 需要 Agent 手动点并留截图：

- **M5-4 URL 抓取 3 个真实菜谱站** —— 本机出网被沙箱拦截，需在外网环境补测
- **M6 拍照识别** —— 需要真实菜品照片 + 已配置 vision 模型
- **M7 双窗口同步** —— 需要两个浏览器上下文同时在线，验证 5 秒内打勾同步
- **M8 AI 对话全流程** —— 需要真实大模型 Key
- **§18.5 移动端帧率 / 内存** —— 需要真机或 DevTools 手动采样
- **§18.7 微信内置浏览器 / prefers-reduced-motion** —— 需手动构造环境

## 缺陷处理流（§18.9）

发现（截图 + 复现步骤 + console 日志）→ 登记 `defects.md`（级别/模块/证据）
→ 修复 → **重跑该模块全部用例** → 重跑全局门禁 → 关闭

- P0（阻断：核心流程断、数据错、数据丢）：**不清零禁止上线**
- P1（严重：功能可用但明显错误/体验断裂）：**上线前必须清零**
- P2（一般：观感/边角）：可带 ≤5 个上线，但必须登记
