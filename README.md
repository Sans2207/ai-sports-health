# 运动健康 · AI Sports Health

> AI 原生的私人健康管家：运动、身体、饮食、菜谱、食材与经期全部收进一个库，
> 用自然语言（打字或说话）就能查询和操控一切数据。
>
> 本仓库按《ai运动健康-完整规格说明 v1.2》实现。规格是**单一事实来源**；
> 本文档说明代码怎么跑起来，与规格不一致的地方集中记录在
> [`docs/DEVIATIONS.md`](./docs/DEVIATIONS.md)，各阶段完成情况见
> [`docs/PROGRESS.md`](./docs/PROGRESS.md)。

---

## 1. 目录结构（规格 §5.1）

```
ai-sports-health/                      pnpm + Turborepo
├── apps/
│   ├── web/                           Next.js 16 (App Router, RSC)
│   │   ├── src/app/(auth)/            登录 / 注册
│   │   ├── src/app/(app)/             今日 / 运动 / 饮食 / 菜谱 / 助手 / 我的 + 22 个二级页
│   │   ├── src/app/api/               45 个 Route Handler（规格 §8.7）
│   │   ├── src/features/              业务客户端组件（按领域分目录）
│   │   ├── src/lib/                   数据访问层、AI 运行时、认证、离线队列、图片压缩
│   │   └── scripts/check-bundle.mjs   首屏体积断言（CI 门禁）
│   └── mobile/                        Capacitor 壳（Android）
├── packages/
│   ├── core/                          领域逻辑（零依赖）：BMR/TDEE/宏量、1RM、容量、ACWR、递进、单位、营养、经期
│   ├── db/                            Prisma schema + 原生 SQL + MiFitness 导入器 + 种子数据
│   ├── ai/                            24 个 Function Calling 工具 + 安全护栏 + Key 加密 + RAG
│   ├── ui/                            UI 基座（设计令牌驱动）+ NumberStat / MetaRow / ProgressRing
│   └── three/                         3D 增强层（默认关闭 + 能力探测降级，规格第 16 章 S1）
├── services/recipe-parser/            FastAPI sidecar：菜谱抓取 / 食材 NLP 解析
└── docker/                            Caddy + app + postgres（生产）+ 本地开发用 Postgres
```

## 2. 快速开始

### 登录模式：默认免登录（登录注册功能保留）

`.env` 里一个开关决定要不要强制登录：

```bash
REQUIRE_LOGIN="false"   # 免登录：打开直接进首页（开发默认）
REQUIRE_LOGIN="true"    # 强制登录：未登录跳 /login，接口返回 401
```

- **不设置时**：开发环境默认免登录，生产环境默认强制登录（避免公网部署时数据裸奔）
- 登录 / 注册页面、`/api/auth/*` 接口**始终保留**；免登录模式下访问 `/login` 就能切换账号，
  登录后数据归属跟着切换（身份优先级：**会话 > 本地默认账号**）
- 免登录模式下若库里一个账号都没有，会**自动创建**一个本地账号（邮箱 `local@local`，密码是占位值无法登录），
  这样刚 clone 下来、还没跑 seed 也能直接打开界面
- 当前模式可在「我的 → 通用设置 → 账号与登录」里看到

### 方式 A：只看界面（无需数据库，30 秒）

```bash
corepack enable && corepack prepare pnpm@9.15.0 --activate   # 或 npm i -g pnpm
pnpm install
pnpm --filter @ash/web dev        # http://localhost:3000
```

默认走**演示数据源**（`.env` 里不设 `DATA_SOURCE` 即可），首屏立刻能看到完整界面与所有计算。
演示数据的形状与 Prisma schema 完全一致，所以换成真实库时页面代码零改动。

### 方式 B：完整本地环境（含真实数据库）

```bash
# 1) 起一个本地 Postgres（用了 pgvector 镜像，已含 pg_trgm / pgvector 扩展）
docker compose -f docker/docker-compose.dev.yml up -d
#    → postgresql://ash:ash_dev_password@localhost:55432/ai_sports_health

# 2) 配环境变量
cp .env.example .env
#    把 DATABASE_URL 指向上面的地址，并设置：
#      DATA_SOURCE=database
#      APP_ENCRYPTION_KEY=$(openssl rand -hex 32)
#      HOUSEHOLD_INVITE_CODE=<随便一个词，第二个人注册时要用>

# 3) 建表 + 扩展/索引/函数 + 种子数据
pnpm --filter @ash/db run push        # prisma db push（开发期；生产用 migrate deploy）
pnpm --filter @ash/db run sql         # 执行 sql/*.sql（扩展 / trigram 索引 / 审计函数）
pnpm --filter @ash/db run seed        # 40 食材 / 16 动作 / 字典 / 示例菜谱

# 4) 起服务
pnpm --filter @ash/web dev            # http://localhost:3000 → 先注册账号
```

> **环境变量只需维护根目录一份**：`apps/web/next.config.ts` 与
> `packages/db/scripts/prisma.mjs` 都会自动加载仓库根的 `.env`
> （Next 默认只读应用目录，这是补上的那一步）。

### 方式 C：导入小米 MiFitness 历史数据（规格第 9 章）

