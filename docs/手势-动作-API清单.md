# 手势 → 动作 → API 清单

> 目标：给「左滑露出动作 / 长按菜单 / 长按拖拽排序 / 下拉刷新」这类手势做**能力盘点**。
> 每个动作后面到底有没有现成接口、请求体长什么样、前端现在在哪个文件哪一行已经在调。
>
> 调查方式：逐文件 read 全部 `apps/web/src/app/api/**/route.ts`（80 个 route 文件）+ `packages/db/schema.prisma` + 前端 feature 组件。
> **本次调查没有发任何 HTTP 请求、没有跑构建、没有改任何源码。** 所有行号均为文件真实行号。
>
> 生成时间：2026-11-03。

---

## 0. 结论速览（先看这张表）

| 手势动作 | 今天能真办事？ | 依据 |
|---|---|---|
| 下拉刷新 | ✅ **全部能**，纯前端 | 所有 GET 都是无状态读取，`fetchJson` / `apiGet` 重放即可；无缓存语义需要处理 |
| 左滑删除**运动记录** | ✅ **接口已存在，只差前端** | `DELETE /api/workouts/[id]` 软删（`workouts/[id]/route.ts:199`），零调用点 |
| 左滑删除**菜谱** | ✅ 接口已存在，只差前端 | `DELETE /api/recipes/[slug]` 软删（`recipes/[slug]/route.ts:274`），零调用点 |
| 左滑删除**食材** | ✅ 已在用 | `DELETE /api/foods/[id]`（`foods/[id]/route.ts:135`）← `food-library.tsx:220` |
| 左滑删除**购物清单条目** | ❌ 需新增接口 | `shopping-items/[id]` 只有 PATCH 勾选，没有 DELETE |
| 左滑删除**整份购物清单** | ❌ 需新增接口 | `shopping-lists/[id]` 只有 GET/PUT |
| 左滑删除**通知** | ❌ 需新增接口 | `notifications` 只有「已读」，没有删除/归档 |
| 左滑删除**饮食日记条目** | ⚠️ 需新增接口（字段已备） | `meal_log.deleted_at` 存在（schema:682），但无 DELETE 路由 |
| 左滑删除**点菜请求** | ⚠️ 只能「取消」不能「删除」 | 状态机有 `cancelled` 终态，PATCH 可做；真删需新增 |
| 长按勾选/取消**采购项** | ✅ 能 | `PATCH /api/shopping-items/[id]`（已有调用点 `shopping-list.tsx:99`） |
| 长按「全部已读」**通知** | ✅ 能 | `PATCH /api/notifications {all:true}`（已有调用点 `notification-center.tsx:91`） |
| 长按收藏**菜谱** | ✅ 能 | `PUT /api/recipes/[slug] {isFavorite}`（已有调用点 `recipe-detail.tsx:781`） |
| 长按停用**训练计划** | ✅ 能 | `DELETE /api/plans/[id]` → `isActive=false`（`plans/[id]/route.ts:238`） |
| 长按拖拽排序**训练计划槽位** | ✅ **能，零改动** | `plan_slot.order` 存在且 PUT 全量替换已接收 `order` |
| 长按拖拽排序**采购项** | ⚠️ 表有字段、接口没暴露 | `shopping_item.order` 存在（schema:734），但 PUT schema 不含 `order` |
| 长按拖拽排序**备餐餐单** | ⚠️ 只能「换槽位」，不能「同餐内排序」 | 无 order 字段；唯一键 `(planId,date,mealType)` 限制一餐只能一道菜 |
| 长按拖拽排序**点菜请求** | ❌ 无位置字段 | 按 `createdAt desc` 排，需加字段 |
| 给购物清单**手动加一条** | ❌ 完全没有接口 | `shopping_item` 只在生成清单时被写入 |
| 饮水「撤销上一次」 | ❌ 无 DELETE | `water_log` 只能追加（`POST /api/water`） |

---

## 1. 通用约定（所有接口共享，先读这段再看单条）

来源：`apps/web/src/lib/api.ts`

| 约定 | 说明 | 位置 |
|---|---|---|
| 成功响应 | `{ data: ... }`（单个）/ `{ data: [], total, page, pageSize }`（列表） | `api.ts:16` `ok()` / `api.ts:23` `okList()` |
| 失败响应 | `{ error: { code, message, details? } }`，**从不裸抛堆栈** | `api.ts:43` `fail()` |
| 错误码枚举 | `invalid_json` / `invalid_args` / `unauthorized` / `not_found` / `conflict` / `rate_limited` / `upstream_failed` / `server_error` | `api.ts:33-41` |
| 入参校验 | 一律 zod，失败自动翻成人话（`failFromZod`） | `api.ts:53`、`api.ts:84` `validate()` |
| 鉴权 | `requireUser()` → 未登录 401；内部走 `resolveUserId()`（有 Cookie 用会话，否则免登录回退到库里第一个账号） | `api.ts:133`、`lib/auth/session.ts:186` |
| 幂等 | 写接口读 `Idempotency-Key` 头，内存缓存 10 分钟；重放响应带 `x-idempotent-replay: 1` | `api.ts:146-175` |
| 未捕获异常 | `guarded()` 包住整个 handler → 500 `{error:{code:'server_error'}}` | `api.ts:180` |
| 演示模式 | `currentDataSource() === 'demo'` 时，**写接口一律 409**、部分读接口 404/空数组 | `lib/data/index.ts:35-37` |
| 日期参数 | `readDateRange()` 严格校验 `YYYY-MM-DD`（含日历真实性，`2026-02-30` 会被拒） | `api.ts:235` |
| 分页参数 | `readPagination()` 挡 `Infinity` / 小数 / 超大 page | `api.ts:108` |

**归属过滤的两种范式**（本清单里 95% 的接口用这两种之一）：

1. **`userId` 直连**：`where: { userId: BigInt(auth.userId) }` —— 训练、饮食日志、体测、饮水、通知、计划。
2. **`householdId` 作用域**：先 `currentHouseholdId(userId)` 查 `user.householdId`（**查不到就兜底 1**，注意这是硬编码兜底），再用 `householdId` 过滤 —— 购物清单、备餐、菜谱、食材、库存、点菜。
   - 每份 route 文件底部都复制了一份同名 `currentHouseholdId()`，例如 `shopping-items/[id]/route.ts:77-81`、`mealplan/route.ts:147-151`。

**软删（`deleted_at`）只有 3 处真正实现**：

| 资源 | 位置 | 语义 |
|---|---|---|
| 运动记录 | `workouts/[id]/route.ts:199-224` | 写 `deletedAt`，统计/纪录不受影响 |
| 菜谱 | `recipes/[slug]/route.ts:274-297` | 写 `deletedAt`，历史饮食快照不受影响 |
| 食材 | `foods/[id]/route.ts:135-158` | 写 `deletedAt`，历史引用不受影响 |

> 数据库里还有 `meal_log.deleted_at`（schema:682）和 `workout_session.deleted_at`（schema:337）字段，其中 `meal_log.deleted_at` **没有任何代码写入它** —— 见 §4.1。

---

## 2. 接口逐条清单

### 2.1 购物清单 / 采购项

#### `apps/web/src/app/api/shopping-items/[id]/route.ts`（81 行）

| 项 | 内容 |
|---|---|
| 方法 | **PATCH**（仅此一个；无 GET / PUT / DELETE） |
| 请求体 | `{ checked?: boolean }` —— zod schema 在 **L16-18** |
| 语义 | 不传 `checked` 就取反（L50 `parsed.data.checked ?? !item.checked`）；同时写 `checkedAt` / `checkedBy`（L55-57） |
| 成功响应 | `{ data: { id, label, checked, checkedAt, checkedBy } }`，200（L61-67） |
| 错误 | 400 `invalid_args`（id 不合法 L31）、401 未登录、404 `not_found`（L48）、409 `conflict`（演示模式 L22-24） |
| 鉴权/归属 | `requireUser()` L26 + 通过所属清单反查 household：`where: { id, list: { householdId } }` L45-47 |
| 删除语义 | ❌ 无 |
| 排序/位置语义 | ❌ schema 里 `order` 字段存在（schema:734），但**PATCH 不接受** |
| 前端调用点 | `apps/web/src/features/recipes/shopping-list.tsx:99-106`（`fetchJson` + PATCH，带 `Idempotency-Key`，乐观更新+失败回滚 L94-119） |
| **结论** | **勾选能办；「删除条目」「拖动排序」都不能，需要新增接口。** |

