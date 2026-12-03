"""食材营养查询（规格 §3.5 / C3）。

优先级：
  ① 传入的本地候选（自有食材库，长期最准）
  ② USDA FoodData Central（需 API Key；未配 Key 时按配置可退回官方 DEMO_KEY）
  ③ Open Food Facts（公开端点，无需 Key）

**没 Key / 无外网时必须优雅降级并明确说明**：不抛异常、不假装成功，
在 ``notes`` 里逐条说明哪一步被跳过、为什么。
"""

from __future__ import annotations

import re
from typing import Any

import httpx

from . import config
from .models import (
    FoodCandidate,
    NutritionRequest,
    NutritionResponse,
    NutritionResult,
)

# USDA 营养编号（nutrientNumber）→ 我们的字段
_USDA_NUTRIENT_MAP: dict[str, str] = {
    "208": "energy_kcal",   # Energy (kcal)
    "203": "protein_g",     # Protein
    "204": "fat_g",         # Total lipid (fat)
    "205": "carbohydrate_g",  # Carbohydrate, by difference
    "291": "fiber_g",       # Fiber, total dietary
    "269": "sugar_g",       # Sugars, total
    "307": "sodium_mg",     # Sodium, Na
}

_NON_WORD_RE = re.compile(r"\s+")


def _normalize_name(name: str) -> str:
    """名称归一化：去空白、转小写，便于匹配。"""
    return _NON_WORD_RE.sub("", (name or "").strip().lower())


def _match_local(query: str, candidates: list[FoodCandidate]) -> FoodCandidate | None:
    """在本地候选中匹配：精确 > 包含。"""
    if not query or not candidates:
        return None
    q = _normalize_name(query)
    # 精确命中
    for cand in candidates:
        if _normalize_name(cand.name) == q:
            return cand
    # 包含命中（双向）
    for cand in candidates:
        cn = _normalize_name(cand.name)
        if cn and (cn in q or q in cn):
            return cand
    return None


def _local_to_result(cand: FoodCandidate) -> NutritionResult:
    """本地候选 → 统一结果。"""
    return NutritionResult(
        name=cand.name,
        source=cand.source or "local",
        energy_kcal=cand.energy_kcal,
        protein_g=cand.protein_g,
        fat_g=cand.fat_g,
        carbohydrate_g=cand.carbohydrate_g,
        fiber_g=cand.fiber_g,
        sodium_mg=cand.sodium_mg,
    )


# ---------------------------------------------------------------------------
# USDA FoodData Central
# ---------------------------------------------------------------------------
def _usda_key(settings: config.Settings) -> tuple[str | None, str | None]:
    """返回 (可用 Key, 说明)。没 Key 时 Key 为 None。"""
    if settings.usda_api_key:
        return settings.usda_api_key, None
    if settings.usda_allow_demo_key:
        return "DEMO_KEY", "USDA_FDC_API_KEY 未配置，使用官方 DEMO_KEY（限速严格，仅供演示）"
    return None, "USDA_FDC_API_KEY 未配置且未允许 DEMO_KEY，已跳过 USDA 查询"


def query_usda(
    query: str, settings: config.Settings
) -> tuple[NutritionResult | None, str | None]:
    """查询 USDA FDC，返回 (结果, 说明)。无 Key / 失败均返回 (None, 说明)。"""
    key, note = _usda_key(settings)
    if not key:
        return None, note

    url = f"{settings.usda_base_url.rstrip('/')}/foods/search"
    params = {"api_key": key, "query": query, "pageSize": 1, "dataType": "Foundation,SR Legacy"}
    try:
        with httpx.Client(timeout=settings.http_timeout) as client:
            response = client.get(url, params=params)
        if response.status_code >= 400:
            return None, f"USDA 返回 HTTP {response.status_code}"
        foods = response.json().get("foods") or []
        if not foods:
            return None, f"USDA 未找到「{query}」"
        food = foods[0]
        values: dict[str, float] = {}
        for nutrient in food.get("foodNutrients", []) or []:
            number = str(nutrient.get("nutrientNumber") or "")
            field = _USDA_NUTRIENT_MAP.get(number)
            if field and nutrient.get("value") is not None:
                values[field] = float(nutrient["value"])
        return (
            NutritionResult(
                name=food.get("description") or query,
                source="USDA FDC",
                external_id=str(food.get("fdcId")) if food.get("fdcId") else None,
                **values,
            ),
            note,  # 若用了 DEMO_KEY 会把提示带出来
        )
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return None, f"USDA 查询失败：{exc}"