```bash
# 只解析不写库，先看识别结果与统计
pnpm --filter @ash/db run import:mifitness -- --dir "D:/path/to/MiFitness导出目录" --user you@example.com --dry-run

# 确认无误后正式导入
pnpm --filter @ash/db run import:mifitness -- --dir "D:/path/to/MiFitness导出目录" --user you@example.com
```

导入器保证：

- **全量入库**，不做有损聚合；`daily_summary` 由原始数据物化生成
- **幂等**：同一文件导 10 次 = 导 1 次（`ON CONFLICT DO NOTHING`）
- **时区正确**：一律用 MiFitness 的 `timezone` 字段（15 分钟单位，`32` → UTC+8）换算，
  **绝不使用系统时区**
- 每批写 `import_batch`，记录总行数 / 新增 / 跳过 / 耗时

## 3. 跑测试与构建

```bash
pnpm typecheck                              # 全仓 6 个包类型检查
pnpm --filter @ash/core test                # 82 条：BMR/TDEE/1RM/ACWR/递进/营养/时区/经期
pnpm --filter @ash/ai test                  # 32 条：护栏、加密、服务商配置、Prompt、RAG
pnpm --filter @ash/three test               # 14 条：图形能力分档、开关组合、片数换算、肌群字典
pnpm --filter @ash/web test                 # 16 条：离线队列的排序/去重/重试上限

pnpm --filter @ash/web build                # 生产构建
pnpm --filter @ash/web run check:bundle     # 首屏体积断言（≤262KB gzip）
```

当前基线：首屏 **167.2 KB / 262 KB**（three.js 不在首屏，靠懒加载守住了这条线）。

## 4. 核心设计约定（改代码前先看这里）

| 主题 | 约定 |
| --- | --- |
| 计算口径 | **所有**公式只实现一次，放在 `packages/core`；页面、API、AI 工具都调用它，禁止在 UI 里重写 |
| 写数据 | 只有一条路径：预览卡片 → `POST /api/ai/confirm` → `audit_log`。工具本身**不落库** |
| 单位 | 内部一律公制 + 秒，只在展示层换算（`convertWeight` / `formatPace` …） |
| 时间 | 存的都是 UTC 瞬间；「哪一天」由用户时区决定；MiFitness 的 `daily.*` 存"当地日期的 UTC 零点" |
| 样式 | 只允许引用设计令牌（`globals.css` 的 `--fs-*` / `--r-*` / `--c-*` / `--sh-*`），禁止裸写 px / 颜色 / 阴影 |
| 数字 | 一律用 `<NumberStat>`：大数字 + 小单位 + 更小更灰的分母，全部 `tabular-nums` |
| 密钥 | 代码里没有任何 API Key；用户自填 → AES-256-GCM 加密入库；前端只看掩码 |
| 包内导入 | 源码内部相对导入统一带 `.ts` / `.tsx` 后缀（配 `rewriteRelativeImportExtensions`），既能 `node --test` 直跑源码又能正常打包 |
| 数据源 | `DATA_SOURCE=database` 走 Prisma，否则走演示数据；Prisma 客户端一律**动态 import**，未 `prisma generate` 也不会让 dev 崩 |
| 增强层 | 3D 全部挂 Feature Flag、默认关、能力不足自动降级；**核心数据流不依赖它** |

## 5. 部署（规格第 10 章）

```bash
# 本地/CI 构建镜像 → 推送 registry → 服务器拉取启动
# ⚠️ 绝不在 2C2G 的服务器上跑 next build（会 OOM）
docker compose -f docker/docker-compose.yml up -d
# 菜谱抓取 sidecar 按需启停：
docker compose -f docker/docker-compose.yml --profile scraper up -d
```

服务器内存预算约 0.7–1.2 GB（Next.js + Postgres + Caddy + 系统），
队列用 pg-boss（省掉 Redis），菜谱抓取 sidecar 按需启停。
探活用 `GET /api/health`（含数据库连通性）。

## 6. 3D 增强层

见 [`packages/three/README.md`](./packages/three/README.md)。要点：

- 默认关闭，在「我的 → 通用设置 → 增强效果」里打开，或构建期设 `NEXT_PUBLIC_ENABLE_3D=1`
- 设备不支持时自动用 2D 呈现，**结论文案与 3D 完全一致**（降级只换呈现不换信息）
- 代码严格按规格 §5.4 的 6 条约束落地（独立分包、懒加载、能力探测、Flag、数据渲染分离）

## 7. 许可与合规

本项目以 **MIT License** 开源发布，详见 [`LICENSE`](./LICENSE)。

> ⚠️ 合规提醒：本项目的设计参考了 workout-cool / wger / FitTrackee / Mealie 等开源项目，
> 其中多数为 AGPL-3.0。若本仓库某处**直接复用了它们的源代码**，该部分须遵循 AGPL-3.0
> 并保留原始版权声明；仅参考其思路、独立实现的部分不受其约束。对外分发前请自行确认。

隐私与密钥（开源发布前的硬性约定）：

- **个人健康数据永不入库**：`.env`、`uploads/`、设备抓取 `services/device-bridge/captures/`、
  菜谱扫描件 `apps/web/public/recipe-scans/` 等均已在 `.gitignore` 中排除。
- **代码里没有任何 API Key**：用户自填 → AES-256-GCM 加密入库，前端只看掩码。
  所有真实密钥只存在于本地 `.env`（已被忽略）。