#### `apps/web/src/app/api/shopping-lists/[id]/route.ts`（153 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L18）、**PUT**（L77） |
| GET 响应 | `{ data: { id, name, items[] } }`，items 按 `order: 'asc'`（L36），每项含 `id/foodId/label/quantity/unitId/unitName/shelfGroup/checked/checkedAt/checkedBy/sourceRecipeIds`（L43-55） |
| PUT 请求体 | `{ name?: string(1-60), items?: Array<{ id, label?, quantity?, shelfGroup? }> (max 300) }` —— schema 在 **L62-75**。注意 `items[]` **必须带 `id`**，只能改已有条目 |
| PUT 响应 | `{ data: { id, name, items[] } }`，200（L129-141） |
| 错误 | 400 `invalid_args`、401、404 `not_found`（L38/L106）、409（演示模式 GET 回 404 L20-22，PUT 回 409 L79-81） |
| 鉴权/归属 | `requireUser()` + `householdId` 过滤（L34-37 / L102-105） |
| 删除语义 | ❌ 无 DELETE |
| 排序/位置语义 | 读取端**按 `order` 排序**（L36 / L126），但写入端 schema **不收 `order`** |
| 前端调用点 | 只有 GET：`apps/web/src/features/recipes/shopping-list.tsx:59`。**PUT 全仓库零调用点**（购物清单改名/改数量的 UI 尚未接） |
| 额外缺口 | 全仓**没有** `GET /api/shopping-lists`（列表接口），所以 `ShoppingListView` 必须靠 `?list=<id>` 或生成接口返回的 `listId` 才知道看哪一份（`app/(app)/shopping/page.tsx:11-14`） |
| **结论** | **能读一份清单；改名/改数量接口有但没接 UI；排序不能写、删除完全没有。** |

> 补充：`shopping_item` 的写入点只有两处 —— 生成清单 `mealplan/shopping-list/route.ts:150-161`（`order: i + 1`）、以及 AI 写库仓库 `lib/data/prisma.ts:1172`（`order: 1`，只写 `items[0]`）。
> **没有任何 REST 接口能往清单里手动加一条。**

---

### 2.2 备餐计划

#### `apps/web/src/app/api/mealplan/route.ts`（189 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L27）、**POST**（L88） |
| GET 查询 | `?week=YYYY-Www`（L30），不传则用当前 ISO 周（L30 `toIsoWeek`） |
| GET 响应 | `{ data: { week, startDate, endDate, planId?, entries[] } }`，entry 含 `id/date/mealType/recipeId/recipeName/servings/note`（L60-74）；排序 `[{date:'asc'},{mealType:'asc'}]`（L51） |
| POST 请求体 | `{ date: string, mealType: 'breakfast'\|'lunch'\|'dinner'\|'snack', recipeId?: number\|null, servings?: number\|null, note?: string\|null }` —— schema 在 **L80-86** |
| POST 语义 | 按 `(planId, date, mealType)` **upsert**（L116-127）。同格重复提交是覆盖，不是新增 |
| POST 响应 | 201 `{ data: { id, planId, date, mealType, recipeId, servings, note } }`（L129-141） |
| 错误 | 400 `invalid_args`（周次格式 L32 / 日期 L104）、401、409（演示模式 L90-92） |
| 鉴权/归属 | `requireUser()` + `householdId` 过滤（L42-44）；无 household 时自动建一份 `MealPlan`（L112-114） |
| 删除语义 | ❌ **没有 DELETE**。清空的唯一方式是 `POST` 时**不传 `recipeId`** → L118 把它写成 `null`（前端已在用，见下） |
| 排序/位置语义 | ⚠️ **没有 order 字段**。"位置"由 `(date, mealType)` 唯一键决定（schema:707）。跨槽位「移动」= 目标格 POST + 源格 POST(无 recipeId)；**同餐内多道菜不支持**（唯一键限制） |
| 前端调用点 | GET：`mealplan-planner.tsx:82`；排菜 POST：`mealplan-planner.tsx:113-117`；清空 POST（不传 recipeId）：`mealplan-planner.tsx:135-139` |
| **结论** | **排/改/清都能办；「拖到另一天另一餐」能办（两次 POST）；「同一餐里排序」不能办（要改唯一键）。** |

#### `apps/web/src/app/api/mealplan/shopping-list/route.ts`（277 行）

| 项 | 内容 |
|---|---|
| 方法 | **POST**（仅此一个） |
| 请求体 | `{ week?: string, from?: string, to?: string, listName?: string }` —— schema 在 **L26-31**，三者都不给时默认当前周（L215） |
| 语义 | 汇总该周备餐里所有菜谱的食材 → 合并同类项（同 food+unit 相加）→ 按货架分组排序 → 新建一份 `shopping_list` + `shopping_item` |
| 响应 | 201 `{ data: { listId, name, totalItems, grouped, notice } }`（L176-186） |
| 错误 | 400 `invalid_args`（L49）、401、404 `not_found`（无计划 L58 / 该时段没排菜谱 L65）、409（演示模式 L36-38） |
| 鉴权/归属 | `requireUser()` + `householdId` |
| 删除语义 | ❌ 无。**重新生成会新建一份，旧的不删**（`shopping-list.tsx:156` 的空态文案也这么写） |
| 排序语义 | ✅ 写入时 `order: i + 1`（L158），按 `SHELF_GROUPS` 顺序 + 名称排序（L142） |
| 前端调用点 | `shopping-list.tsx:77-84`（空态生成）；`mealplan-planner.tsx:152-159`（备餐页生成） |
| **结论** | **能重复生成新清单；不能删除/覆盖旧清单。** |

---

### 2.3 通知

#### `apps/web/src/app/api/notifications/route.ts`（113 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L34）、**PATCH**（L74） |
| GET 查询 | `?unread=1` 只看未读（L43） |
| GET 响应 | `{ data: { items[], unreadCount } }`，item 含 `id/type/title/body/read/readAt/createdAt`（L55-66）。`title` 缺失时用 `TYPE_TITLES` 兜底（L19-25）。最多 60 条（L50） |
| PATCH 请求体 | `{ id?: number, all?: boolean }` —— schema 在 **L27-30**；两者都不给 → 400（L85-87） |
| PATCH 响应 | `{ data: { updated, unreadCount, message } }`（L100 / L111） |
| 错误 | 400 `invalid_args`、401 |
| 鉴权/归属 | `requireUser()` + `where: { userId: BigInt(auth.userId) }`（L48 / L97 / L104）—— **只读写自己的通知** |
| 读/未读语义 | ✅ **有**：`readAt`（schema:935），PATCH 写时间戳 |
| 归档/删除语义 | ❌ **都没有**。schema 里只有 `readAt`，没有 `archivedAt` / `deletedAt` |
| 前端调用点 | GET：`notification-center.tsx:60-62`（web）+ `apps/android-app/src/pages/me-profile/notifications.tsx:34`（`useApi(() => apiGet('/api/notifications'))`）；单条已读 PATCH：`notification-center.tsx:76-80`；全部已读 PATCH：`notification-center.tsx:91-95` |
| **结论** | **已读能办；「左滑删除/归档」不能，需要新增接口（且要加字段或硬删）。** |

---

### 2.4 点菜请求

#### `apps/web/src/app/api/dish-requests/route.ts`（330 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L51）、**POST**（L128）、**PATCH**（L187）；无 DELETE / PUT |
| GET 查询 | `?status=<pending\|accepted\|cooking\|done\|cancelled\|deferred>`（L70-76） |
| GET 响应 | `{ data: { items[], me:{id,name}, stats:{pendingCount,doneThisMonth,total} } }`（L118-122）；item 含 `nextStatuses`（L114，直接由核心状态机表算出，前端按钮照抄） |
| POST 请求体 | `{ recipeId?: number\|null, description?: string\|null }`，二选一（`refine` 在 **L38-40**） |
| POST 语义 | 建单 `status:'pending'`（L154-161），顺手**给家庭组里对方写一条通知**（L164-168 → `notifyPartner` L293） |
| POST 响应 | 201 `{ data: { id, recipeId, recipeName, description, status, message } }`（L170-181） |
| PATCH 请求体 | `{ id: number, status?, rating?(1-5), review?(≤300) }` —— schema 在 **L42-47** |
| PATCH 状态机 | 迁移表 `DISH_REQUEST_TRANSITIONS`（`packages/core/src/domain/constants.ts:334-341`，route 在 L220-229 强制校验）。非法迁移 → 400 且给中文原因 |
| PATCH 响应 | `{ data: { id, status, rating, review, message } }`（L274-280） |
| 鉴权/归属 | `requireUser()`；GET 用 household 成员集合过滤（L61-76）；PATCH 校验「这条点菜属于你的家庭组」（L207-211，403 `unauthorized`） |
| 删除语义 | ⚠️ **没有 DELETE**；但状态机有 `cancelled` 终态（pending/accepted/cooking → cancelled），PATCH 可"取消"（L247-249） |
| 排序/位置语义 | ❌ 无位置字段，`orderBy: { createdAt: 'desc' }`（L78） |
| 前端调用点 | GET：`dish-board.tsx:107`；POST：`dish-board.tsx:128-132`；状态流转 PATCH：`dish-board.tsx:153-157`；评价 PATCH：`dish-board.tsx:181-185`。App 侧无独立接口，`mobile/nutrition-log/dishes/route.ts:32-38` 是**纯转发** GET，页面复用同一个 `DishBoard` 组件 |
| **结论** | **接单/制作/完成/取消/改天/评价全套能办；「左滑真删」不能（只能取消）；「拖拽排序」无字段。** |

