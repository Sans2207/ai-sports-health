"""pydantic 数据模型。

字段设计对齐规格 §3.3：
  - C1 菜谱字段（名称/份数/时间/食材/步骤/营养/来源…）
  - 食材条目固定为「数量 / 单位 / 食材 / 备注 / 原文 + 置信度」
  - 统一错误体 ``{"error": {"code": ..., "message": ...}}``
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# 通用
# ---------------------------------------------------------------------------
class ErrorBody(BaseModel):
    """统一错误体（与主应用约定一致）。"""

    code: str = Field(description="机器可读错误码，如 invalid_url / fetch_failed")
    message: str = Field(description="人类可读的错误说明")


class ErrorResponse(BaseModel):
    """错误响应外层包装。"""

    error: ErrorBody


# ---------------------------------------------------------------------------
# /parse —— 食材文本解析
# ---------------------------------------------------------------------------
class IngredientParsed(BaseModel):
    """单条食材解析结果。"""

    raw: str = Field(description="原始文本，便于复核比对")
    quantity: float | None = Field(default=None, description="数量，如 2 / 0.5 / 1.5")
    unit: str | None = Field(default=None, description="单位，如 个 / 碗 / 茶匙；无量词时为 null")
    food: str | None = Field(default=None, description="食材名，如 鸡蛋 / 米饭")
    note: str | None = Field(default=None, description="备注，如 打散 / 适量")
    confidence: float = Field(ge=0.0, le=1.0, description="置信度，0–1")
    confidence_pct: int = Field(ge=0, le=100, description="置信度百分比，便于前端直接展示")


class ParseRequest(BaseModel):
    """``POST /parse`` 请求体。"""

    text: str | None = Field(default=None, description="单条食材文本")
    items: list[str] | None = Field(default=None, description="批量食材文本")
    use_nlp: bool = Field(default=True, description="是否优先尝试 ingredient-parser-nlp（装不上自动退回规则解析）")


class ParseResponse(BaseModel):
    """``POST /parse`` 响应体。"""

    results: list[IngredientParsed]
    engine: Literal["ingredient-parser-nlp", "rules"] = Field(description="实际使用的解析引擎")
    count: int


class UnitConversionRequest(BaseModel):
    """``POST /parse/convert`` 请求体：单位换算。"""

    value: float
    from_unit: str
    to_unit: str


class UnitConversionResponse(BaseModel):
    """``POST /parse/convert`` 响应体。"""

    value: float
    from_unit: str
    to_unit: str
    result: float | None = Field(default=None, description="换算结果；维度不兼容时为 null")
    dimension: str | None = Field(default=None, description="维度：mass / volume / count")
    ok: bool
    note: str | None = None


# ---------------------------------------------------------------------------
# /scrape —— 菜谱网页抓取
# ---------------------------------------------------------------------------
class ScrapeRequest(BaseModel):
    """``POST /scrape`` 请求体。"""

    url: str = Field(description="菜谱网页 URL")
    download_images: bool = Field(default=True, description="是否把图片下载到 UPLOAD_DIR（失败不阻断）")
    use_llm_fallback: bool = Field(default=True, description="JSON-LD / 微数据都失败时是否启用大模型兜底")


class NutritionFacts(BaseModel):
    """菜谱营养（规格 §3.3 C1/C3，键名沿用 Mealie 约定）。"""

    calories: float | None = None
    protein_content: float | None = None
    fat_content: float | None = None
    carbohydrate_content: float | None = None
    fiber_content: float | None = None
    sugar_content: float | None = None
    sodium_content: float | None = None
    cholesterol_content: float | None = None


class ScrapedImage(BaseModel):
    """抓取到的图片及其本地化结果。"""

    source_url: str
    local_path: str | None = Field(default=None, description="下载成功后的本地相对路径")
    error: str | None = Field(default=None, description="下载失败原因（不阻断整体流程）")


class ScrapeResponse(BaseModel):
    """``POST /scrape`` 响应体。"""

    source_url: str
    method: Literal["json-ld", "microdata", "llm", "none"] = Field(description="实际命中的降级链层级")
    name: str | None = None
    description: str | None = None
    servings: str | None = None
    prep_time: str | None = None
    cook_time: str | None = None
    total_time: str | None = None
    category: str | None = None
    cuisine: str | None = None
    ingredients: list[IngredientParsed] = Field(default_factory=list)
    steps: list[str] = Field(default_factory=list)
    images: list[ScrapedImage] = Field(default_factory=list)
    nutrition: NutritionFacts | None = None
    warnings: list[str] = Field(default_factory=list, description="降级 / 失败说明，供前端提示")
    raw: dict[str, Any] | None = Field(default=None, description="原始结构化数据（JSON-LD/微数据/LLM 输出）")


# ---------------------------------------------------------------------------
# /nutrition —— 营养查询
# ---------------------------------------------------------------------------
class FoodCandidate(BaseModel):
    """调用方传入的本地候选食材（优先命中，保证长期准确性，规格 §3.5）。"""

    name: str
    energy_kcal: float | None = None
    protein_g: float | None = None
    fat_g: float | None = None
    carbohydrate_g: float | None = None
    fiber_g: float | None = None
    sodium_mg: float | None = None
    source: str = Field(default="local", description="来源标记，如 local / 中国食物成分表")


class NutritionRequest(BaseModel):
    """``POST /nutrition`` 请求体。"""

    query: str | None = Field(default=None, description="查询词，如 鸡胸肉")
    barcode: str | None = Field(default=None, description="条码（Open Food Facts）")
    candidates: list[FoodCandidate] = Field(default_factory=list, description="本地候选，命中即返回")
    allow_remote: bool = Field(default=True, description="本地未命中时是否查询 USDA / OFF")


class NutritionResult(BaseModel):
    """单条营养结果（每 100g）。"""

    name: str
    source: str
    energy_kcal: float | None = None
    protein_g: float | None = None
    fat_g: float | None = None
    carbohydrate_g: float | None = None
    fiber_g: float | None = None
    sugar_g: float | None = None
    sodium_mg: float | None = None
    external_id: str | None = None


class NutritionResponse(BaseModel):
    """``POST /nutrition`` 响应体。"""

    query: str | None = None
    matched: bool = Field(description="是否命中任一来源")
    result: NutritionResult | None = None
    notes: list[str] = Field(default_factory=list, description="降级说明（如未配置 USDA Key），绝不假装成功")


# ---------------------------------------------------------------------------
# /import —— 批量数据导入辅助
# ---------------------------------------------------------------------------
class ImportResponse(BaseModel):
    """``POST /import`` 响应体。"""

    kind: Literal["exercises", "ingredients", "unknown"]
    format: Literal["csv", "wger-json", "json"] = Field(description="识别到的源格式")
    total: int = Field(description="解析出的记录总数")
    records: list[dict[str, Any]] = Field(default_factory=list, description="规范化后的记录（不写库）")
    warnings: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# /health
# ---------------------------------------------------------------------------
class HealthResponse(BaseModel):
    """``GET /health`` 响应体：如实报告各可选依赖与外部服务的可用性。"""

    status: Literal["ok", "degraded"] = "ok"
    version: str
    auth_enabled: bool
    optional_dependencies: dict[str, bool]
    features: dict[str, bool]
    core_dependencies: dict[str, bool]
