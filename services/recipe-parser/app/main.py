"""FastAPI 入口（规格 §4.5）。

端点：
  GET  /health         健康检查（报告可选依赖可用性）
  POST /scrape         菜谱网页抓取（降级链：JSON-LD → 微数据 → LLM）
  POST /parse          食材文本解析
  POST /parse/convert  单位换算
  POST /nutrition      营养查询（本地 → USDA → Open Food Facts）
  POST /import         批量数据导入辅助（CSV / wger JSON）

鉴权：简单 Bearer Token。读环境变量 ``RECIPE_PARSER_TOKEN``，
为空则跳过校验（本地开发方便），用依赖注入实现。

错误统一返回 ``{"error": {"code": "...", "message": "..."}}``，与主应用约定一致。
"""

from __future__ import annotations

import secrets

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .config import Settings, get_settings
from .importer import import_data
from .models import (
    HealthResponse,
    ImportResponse,
    ParseRequest,
    ParseResponse,
    ScrapeRequest,
    ScrapeResponse,
    UnitConversionRequest,
    UnitConversionResponse,
    NutritionRequest,
    NutritionResponse,
)
from .nutrition import lookup as nutrition_lookup
from .parser import convert_quantity, parse_ingredient, resolve_unit, split_ingredient_text
from .scraper import ScraperError, scrape as scrape_recipe

app = FastAPI(
    title="AI Sports Health · Recipe Parser Sidecar",
    version=__version__,
    description="菜谱抓取 / 食材 NLP 解析 / 营养查询 / 批量导入（规格 §4.5）",
)


# ---------------------------------------------------------------------------
# 统一错误响应
# ---------------------------------------------------------------------------
def api_error(status_code: int, code: str, message: str) -> HTTPException:
    """构造带统一错误体的 HTTPException。"""
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _error_payload(code: str, message: str) -> dict[str, object]:
    return {"error": {"code": code, "message": message}}


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """把 HTTPException 转成统一错误体。

    注册在 Starlette 基类上，这样路由 404、Method Not Allowed 等
    框架内部抛出的异常也会走统一格式（fastapi.HTTPException 是其子类）。
    """
    detail = exc.detail
    if isinstance(detail, dict) and "code" in detail:
        payload = _error_payload(str(detail.get("code")), str(detail.get("message", "")))
    else:
        payload = _error_payload(f"http_{exc.status_code}", str(detail))
    return JSONResponse(status_code=exc.status_code, content=payload)


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    """请求体校验失败 → 422，统一错误体。"""
    errors = exc.errors()
    first = errors[0] if errors else {}
    location = ".".join(str(p) for p in first.get("loc", []))
    message = f"{location}: {first.get('msg', '请求参数不合法')}" if location else str(first.get("msg", "请求参数不合法"))
    return JSONResponse(status_code=422, content=_error_payload("validation_error", message))


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    """兜底：任何未捕获异常都返回统一错误体，绝不泄漏栈信息给调用方。"""
    return JSONResponse(status_code=500, content=_error_payload("internal_error", f"服务内部错误：{exc}"))


