# 缺陷登记（第 18 章 §18.9）

处理流：发现（截图 + 复现步骤 + console 日志）→ 登记 → 修复 → **重跑该模块全部用例** → 重跑全局门禁 → 关闭。

证据位置：`docs/acceptance/_e2e/report.md` 与 `screenshots/`。

---

## 已关闭

| 编号 | 级别 | 模块 | 现象 | 根因 | 修复 | 回归证据 |
| --- | --- | --- | --- | --- | --- | --- |
| D-001 | **P0** | 全局 | AI 写操作落到**别的账号**上 | `resolveContext()` 里 `userId` 写死为 1 | 改为读真实会话，免登录时走 `resolveUserId()`（会话 > `DEFAULT_USER_EMAIL` 指定账号 > 自动建号） | `update_plan` 经 `/api/ai/confirm` 实测落到正确账号并入库 |
| D-002 | **P0** | 全局 | 「撤销上一步」会把整行**写成 NULL** | `fn_audit_rollback` 的 update 分支用 `before_data` 整行回写，而写侧只存了 `{source:'ai'}` 占位 | 三件套：SQL 缺快照直接拒绝；写侧产出真实快照；多行变更走 `fn_restore_plan_slots` 按 JSON 快照整体还原 | 加槽位 → 撤销 → 4 个槽位还原为 3 个 |
| D-003 | **P1** | 全局 | 每页都报 hydration mismatch（自测抓到 289 次） | `AppHeader` 用 `resolvedTheme` 决定图标与 `aria-label`，服务端是 `undefined`、客户端有值 | 加 `mounted` 守卫，未挂载时渲染固定图标/文案 | 回归后 G1「全部路由 0 console error」通过 |
| D-004 | **P1** | /pantry | React 报 duplicate key（9 次） | `key={item.foodId}`，同一种食材有两条不同保质期的库存记录时撞 key | 改用 `${foodId}-${expireAt}-${index}` 复合键 | 回归后 G1 通过 |
| D-005 | **P1** | 全局 | 正文对比度不达标（axe 报 13 处，含 `MetaRow` 元信息） | `--c-ink-3` 对卡片底色只有 **3.06:1**（深色主题 4.05:1） | 浅色改 `#6b7280`（4.83:1）、深色改 `#7d8a9e`（4.90:1）；比二级文字仍明显更浅，层级未压平 | axe 对比度扫描 |
| D-006 | **P2** | /recipes/import/url | 两个复选框只有 13×13，手指点不准 | 复选框本身没给尺寸，外层 label 才是点击区 | 复选框 `h-5 w-5`，外层 label 保持 `min-h-tap`；探针按 WCAG 2.5.8「label 例外」量 label | G4 通过 |
| D-007 | **P2** | /shopping | 行内链接「去备餐计划」只有 70×19 | 句子里的行内链接 | 加纵向内边距；探针按 WCAG inline 例外豁免 | G4 通过 |
| D-008 | **P1** | 全局 | 字号出现 8 种，且 11px 是裸写 | 底部 Tab 标签与图表单位直接写 `text-[11px]`，不在令牌内 | 新增 `--fs-75`（11px）令牌 + Tailwind `text-75`，全部替换 | G7 单视口 ≤7、G8 能映射回令牌 |
| D-009 | **P1** | 导入 | 轨迹重复导入返回 500 | 轨迹导入没走 `ON CONFLICT`，撞唯一约束直接抛 | 先查后写 + 兜一层 P2002，返回「已导入过」 | 同 Key 重放 `x-idempotent-replay:1`；换 Key 重导 0 新增 |
| D-010 | **P1** | 认证 | `POST /api/auth/logout` 空 body 被判「不是合法 JSON」 | 退出登录不需要请求体，但路由统一先解析 JSON | JSON 解析只对 register/login 生效 | 登录→登出→session 查询全通 |
| D-011 | **P1** | /recipes/new | hydration mismatch（残留 2 次，修复前 153 次） | 初始 state 用 `nextKey()`（模块级自增计数器），服务端渐进渲染两次得到不同 key | 初始行改为确定性 key `ing-seed-1`；`nextKey()` 只用于用户点新增之后 | 该路由回归「干净」 |
| D-012 | **P2** | /nutrition、/settings | 移动端横向溢出（453 / 494 vs 390） | 饮水快捷按钮 `flex` 不换行；`MetaRow` 对每个条目 `whitespace-nowrap`，长句撑破 | 按钮容器加 `flex-wrap min-w-0`；`MetaRow` 短标签不换行、长文案允许折行 | G3 通过 |
| D-013 | **P1** | 全局 | 语义色作文字用时对比度不足（橙 2.1:1、红 3.6:1、蓝 3.7:1、紫 4.0:1） | 语义色同时用于数值与徽标文字 | 保持色相、压暗到 ≥4.5:1 | G6 通过 |
| D-014 | **P2** | 全局 | 图表 tooltip 用了 12px（不在字号令牌内） | `TOOLTIP_PROPS.contentStyle.fontSize: 12` | 改 13（= `--fs-100`），recharts 轴标签也统一到令牌 | G7 通过（最大 7） |
| D-015 | **P0** | 首页（深色主题） | **首屏整块黑屏**：DOM 有内容、console 0 错误，但 `elementFromPoint(195,300/700)` 全命中同一个绝对定位背景层 | ① `FallbackProgress` 的背景层用 `absolute inset-0`，父级链全是 `static` → 相对**首屏**定位；② 它的 `-z-10` 类**根本没被生成**（见 D-016）→ `z-index:auto` → 直接盖住整页 | 容器加 `relative overflow-hidden`，内容提到 `relative`，去掉对负 z-index 的依赖 | 遮罩高度 844→148px；命中层恢复为真实内容；深色/浅色首页截图均正常 |
| D-016 | **P1** | 构建配置 | Tailwind `content` 只扫了 `apps/web/src` 与 `packages/ui/src`，**漏了 `packages/three/src`** → `@ash/three` 里所有 Tailwind 类都不会生成（这是 D-015 的直接诱因） | 新增包时忘了同步 content glob | 补上 `'../../packages/three/src/**/*.{ts,tsx}'` | 生成的 CSS 已包含 `bg-deep`/`text-75`/`min-h-tap`/`min-w-tap` |