# ---------------------------------------------------------------------------
# Open Food Facts
# ---------------------------------------------------------------------------
def query_off(
    settings: config.Settings, query: str | None = None, barcode: str | None = None
) -> tuple[NutritionResult | None, str | None]:
    """查询 Open Food Facts（公开端点，无需 Key）。"""
    headers = {"User-Agent": settings.off_user_agent}
    base = settings.off_base_url.rstrip("/")
    try:
        with httpx.Client(timeout=settings.http_timeout, headers=headers, follow_redirects=True) as client:
            if barcode:
                url = f"{base}/api/v2/product/{barcode}.json"
                response = client.get(url)
                if response.status_code == 404:
                    return None, f"Open Food Facts 未收录条码 {barcode}"
                if response.status_code >= 400:
                    return None, f"Open Food Facts 返回 HTTP {response.status_code}"
                data = response.json()
                if data.get("status") != 1:
                    return None, f"Open Food Facts 未收录条码 {barcode}"
                product = data.get("product") or {}
                return _off_product_to_result(product, barcode), None

            if query:
                url = f"{base}/cgi/search.pl"
                params = {"search_terms": query, "search_simple": 1, "action": "process",
                          "json": 1, "page_size": 1}
                response = client.get(url, params=params)
                if response.status_code >= 400:
                    return None, f"Open Food Facts 返回 HTTP {response.status_code}"
                products = response.json().get("products") or []
                if not products:
                    return None, f"Open Food Facts 未找到「{query}」"
                return _off_product_to_result(products[0], None), None

        return None, "未提供 query 或 barcode"
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return None, f"Open Food Facts 查询失败：{exc}"


def _off_product_to_result(product: dict[str, Any], barcode: str | None) -> NutritionResult:
    """Open Food Facts 商品 → 统一结果（每 100g）。"""
    nutriments = product.get("nutriments") or {}

    def _get(*keys: str) -> float | None:
        for key in keys:
            value = nutriments.get(key)
            if value is not None:
                try:
                    return float(value)
                except (TypeError, ValueError):
                    continue
        return None

    sodium_g = _get("sodium_100g")
    return NutritionResult(
        name=product.get("product_name") or product.get("generic_name") or (barcode or "unknown"),
        source="Open Food Facts",
        energy_kcal=_get("energy-kcal_100g", "energy_100g"),
        protein_g=_get("proteins_100g"),
        fat_g=_get("fat_100g"),
        carbohydrate_g=_get("carbohydrates_100g"),
        fiber_g=_get("fiber_100g"),
        sugar_g=_get("sugars_100g"),
        sodium_mg=sodium_g * 1000 if sodium_g is not None else None,
        external_id=barcode or product.get("code"),
    )


# ---------------------------------------------------------------------------
# 编排
# ---------------------------------------------------------------------------
def lookup(request: NutritionRequest, settings: config.Settings | None = None) -> NutritionResponse:
    """按 本地候选 → USDA → OFF 的顺序查询。"""
    settings = settings or config.get_settings()
    notes: list[str] = []
    query = (request.query or "").strip() or None

    # ① 本地候选
    local = _match_local(query or "", request.candidates)
    if local is not None:
        return NutritionResponse(
            query=query,
            matched=True,
            result=_local_to_result(local),
            notes=["命中本地食材库（优先级最高）"],
        )

    if request.candidates:
        notes.append("本地候选未命中，继续查询外部数据源")

    if not request.allow_remote:
        notes.append("allow_remote=false，已跳过 USDA / Open Food Facts")
        return NutritionResponse(query=query, matched=False, result=None, notes=notes)

    # ② USDA（仅按 query）
    if query:
        usda_result, usda_note = query_usda(query, settings)
        if usda_note:
            notes.append(usda_note)
        if usda_result is not None:
            return NutritionResponse(query=query, matched=True, result=usda_result, notes=notes)
    else:
        notes.append("未提供 query，跳过 USDA")

    # ③ Open Food Facts（支持 barcode 与 query）
    off_result, off_note = query_off(settings, query=query, barcode=request.barcode)
    if off_note:
        notes.append(off_note)
    if off_result is not None:
        return NutritionResponse(query=query, matched=True, result=off_result, notes=notes)

    notes.append("所有数据源均未命中，建议人工录入")
    return NutritionResponse(query=query, matched=False, result=None, notes=notes)