---

### 2.5 饮食日志

#### `apps/web/src/app/api/meal-logs/route.ts`（227 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L30）、**POST**（L115）；**无 DELETE / PATCH / PUT** |
| GET 查询 | `?date=YYYY-MM-DD`（L33，默认今天） |
| GET 响应 | `{ data: { date, meals[], byMealType[], summary{kcal,protein,fat,carbs} } }`（L84-94）；meal 含 `id/date/mealType/recipeId/servings/foodId/grams/snapshot{...}/note/source`（L51-67） |
| GET 过滤 | `where: { userId, date, deletedAt: null }`（L47）—— **读的时候过滤软删** |
| POST 请求体 | `{ date?, mealType, recipeId?, servings?, foodId?, grams?, note?, source? }`，`recipeId` 与 `foodId` **必须二选一**（refine 在 **L111-113**） |
| POST 语义 | 写**营养快照**（L187-190），删菜谱不改历史 |
| POST 响应 | 201 `{ data: { id, date, mealType, recipeId, servings, foodId, grams, snapshot, note, source } }`（L196-211） |
| 错误 | 400 `invalid_args`（无营养数据 L145 / 食材无数据 L158 / 日期 L135）、401、404（食材不存在 L156）、409（演示模式 L118） |
| 鉴权/归属 | `requireUser()` + `userId` 直连 |
| 删除语义 | ❌ **无 DELETE**。表里有 `deleted_at`（schema:682），读取也过滤了它，但**没有任何代码写入它** |
| 前端调用点 | GET：`nutrition-diary.tsx:105`（`fetchJson('/api/meal-logs?date=')`）；POST：`recipe-detail.tsx:797`、`quick-log-sheet-body.tsx:161`、`import-photo.tsx:412` |
| **结论** | **记一餐能办；「左滑删日记条目」不能，但字段已备 → 新增 DELETE 走软删是最小改动。** |

#### `apps/web/src/app/api/meal-logs/copy/route.ts`（101 行）

| 项 | 内容 |
|---|---|
| 方法 | **POST**（仅此一个） |
| 请求体 | `{ fromDate: string, toDate: string }` —— schema 在 **L23-26** |
| 语义 | 把 `fromDate` 全部日志整批复制到 `toDate`，快照照抄（L67-88） |
| 响应 | 201 `{ data: { fromDate, toDate, copied, items[] } }`（L90-98） |
| 错误 | 400（同日期 L44 / 日期非法 L50）、404（源日期无记录 L64）、409（演示模式 L31） |
| 鉴权/归属 | `requireUser()` + `userId` |
| 删除语义 | ❌ 无 |
| 前端调用点 | **零调用点**（仓库里没有 UI 用"和昨天一样"） |
| **结论** | 接口现成但没接 UI，加了手势可直接用。 |

---

### 2.6 菜谱

#### `apps/web/src/app/api/recipes/route.ts`（399 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L32）、**POST**（L164） |
| GET 查询 | `?q&category&tag&page&pageSize&sort`（L34-39）；`sort` ∈ `created\|name\|rating\|cooked\|updated`（默认 `updated`，见 `recipeOrder` L269-282） |
| GET 响应 | `{ data: RecipeSummary[], total, page, pageSize }`（`okList` L87）；summary 含 `id/slug/name/aliases/servings/prepMin/cookMin/difficulty/cuisine/tasteTags/rating/isFavorite/source/lastMadeAt/tags/categories/perServingKcal/macros`（L284-325） |
| GET 过滤 | `where: { householdId, deletedAt: null }`（L51）+ pg_trgm 相关度检索（L362-399，扩展缺失时退化 `contains`） |
| POST 请求体 | 大 schema 在 **L139-162**（`name` 必填；`ingredients` 见 L93-121；`steps` 见 L123-131；`footnotes` L134-137） |
| POST 语义 | 保存后**立刻物化营养**到 `recipe_nutrition`（L254），未匹配食材先自动补录（L196-200） |
| POST 响应 | 201 `{ data: {...summary, nutrition, autoIngest} }`（L261-263） |
| 错误 | 400 `invalid_args`、401、409（演示模式 L166-168） |
| 鉴权/归属 | `requireUser()` + `householdId`；slug 在 household 内唯一（L334-352） |
| 删除语义 | ❌ 集合级无 DELETE（单条软删见下） |
| 前端调用点 | `dish-board.tsx:100`、`mealplan-planner.tsx:100`、`recipe-editor.tsx:238`、`import-url.tsx:132`、`import-bulk.tsx:151` |
| **结论** | 列表/新建能办。 |

#### `apps/web/src/app/api/recipes/[slug]/route.ts`（479 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L38）、**PUT**（L142）、**DELETE**（L274） |
| GET 响应 | 详情：`ingredients`（含 `grams` / `ratioPercent` / `isRatioBase`）、`steps`、`nutrition`、`footnotes`、`tags/categories/tools`（`mapRecipeDetail` L400-473） |
| PUT 请求体 | **L119-140** —— 含 `isFavorite`(L129)、`wantToCook`(L130)、`rating`(L131)，`ingredients`/`steps` 传了就**整体替换**（L190-201 先 deleteMany） |
| PUT 响应 | `{ data: {...detail, recomputedNutrition, autoIngest} }`（L264-268） |
| DELETE 语义 | ✅ **软删**：写 `deletedAt`（L293），返回 `{ data: { slug, message } }`（L295） |
| 错误 | 404（L62 / L168 / L291）、409（演示模式 L144-146 / L276-278） |
| 鉴权/归属 | `requireUser()` + `householdId`（L49-52） |
| 前端调用点 | GET：`recipe-detail.tsx:607`；PUT（只用于收藏）：`recipe-detail.tsx:781`；**DELETE 零调用点** |
| **结论** | **收藏/改名/改内容/软删都能办；软删接口现成，只差前端接。** |

#### `apps/web/src/app/api/recipes/[slug]/scale/route.ts`（122 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L17） |
| 查询 | `?servings=N`（1-100，L28-31） |
| 语义 | 按目标份数重算用量/营养，**不写库**（文件头 L4 明说） |
| 响应 | `{ data: { slug, name, fromServings, toServings, factor, ingredients[], perServingNutrition, scaledNutrition, totalWeightG*, notice? } }`（L69-83） |
| 鉴权/归属 | `requireUser()` + `householdId`（L34-43） |
| 前端调用点 | **零调用点**（前端在本地算，见 `use-scaled-amount` 相关实现） |
| **结论** | 只读，无删除/排序语义。 |

---

### 2.7 食材 / 冰箱库存

#### `apps/web/src/app/api/foods/route.ts`（285 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L31）、**POST**（L114） |
| GET 查询 | `?q&category&page&pageSize`（L34-36） |
| GET 过滤 | `deletedAt: null` **且** `OR: [{householdId: null}, {householdId}]`（公共库 + 自家库，L51-54） |
| GET 响应 | `{ data: Food[], total, page, pageSize }`（L83）；`mapFood` L217-242 |
| POST 请求体 | **L89-112**（`name` + 四个 100g 营养值必填；`aliases` max20；`conversions` max50） |
| POST 错误 | 400（单位不存在 L141）、409（条码重复 L147-149 / 演示模式 L116-118） |
| 前端调用点 | `recipe-editor.tsx:131`、`import-photo.tsx:201/495`、`quick-log-sheet-body.tsx:125/138`、`food-library.tsx:113/500` |
| 删除/排序 | 集合级都没有 |

