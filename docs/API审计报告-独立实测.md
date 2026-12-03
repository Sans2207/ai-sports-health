# API 功能审计报告（实测）

> 被测服务：`http://127.0.0.1:4208`（生产构建，未重启、未 build、未改任何源码）
> 审计范围：`apps/web/src/app/api/` 下 **54 个 `route.ts`**（其中 40 个导出 GET）
> 身份：服务处于免登录模式（`.env`: `REQUIRE_LOGIN="false"` + `ASH_ALLOW_ANON_FALLBACK="1"`），
> `DEFAULT_USER_EMAIL="test-owner@ash.local"` 解析出的有效用户是 **user_id = 11**。
> 报告里所有 DB 对账都按 user 11 口径核对。

## 一句话结论

**没有发现 SQL 注入、没有发现数据对账错误、40 个 GET 接口基线扫描零 500；但坏参数能打出 18 种 500 响应（归并为 6 个根因：日期未校验 / 分页 `Infinity` / `ai/config` 缺校验 / `ai/config` 删不存在 id / 超长 bigint id / 未知表名），另有 3 类实质缺陷：`/api/ai/config` 不校验 `purpose` 就落库、该接口把 userId 硬编码成 1 且 GET 不过滤用户、`/api/metabolism` 力量明细重复导致展示文案自相矛盾且可能拉偏综合评级。**

---

## 环境与方法

- Python 3.8 + `requests` 实际发请求；DB 用 `docker exec ash-postgres-dev psql` 直接对账。
- 覆盖：全部 GET 接口 × 正常参数；4 个分页接口 × 边界值；写接口 × 空 body / 非法 JSON / 缺字段 / 错类型 / 越界 / 不存在 id；注入串 × 6 处。
- **每条问题都给了可复制的 curl**，可独立复现。

---

## 真问题（按严重度排序）

### P1-1　非法日期参数未校验 → 3 个查询接口直接 500

| | |
| --- | --- |
| **接口** | `GET /api/workouts?from=abc&to=xyz`<br>`GET /api/body/measurements?from=abc&to=abc`<br>`GET /api/daily-summary?from=abc&to=xyz` |
| **实际响应** | `500` `{"error":{"code":"server_error","message":"服务暂时不可用，请稍后重试"}}` |
| **期望** | `400 invalid_args` + 中文「日期格式应为 YYYY-MM-DD」（同仓库其它接口就是这么做的） |

**复现**
```bash
curl -s "http://127.0.0.1:4208/api/workouts?from=abc&to=xyz"
curl -s "http://127.0.0.1:4208/api/body/measurements?from=abc&to=abc"
curl -s "http://127.0.0.1:4208/api/daily-summary?from=abc&to=xyz"
curl -s "http://127.0.0.1:4208/api/body/measurements?from=2026-13-45"   # 越界日期同样 500
```

**根因**：`new Date(from)` 得到 `Invalid Date` 后**直接塞进 Prisma 的 `where`**，Prisma 抛错被 `guarded()` 兜成 500。

- `apps/web/src/app/api/workouts/route.ts:34-35`（取值）→ `:50`（直接 `new Date(from)` 进 where）
- `apps/web/src/app/api/body/measurements/route.ts:29` → `:42`
- `apps/web/src/app/api/daily-summary/route.ts:17-18` → `:31`

**值得单独指出**：`body/measurements` 的 **POST** 路径是有校验的（`:95-96` 有 `Number.isNaN(date.getTime())` 判断并返回 400），**GET 路径没有** —— 同一个文件里两条通路不一致，属于漏改而非设计。

**建议**：抽一个 `parseDateParam(raw, fallback)` 工具放进 `lib/api.ts`，三处 GET 统一走它；非法直接 `fail('invalid_args','日期格式应为 YYYY-MM-DD',400)`。

---

### P1-2　分页参数无上界、不判有限性 → `page=Infinity` / `page=1e21` 打穿 4 个列表接口

