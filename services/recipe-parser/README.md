# recipe-parser · 菜谱抓取 / 食材解析 Sidecar

> 规格 §4.5「🐍 Python Sidecar」。FastAPI 实现，给 TS 主应用提供菜谱抓取、
> 食材文本解析、营养查询与批量导入能力。**只读外部数据、不写数据库**。

## 1. 提供的能力

| 端点 | 方法 | 说明 |
| --- | --- | --- |
| `/health` | GET | 健康检查；如实报告核心/可选依赖与外部服务可用性 |
| `/scrape` | POST | 菜谱网页抓取。降级链**顺序不可换**：httpx（浏览器 UA）→ ① JSON-LD → ② 微数据/OpenGraph（extruct）→ ③ 大模型兜底 → 清洗 → 食材结构化 → 图片本地化（失败不阻断） |
| `/parse` | POST | 食材文本解析：`"2 个鸡蛋"` / `"半茶匙盐"` / `"适量生抽"` → `{quantity, unit, food, note, confidence}` |
| `/parse/convert` | POST | 单位换算（同维度可换；跨维度返回 `ok=false` 并说明） |
| `/nutrition` | POST | 营养查询：本地候选 → USDA FDC → Open Food Facts；**没 Key / 无外网优雅降级并说明** |
| `/import` | POST | 批量数据导入辅助：动作库 CSV / wger JSON / 食材库 CSV，返回规范化记录（不写库） |

统一错误体：`{"error": {"code": "...", "message": "..."}}`。

## 2. 本地开发

```bash
cd services/recipe-parser
python -m venv .venv
# Windows (Git Bash)
source .venv/Scripts/activate
# macOS / Linux
# source .venv/bin/activate

pip install -r requirements.txt          # 核心依赖
pip install -r requirements-optional.txt # 可选增强（装不上不影响核心）
```

启动：

```bash
uvicorn app.main:app --reload --port 8000
# 或
python -m app.main
```

打开 <http://localhost:8000/docs> 看交互式接口文档。

> 依赖分级：`requirements.txt` 里核心依赖必须装；`recipe-scrapers` /
> `ingredient-parser-nlp` / `pint` 是**可选增强**，代码里所有 import 都用
> `try/except` 包裹，装不上会自动退回内置实现，并在 `/health` 里标为 `false`。

## 3. Docker

```bash
# 构建镜像
docker build -t ash-recipe-parser:latest services/recipe-parser

# 用 compose 按需单独起（规格 §10.1 调整 #4：--profile scraper）
docker compose -f docker/docker-compose.yml --profile scraper up -d recipe-parser
```

镜像基于 `python:3.12-slim`，非 root 用户运行，暴露 8000，内置 HEALTHCHECK。

## 4. 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `RECIPE_PARSER_TOKEN` | 空 | Bearer Token。**为空则跳过鉴权**（本地开发方便） |
| `RECIPE_PARSER_HOST` / `RECIPE_PARSER_PORT` | `0.0.0.0` / `8000` | 监听地址 |
| `RECIPE_PARSER_HTTP_TIMEOUT` | `10` | 所有出网请求超时（秒） |
| `RECIPE_PARSER_USER_AGENT` | Chrome UA | 抓取时的浏览器指纹伪装 |
| `UPLOAD_DIR` | `./uploads` | 图片本地化目录 |
| `RECIPE_PARSER_LLM_BASE_URL` | 空 | 大模型兜底端点（OpenAI 兼容，如 `https://api.openai.com/v1`） |
| `RECIPE_PARSER_LLM_API_KEY` | 空 | 大模型 Key |
| `RECIPE_PARSER_LLM_MODEL` | `gpt-4o-mini` | 大模型名 |
| `USDA_FDC_API_KEY` | 空 | USDA FoodData Central API Key |
| `USDA_FDC_ALLOW_DEMO_KEY` | `true` | 未配 Key 时是否退回官方 `DEMO_KEY`（限速严格） |
| `OFF_USER_AGENT` | `ai-sports-health/0.1 (...)` | Open Food Facts 必需合法 UA |

## 5. curl 示例

> 若设置了 `RECIPE_PARSER_TOKEN`，请带上 `-H "Authorization: Bearer <token>"`。

### 5.1 健康检查

```bash
curl -s http://localhost:8000/health
```

### 5.2 食材文本解析

```bash
curl -s -X POST http://localhost:8000/parse \
  -H 'Content-Type: application/json' \
  -d '{"items": ["2 个鸡蛋", "半茶匙盐", "适量生抽", "1/2 杯牛奶"]}'
```

单条：

```bash
curl -s -X POST http://localhost:8000/parse \
  -H 'Content-Type: application/json' \
  -d '{"text": "1 碗米饭"}'
```

### 5.3 单位换算

```bash
curl -s -X POST http://localhost:8000/parse/convert \
  -H 'Content-Type: application/json' \
  -d '{"value": 1, "from_unit": "汤匙", "to_unit": "毫升"}'
```

### 5.4 菜谱抓取

```bash
curl -s -X POST http://localhost:8000/scrape \
  -H 'Content-Type: application/json' \
  -d '{"url": "https://www.example.com/recipe", "download_images": true}'
```

### 5.5 营养查询

```bash
# 本地候选优先命中
curl -s -X POST http://localhost:8000/nutrition \
  -H 'Content-Type: application/json' \
  -d '{"query": "鸡胸肉", "candidates": [{"name": "鸡胸肉", "energy_kcal": 165, "protein_g": 31}]}'

# 走外部数据源（无 Key 时会在 notes 里说明降级）
curl -s -X POST http://localhost:8000/nutrition \
  -H 'Content-Type: application/json' \
  -d '{"query": "chicken breast"}'
```

### 5.6 批量导入

```bash
# 食材库 CSV
curl -s -X POST http://localhost:8000/import \
  -F 'kind=ingredients' \
  -F 'file=@foods.csv'

# wger 动作 JSON
curl -s -X POST http://localhost:8000/import \
  -F 'kind=auto' \
  -F 'file=@exercise-base-data.json'
```

## 6. 测试

```bash
python tests/test_local.py     # 自带断言器，无需 pytest
# 或
pytest tests/test_local.py
```

测试全部离线，覆盖 `/parse` 中文分数与「适量」、单位换算、统一错误响应格式与 `/health`。

## 7. 设计说明

- **抓取降级链顺序固定**（规格 §4.6）：JSON-LD 覆盖 80%+ 站点，失败才降级，
  每层失败只记 `warnings` 继续下一层，无外网也不崩。
- **`适量 / 少许`** 这类不可计量的词归入 `note`，`quantity` / `unit` 置空——
  它们不是可换算单位，放进备注更利于后续营养计算。
- **图片下载失败不阻断**：单图失败写入 `images[].error`，整体仍返回。
- **营养查询绝不假装成功**：任何数据源被跳过/失败都会在 `notes` 里写明原因。
- **单位换算跨维度不猜**：`个 → 克` 返回 `ok=false`，避免产生错误营养值。