#### `apps/web/src/app/api/foods/[id]/route.ts`（202 行）

| 项 | 内容 |
|---|---|
| 方法 | **PUT**（L52）、**DELETE**（L135）—— ⚠️ **没有 GET**（App 侧 `food-detail.tsx:20` 也确认了这点） |
| PUT 请求体 | **L27-50**（全字段可选） |
| DELETE 语义 | ✅ **软删**，写 `deletedAt`（L154） |
| 鉴权/归属 | `requireUser()`；⚠️ **注意：PUT/DELETE 只按 `id` + `deletedAt: null` 查，没有 household 过滤**（L77 / L151）—— 自家的和公共库的都能改/删 |
| 前端调用点 | DELETE：`food-library.tsx:220`；PUT：`import-photo.tsx:500`、`food-library.tsx:495` |
| **结论** | **删食材能办（已在用，是"左滑删除"的现成范例）。** |

#### `apps/web/src/app/api/pantry/route.ts`（235 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L17）、**POST**（L81）、**PUT**（L153） |
| GET 查询 | `?expiring=N`（N 天内临期，L20-24） |
| GET 响应 | `{ data: { expiringDays, items[] } }`，item 含 `daysToExpire`（L53-66） |
| POST 请求体 | `{ foodId, quantity, action?: 'add'\|'consume', unitId?, expireAt?, location? }` —— schema **L72-79** |
| POST 语义 | 按 `(householdId, foodId)` upsert，`consume` 时 `Math.max(0, ...)` 不清零行（L109-114） |
| PUT 请求体 | `{ foodId, quantity, unitId?, expireAt?, location? }` —— schema **L145-151**（直接设数量） |
| 鉴权/归属 | `requireUser()` + `householdId` |
| 删除语义 | ❌ 无 DELETE（`consume` 到 0 后行还在） |
| 前端调用点 | GET：`pantry-board.tsx:68`；POST：`pantry-board.tsx:97` |
| **结论** | 增减/设定能办；「左滑删库存行」不能（只能减到 0）。 |

---

### 2.8 训练

#### `apps/web/src/app/api/plans/route.ts`（154 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L38）、**POST**（L91） |
| GET 响应 | `{ data: Plan[], total, page, pageSize }`；plan 含 `id/name/cycleType/isActive/days[]`，slot 含 `id/exerciseId/exerciseName/order/targetSets/progression`（L66-85）；days 按 `weekday asc`（L47），slots **按 `order` 排序**（L74-75） |
| POST 请求体 | `{ name(1-60), cycleType?, days: [{ weekday(1-7), name(1-20), slots: [{ exerciseId, order(≥1), targetSets(1-20), progression? }] }] }` —— `slotSchema` **L19-24**，`createSchema` **L32-36** |
| POST 校验 | 同一天不能重复（L106-109）、动作必须存在（L112-120） |
| POST 响应 | 201 `{ data: { id, name, message } }`（L145-152） |
| 鉴权/归属 | `requireUser()` + `where: { userId }`（L45-46） |
| 删除语义 | ❌ 集合级无 DELETE |
| **排序语义** | ✅ **`order` 已在 schema 里**，且 POST/PUT 都接收并落库 |
| 前端调用点 | POST：`plan-board.tsx:240`（payload 构建见 `plan-board.tsx:206-223`，`order: index + 1`） |
| **结论** | **计划槽位排序今天就能持久化 —— 前端只要把拖拽后的顺序映射成 `order` 再 PUT，零后端改动。** |

#### `apps/web/src/app/api/plans/[id]/route.ts`（256 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L47）、**PUT**（L171）、**DELETE**（L238） |
| GET 查询 | `?withSuggestion=0` 关掉自动递进建议（L55，默认开） |
| GET 响应 | plan + 每个 slot 的 `lastPerformance` / `suggestion`（L146-156）；`suggestionNote` L166 |
| PUT 请求体 | **L25-39**；传 `days` 就**整块替换**（L212-231：`planDay.deleteMany` + 逐个 create） |
| PUT 响应 | `{ data: { id, message } }`（L234） |
| DELETE 语义 | ⚠️ **不是删除，是停用**：`isActive: false`（L248-251），返回「计划已停用（历史记录保留）」L254 |
| 错误 | 400（id 不合法 L53 / 同日重复 L196-198）、404（L62 / L192）、401 |
| 鉴权/归属 | `requireUser()` + `where: { id, userId }`（L58-59 / L188-191 / L248-249） |
| 前端调用点 | PUT：`plan-board.tsx:235`；**DELETE 零调用点** |
| **结论** | **更新/停用能办；"左滑删计划"= 停用（语义不同，历史仍在）。** |

#### `apps/web/src/app/api/workouts/route.ts`（537 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L32）、**POST**（L155） |
| GET 查询 | `?from&to&sport&page&pageSize`（L34-40，默认近 90 天、pageSize 20） |
| GET 响应 | `{ data: Session[], total, page, pageSize }`；session 含 `volumeKg/entryCount/setCount/hasRoute`（L448-480） |
| GET 过滤 | `where: { userId, deletedAt: null, startAt: {...} }`（L50-55） |
| POST 请求体 | **L133-153**（`sportType` 必填；`entries[]` → `sets[]`；另有 `routeGeojson` 体积上限 2MB L107/L118） |
| POST 响应 | 201 `{ data: Session }`（L250-252） |
| POST 副作用 | 按名字找不到的动作会**自动建自定义动作**（`resolveExerciseId` L485-500） |
| 删除语义 | ❌ 集合级无 DELETE（单条软删见下） |
| 前端调用点 | GET：`workout-wizard.tsx:132`（从上次复制）；POST：`workout-wizard.tsx:225` |
| **结论** | 列表/新建能办。 |

#### `apps/web/src/app/api/workouts/[id]/route.ts`（397 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L32）、**PUT**（L92）、**DELETE**（L199） |
| GET 响应 | 详情：每动作 `volumeKg` / `oneRm`（L303-312）、`route` / `routeGeojson` / `hasRoute` / `elevationGain`（L344-348） |
| PUT 请求体 | **L75-90**；传 `entries` 时**整体替换**（L155-181） |
| PUT 响应 | `{ data: Detail }`（L189-193） |
| DELETE 语义 | ✅ **软删**：写 `deletedAt`（L217-220），返回「已删除（软删除，统计与纪录不受影响）」（L222） |
| 鉴权/归属 | `requireUser()` + `where: { id, userId, deletedAt: null }`（L46 / L116-118 / L212-214） |
| 前端调用点 | GET：`workout-wizard.tsx:153`；**PUT / DELETE 均零调用点** |
| **结论** | **「左滑删除运动记录」是今天最能直接落地的一条：接口、软删、归属校验全齐，只差前端调。** |

#### `apps/web/src/app/api/records/route.ts`（98 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET** 仅此一个（L15） |
| 语义 | 取力量训练 → `computePersonalRecords`（core）→ 按动作分组 |
| 响应 | `{ data: { groups[], total } }`（L96） |
| 鉴权/归属 | `requireUser()` + `userId` + `deletedAt: null`（L27） |
| 删除/排序 | ❌ 都是纯读取，无 |

---

### 2.9 身体数据 / 档案

#### `apps/web/src/app/api/body/measurements/route.ts`（151 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L26）、**POST**（L78） |
| GET 查询 | `?from&to`（默认近 90 天，L30） |
| GET 响应 | `{ data: { from, to, items[] } }`，item 含 `id/date/weightKg/bodyFatPct/girths/source`（L50-61） |
| POST 请求体 | `{ date?, weightKg?(20-400), bodyFatPct?(3-70), girths?<Record<string, 0-300>> }`，至少填一项（refine **L74-76**） |
| POST 语义 | 按 `(userId, date)` **upsert**（L105-120），同一天重复提交只更新 |
| POST 响应 | 201 `{ data: { id, date, weightKg, bodyFatPct, girths } }`（L122-132） |
| 鉴权/归属 | `requireUser()` + `userId` |
| 删除语义 | ❌ 无 DELETE |
| 前端调用点 | `body-log-form.tsx:53` |
| **结论** | 记录能办；左滑删体测记录不能。 |