| | |
| --- | --- |
| **接口** | `GET /api/workouts`、`GET /api/foods`、`GET /api/exercises`、`GET /api/recipes`（**全部命中，无一幸免**） |
| **实际响应** | `500` `{"error":{"code":"server_error",...}}` |
| **期望** | 200 空列表并回显钳制后的 page，或 400 |

**复现**
```bash
curl -s "http://127.0.0.1:4208/api/workouts?page=Infinity"
curl -s "http://127.0.0.1:4208/api/foods?page=Infinity"
curl -s "http://127.0.0.1:4208/api/exercises?page=Infinity"
curl -s "http://127.0.0.1:4208/api/recipes?page=Infinity"
curl -s "http://127.0.0.1:4208/api/workouts?page=1e21"      # 同样 500
```

**根因**：`readPagination()` 只做了 `Math.max(Number(...) || 1, 1)`，**没有 `Number.isFinite` 判断、没有上界、没有取整**：

```ts
// apps/web/src/lib/api.ts:94-101
const pageSize = Math.min(Math.max(Number(url.searchParams.get('pageSize') ?? ...) || 20, 1), max);
const page = Math.max(Number(url.searchParams.get('page') ?? 1) || 1, 1);
return { page, pageSize, skip: (page - 1) * pageSize };
```

`Number('Infinity') === Infinity` 是真值，`skip` 变成 `Infinity`，Prisma 直接抛错。

**同时暴露的次生问题（P3，见下）**：`page` 未取整，`page=2.7` 会把 `2.7` 原样回显给前端。

**建议**：
```ts
const rawPage = Number(url.searchParams.get('page'));
const page = Number.isFinite(rawPage) ? Math.min(Math.max(Math.floor(rawPage), 1), 100_000) : 1;
```
`pageSize` 同理补 `Number.isFinite`。改这一处即可同时修掉 4 个接口。

---

### P1-3　`/api/ai/config` 写接口没有 schema 校验、也没包 `guarded()` → 空 body / 非法 id 全部 500（且响应体为空）

| | |
| --- | --- |
| **接口** | `POST /api/ai/config`、`DELETE /api/ai/config` |
| **实际响应** | `500` **空响应体**（连 `{"error":...}` 都没有） |
| **期望** | `400 invalid_args` + 中文说明 |

**复现**
```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:4208/api/ai/config \
     -H 'content-type: application/json' -d '{}'                       # 500
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:4208/api/ai/config \
     -H 'content-type: application/json' -d '{"provider":"bogus"}'     # 500
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:4208/api/ai/config \
     -H 'content-type: application/json' -d '{"provider":"openai"}'    # 500
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE 'http://127.0.0.1:4208/api/ai/config?id=abc'      # 500
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE 'http://127.0.0.1:4208/api/ai/config?id=999999'   # 500，期望 404
```

**根因**（三处叠加）：

1. 该 route **没有 zod 校验**，直接把 `payload` 当 `ConfigPayload` 用（`apps/web/src/app/api/ai/config/route.ts:123-141`）。
2. `validateProviderConfig()` 假定字段一定是字符串/数字：
   ```ts
   // packages/ai/src/providers.ts:209-214
   const preset = PROVIDER_PRESETS[config.provider];
   if (!config.baseUrl.trim()) return '请填写 Base URL';          // baseUrl 缺失 → TypeError
   if (preset.requiresApiKey && !config.apiKey.trim()) return ...; // provider 非法 → TypeError
   ```
   于是 `{}`、缺 `baseUrl`、`provider` 非法都在**返回值之前**就抛异常。
3. 这个 route **没有 `guarded()` 包裹**（同目录其它 route 都有），异常没人接 → Next 返回裸 500、无响应体，日志里也看不到业务错误信息。
   `DELETE` 侧的 `BigInt(id)`（`:238`）和 `prisma.delete`（记录不存在）同样裸抛。

**建议**：补 `aiProviderConfigSchema`（zod）→ `validate()`；把整个 handler 包进 `guarded()`；`DELETE` 用 `Number.isSafeInteger` 校验 id，删不到返回 404。

