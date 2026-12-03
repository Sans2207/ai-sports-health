"""离线本地测试（不依赖网络）。

覆盖：
  - /parse 食材解析（≥8 个用例，含中文分数与「适量」）
  - 单位换算
  - 统一错误响应格式
  - /health 可选依赖报告

两种跑法：
  python tests/test_local.py        # 直接跑（自带极简断言器，无需 pytest）
  pytest tests/test_local.py        # 用 pytest 跑
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

# 允许从任意目录直接执行：把服务根目录加入 sys.path
SERVICE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_ROOT))

# 测试期间确保不启用鉴权，实现「Token 为空则跳过校验」的可预期行为
os.environ.pop("RECIPE_PARSER_TOKEN", None)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

client = TestClient(app)


# ---------------------------------------------------------------------------
# /parse —— 食材文本解析（≥8 个用例）
# ---------------------------------------------------------------------------
def test_parse_two_eggs() -> None:
    """2 个鸡蛋 → 数量 2 / 单位 个 / 食材 鸡蛋。"""
    resp = client.post("/parse", json={"text": "2 个鸡蛋"})
    assert resp.status_code == 200
    item = resp.json()["results"][0]
    assert item["quantity"] == 2
    assert item["unit"] == "个"
    assert item["food"] == "鸡蛋"
    assert 0 <= item["confidence_pct"] <= 100


def test_parse_one_bowl_rice() -> None:
    """1 碗米饭。"""
    item = client.post("/parse", json={"text": "1 碗米饭"}).json()["results"][0]
    assert item["quantity"] == 1
    assert item["unit"] == "碗"
    assert item["food"] == "米饭"


def test_parse_half_teaspoon_salt() -> None:
    """半茶匙盐 → 中文分数「半」= 0.5。"""
    item = client.post("/parse", json={"text": "半茶匙盐"}).json()["results"][0]
    assert item["quantity"] == 0.5
    assert item["unit"] == "茶匙"
    assert item["food"] == "盐"


def test_parse_approximate_soy_sauce() -> None:
    """适量生抽 → 无数量、无单位，适量归入备注。"""
    item = client.post("/parse", json={"text": "适量生抽"}).json()["results"][0]
    assert item["quantity"] is None
    assert item["unit"] is None
    assert item["food"] == "生抽"
    assert item["note"] == "适量"


def test_parse_fraction_cup_milk() -> None:
    """1/2 杯牛奶 → 0.5 杯。"""
    item = client.post("/parse", json={"text": "1/2 杯牛奶"}).json()["results"][0]
    assert item["quantity"] == 0.5
    assert item["unit"] == "杯"
    assert item["food"] == "牛奶"


def test_parse_decimal_kilogram_chicken() -> None:
    """1.5 千克鸡胸肉 → 小数 + 千克。"""
    item = client.post("/parse", json={"text": "1.5 千克鸡胸肉"}).json()["results"][0]
    assert item["quantity"] == 1.5
    assert item["unit"] == "千克"
    assert item["food"] == "鸡胸肉"


def test_parse_slight_pepper() -> None:
    """少许胡椒 → 少许入备注。"""
    item = client.post("/parse", json={"text": "少许胡椒"}).json()["results"][0]
    assert item["food"] == "胡椒"
    assert item["note"] == "少许"


def test_parse_one_and_half_apple() -> None:
    """一个半苹果 → 1.5 个（数量 + 单位 + 后置「半」）。"""
    item = client.post("/parse", json={"text": "一个半苹果"}).json()["results"][0]
    assert item["quantity"] == 1.5
    assert item["unit"] == "个"
    assert item["food"] == "苹果"


def test_parse_note_in_parentheses() -> None:
    """备注括号：鸡蛋 2 个（打散）。"""
    item = client.post("/parse", json={"text": "鸡蛋 2 个（打散）"}).json()["results"][0]
    assert item["quantity"] == 2
    assert item["unit"] == "个"
    assert item["food"] == "鸡蛋"
    assert item["note"] == "打散"


def test_parse_english_cups() -> None:
    """英文复数单位：2 cups flour。"""
    item = client.post("/parse", json={"text": "2 cups flour"}).json()["results"][0]
    assert item["quantity"] == 2
    assert item["unit"] == "杯"
    assert item["food"] == "flour"


def test_parse_batch() -> None:
    """批量解析。"""
    resp = client.post("/parse", json={"items": ["3 颗大蒜", "一勺生抽"]})
    data = resp.json()
    assert data["count"] == 2
    assert data["results"][0]["food"] == "大蒜"
    assert data["results"][1]["food"] == "生抽"


# ---------------------------------------------------------------------------
# 单位换算
# ---------------------------------------------------------------------------
def test_split_ingredient_text_splits_chinese_separators() -> None:
    """一整行食材串必须先拆开，否则整串会被当成一个食材。"""
    from app.parser import split_ingredient_text

    parts = split_ingredient_text("2 个鸡蛋、1 碗米饭、半茶匙盐、适量生抽")
    assert len(parts) == 4, f"应拆成 4 段，实际 {len(parts)}"
    assert parts[0] == "2 个鸡蛋"
    assert parts[3] == "适量生抽"


def test_split_ingredient_text_keeps_fractions_intact() -> None:
    """分隔符不能切进 1/2 杯、1.5 个 这类写法内部。"""
    from app.parser import split_ingredient_text

    parts = split_ingredient_text("1/2 杯牛奶、1.5 个苹果")
    assert len(parts) == 2, f"应拆成 2 段，实际 {len(parts)}"
    assert parts[0] == "1/2 杯牛奶"
    assert parts[1] == "1.5 个苹果"


def test_parse_endpoint_splits_a_single_multi_ingredient_text() -> None:
    """端到端：一条 text 里写了 4 味食材，应返回 4 条结果而不是 1 条。"""
    resp = client.post("/parse", json={"text": "2 个鸡蛋、1 碗米饭、半茶匙盐、适量生抽"})
    assert resp.status_code == 200

    payload = resp.json()
    assert payload["count"] == 4, f"应解析出 4 条，实际 {payload['count']}"

    names = [item["food"] for item in payload["results"]]
    for expected in ("鸡蛋", "米饭", "盐", "生抽"):
        assert expected in names, f"结果里缺少「{expected}」，实际 {names}"


def test_convert_kilogram_to_gram() -> None:
    """1 千克 = 1000 克。"""
    data = client.post("/parse/convert", json={"value": 1, "from_unit": "千克", "to_unit": "克"}).json()
    assert data["ok"] is True
    assert data["result"] == 1000


def test_convert_tablespoon_to_ml() -> None:
    """1 汤匙 = 15 毫升。"""
    data = client.post("/parse/convert", json={"value": 1, "from_unit": "汤匙", "to_unit": "毫升"}).json()
    assert data["ok"] is True
    assert data["result"] == 15


def test_convert_bowl_to_ml() -> None:
    """1 碗 ≈ 250 毫升。"""
    data = client.post("/parse/convert", json={"value": 1, "from_unit": "碗", "to_unit": "毫升"}).json()
    assert data["ok"] is True
    assert data["result"] == 250


def test_convert_count_unit_incompatible() -> None:
    """个 → 克 属于跨维度，必须 ok=false 且给出说明，绝不返回错误数字。"""
    data = client.post("/parse/convert", json={"value": 2, "from_unit": "个", "to_unit": "克"}).json()
    assert data["ok"] is False
    assert data["result"] is None
    assert data["note"]


# ---------------------------------------------------------------------------
# 统一错误响应格式
# ---------------------------------------------------------------------------
def test_error_missing_params() -> None:
    """/parse 空请求 → 422 + 统一错误体。"""
    resp = client.post("/parse", json={})
    assert resp.status_code == 422
    body = resp.json()
    assert "error" in body
    assert body["error"]["code"] == "invalid_request"
    assert body["error"]["message"]


def test_error_validation() -> None:
    """非法类型 → 422 validation_error。"""
    resp = client.post("/parse", json={"text": {"not": "a string"}})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "validation_error"


def test_error_conflicting_params() -> None:
    """text 与 items 同时提供 → 422。"""
    resp = client.post("/parse", json={"text": "2 个鸡蛋", "items": ["1 碗米饭"]})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "invalid_request"


def test_error_invalid_scrape_url() -> None:
    """/scrape 非法 URL → 400 invalid_url（不发网络请求）。"""
    resp = client.post("/scrape", json={"url": "ftp://example.com/recipe"})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "invalid_url"


def test_error_not_found() -> None:
    """未知路径 → 404，仍是统一错误体。"""
    resp = client.get("/__not_exist__")
    assert resp.status_code == 404
    assert "error" in resp.json()


# ---------------------------------------------------------------------------
# /health
# ---------------------------------------------------------------------------
def test_health() -> None:
    """/health 返回可选依赖可用性报告。"""
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] in ("ok", "degraded")
    assert "ingredient-parser-nlp" in data["optional_dependencies"]
    assert "extruct" in data["optional_dependencies"]
    assert data["auth_enabled"] is False  # 测试中未设置 Token


# ---------------------------------------------------------------------------
# 离线抓取链第 ① 层 + 导入规范化（不联网，直接调函数）
# ---------------------------------------------------------------------------
def test_scrape_jsonld_offline() -> None:
    """离线验证 JSON-LD 抽取 + 规范化（降级链第 ① 层）。"""
    from app.config import get_settings
    from app.scraper import extract_jsonld_recipe, normalize_recipe

    html = (SERVICE_ROOT / "tests" / "fixtures" / "recipe.html").read_text(encoding="utf-8")
    raw = extract_jsonld_recipe(html)
    assert raw is not None
    raw["_source_url"] = "http://localhost/recipe.html"
    raw["_method"] = "json-ld"

    result = normalize_recipe(raw, get_settings())
    assert result.name == "番茄炒蛋"
    assert result.servings == "2 人份"
    assert result.total_time == "15分"          # ISO 8601 → 中文可读
    assert len(result.ingredients) == 5
    assert result.ingredients[2].food == "盐"    # 半茶匙盐
    assert result.ingredients[2].quantity == 0.5
    assert len(result.steps) == 3
    assert result.nutrition is not None
    assert result.nutrition.calories == 220.0


def test_import_ingredients_csv_offline() -> None:
    """离线验证食材库 CSV 导入规范化。"""
    from app.importer import import_data

    content = (SERVICE_ROOT / "tests" / "fixtures" / "foods.csv").read_bytes()
    result = import_data(content, filename="foods.csv", kind="auto")
    assert result.kind == "ingredients"
    assert result.format == "csv"
    assert result.total == 3
    chicken = result.records[0]
    assert chicken["name"] == "鸡胸肉"
    assert chicken["protein_g"] == 31.0
    assert chicken["alias"] == ["鸡脯肉", "鸡胸"]


def test_import_wger_json_offline() -> None:
    """离线验证 wger JSON 导入规范化。"""
    from app.importer import import_data

    payload = (
        '[{"id": 1, "category": {"name": "胸"}, '
        '"muscles": [{"name": "胸大肌"}], "equipment": [{"name": "杠铃"}], '
        '"translations": [{"language": "zh-hans", "name": "卧推", "description": "平板卧推"}]}]'
    ).encode("utf-8")
    result = import_data(payload, filename="exercise-base-data.json", kind="auto")
    assert result.format == "wger-json"
    assert result.total == 1
    assert result.records[0]["name"] == "卧推"
    assert result.records[0]["primary_muscles"] == ["胸大肌"]


# ---------------------------------------------------------------------------
# 极简测试运行器（无需 pytest）
# ---------------------------------------------------------------------------
def _run_all() -> int:
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    passed, failed = 0, 0
    for test in tests:
        try:
            test()
            print(f"  PASS  {test.__name__}")
            passed += 1
        except Exception as exc:  # noqa: BLE001
            print(f"  FAIL  {test.__name__}: {exc}")
            failed += 1
    print(f"\n{passed} passed, {failed} failed, {len(tests)} total")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