#### `apps/web/src/app/api/water/route.ts`（115 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L19）、**POST**（L59） |
| GET 查询 | `?date=YYYY-MM-DD`（L22） |
| GET 响应 | `{ data: { date, totalMl, targetMl, remainingMl, entries[] } }`（L42-48） |
| POST 请求体 | `{ ml?(1-5000，默认 200), date? }` —— schema **L54-57** |
| POST 语义 | 每次**追加一行** `water_log`（L82-84），返回当日累计 |
| 鉴权/归属 | `requireUser()` + `userId` |
| 删除语义 | ❌ 无 DELETE —— **"点错了撤销上次饮水"做不到** |
| 前端调用点 | `meal-water-section.tsx:35`（`fetchJson`，POST，成功后 `router.refresh()`） |
| **结论** | 加能办；撤销不能。 |

#### `apps/web/src/app/api/daily-manual/route.ts`（140 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L31）、**POST**（L72） |
| GET 查询 | `?date=YYYY-MM-DD`（L34） |
| GET 响应 | `{ data: { date, intakeKcal, exerciseKcal } }`（L50-54） |
| POST 请求体 | `{ date?, intakeKcal?(0-20000, nullable), exerciseKcal?(同上) }`，至少一项（refine **L68-70**）；传 `null` = 清除该项（L63-66 注释） |
| POST 语义 | 按 `(userId, date)` **upsert**（L98-110） |
| 鉴权/归属 | `requireUser()` + `userId` |
| 删除语义 | ⚠️ 无 DELETE，但**可以靠 POST `null` 清除某一项**（这是本清单里唯一"能用 null 表达删除"的接口） |
| 前端调用点 | **零调用点**（首页手动补录 UI 未接） |
| **结论** | 能写能清（用 null）；无独立删除。 |

#### `apps/web/src/app/api/profile/route.ts`（243 行）

| 项 | 内容 |
|---|---|
| 方法 | **GET**（L34）、**PUT**（L96） |
| GET 响应 | `{ data: { profile \| null, weightKg, preview, dataSource } }`（L42 / L55-69）——没档案时 `profile: null` 让前端用默认值 |
| PUT 请求体 | `{ heightCm(80-260), birthdate(YYYY-MM-DD), gender('male'\|'female'), bodyFatPct?(3-70), activityLevel, goalType, targetWeightKg?, weightKg?, unitPrefs? }` —— schema **L75-94**。**除 heightCm/birthdate/gender/activityLevel/goalType 外都可选** |
| PUT 语义 | `profile.upsert`（L120-143）；带 `weightKg` 时**顺手写一条今天的体测**（L146-153） |
| PUT 响应 | `{ data: { profile, weightKg, preview } }`（L171-184），`preview` = BMR/TDEE/每日目标/宏量（`buildPreview` L217-236） |
| 鉴权/归属 | `requireUser()` + `userId`（`where: { userId }` L121） |
| 删除语义 | ❌ 无（档案是单行，只需覆盖） |
| 前端调用点 | `profile-form.tsx:93`（PUT） |
| **结论** | 读写能办；无删除语义（也不需要）。 |

---

## 3. 手势专项一：「左滑删除」能不能真落地

| 对象 | 有删除接口？ | 是硬删还是软删 | 表里有 `deleted_at`？ | 落地结论 |
|---|---|---|---|---|
| **购物清单（整份）** | ❌ 无 | — | ❌ `shopping_list` 没有（schema:711-718） | **需要新增** `DELETE /api/shopping-lists/[id]`。硬删；`ShoppingItem` 有 `onDelete: Cascade`（schema:723）会连带删条目。要么接受硬删，要么先给表加 `deleted_at` |
| **采购项（单条）** | ❌ 无 | — | ❌ `shopping_item` 没有（schema:720-739） | **需要新增** `DELETE /api/shopping-items/[id]`。建议软删 → 需加 `deleted_at` 字段 + 所有读取处加过滤（`shopping-lists/[id]/route.ts:36`） |
| **通知** | ❌ 无 | — | ❌ `notification` 只有 `read_at`（schema:929-940） | **需要新增** `DELETE /api/notifications/[id]`（或 `PATCH {archived:true}`）。产品语义上「左滑删通知」更接近归档 → 建议加 `archived_at` 而不是物理删 |
| **运动记录** | ✅ **有** `DELETE /api/workouts/[id]`（`workouts/[id]/route.ts:199`） | 软删（写 `deleted_at`） | ✅ schema:337 | **今天就能落地**。唯一缺的是前端调用点（目前 0 处）。前端照 `food-library.tsx:220` 的写法抄即可 |
| **日记条目（meal_log）** | ❌ 无 | — | ✅ **schema:682 已有 `deleted_at`**，且读取已过滤（`meal-logs/route.ts:47`） | **小改动即可落地**：新增 `DELETE /api/meal-logs/[id]`，照 `workouts/[id]/route.ts:199-224` 抄（写 `deletedAt`）。**不用改表** |
| **点菜请求** | ❌ 无 | — | ❌ 无 `deleted_at`（schema:795-813） | **只能做「取消」不能做「删除」**：`PATCH {id, status:'cancelled'}` 现成可用（终态，见 core:334-341）。若真要删除/隐藏，需加字段 + 新接口 |
| **菜谱（附）** | ✅ `DELETE /api/recipes/[slug]`（`recipes/[slug]/route.ts:274`） | 软删 | ✅ schema:570 | 接口现成，前端 0 调用点 |
| **食材（附）** | ✅ `DELETE /api/foods/[id]`（`foods/[id]/route.ts:135`） | 软删 | ✅ schema:486 | **已在用**：`food-library.tsx:220`——可当作「左滑删除」的实现范例 |

**一句话总结**：6 个对象里，**只有「运动记录」是真的插上就能用**；「日记条目」字段已备、加一个 route 即可；其余 4 个（购物清单/采购项/通知/点菜）都要新写接口，其中通知和点菜还牵扯到"删除 vs 归档/取消"的产品语义选择。

---

## 4. 手势专项二：「长按拖拽排序」有没有持久化位置字段

| 对象 | 表 | 有位置字段？ | 字段行号 | 接口暴露了排序吗？ | 结论 |
|---|---|---|---|---|---|
| **购物清单 / 采购项** | `shopping_item` | ✅ **有** `order Int`（非空） | `schema.prisma:734` | ❌ PUT 的 `items[]` schema 不含 `order`（`shopping-lists/[id]/route.ts:62-75`） | **表已就绪，只差接口把 `order` 写下去** |
| **备餐餐单** | `meal_plan_entry` | ❌ **没有** | `schema.prisma:697-709`（唯一键 `planId+date+mealType` 在 L707） | ❌ | "位置"= 日期/餐次槽位，只能**跨槽位移动**；同餐内多菜排序**根本存不下**（唯一键限制） |
| **训练计划** | `plan_slot` | ✅ **有** `order Int`（非空） | `schema.prisma:406` | ✅ **已暴露**：`slotSchema.order`（`plans/route.ts:19-24`、`plans/[id]/route.ts:18-23`），PUT 全量替换时逐条写入（`plans/[id]/route.ts:221-227`） | **今天就能落库，零后端改动** |
| **训练计划日** | `plan_day` | ✅ 有 `weekday` 作天然序号 | `schema.prisma:393`（唯一键 `planId+weekday` L397） | ✅ 天序由 `weekday` 决定，整块替换 | 拖拽换天 = 改 `weekday`，能办 |
| **点菜请求** | `dish_request` | ❌ **没有** | `schema.prisma:795-813` | ❌ 按 `createdAt desc` 排（`dish-requests/route.ts:78`） | **需要加字段** |

### 4.1 最小改动方案（只列必须动的东西）

#### A. 采购项拖拽排序 —— **不加表、不加 migration**

1. **表**：无需改动。`shopping_item.order Int` 已存在（`schema.prisma:734`），且 `GET /api/shopping-lists/[id]` 已经 `orderBy: { order: 'asc' }`（`shopping-lists/[id]/route.ts:36`）——**读取端早就按 order 排了，只是写不进新 order**。
2. **接口**：改 `apps/web/src/app/api/shopping-lists/[id]/route.ts`
   - `putSchema` 的 `items` 子对象（L66-71）加一个字段：`order: z.number().int().min(1)`（可选）
   - `tx.shoppingItem.updateMany` 的 `data`（L115-119）加 `...(item.order !== undefined ? { order: item.order } : {})`
   - ⚠️ `order` **没有唯一约束**，所以逐条 update 不会撞键，不必先清空再写。
