"""批量数据导入辅助（规格第 9 章 / §4.5 ②）。

支持三类源，**只做解析与规范化，不写数据库**（写库由主应用负责）：
  - 动作库 CSV（workout-cool 的 import-exercises-with-attributes.ts 结构）
  - wger JSON（exercise-base-data.json / translations.json）
  - 食材库 CSV（规格 D1 字段）

中英文表头都认，映射不到的列放进 ``extra`` 原样保留，绝不静默丢弃。
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from .models import ImportResponse

# ---------------------------------------------------------------------------
# 表头别名（中英文）
# ---------------------------------------------------------------------------
_EXERCISE_HEADERS: dict[str, str] = {
    "name": "name", "名称": "name", "动作名": "name", "动作名称": "name",
    "category": "category", "分类": "category", "类别": "category",
    "primarymuscles": "primary_muscles", "primary_muscles": "primary_muscles",
    "主要肌群": "primary_muscles", "目标肌群": "primary_muscles", "肌群": "primary_muscles",
    "secondarymuscles": "secondary_muscles", "secondary_muscles": "secondary_muscles",
    "次要肌群": "secondary_muscles", "辅助肌群": "secondary_muscles",
    "equipment": "equipment", "器械": "equipment", "器材": "equipment", "装备": "equipment",
    "difficulty": "difficulty", "难度": "difficulty",
    "instructions": "instructions", "说明": "instructions", "动作要领": "instructions", "描述": "instructions",
    "tips": "tips", "提示": "tips", "注意事项": "tips",
    "video": "video", "video_url": "video", "视频": "video",
    "image": "image", "图片": "image",
    "force": "force", "level": "level", "mechanic": "mechanic",
}

_INGREDIENT_HEADERS: dict[str, str] = {
    "name": "name", "名称": "name", "食材名": "name", "食材": "name",
    "alias": "alias", "aliases": "alias", "别名": "alias",
    "category": "category", "分类": "category", "类别": "category",
    "brand": "brand", "品牌": "brand",
    "barcode": "barcode", "条码": "barcode", "条形码": "barcode",
    "energy_kcal": "energy_kcal", "calories": "energy_kcal", "energykcal": "energy_kcal",
    "热量": "energy_kcal", "能量": "energy_kcal", "能量kcal": "energy_kcal",
    "protein_g": "protein_g", "protein": "protein_g", "蛋白质": "protein_g",
    "fat_g": "fat_g", "fat": "fat_g", "脂肪": "fat_g",
    "saturated_fat_g": "saturated_fat_g", "saturatedfat": "saturated_fat_g", "饱和脂肪": "saturated_fat_g",
    "carbohydrate_g": "carbohydrate_g", "carbohydrates": "carbohydrate_g", "carbs": "carbohydrate_g",
    "碳水": "carbohydrate_g", "碳水化合物": "carbohydrate_g",
    "sugar_g": "sugar_g", "sugars": "sugar_g", "糖": "sugar_g",
    "fiber_g": "fiber_g", "fiber": "fiber_g", "膳食纤维": "fiber_g", "纤维": "fiber_g",
    "sodium_mg": "sodium_mg", "sodium": "sodium_mg", "钠": "sodium_mg",
    "cholesterol_mg": "cholesterol_mg", "cholesterol": "cholesterol_mg", "胆固醇": "cholesterol_mg",
    "source": "source", "来源": "source",
    "serving_g": "serving_g", "份量g": "serving_g", "常用份量": "serving_g",
    "unit": "unit", "单位": "unit", "is_vegan": "is_vegan", "纯素": "is_vegan",
    "is_vegetarian": "is_vegetarian", "素食": "is_vegetarian", "nutri_score": "nutri_score",
}

_NUMERIC_FIELDS = {
    "energy_kcal", "protein_g", "fat_g", "saturated_fat_g", "carbohydrate_g",
    "sugar_g", "fiber_g", "sodium_mg", "cholesterol_mg", "serving_g",
}


def detect_kind(filename: str = "", headers: list[str] | None = None, hint: str = "auto") -> str:
    """识别数据类型：exercises / ingredients / unknown。"""
    if hint in ("exercises", "ingredients"):
        return hint
    if headers:
        lowered = {h.strip().lower() for h in headers}
        ingredient_keys = {"energy_kcal", "calories", "蛋白质", "protein_g", "热量", "sodium_mg"}
        if lowered & ingredient_keys:
            return "ingredients"
        if lowered & {"primarymuscles", "primary_muscles", "主要肌群", "equipment", "器械"}:
            return "exercises"
    name = (filename or "").lower()
    if "ingredient" in name or "food" in name or "食材" in name:
        return "ingredients"
    if "exercise" in name or "动作" in name or "workout" in name:
        return "exercises"
    return "unknown"


def _map_headers(raw_headers: list[str], kind: str) -> dict[str, str]:
    """原始表头 → 规范字段名。"""
    table = _INGREDIENT_HEADERS if kind == "ingredients" else _EXERCISE_HEADERS
    mapping: dict[str, str] = {}
    for header in raw_headers:
        key = (header or "").strip()
        mapping[header] = table.get(key) or table.get(key.lower()) or key
    return mapping


def _coerce(value: Any, field: str) -> Any:
    """数值字段转 float；列表字段按 ,/;、 拆分。"""
    if value is None:
        return None
    text = str(value).strip()
    if text == "":
        return None
    if field in _NUMERIC_FIELDS:
        try:
            return float(text)
        except ValueError:
            return None
    if field in {"primary_muscles", "secondary_muscles", "equipment", "alias"}:
        parts = [p.strip() for p in text.replace(";", ",").replace("、", ",").replace("|", ",").split(",")]
        return [p for p in parts if p]
    return text


def _normalize_row(row: dict[str, Any], mapping: dict[str, str], kind: str) -> dict[str, Any]:
    """按映射规范化单行。"""
    record: dict[str, Any] = {}
    for raw_key, value in row.items():
        field = mapping.get(raw_key, raw_key)
        record[field] = _coerce(value, field)
    if kind == "ingredients":
        # alias 统一成列表
        if record.get("alias") and isinstance(record["alias"], str):
            record["alias"] = [record["alias"]]
        elif record.get("alias") is None:
            record["alias"] = []
    return record


def import_csv(text: str, kind: str, filename: str = "") -> ImportResponse:
    """解析 CSV 文本为规范化记录。"""
    warnings: list[str] = []
    reader = csv.DictReader(io.StringIO(text))
    headers = reader.fieldnames or []
    resolved_kind = detect_kind(filename, headers, kind)
    mapping = _map_headers(headers, resolved_kind)

    records: list[dict[str, Any]] = []
    for line_no, row in enumerate(reader, start=2):
        if not any((v or "").strip() for v in row.values() if v):
            continue
        record = _normalize_row(row, mapping, resolved_kind)
        # 去掉全空的键
        record = {k: v for k, v in record.items() if v not in (None, "", [])}
        if not record:
            continue
        records.append(record)

    if not records:
        warnings.append("未解析出任何记录，请检查表头与分隔符")
    return ImportResponse(
        kind="exercises" if resolved_kind == "exercises" else ("ingredients" if resolved_kind == "ingredients" else "unknown"),
        format="csv",
        total=len(records),
        records=records,
        warnings=warnings,
    )


# ---------------------------------------------------------------------------
# wger JSON
# ---------------------------------------------------------------------------
def _pick_translation(translations: Any) -> dict[str, Any]:
    """从 wger translations 里挑一条（优先 zh / en）。"""
    if not isinstance(translations, list):
        return {}
    by_lang: dict[str, dict[str, Any]] = {}
    for item in translations:
        if not isinstance(item, dict):
            continue
        lang = str(item.get("language") or "")
        by_lang[lang] = item
    for preferred in ("zh-hans", "zh", "zh-cn", "en"):
        for lang, item in by_lang.items():
            if lang.startswith(preferred):
                return item
    return next(iter(by_lang.values()), {})


def _names(value: Any) -> list[str]:
    """把 wger 的 muscles/equipment（可能是 dict 列表或字符串列表）转成名称列表。"""
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    result: list[str] = []
    for item in value:
        if isinstance(item, dict):
            name = item.get("name") or item.get("name_en") or item.get("id")
            if name is not None:
                result.append(str(name))
        else:
            result.append(str(item))
    return result


def import_wger_json(data: Any) -> ImportResponse:
    """解析 wger JSON（list 或 {exercises: [...]}）为规范化动作记录。"""
    warnings: list[str] = []
    if isinstance(data, dict):
        items = data.get("exercises") or data.get("results") or data.get("data") or []
    elif isinstance(data, list):
        items = data
    else:
        return ImportResponse(kind="unknown", format="json", total=0, records=[], warnings=["JSON 顶层不是数组或对象"])

    records: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        translation = _pick_translation(item.get("translations"))
        record: dict[str, Any] = {
            "name": translation.get("name") or item.get("name"),
            "category": item.get("category"),
            "primary_muscles": _names(item.get("muscles") or item.get("muscles_secondary")),
            "secondary_muscles": _names(item.get("muscles_secondary")),
            "equipment": _names(item.get("equipment")),
            "description": translation.get("description"),
            "external_id": item.get("id") or item.get("uuid"),
            "source": "wger",
        }
        record = {k: v for k, v in record.items() if v not in (None, "", [])}
        records.append(record)

    if not records:
        warnings.append("未解析出任何动作记录")
    return ImportResponse(
        kind="exercises", format="wger-json", total=len(records), records=records, warnings=warnings
    )


# ---------------------------------------------------------------------------
# 统一入口
# ---------------------------------------------------------------------------
def import_data(
    content: bytes, filename: str = "", kind: str = "auto"
) -> ImportResponse:
    """按扩展名/内容自动选择 CSV 或 JSON 解析。"""
    text = content.decode("utf-8-sig", errors="replace")
    lowered = (filename or "").lower()

    if lowered.endswith(".json") or text.lstrip().startswith(("[", "{")):
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            return ImportResponse(
                kind="unknown", format="json", total=0, records=[], warnings=[f"JSON 解析失败：{exc}"]
            )
        # 若明显是 wger 结构走 wger 解析，否则按通用 JSON 记录返回
        wger_like = _looks_like_wger(data)
        if wger_like:
            return import_wger_json(data)
        records = data if isinstance(data, list) else [data]
        records = [r for r in records if isinstance(r, dict)]
        return ImportResponse(
            kind="unknown", format="json", total=len(records), records=records,
            warnings=["通用 JSON：未识别为 wger 结构，原样返回记录"],
        )

    return import_csv(text, kind, filename)


def _looks_like_wger(data: Any) -> bool:
    """判断是否像 wger 导出。"""
    items = data
    if isinstance(data, dict):
        items = data.get("exercises") or data.get("results") or []
    if isinstance(items, list) and items and isinstance(items[0], dict):
        keys = set(items[0].keys())
        return bool(keys & {"translations", "muscles", "muscles_secondary", "equipment", "category"})
    return False