---

### P1-4　`/api/ai/config` 接受非法 `purpose` 并**真的写进库**（真 bug，非仅状态码）

| | |
| --- | --- |
| **接口** | `POST /api/ai/config` |
| **实际响应** | **`200`** `{"data":{"id":4,"apiKeyMasked":"****","message":"已保存…"}}` —— 行已落库，`purpose='bogus'` |
| **期望** | `400 invalid_args`「未知用途」 |

**复现**
```bash
curl -s -X POST http://127.0.0.1:4208/api/ai/config \
  -H 'content-type: application/json' \
  -d '{"provider":"openai","baseUrl":"https://x.y","apiKey":"x","model":"m","purpose":"bogus"}'
# → 200，并在 ai_provider_config 插入一行 purpose='bogus'
```

**根因**：`validateProviderConfig()` **从不校验 `config.purpose`**。`AiPurpose` 只是 TypeScript 联合类型，运行时没有任何约束（`providers.ts:209-229` 里检查了 baseUrl / apiKey / model / temperature / maxTokens，唯独漏了 purpose）。

> 本次实测确实插入了 `ai_provider_config.id = 4`，**已删除**（见文末「写操作与恢复」）。

**建议**：`purpose` 用 `z.enum([...])` 或对照 `AI_PURPOSE_LABELS` 的 key 白名单校验，与 `provider` 一并校验。

---

### P1-5　`/api/ai/config` 把 `userId` 硬编码成 `1`，且 `GET` 不过滤用户 → 跨用户串号

| | |
| --- | --- |
| **接口** | `GET /api/ai/config`、`POST /api/ai/config` |
| **实际** | GET 返回**全表**所有用户的配置（含 `baseUrl`、provider、掩码 Key）；POST 一律写入 `user_id = 1` |
| **期望** | 读写都限定在当前解析出的用户（user_id = 11） |

**证据**
```bash
# 库里两行属于 user 1
docker exec ash-postgres-dev psql -U ash -d ai_sports_health -t -A -c \
  "select id,user_id,purpose,provider from ai_provider_config order by id"
# 1|1|chat|deepseek
# 2|1|embedding|ollama
```
```ts
// apps/web/src/app/api/ai/config/route.ts
:60   prisma.aiProviderConfig.findMany({ orderBy: [...] })   // ← 无 where，返回全表
:182  create: { userId: 1n, ... }                            // ← 硬编码
:198  create: { userId: 1n, ... }                            // ← 硬编码
```

**根因**：这个 route 从头到尾**没有调用 `requireUser()`**（只用了 `guardRequest`/`guardMutation`，它们只判登录模式、不解析用户），所以拿不到 userId，就写了常量 `1n`。
而当前有效用户是 11 —— 于是"用户 11 保存的 AI 配置"被写进 user 1 名下；反过来 GET 会把 user 1 的 `baseUrl` 与掩码 Key 展示给任何访问者。

`schema` 里有 `userId_purpose_provider_model` 唯一键，说明 `ai_provider_config` **本来是按用户建模的**，这是实现没跟上。

**建议**：`const auth = await requireUser(); if (!auth.ok) return auth.response;`，GET 加 `where: { userId: BigInt(auth.userId) }`，写路径改用 `auth.userId`。

---

### P2-1　`/api/workouts/[id]` 超大 id → 500（校验用了 `Number.isInteger` 而非 `isSafeInteger`）

| | |
| --- | --- |
| **接口** | `GET /api/workouts/:id` |
| **实际响应** | `500 server_error` |
| **期望** | `400 invalid_args`「运动记录编号不合法」（同接口对 `abc` / `-1` / `0` 就是 400） |

**复现**
```bash
curl -s "http://127.0.0.1:4208/api/workouts/999999999999999999999"     # 500
curl -s "http://127.0.0.1:4208/api/workouts/abc"                        # 400（对照）
```