3. **migration**：**不需要**。本项目没有 `prisma/migrations/` 目录；改表结构走 `packages/db/scripts/prisma.mjs`（`db push` / `migrate dev`，见 `packages/db/package.json:11-17`）或 `packages/db/sql/NNN_*.sql`（`apply-sql.ts`）。
4. **前端**：`shopping-list.tsx` 的 items state 改为按拖拽后顺序构造数组，`PUT /api/shopping-lists/${listId} { items: [{id, order}] }`。**注意 PUT 目前全仓 0 调用点，等于新接一条。**

#### B. 备餐餐单拖拽 —— 分两种情况

1. **「把周三的晚餐拖到周五的午餐」（跨槽位移动）→ 今天就能做，零改动**
   - 目标格：`POST /api/mealplan { date: 新日期, mealType: 新餐次, recipeId, servings }`
   - 源格清空：`POST /api/mealplan { date: 原日期, mealType: 原餐次 }`（不传 `recipeId` → `mealplan/route.ts:118` 写成 null）
   - 前端已有这两个调用的现成写法：`mealplan-planner.tsx:113-117`（排）与 `:135-139`（清）。
2. **「同一餐里排两道菜并调顺序」→ 必须改表，改动不小**
   - `meal_plan_entry` 加 `order Int @default(1)`（`schema.prisma:697-709` 区域）
   - **必须同时**放宽唯一键 `@@unique([planId, date, mealType])`（L707）→ 改成 `@@unique([planId, date, mealType, order])` 或直接去掉（去掉后 upsert 的 `where: planId_date_mealType`，`mealplan/route.ts:117` 会编译失败，必须一并改）
   - `mealplan/route.ts`：`entrySchema`（L80-86）加 `order?`；upsert 改 create/update；GET 的 `orderBy`（L51）加 `{ order: 'asc' }`
   - `mealplan/shopping-list/route.ts:60-74` 的份数累加逻辑不受影响（它按条目全量累加）
   - migration：改唯一键 + 加列 → 走 `db push` 或新写 `packages/db/sql/007_mealplan_entry_order.sql`
   - **不建议现在做**：产品上"一餐一道菜"是当前设计（`mealplan-planner.tsx` 的网格也是一格一道菜）。

#### C. 训练计划槽位拖拽 —— **零改动，今天就能做**

1. 表：`plan_slot.order Int`（`schema.prisma:406`）✅
2. 接口：`PUT /api/plans/[id]` 接收 `days[].slots[].order`（`plans/[id]/route.ts:18-23` schema、L221-227 落库），并**整块替换**（L212-231）
3. 前端：`plan-board.tsx:206-223` 的 `buildPayload()` 已经是 `order: index + 1` —— 只要拖拽后把 `days[].slots` 数组重新排序，保存时 order 自动正确
4. **唯一注意点**：PUT 是"先删后建"（`planDay.deleteMany` L213），槽位 id 会变；如果前端拿 `slot.id` 做 React key，需要确保用别的 key（现有实现用的是 `slot.key`，见 `plan-board.tsx:265-273`）

#### D. 点菜请求排序 —— 要加字段

1. 表：`dish_request` 加 `sortOrder Int @default(0)`（或做"置顶"用 `pinnedAt DateTime?`），位置在 `schema.prisma:795-813`
2. 接口：`dish-requests/route.ts:78` 的 `orderBy` 改 `[{ sortOrder: 'asc' }, { createdAt: 'desc' }]`；`PATCH` 的 `patchSchema`（L42-47）加 `sortOrder?` 分支
3. migration：`db push` 或新写 `packages/db/sql/007_dish_request_sort_order.sql`
4. **建议先问产品**：「点菜列表排序」到底是"我手动排"还是"待接单的自动在前"？后者用 `status` + `createdAt` 就够了，不用加字段。

---

## 5. 数据库 schema 在哪 + 相关 model 字段摘录

### 位置

| 用途 | 路径 |
|---|---|
| **权威 schema** | `packages/db/schema.prisma`（974 行） |
| 生成的客户端内副本 | `packages/db/generated/client/schema.prisma`（**不要手改**） |
| **没有 `prisma/migrations/` 目录** | 改表走 `packages/db/scripts/prisma.mjs`（`db push` / `migrate dev` / `migrate deploy`）或 `packages/db/sql/NNN_*.sql` + `packages/db/scripts/apply-sql.ts` |
| 已有 SQL 迁移脚本 | `packages/db/sql/001_extensions.sql`、`003_indexes.sql`、`004_functions.sql`、`005_metabolic_snapshot.sql`、`006_food_nutrients.sql`（**下一份新迁移应叫 `007_*.sql`**） |
| 客户端导出 | `packages/db/src/index.ts` → `import { prisma } from '@ash/db'` |

### 手势相关的 model 原文（含行号）

```
—— 购物 ——
model ShoppingList {                                    schema.prisma:711-718
  id          BigInt   @id @default(autoincrement())
  householdId BigInt   @map("household_id")
  name        String
  items       ShoppingItem[]
  @@map("shopping_list")
}                                                       ← 无 deleted_at

model ShoppingItem {                                    schema.prisma:720-739
  id       BigInt  @id ...
  listId   BigInt  @map("list_id")
  list     ShoppingList @relation(..., onDelete: Cascade)   ← 删清单会连锁删条目:723
  foodId   BigInt? @map("food_id")                      :724
  label    String                                       :725
  quantity Float?                                       :726
  unitId   BigInt? @map("unit_id")                      :727
  unit     Unit?   @relation(...)                       :728
  shelfGroup String? @map("shelf_group")                :730  ← 货架分组（蔬果/肉蛋/乳制品/调味/冷冻/日用品）
  checked  Boolean @default(false)                      :731  ← ✅ 勾选字段
  checkedAt DateTime? @map("checked_at")                :732  ← ✅ 勾选时间
  checkedBy BigInt?   @map("checked_by")                :733  ← ✅ 谁勾的
  order    Int                                          :734  ← ✅ 位置字段（唯一一个现成可用的）
  sourceRecipeIds BigInt[] @map("source_recipe_ids")    :735
  @@index([listId])
  @@map("shopping_item")
}                                                       ← 无 deleted_at

—— 备餐 ——
model MealPlan {                                        schema.prisma:688-695
  id, householdId, name(@default("备餐计划")), entries   ← 无 order、无 deleted_at

model MealPlanEntry {                                   schema.prisma:697-709
  id, planId, plan(MealPlan, onDelete: Cascade)         :698-700
  date     DateTime @db.Date                            :701
  mealType String @map("meal_type")                     :702
  recipeId BigInt? @map("recipe_id")                    :703  ← 清空 = 写 null
  servings Float?                                       :704
  note     String?                                      :705
  @@unique([planId, date, mealType])                    :707  ← ⚠️ 一餐只能一道菜
  @@map("meal_plan_entry")
}                                                       ← 无 order、无 deleted_at

—— 通知 ——
model Notification {                                    schema.prisma:929-940
  id, userId                                             :930-931
  type    String   // train_remind/cycle/water/dish_request/pantry_expire  :933
  payload Json                                           :934
  readAt  DateTime? @map("read_at")                      :935  ← ✅ 只有已读，没有已删/已归档
  createdAt DateTime @default(now())                     :936
  @@index([userId, readAt])
  @@map("notification")
}

—— 点菜 ——
model DishRequest {                                     schema.prisma:795-813
  id, requesterId, assigneeId                            :796-798
  recipeId    BigInt?                                    :799
  description String? @db.Text                           :800
  status      String @default("pending")                 :802  ← pending/accepted/cooking/done/cancelled/deferred
  rating      Int?                                       :803
  review      String? @db.Text                           :804
  createdAt / acceptedAt / cookingAt / completedAt       :805-808
  @@index([requesterId, status]) / @@index([assigneeId, status])
  @@map("dish_request")
}                                                       ← 无 order、无 deleted_at

—— 饮食日志 ——
model MealLog {                                         schema.prisma:665-686
  id, userId, date, mealType, recipeId, servings, foodId, grams  :666-673
  kcal/protein/fat/carbs（快照）                          :675-678
  note / source / createdAt                              :679-681
  deletedAt DateTime? @map("deleted_at")                 :682  ← ✅ 字段已在，但无人写入
  @@index([userId, date])                                :684
  @@map("meal_log")
}

—— 训练 ——
model WorkoutSession {                                  schema.prisma:293-344
  ...
  deletedAt DateTime? @map("deleted_at")                 :337  ← ✅ 软删已实现（workouts/[id]:199）
  @@unique([userId, startAt, sportType])                 :340
}
model ExerciseEntry { order Int }                       :346-357（order 在 :351）← 动作顺序
model WorkoutSet    { setIndex Int ... }                :359-374（setIndex 在 :363）

model TrainingPlan { id, userId, name, cycleType, days, isActive, createdAt }  :376-387
model PlanDay      { id, planId, weekday Int(1..7), name, slots }             :389-399
                                                 ↑ @@unique([planId, weekday]) :397
model PlanSlot {                                        schema.prisma:401-412
  id, dayId, day(PlanDay, onDelete: Cascade)            :402-404
  exerciseId BigInt @map("exercise_id")                 :405
  order      Int                                        :406  ← ✅ 位置字段
  targetSets Int @map("target_sets")                    :407
  progression Json @default("{}")                       :409
  @@map("plan_slot")
}

—— 食材/库存 ——
model Food { ..., householdId BigInt?, ..., deletedAt DateTime? }   :443-491（deleted_at :486）
model PantryItem { id, householdId, foodId, quantity, unitId, expireAt, location }  :741-752
                                                            ← 无 deleted_at、无 order

—— 身体/饮水/补录/档案 ——
model BodyMeasurement { id, userId, date, weightKg, bodyFatPct, girths, source, createdAt }
                                                    :97-111（@@unique([userId,date]) :108）
model WaterLog { id, userId, date, ml, ts }          :754-763  ← 无 deleted_at、无 order
model DailyManualEntry { id, userId, date, intakeKcal, exerciseKcal, createdAt, updatedAt }
                                                    :141-153（@@unique([userId,date]) :150）
model Profile { id, userId(@unique), heightCm, birthdate, gender, activityLevel, bodyFatPct,
                goalType, targetWeightKg, unitPrefs, aiMemory, visibility }  :73-93
```