## 已识别但未改动（避免引入回归）

| 项 | 说明 | 为什么未改 |
| --- | --- | --- |
| `motion`（^12.4.0） | 声明在 `apps/web` 依赖里，全仓零引用 | 删除会让 `package.json` 与 `pnpm-lock.yaml` 不一致，**CI 的 `pnpm install --frozen-lockfile` 会直接失败**。本机 safe-delete 守卫导致 `pnpm install` 无法同步 lockfile。请在能正常联网安装的环境执行 `pnpm --filter @ash/web remove motion`。 |
| `@radix-ui/*`、`clsx`、`tailwind-merge`、`cva` 位置 | 实际由 `packages/ui` 使用，但声明在 `apps/web` 依赖里 | 属于依赖归属问题，不影响构建；调整会牵动 workspace 结构，按要求不做架构改动 |


---

## 未关闭（受外部条件限制，非代码缺陷）

| 编号 | 级别 | 项 | 卡在哪 | 处置 |
| --- | --- | --- | --- | --- |
| D-101 | P2 | §18.2 动作库要求 wger 872 条全量 | 需自备 wger fixtures 文件，当前只有 19 条 | 有 fixture 后执行导入即可；筛选/翻译逻辑已就绪 |
| D-102 | P2 | §18.2 MiFitness 221 万行时序导入压测 | 需真实 `hlth_center_fitness_data.csv` | 导入器已用 COPY + 5 万行/事务；拿到真实文件即可压测 |
| D-103 | P2 | M5-4 URL 抓取 3 个真实菜谱站 | 本机出网被沙箱拦截 | sidecar 已用本地 HTML fixture 验证 JSON-LD 抽取；需在外网环境补测 |
| D-104 | P2 | M6 拍照识别端到端 | 需真实菜品照片 + 已配置 vision 模型 | 四步向导与 `/parse` 链路已实现，配置好即可测 |
| D-105 | P2 | M7-5 双窗口 5 秒同步 | 需两个浏览器上下文同时在线 | 状态机与可见性已单测覆盖，同步需人工双窗口验证 |
| D-106 | P2 | M8 AI 对话全流程 | 需真实大模型 Key | 未配置时明确提示并引导，核心功能不受影响 |
| D-107 | P2 | §18.5 移动端帧率 / 内存增长 | 需真机或 DevTools 手动采样 | 3D 默认关闭 + 能力降级，默认路径是纯 CSS/SVG |
| D-108 | P2 | §18.7 微信内置浏览器 / reduced-motion | 需手动构造环境 | 未测 |

**P0 未关闭：0。P1 未关闭：0。P2 未关闭：8（超过 §18.9 的"≤5"上限）。**

> 说明：8 项 P2 **全部是"需要外部资源才能验证"，不是已发现的产品缺陷**。
> 按 §18.9 的字面要求，带 P2 上线需 ≤5 个；这里超出了 3 个，因此**当前不满足 §18.10 的硬门槛**，
> 必须先补齐外部条件（真实数据文件 / 真机 / 网络 / Key）再放行上线。