**根因**（`apps/web/src/app/api/workouts/[id]/route.ts:235-236`）：
```ts
const numeric = Number(id);                       // 999999999999999999999 → 1e21
return Number.isInteger(numeric) && numeric > 0 ? numeric : null;   // 1e21 通过了！
```
之后 `BigInt(1e21)` 超出 64 位 → Prisma 抛错 → 500。

**建议**：改成 `Number.isSafeInteger(numeric) && numeric > 0`（并加一个合理的上界）。

---

### P2-2　`/api/console/tables` 查询不存在的表 → 500（PATCH 是 400，两者不一致）

| | |
| --- | --- |
| **接口** | `GET /api/console/tables?table=does_not_exist` |
| **实际响应** | `500 server_error` |
| **期望** | `400 invalid_args`「未知的表：does_not_exist」 |

**复现**
```bash
curl -s "http://127.0.0.1:4208/api/console/tables?table=does_not_exist"
```

**根因**：`getTableRows()` 对未知表 `throw new Error('未知的表：…')`（`apps/web/src/lib/console/db-browser.ts:302-304`），而 **GET handler 没有 try/catch**（`apps/web/src/app/api/console/tables/route.ts:65`），异常落到 `guarded()` → 500。
同一文件的 **PATCH** 明确写了 try/catch 把异常转成 400，注释还专门说明"不要当成 500 —— 否则界面只能弹一句服务器错误"（`:95-100`）。GET 漏了同样的处理。

**建议**：GET 里对 `getTableRows` 包 try/catch，返回 `fail('invalid_args', message, 400)`。

---

### P2-3　`/api/metabolism` 力量明细重复：同一标准项出现多条、数值互相矛盾，人话摘要重复成病句

| | |
| --- | --- |
| **接口** | `GET /api/metabolism` |
| **实际** | `data.strength.lifts` 有 **9 条**，其中 `deadlift` ×2、`bench_press` ×3、`squat` ×2（同一项出现不同 1RM：卧推 102 / 114，深蹲 135 / 114） |
| **期望** | 每个标准项（深蹲/卧推/硬拉/推举/引体）最多一条，取该动作历史的**最大** 1RM |

**实际响应（截取）**
```
facts[4]: 力量水平：高级（深蹲 135kg、硬拉 126.7kg、硬拉 126.7kg、卧推 102kg、
          卧推 114kg、推举 126.7kg、卧推 102kg、深蹲 114kg、引体向上 114kg）

strength.lifts:
  [0] squat       深蹲    advanced      135
  [1] deadlift    硬拉    intermediate  126.7
  [2] deadlift    硬拉    intermediate  126.7   ← 重复
  [3] bench_press 卧推    advanced      102
  [4] bench_press 卧推    elite         114     ← 同项不同值
  [5] overhead_press 推举 elite         126.7
  [6] bench_press 卧推    advanced      102     ← 重复
  [7] squat       深蹲    intermediate  114     ← 同项不同值
  [8] pull_up     引体向上 elite         114
```

**复现**
```bash
curl -s http://127.0.0.1:4208/api/metabolism | python -m json.tool
```

**根因**（两段代码的接口没对上）：
- `apps/web/src/lib/metabolism/daily.ts:599-624` `fetchStrengthLifts()` 是按**动作名**去重的（`key = name`），于是 `卧推` / `上斜哑铃卧推` / `杠铃卧推` 是三条；
- `packages/core/src/metabolism/strength-level.ts:118-145` `assessStrengthLevel()` 再按**标准项 key** 归类，但 `lifts.push(...)` **只追加、不合并**。

DB 佐证（user 11 的训练里确实有多个同义动作名）：
```
卧推 33 次 | 上斜哑铃卧推 4 次 | 杠铃卧推 4 次      → 全部映射到 bench_press
深蹲 33 次 | 杠铃深蹲 4 次                          → 全部映射到 squat
硬拉 37 次 | 罗马尼亚硬拉 4 次                      → 全部映射到 deadlift
```
3 + 2 + 2 + 推举 1 + 引体 1 = **9 条**，与实测完全吻合。