---

## 6. 本清单**没有**逐条展开的 route（及其方法）

任务点名的那批接口已全部覆盖。以下是同一批 API 目录里其余 44 个 route 的方法速查（**都没有删除/排序语义**，故未展开）：

| route | 方法 |
|---|---|
| `api/exercises` | GET |
| `api/workouts/stats` | GET |
| `api/workouts/import` | POST |
| `api/plans/[id]/project` | POST |
| `api/foods/barcode/[code]` | GET |
| `api/foods/categories` | GET |
| `api/recipes/import/url` | POST |
| `api/recipes/import/photo` | POST |
| `api/daily-summary` | GET |
| `api/metabolism` | GET |
| `api/metrics` | POST |
| `api/export` | GET |
| `api/cycle` | GET / POST / PATCH / **DELETE**（唯一带硬删的资源） |
| `api/household` | GET / PUT |
| `api/household/invite` | GET / POST |
| `api/push/vapid` | GET |
| `api/push/subscribe` | GET / POST / DELETE |
| `api/ai/chat` | POST |
| `api/ai/confirm` | POST |
| `api/ai/undo` | POST |
| `api/ai/embeddings` | GET / POST |
| `api/ai/config` | GET / POST / DELETE |
| `api/ai/config/test` | POST |
| `api/profile/tdee` | GET |
| `api/health` | GET |
| `api/health/today` | GET |
| `api/health/live` | GET |
| `api/health/stream` | POST |
| `api/band/ping` | GET |
| `api/console/tables` | GET / PATCH |
| `api/console/actions` | POST / GET |
| `api/auth/[...all]` | GET / POST |
| `api/mobile/**`（17 个） | **全部只 GET**（grep `export async function (POST\|PUT\|PATCH\|DELETE)` 在 `api/mobile` 下 **0 命中**）—— 手机 App 的 BFF 层是纯读，所有写操作都直接打上面这些主接口 |

**⚠️ 关于 `api/mobile/**` 的重要事实**：这些 BFF 路由只是「服务端把数据拼好」的只读壳，**不新增任何写能力**。App 里的写操作（勾选、排菜、点菜、收藏…）全部复用 web 的 `features/**` 组件，相对路径 `/api/x` 由 `apps/android-app/src/lib/install-fetch-base.ts` 在运行时改写到数据服务器。

> 结论：**给 web 加手势 = 给 App 加手势**（同一批组件）。反过来说，**任何一个新接口都必须同时能在 App 里被相对路径调到**，否则 App 上那个手势就是空壳。

---

## 7. 前端调用点总表（按调用方式分类）

三种调用方式在本仓库并存：

| 方式 | 定义处 | 特征 | 用于 |
|---|---|---|---|
| `fetchJson<T>(url, init)` | `apps/web/src/lib/utils.ts:106` | web 客户端组件；返回 `T \| ApiError` 联合类型，需 `'error' in result` 判别 | 绝大多数 web 交互 |
| `apiGet / apiSend` | `apps/android-app/src/lib/api.ts:126` / `:187` | App 专用；内部先 `ensureBase()` 探测服务器地址、12s 超时、死地址自愈、`credentials: 'omit'`；自动拆 `{data}` 壳 | App 页面自有的读写 |
| `useApi(fetcher, deps)` | `apps/android-app/src/lib/use-api.ts:30` | App 页面级数据钩子（loading/error/data 三态） | App 页面首屏 |
| **裸 `fetch`** | — | multipart 上传（不能设 JSON content-type） | `import-photo.tsx:139` |
| **服务端组件直查 prisma** | — | 首屏 SSR 直接 `prisma.xxx.findMany()`，不经过 HTTP | 见 §7.2 |

### 7.1 客户端调用点（文件:行号）

**购物 / 备餐**
- `features/recipes/shopping-list.tsx:59` — `fetchJson('/api/shopping-lists/${id}')` GET
- `features/recipes/shopping-list.tsx:77-84` — `fetchJson('/api/mealplan/shopping-list', POST)` + `Idempotency-Key`
- `features/recipes/shopping-list.tsx:99-106` — `fetchJson('/api/shopping-items/${id}', PATCH {checked})` 乐观更新
- `features/recipes/mealplan-planner.tsx:82` — GET `/api/mealplan?week=`
- `features/recipes/mealplan-planner.tsx:113-117` — POST `/api/mealplan`（排菜）
- `features/recipes/mealplan-planner.tsx:135-139` — POST `/api/mealplan`（**清空**：不传 recipeId）
- `features/recipes/mealplan-planner.tsx:152-159` — POST `/api/mealplan/shopping-list`
- `features/recipes/mealplan-planner.tsx:100` — GET `/api/recipes?pageSize=60`

**通知**
- `features/notifications/notification-center.tsx:60-62` — GET `/api/notifications[?unread=1]`
- `features/notifications/notification-center.tsx:76-80` — PATCH `/api/notifications {id}`
- `features/notifications/notification-center.tsx:91-95` — PATCH `/api/notifications {all:true}`

**点菜**
- `features/dishes/dish-board.tsx:100` — GET `/api/recipes?pageSize=100&sort=name`
- `features/dishes/dish-board.tsx:107` — GET `/api/dish-requests`
- `features/dishes/dish-board.tsx:128-132` — POST `/api/dish-requests`
- `features/dishes/dish-board.tsx:153-157` — PATCH `/api/dish-requests {id,status}`
- `features/dishes/dish-board.tsx:181-185` — PATCH `/api/dish-requests {id,rating,review}`

**饮食日志**
- `features/foods/nutrition-diary.tsx:105` — GET `/api/meal-logs?date=`
- `features/foods/quick-log-sheet-body.tsx:161` — POST `/api/meal-logs`
- `features/recipes/recipe-detail.tsx:797` — POST `/api/meal-logs`
- `features/recipes/import-photo.tsx:412` — POST `/api/meal-logs`
- **`/api/meal-logs/copy` 全仓 0 调用点**

**菜谱**
- `features/recipes/recipe-detail.tsx:607` — GET `/api/recipes/${slug}`
- `features/recipes/recipe-detail.tsx:781` — PUT `/api/recipes/${slug} {isFavorite}`
- `features/recipes/recipe-editor.tsx:238` — POST `/api/recipes`
- `features/recipes/import-url.tsx:115` — POST `/api/recipes/import/url`；`:132` — POST `/api/recipes`
- `features/recipes/import-bulk.tsx:151` — POST `/api/recipes`（逐条）
- `features/recipes/import-photo.tsx:139` — **裸 `fetch`** POST `/api/recipes/import/photo`（multipart）
- **`DELETE /api/recipes/[slug]` 全仓 0 调用点**