# ---------------------------------------------------------------------------
# 鉴权依赖
# ---------------------------------------------------------------------------
async def require_token(
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> None:
    """Bearer Token 校验。Token 为空时跳过（本地开发方便）。"""
    if not settings.auth_enabled:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise api_error(401, "unauthorized", "缺少 Bearer Token")
    token = authorization[len("Bearer "):].strip()
    if not secrets.compare_digest(token, settings.token):
        raise api_error(401, "unauthorized", "Token 无效")


# ---------------------------------------------------------------------------
# 健康检查
# ---------------------------------------------------------------------------
@app.get("/health", response_model=HealthResponse, tags=["meta"])
async def health(settings: Settings = Depends(get_settings)) -> HealthResponse:
    """如实报告各依赖可用性，供编排系统判断侧车是否健康。"""
    from . import importer as _importer  # noqa: F401  (确保模块可导入)
    from .scraper import (
        BS4_AVAILABLE,
        EXTRUCT_AVAILABLE,
        SELECTOLAX_AVAILABLE,
    )
    from .parser import INGREDIENT_PARSER_AVAILABLE

    # 核心依赖（缺了服务根本起不来，这里作存活自检）
    core: dict[str, bool] = {}
    for module in ("fastapi", "uvicorn", "httpx", "pydantic"):
        try:
            __import__(module)
            core[module] = True
        except Exception:  # noqa: BLE001
            core[module] = False

    optional = {
        "recipe-scrapers": _module_available("recipe_scrapers"),
        "ingredient-parser-nlp": INGREDIENT_PARSER_AVAILABLE,
        "extruct": EXTRUCT_AVAILABLE,
        "selectolax": SELECTOLAX_AVAILABLE,
        "beautifulsoup4": BS4_AVAILABLE,
        "pint": _module_available("pint"),
        "python-multipart": _module_available("multipart"),
    }

    features = {
        "llm_fallback": settings.llm_enabled,
        "usda_api_key": bool(settings.usda_api_key),
        "auth_enabled": settings.auth_enabled,
    }

    # 核心依赖齐全才算 ok；可选依赖缺失只降级不失败
    status = "ok" if all(core.values()) else "degraded"
    return HealthResponse(
        status=status,
        version=__version__,
        auth_enabled=settings.auth_enabled,
        optional_dependencies=optional,
        features=features,
        core_dependencies=core,
    )


def _module_available(name: str) -> bool:
    """探测模块是否可导入。"""
    try:
        __import__(name)
        return True
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------------------
# /parse
# ---------------------------------------------------------------------------
@app.post("/parse", response_model=ParseResponse, tags=["parse"], dependencies=[Depends(require_token)])
async def parse_ingredients(payload: ParseRequest) -> ParseResponse:
    """食材文本解析。单条 ``text`` 或批量 ``items``，二选一。"""
    if payload.text and payload.items:
        raise api_error(422, "invalid_request", "text 与 items 不能同时提供")
    texts = payload.items if payload.items else ([payload.text] if payload.text else [])
    if not texts:
        raise api_error(422, "invalid_request", "必须提供 text 或 items")

    # 一条 text 里可能写了多味食材（"2 个鸡蛋、1 碗米饭、半茶匙盐"），
    # 先按分隔符拆开再逐条解析，否则整串会被当成一个食材。
    expanded: list[str] = []
    for raw in texts:
        expanded.extend(split_ingredient_text(raw) or [raw])

    results = []
    engines: set[str] = set()
    for raw in expanded:
        parsed, engine = parse_ingredient(raw, use_nlp=payload.use_nlp)
        results.append(parsed)
        engines.add(engine)

    engine = "ingredient-parser-nlp" if engines == {"ingredient-parser-nlp"} else "rules"
    return ParseResponse(results=results, engine=engine, count=len(results))


@app.post(
    "/parse/convert",
    response_model=UnitConversionResponse,
    tags=["parse"],
    dependencies=[Depends(require_token)],
)
async def convert_units(payload: UnitConversionRequest) -> UnitConversionResponse:
    """单位换算（同维度可换算，跨维度返回 ok=false 并说明）。"""
    outcome = convert_quantity(payload.value, payload.from_unit, payload.to_unit)
    return UnitConversionResponse(
        value=payload.value,
        from_unit=resolve_unit(payload.from_unit) or payload.from_unit,
        to_unit=resolve_unit(payload.to_unit) or payload.to_unit,
        result=outcome["result"],  # type: ignore[arg-type]
        dimension=outcome["dimension"],  # type: ignore[arg-type]
        ok=bool(outcome["ok"]),
        note=outcome["note"],  # type: ignore[arg-type]
    )


# ---------------------------------------------------------------------------
# /scrape
# ---------------------------------------------------------------------------
@app.post("/scrape", response_model=ScrapeResponse, tags=["scrape"], dependencies=[Depends(require_token)])
async def scrape(payload: ScrapeRequest, settings: Settings = Depends(get_settings)) -> ScrapeResponse:
    """菜谱网页抓取（降级链顺序不可换：JSON-LD → 微数据 → LLM）。"""
    try:
        return scrape_recipe(payload, settings)
    except ScraperError as exc:
        raise api_error(400 if exc.code == "invalid_url" else 502, exc.code, exc.message) from exc


# ---------------------------------------------------------------------------
# /nutrition
# ---------------------------------------------------------------------------
@app.post("/nutrition", response_model=NutritionResponse, tags=["nutrition"], dependencies=[Depends(require_token)])
async def nutrition(payload: NutritionRequest, settings: Settings = Depends(get_settings)) -> NutritionResponse:
    """营养查询：本地候选 → USDA FDC → Open Food Facts，无 Key 优雅降级。"""
    if not payload.query and not payload.barcode and not payload.candidates:
        raise api_error(422, "invalid_request", "至少提供 query / barcode / candidates 之一")
    return nutrition_lookup(payload, settings)


# ---------------------------------------------------------------------------
# /import
# ---------------------------------------------------------------------------
@app.post("/import", response_model=ImportResponse, tags=["import"], dependencies=[Depends(require_token)])
async def import_batch(
    file: UploadFile = File(..., description="CSV 或 JSON 文件"),
    kind: str = Form("auto", description="auto / exercises / ingredients"),
) -> ImportResponse:
    """批量数据导入辅助：解析并规范化，返回记录，不写库。"""
    content = await file.read()
    if not content:
        raise api_error(422, "empty_file", "上传文件为空")
    return import_data(content, filename=file.filename or "", kind=kind)


# ---------------------------------------------------------------------------
# 根路径
# ---------------------------------------------------------------------------
@app.get("/", tags=["meta"])
async def root() -> dict[str, object]:
    """根路径：返回服务信息与端点清单。"""
    return {
        "service": "recipe-parser",
        "version": __version__,
        "endpoints": ["/health", "/scrape", "/parse", "/parse/convert", "/nutrition", "/import"],
        "docs": "/docs",
    }


if __name__ == "__main__":  # pragma: no cover
    import uvicorn

    _settings = get_settings()
    uvicorn.run(
        "app.main:app",
        host=_settings.host,
        port=_settings.port,
        log_level=_settings.log_level,
    )