**影响**（两层，第二层比第一层严重）：
1. 展示层：文案重复且自相矛盾（同一个"卧推"给出 102 和 114 两个数），`facts` 那句话直接是病句。
2. 计算层：综合档位取的是**各项档位的中位数**（`strength-level.ts:153-156`），重复项会按重复次数加权 —— 卧推重复 3 次、深蹲 2 次，等于让这两项把整体评级往自己的方向拉，**"综合力量水平"可能算错**。

**建议**：在 `assessStrengthLevel` 里按 `key` 合并，保留 `oneRmKg` 最大的一条（`Map<key, lift>`，`if (!prev || lift.oneRmKg > prev.oneRmKg) set`），`toNextLevelKg` 与 `level` 用合并后的值重算。

---

### P3-1　zod 内置英文报错直接透出给用户（系统性，多处）

| | |
| --- | --- |
| **接口** | 几乎所有用 zod 默认 message 的写接口 |
| **实际** | 英文技术文案原样返回 |
| **期望** | 中文可读文案（仓库自己的规范 §6B.2 要求三段式中文错误） |

**复现（4 个典型）**
```bash
curl -s -X POST http://127.0.0.1:4208/api/workouts -H 'content-type: application/json' \
     -d '{"sportType":123,"durationS":600}'
# message: "Expected string, received number"

curl -s -X POST http://127.0.0.1:4208/api/water -H 'content-type: application/json' -d '{"ml":"abc"}'
# message: "Expected number, received string"

curl -s "http://127.0.0.1:4208/api/console/tables?table=workout_session&page=0"
# message: "Number must be greater than or equal to 1"

curl -s -X POST http://127.0.0.1:4208/api/console/actions -H 'content-type: application/json' -d '{"op":"x"}'
# message: "Invalid discriminator value. Expected 'insert' | 'delete' | 'batch' | 'undo' | 'query'"
```

**根因**（`apps/web/src/lib/api.ts:52-61`）：
```ts
const message = first.message && first.message !== 'Required' && first.message !== 'Invalid input'
  ? first.message                                    // ← 只有这两种被替换，其余英文全部透出
  : `参数「${first.path.join('.') || '请求体'}」不合法`;
```
`failFromZod` 的兜底只认 `Required` / `Invalid input` 两种 zod 默认串，但 zod 的默认串远不止这两种（`Expected string, received number`、`Number must be …`、`String must contain …`、`Invalid enum value…`、`Invalid discriminator value…`）。

**建议**：按 zod `issue.code` 做映射表（`invalid_type` → 「参数「x」应为数字」、`too_small`/`too_big` → 区间提示、`invalid_enum_value` → 「不支持的值」），不要靠匹配英文文案。这也顺带解决中文 zod 版本升级时文案变化的风险。

---

### P3-2　错误响应 `code` 超出约定枚举

| 接口 | 实际 code | 问题 |
| --- | --- | --- |
| `POST /api/ai/chat`（空内容） | `empty_message` | 不在 `ApiErrorCode` 联合里 |
| `POST /api/ai/confirm` | `missing_tool` | 不在 |
| `POST /api/ai/undo` | `undo_failed` | 不在 |
| `POST /api/household/invite` | HTTP **501** + `code:"conflict"` | 状态码与 code 语义不匹配；501 表示"未实现" |

**复现**
```bash
curl -s -X POST http://127.0.0.1:4208/api/ai/confirm -H 'content-type: application/json' -d '{}'
curl -s -X POST http://127.0.0.1:4208/api/household/invite -H 'content-type: application/json' -d '{}'
```
**根因**：`ApiErrorCode`（`lib/api.ts:33-41`）是联合类型，但这几个 route 自己 `new Response(JSON.stringify({error:{code:...}}))` 绕过了 `fail()`，类型约束不生效。
**影响**：前端按 code 分支时会掉到 default 分支。

---

### P3-3　分页 `page` 非整数时原样回显