**食材 / 库存 / 水**
- `features/foods/food-library.tsx:113` — GET `/api/foods?...`
- `features/foods/food-library.tsx:205` — GET `/api/foods/categories`
- `features/foods/food-library.tsx:220` — **DELETE `/api/foods/${id}`** ← 现成的删除范例
- `features/foods/food-library.tsx:495` — PUT `/api/foods/${id}`；`:500` — POST `/api/foods`
- `features/foods/pantry-board.tsx:68` — GET `/api/pantry`；`:97` — POST `/api/pantry`
- `features/foods/quick-log-sheet-body.tsx:125` — GET `/api/foods?q=`；`:138` — POST `/api/foods`
- `features/recipes/import-photo.tsx:201` — POST `/api/foods`；`:495` — GET `/api/foods?q=`；`:500` — PUT `/api/foods/${id}`
- `features/recipes/recipe-editor.tsx:131` — GET `/api/foods?pageSize=100`
- `features/foods/meal-water-section.tsx:35` — POST `/api/water`

**训练**
- `features/workouts/workout-wizard.tsx:132` — GET `/api/workouts?sport=&pageSize=1`
- `features/workouts/workout-wizard.tsx:153` — GET `/api/workouts/${id}`
- `features/workouts/workout-wizard.tsx:225` — POST `/api/workouts`
- `features/workouts/plan-board.tsx:235` — PUT `/api/plans/${planId}`；`:240` — POST `/api/plans`
- `features/workouts/import-panel.tsx:110/121` — POST `/api/workouts/import[?dryRun=1]`
- **`DELETE /api/workouts/[id]`、`PUT /api/workouts/[id]`、`DELETE /api/plans/[id]` 全部 0 调用点**

**身体 / 档案**
- `features/body/body-log-form.tsx:53` — POST `/api/body/measurements`
- `features/body/profile-form.tsx:93` — PUT `/api/profile`
- **`/api/daily-manual` 全仓 0 调用点**

**`apps/web/src/components/**`**：grep `/api/` **0 命中** —— 共享 UI 组件全部不直接发请求（数据靠 props 传）。

### 7.2 服务端组件直查（不经 HTTP，手势/刷新不会走这里）

| 页面 | 做什么 | 位置 |
|---|---|---|
| `app/(app)/me/notifications/page.tsx` | 直接 `prisma.notification.findMany` + `count`（60 条 + 未读数） | L34-41 |
| `app/(app)/dishes/page.tsx` | 服务端查点菜列表喂给 `<DishBoard initialItems>` | L75 |
| `app/(app)/mealplan/page.tsx` | 服务端查周计划喂给 `<MealplanPlanner>` | L19 |
| `app/(app)/shopping/page.tsx` | **不取数**，只解析 `?list=<id>` | L11-14 |
| `app/(app)/pantry/page.tsx` | 服务端查库存喂 `<PantryBoard initialItems>` | L26 |
| `app/(app)/nutrition/diary/page.tsx` | 服务端查当日日志喂 `<NutritionDiary initialRows>` | L58 |
| `app/(app)/foods/page.tsx` | 服务端查食材列表喂 `<FoodLibrary>` | L66 |
| `app/(app)/workouts/all/page.tsx` | 服务端查全部训练喂 `<AllWorkoutsView>` | L31 |

> **对手势的意义**：这些页面首屏是 SSR 的 `initialItems`，客户端的**写操作成功后必须 `router.refresh()`**（`meal-water-section.tsx` 与 `plan-board.tsx:258` 就是这么做的）才能让 SSR 数据同步。下拉刷新如果只重放客户端 `fetchJson`，SSR 来的那部分不会变 —— 需要 `router.refresh()`。

### 7.3 App 侧调用点

- `apps/android-app/src/lib/api.ts:126` — `apiGet<T>(path)`；`:187` — `apiSend<T>(path, body, method)`
- `apps/android-app/src/lib/use-api.ts:30` — `useApi<T>(fetcher, deps)`
- `apps/android-app/src/pages/me-profile/notifications.tsx:34` — `useApi(() => apiGet('/api/notifications'))` ← **App 直接打主接口的例子**
- `apps/android-app/src/pages/nutrition-log/mealplan.tsx:52` — `ENDPOINT = '/api/mobile/nutrition-log/mealplan'`（BFF 读壳），内部组件仍走 `/api/mealplan`
- `apps/android-app/src/pages/nutrition-log/dishes.tsx:32`、`nutrition-lib/shopping.tsx:19-34`、`workout-plans/plans.tsx:30` — 直接复用 web 的 `DishBoard` / `ShoppingListView` / `PlanBoard`
- `apps/android-app/src/lib/install-fetch-base.ts:8-15` — 相对 `/api/...` 运行时改写来源（这就是 web 组件在 APK 里能跑的机制）

---

## 8. 未确认 / 需要产品决策的点

1. **「删除通知」是删还是归档？** 表里只有 `read_at`。物理删会丢"她点过你什么菜"的痕迹；归档需要新字段。**未确认**产品意向。
2. **「删除点菜」是取消还是删除？** 状态机 `cancelled` 是终态（core:334-341），取消后不可再流转。若用户想"删错了恢复"，只能改状态机。**未确认**。
3. **「备餐一餐多菜」要不要支持？** 需要放宽 `@@unique([planId, date, mealType])`（schema:707），这是破坏性约束变更，会影响 `mealplan/route.ts:117` 的 upsert `where`。**未确认**是否在产品规划里。
4. **购物清单要不要"手动加一条"？** 现在只能整份生成。加条目需要新增 `POST /api/shopping-items`（或 PUT 支持新建）。**未确认**。
5. **`PUT /api/shopping-lists/[id]` 是否就是为"改名 + 改数量 + 排序"设计的？** 它现在 0 调用点，schema 只覆盖 label/quantity/shelfGroup。从注释（L1-6「批量更新条目（数量、标签、货架分组）」）看作者意图不含排序。**未确认**是否要扩成排序入口。
6. **`foods/[id]` 的 PUT/DELETE 没有 household 过滤**（`foods/[id]/route.ts:77`、`:151` 只按 `id` + `deletedAt` 查）。这意味着 A 家庭可以改/删公共库或（理论上）别人家私有的食材。**这不是本次任务范围，但做"左滑删食材"手势前建议先确认这是有意的**（公共库共享，私有库靠 id 猜不到来防护）。
7. **`currentHouseholdId()` 查不到时兜底 `1`**（每个 route 都复制了这份实现，例如 `shopping-items/[id]/route.ts:80`）。若库里第一个 household 不是 1，所有 household 作用域接口会串数据。**未确认**这是 seed 约定还是隐患。
8. **App 侧未来新增接口的可用性未验证**：`install-fetch-base.ts` 改写的是相对 `/api/...`，新 route 理应自动可用，但**本次没有在真机上验证**（不允许发请求）。

---

## 9. 落地建议（按性价比排序）

| 优先级 | 手势 | 改动量 | 说明 |
|---|---|---|---|
| P0 | 左滑删除**运动记录** | 前端 ~20 行 | 接口/软删/鉴权全齐，照 `food-library.tsx:220` 抄 |
| P0 | 长按拖拽排序**训练计划槽位** | 前端（纯 UI） | `order` 已落库，`buildPayload` 已按 index 生成 |
| P0 | 长按勾选 / 全部已读 / 收藏 / 停用计划 | 0 | 接口+调用点都已存在，只是换触发方式 |
| P1 | 左滑删除**日记条目** | 1 个新 route（~25 行，不用改表） | 抄 `workouts/[id]/route.ts:199-224` |
| P1 | 拖拽排序**采购项** | 1 处 schema 扩字段（~3 行，不用改表） | 表字段已在，读取端已按 order 排 |
| P1 | 左滑删除**菜谱** | 前端 ~15 行 | 接口现成，0 调用点 |
| P2 | 左滑删除**采购项 / 整份清单** | 新 route + 表加 `deleted_at`（如需软删） | `shopping_item` / `shopping_list` 都没有 `deleted_at` |
| P2 | 左滑删除**通知** | 新 route + 建议加 `archived_at` | 先做产品决策 |
| P2 | 备餐跨槽位"拖拽移动" | 0 后端改动，前端两次 POST | 已有现成写法可抄 |
| P3 | 左滑删**点菜** | 只能做"取消"（PATCH cancelled） | 真删需加字段 |
| P3 | 拖拽排序**点菜** | 加 `sortOrder` / `pinnedAt` + 改 orderBy | 先确认产品语义 |
| P3 | 备餐"一餐多菜" | 改唯一键（破坏性） | 不建议现在动 |