```bash
curl -s "http://127.0.0.1:4208/api/exercises?page=2.7"
# {"data":[],"total":20,"page":2.7,"pageSize":20}
curl -s "http://127.0.0.1:4208/api/recipes?page=2.7"
# {"data":[],"total":11,"page":2.7,"pageSize":20}
```
期望 `page: 2`（向下取整）或 400。与 P1-2 同一处根因，改 `readPagination` 时一并修掉。

---

## 已验证**不是**问题（一句话汇总）

- **SQL 注入：全线挡住了。** `sport='; drop table food; --`、`q=' or 1=1--`、`orderBy=id; drop table food`、`barcode` 等 6 处注入串全部安全：Prisma 参数化 + 控制台表名/列名走 `IDENT` 正则白名单；测试后 `food`(1421)、`workout_session`(291) 等表结构与行数均未变。
- **数据对账：全部一致，没有发现"两个接口互相矛盾"。**
  - `profile.preview.energy.tdee = 2463` == `/api/profile/tdee` 的 `tdee = 2463`；
  - `/api/workouts` 的 `total = 260` == DB `count(*) = 260`（`/api/foods` 1410 == 1410、`/api/recipes` 11 == 11、`/api/exercises` 20 == 20）；
  - `/api/workouts/stats` 的 7/30/90/730 天四档：`sessions` / `durationS` / `distanceKm` **逐项与 DB 精确相等**；
  - `stats?metric=volume` 与 `?metric=weekday` 的容量与 DB `Σ(weight×reps, 非热身)` 三方一致（144952 / 226222）；
  - `/api/body/measurements` 最新体重 69.7 == `profile.weightKg` 69.7；`/api/water` 今日 0ml == DB 0；`/api/daily-summary?days=7` 2 条 == DB 2 条。
  - ⚠️ 顺带排除一个**假警报**：`period=90` 与 `period=730` 的 `volumeKg` 完全相同（226222）看着像没按时间窗过滤，但 DB 实算两者确实都是 226222（近 90 天外的 195 次训练全是无负重的有氧），**不是 bug**。
- **分页钳制正常**：`pageSize=1000`→100、`pageSize=-1`→1、`pageSize=0`→20、`page=0`/`page=-5`→1、`page=999`→200 空列表；只有 `Infinity`/`1e21` 会 500（P1-2）。
- **限流正确**：`/api/export` 连发 9 次 → `200×5` 后 `429` + 中文「操作太频繁，请 60 秒后再试」（比例正确，状态码正确）。
- **密钥不泄漏**：`/api/push/vapid` 只回 `configured/publicKey/serverHasPrivateKey`，无私钥；`/api/ai/config` GET 只回 `apiKeyMasked` 掩码。
- **写接口的"该拒都拒了"**：空 body / 非法 JSON → 400 `invalid_json`；缺字段 → 400 + 中文；不存在的 id（foods/workouts/recipes/plans/shopping-lists/cycle/shopping-items）→ 404 + 中文；`PUT /api/foods/999999`、`DELETE /api/workouts/999999` 等均正确 404。
- **越界值全部拦下**：`ml=-100`/`99999999`、`weightKg=-50`/`99999`、`durationS` 负数/超大、`avgHr=9999`、`calories=-5`、`servings=0/-3/1000/abc`、`expiring=abc`、`dir=up`、`week=abc` 均为 400 且带中文。
- **405 正确**：`GET /api/foods/:id`（该路由只导出 PUT/DELETE）、`POST /api/health/live`、`POST /api/workouts/:id` 都返回 405。

---

## 疑似问题（需 Lead 判断）

1. **`POST /api/water` 空 body `{}` 会创建一条 200ml 饮水记录（201）。**
   实测 `POST /api/water -d '{}'` → `201` 并落库。**但**该路由文件头明确写着 `POST { ml?, date? }：记录一次饮水，默认 +200ml（C8 一键 +200ml）`，即"默认值"是有意的。我倾向**不算 bug**，但"完全空的对象也能创建数据"对客户端调用方是个脚枪，值得考虑是否要求至少带一个字段。

2. **`PUT /api/foods/1 {}` 与 `PUT /api/shopping-lists/1 {}` 都返回 200（内容不变）。**
   空 body 的局部更新变成了"成功但什么都没改"。如果前端把它当保存成功，用户会以为改了。属设计选择，不是明确缺陷。

3. **`/api/workouts/stats` 的 period 非法时回退值不一致**：`period=0`/`-1` → 回显 `period:7`（被 clamp 到下限），而 `period=abc` → `period:90`（fallback）。同为"非法输入"给出两种默认值。`/api/daily-summary?days=-1`、`days=1x` 也都静默按 30 天处理。

4. **控制台（`/api/console/*`）在免登录模式下完全开放可写。** `PATCH /api/console/tables` 能改任意表任意单元格。代码里已有 `CONSOLE_READONLY` 开关与一段"能打开 :4173 的人就能改库"的说明，说明是**有意识的设计**；本次 `.env` 未设 `CONSOLE_READONLY`。要上公网请务必确认该开关与 `REQUIRE_LOGIN` 同时打开。本次我只做了只读探测，**没有**执行任何 PATCH。

---

## 我测不了的

1. **`POST /api/health/stream`（设备桥）** —— 需要设备桥令牌，无令牌一律 `403 {"code":"unauthorized","message":"设备桥令牌不匹配"}`。403 本身是正确行为，但流式写入通路无法在无令牌下验证。
2. **`POST /api/recipes/import/url` 的真实成功路径** —— 依赖菜谱解析 sidecar（`services/recipe-parser`，`docker compose --profile scraper`），当前未启动，返回 `502 upstream_failed` + 中文提示（这个 502 是**正确**行为）。无法验证成功抓取后的解析质量。
3. **`POST /api/ai/chat` / `/api/ai/config/test` 的真实调用路径** —— 需要可用的 LLM 上游 key，未发起真实模型请求（避免产生费用与外部副作用）。只验证了入参校验。
4. **`PUT /api/household`、邀请码重置** —— 会改家庭组共享状态，属破坏性写，未执行；`POST /api/household/invite` 只测到 501「当前不支持在线重置邀请码」。
5. **WebSocket / SSE 类长连接**（`/api/health/stream` 之外的实时通路）未做连接保持与时序验证。

---

## 写操作与恢复（重要）

审计以只读为主，但探测写接口时有 **3 次误写**，均已按主键精确删除并逐表核对回基线：

| # | 触发 | 写入内容 | 恢复方式 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `POST /api/water -d '{}'` | `water_log.id=26`（user 11, 2026-11-02, 200ml） | `DELETE FROM water_log WHERE id=26 AND user_id=11 AND date='2026-11-02' AND ml=200` | ✅ 已删（water_log 回到 24 行 / max id 24） |
| 2 | `POST /api/water -d '{}'`（第二轮 probing） | `water_log.id=27`（同上） | `DELETE FROM water_log WHERE id=27 …` | ✅ 已删 |
| 3 | `POST /api/ai/config`（合法载荷，为验证 P1-4） | `ai_provider_config.id=3`（user 1, openai） | `DELETE FROM ai_provider_config WHERE id=3 …` | ✅ 已删 |
| 4 | `POST /api/ai/config`（`purpose="bogus"`，即 P1-4 的复现） | `ai_provider_config.id=4`（purpose='bogus'） | `DELETE FROM ai_provider_config WHERE id=4 AND purpose='bogus'` | ✅ 已删（表回到 2 行 / id 1,2） |

- 全部 18 张受影响表（17 张业务表 + `ai_provider_config`）的 `max(id) + count(*)` 与测试前快照**逐表一致**。
- 未执行任何无 `WHERE` 的 UPDATE/DELETE/DROP；未执行 DDL。
- 临时脚本 `.audit-*.py` / `.audit-*.json` 按约定命名，**审计结束后已全部删除**。