"""食材文本解析 + 单位换算。

规格 §4.5 / C2 ⑤：把「2 个鸡蛋」「半茶匙盐」这类自由文本拆成
``{数量, 单位, 食材, 备注, 置信度}``。

策略（对应规格 §4.6 的食材结构化环节）：
  1. 优先使用可选依赖 ``ingredient-parser-nlp``（英文语料更强）；
  2. 它装不上、或对中文解析置信度更低时，退回**自写规则解析器**：
     数字 / 中文分数（半、一、两、十…）/ 1-2、1/2 / Unicode 分数 ½ +
     单位词典（克/千克/毫升/碗/勺/汤匙/茶匙/个/片/杯/份/把/块/盒/瓣/根/颗/
     适量/少许…）。两条路径都产出同一套 pydantic 模型。

约定：``适量 / 少许`` 这类「不可计量」的词归入 ``note``，``unit`` 置空，
``quantity`` 为 null——它们不是可换算的单位，放进备注更利于后续营养计算。
"""

from __future__ import annotations

import re
import unicodedata

from .models import IngredientParsed

# ---------------------------------------------------------------------------
# 可选依赖探测（装不上不影响核心，规格要求 try/except 包裹）
# ---------------------------------------------------------------------------
try:  # pragma: no cover - 取决于运行环境是否装了该库
    from ingredient_parser import parse_ingredient as _nlp_parse_ingredient  # type: ignore

    INGREDIENT_PARSER_AVAILABLE = True
except Exception:  # noqa: BLE001 - 任何导入失败都视为不可用
    _nlp_parse_ingredient = None
    INGREDIENT_PARSER_AVAILABLE = False


# ---------------------------------------------------------------------------
# 单位词典（规格要求「做全一点」）
# ---------------------------------------------------------------------------
# 规范名 -> 维度。同一维度的单位可互相换算，跨维度（如 个 → 克）不可换算。
UNIT_DIMENSIONS: dict[str, str] = {
    # 质量
    "克": "mass", "g": "mass", "千克": "mass", "公斤": "mass", "kg": "mass",
    "毫克": "mass", "mg": "mass", "斤": "mass", "两": "mass",
    "磅": "mass", "lb": "mass", "盎司": "mass", "oz": "mass",
    # 容积
    "毫升": "volume", "ml": "volume", "升": "volume", "l": "volume", "公升": "volume",
    "茶匙": "volume", "tsp": "volume", "小勺": "volume",
    "汤匙": "volume", "tbsp": "volume", "大勺": "volume", "勺": "volume",
    "杯": "volume", "cup": "volume", "碗": "volume", "滴": "volume",
    # 计数（不可与其他维度换算）
    "个": "count", "只": "count", "片": "count", "块": "count", "份": "count",
    "把": "count", "盒": "count", "瓣": "count", "根": "count", "颗": "count",
    "粒": "count", "条": "count", "张": "count", "串": "count", "袋": "count",
    "包": "count", "瓶": "count", "罐": "count", "扎": "count", "束": "count",
    "朵": "count", "棵": "count", "头": "count", "尾": "count", "支": "count",
    "撮": "count", "piece": "count", "clove": "count", "slice": "count", "can": "count",
}

# 别名 -> 规范名（用于把 g/kg/ml/Tbsp 等统一到词典规范形式）
UNIT_ALIASES: dict[str, str] = {
    "克": "克", "公克": "克", "g": "g", "gm": "g", "gms": "g",
    "gram": "g", "grams": "g", "gramme": "g", "grammes": "g",
    "千克": "千克", "公斤": "千克", "kg": "kg", "kgs": "kg",
    "kilogram": "kg", "kilograms": "kg",
    "毫克": "毫克", "mg": "mg",
    "斤": "斤", "两": "两",
    "磅": "磅", "lb": "磅", "lbs": "磅", "pound": "磅", "pounds": "磅",
    "盎司": "盎司", "oz": "盎司", "ounce": "盎司", "ounces": "盎司",
    "毫升": "毫升", "ml": "毫升", "毫升ml": "毫升",
    "升": "升", "公升": "升", "l": "升", "liter": "升", "litre": "升",
    "liters": "升", "litres": "升",
    "茶匙": "茶匙", "小勺": "茶匙", "tsp": "茶匙", "tsps": "茶匙",
    "teaspoon": "茶匙", "teaspoons": "茶匙",
    "汤匙": "汤匙", "大勺": "汤匙", "tbsp": "汤匙", "tbsps": "汤匙",
    "tablespoon": "汤匙", "tablespoons": "汤匙", "汤勺": "汤匙",
    "勺": "勺", "杯": "杯", "cup": "杯", "cups": "杯", "碗": "碗", "滴": "滴",
    "个": "个", "只": "只", "片": "片", "块": "块", "份": "份", "把": "把",
    "盒": "盒", "瓣": "瓣", "根": "根", "颗": "颗", "粒": "粒", "条": "条",
    "张": "张", "串": "串", "袋": "袋", "包": "包", "瓶": "瓶", "罐": "罐",
    "扎": "扎", "束": "束", "朵": "朵", "棵": "棵", "头": "头", "尾": "尾",
    "支": "支", "撮": "撮",
    "piece": "piece", "pieces": "piece", "clove": "clove", "cloves": "clove",
    "slice": "slice", "slices": "slice", "can": "can", "cans": "can",
}

# 匹配时按长度倒序，保证「茶匙」优先于「匙」这类前缀不冲突
_UNIT_MATCH_ORDER: list[str] = sorted(set(UNIT_ALIASES.keys()), key=len, reverse=True)

# 「不可计量」的量词 -> 归入备注
APPROX_WORDS: tuple[str, ...] = ("适量", "少许", "些许", "少量", "酌量", "若干", "随意", "口味")

# Unicode 分数
_UNICODE_FRACTIONS: dict[str, float] = {
    "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
    "⅕": 0.2, "⅖": 0.4, "⅗": 0.6, "⅘": 0.8, "⅙": 1 / 6, "⅚": 5 / 6,
}

_CN_DIGITS: dict[str, int] = {
    "零": 0, "〇": 0, "一": 1, "壹": 1, "二": 2, "两": 2, "贰": 2,
    "三": 3, "叁": 3, "四": 4, "肆": 4, "五": 5, "伍": 5, "六": 6, "陆": 6,
    "七": 7, "柒": 7, "八": 8, "捌": 8, "九": 9, "玖": 9,
}
_CN_UNITS: dict[str, int] = {"十": 10, "拾": 10, "百": 100, "千": 1000}
_CN_CHARS = "".join(_CN_DIGITS) + "".join(_CN_UNITS) + "半"

# 去杂用的前后缀标点
_TRIM_CHARS = " \t\u3000,，、;；:：-—_()（）[]【】\"'“”‘’"


def normalize_text(text: str) -> str:
    """全角转半角 + Unicode 归一化 + 去首尾空白。"""
    if not text:
        return ""
    # NFKC 会把全角数字/字母、部分分数折叠为半角形式
    # 注意：NFKC 会把 ½ 分解为 “1⁄2”，其中 ⁄ 是 U+2044 分数斜杠，需统一成普通斜杠
    normalized = unicodedata.normalize("NFKC", text)
    normalized = normalized.replace("\u2044", "/").replace("\u2215", "/")
    return normalized.strip()


# 食材串分隔符：中英文顿号/逗号/分号 + 换行 + 竖线
# 注意：**不切** 小数点、冒号（用于"1:2 浓淡"之类）与斜杠（1/2 杯）
_INGREDIENT_SEPARATORS = re.compile(r"[、，,;；\n\r|]+")


def split_ingredient_text(text: str) -> list[str]:
    """把一整行食材串拆成多条。

    真实菜谱的食材行长这样::

        2 个鸡蛋、1 碗米饭、半茶匙盐、适量生抽

    不先拆开的话，解析器会把整串当成一个食材（数量取到第一个 2、
    食材名变成"鸡蛋、1 碗米饭、半茶匙盐"），下游营养计算就全错了。
    """
    if not text:
        return []
    parts = [p.strip() for p in _INGREDIENT_SEPARATORS.split(text)]
    return [p for p in parts if p]


def _cn_to_number(chars: str) -> float | None:
    """中文数字转数值：半→0.5、十五→15、二十五→25、一百二十三→123。"""
    if not chars:
        return None
    if chars == "半":
        return 0.5
    section = 0
    number = 0
    for ch in chars:
        if ch in _CN_DIGITS:
            number = _CN_DIGITS[ch]
        elif ch in _CN_UNITS:
            unit = _CN_UNITS[ch]
            if number == 0:
                number = 1  # 「十五」里的十默认是 1
            section += number * unit
            number = 0
        elif ch == "半":
            number += 0.5
        else:
            return None
    total = section + number
    return total if total > 0 else None


def _extract_leading_quantity(text: str) -> tuple[float | None, str]:
    """从字符串开头提取数量，返回 (数值, 剩余文本)。"""
    # 1) 带空格混合分数 "1 1/2"
    m = re.match(r"^(\d+)\s+(\d+)\s*/\s*(\d+)", text)
    if m:
        whole, num, den = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if den:
            return whole + num / den, text[m.end():].lstrip()
    # 2) 纯分数 "1/2"
    m = re.match(r"^(\d+)\s*/\s*(\d+)", text)
    if m:
        num, den = int(m.group(1)), int(m.group(2))
        if den:
            return num / den, text[m.end():].lstrip()
    # 3) Unicode 分数
    if text and text[0] in _UNICODE_FRACTIONS:
        return _UNICODE_FRACTIONS[text[0]], text[1:].lstrip()
    # 4) 小数 / 整数
    m = re.match(r"^(\d+(?:\.\d+)?)", text)
    if m:
        return float(m.group(1)), text[m.end():].lstrip()
    # 5) 中文数字（含半）
    m = re.match(rf"^([{re.escape(_CN_CHARS)}]+)", text)
    if m:
        value = _cn_to_number(m.group(1))
        if value is not None:
            return value, text[m.end():].lstrip()
    return None, text


def _match_unit(text: str) -> tuple[str | None, str]:
    """从开头匹配单位，返回 (规范单位名, 剩余文本)。ASCII 单位不区分大小写。"""
    if not text:
        return None, text
    lower = text.lower()
    for alias in _UNIT_MATCH_ORDER:
        if lower.startswith(alias.lower()):
            canonical = UNIT_ALIASES[alias]
            return canonical, text[len(alias):]
    return None, text


def _extract_notes(text: str) -> tuple[str, list[str]]:
    """抽出括号内与句尾逗号后的备注，返回 (去掉备注的正文, 备注列表)。"""
    notes: list[str] = []
    # 括号（中英文）
    def _grab(match: re.Match[str]) -> str:
        content = match.group(1).strip()
        if content:
            notes.append(content)
        return " "
    body = re.sub(r"[（(]([^（）()]*)[）)]", _grab, text)
    return body.strip(), notes


def _clean_food(text: str) -> str:
    """清理食材名两侧的残留标点与空格。"""
    cleaned = text.strip().strip(_TRIM_CHARS).strip()
    # 英文里的「of / the」连接词前缀（如 "2 cups of flour"）
    cleaned = re.sub(r"^(?:of|the)\s+", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


# ---------------------------------------------------------------------------
# 规则解析器
# ---------------------------------------------------------------------------
def parse_with_rules(text: str) -> IngredientParsed:
    """纯规则解析（无第三方依赖），始终可用。"""
    raw = (text or "").strip()
    normalized = normalize_text(raw)
    if not normalized:
        return IngredientParsed(raw=raw, confidence=0.0, confidence_pct=0)

    body, notes = _extract_notes(normalized)

    quantity: float | None = None
    unit: str | None = None
    food = ""

    # ① 前缀数量 + 单位
    quantity, rest = _extract_leading_quantity(body)
    if quantity is not None:
        unit, rest = _match_unit(rest)
        # 处理后置「半」：一个半苹果 → 1.5 个
        if rest.startswith("半"):
            quantity += 0.5
            rest = rest[1:]
        food = _clean_food(rest)

    # ② 无前缀数量：试试行内数字（如「米饭一碗」「盐 2 克」）
    if quantity is None and unit is None:
        inline = re.search(
            rf"(\d+(?:\.\d+)?|\d+\s*/\s*\d+|[{re.escape(_CN_CHARS)}]+)\s*({_unit_regex()})?",
            body,
        )
        if inline and inline.group(1):
            value, _ = _extract_leading_quantity(inline.group(1))
            if value is not None:
                quantity = value
                if inline.group(2):
                    unit = UNIT_ALIASES.get(inline.group(2), inline.group(2))
                food = _clean_food(body[: inline.start()] + " " + body[inline.end():])

    # ③ 「适量 / 少许」这类不可计量的词 → 备注
    for word in APPROX_WORDS:
        if word in body:
            notes.append(word)
            food = _clean_food(food.replace(word, "")) or _clean_food(body.replace(word, ""))

    # ④ 兜底：整串当食材名
    if not food:
        food = _clean_food(body)

    # 去重保序
    deduped_notes: list[str] = []
    for note in notes:
        note = note.strip()
        if note and note not in deduped_notes:
            deduped_notes.append(note)
    note_str = "; ".join(deduped_notes) if deduped_notes else None

    confidence = _score_confidence(quantity, unit, food, note_str)
    return IngredientParsed(
        raw=raw,
        quantity=quantity,
        unit=unit,
        food=food or None,
        note=note_str,
        confidence=round(confidence, 3),
        confidence_pct=int(round(confidence * 100)),
    )


def _unit_regex() -> str:
    """构造单位正则（按长度倒序，转义）。"""
    return "|".join(re.escape(u) for u in _UNIT_MATCH_ORDER)


def _score_confidence(
    quantity: float | None, unit: str | None, food: str, note: str | None
) -> float:
    """置信度打分：结构越完整越高，规则解析不打满分。"""
    score = 0.6  # 规则解析基础分
    if quantity is not None:
        score += 0.25
    if unit is not None:
        score += 0.15
    if quantity is not None and unit is None:
        score -= 0.1  # 有数量没单位，略降
    if quantity is None and unit is None and note:
        score = 0.7  # 「适量生抽」语义明确但不可计量
    if not food:
        score -= 0.4
    return max(0.05, min(1.0, score))


# ---------------------------------------------------------------------------
# 可选 NLP 解析器
# ---------------------------------------------------------------------------
def parse_with_nlp(text: str) -> IngredientParsed | None:
    """用 ingredient-parser-nlp 解析；不可用或失败返回 None。"""
    if not INGREDIENT_PARSER_AVAILABLE or _nlp_parse_ingredient is None:
        return None
    try:
        parsed = _nlp_parse_ingredient(text)
    except Exception:  # noqa: BLE001 - 第三方库异常一律忽略，退回规则解析
        return None

    # ingredient-parser-nlp 的返回结构随版本变化，逐字段防御式读取
    food = _join_texts(getattr(parsed, "name", None))
    quantity = _first_amount(getattr(parsed, "amount", None))
    unit_raw = _join_texts(getattr(parsed, "unit", None)) or _first_unit(getattr(parsed, "amount", None))
    unit = UNIT_ALIASES.get(unit_raw.lower(), unit_raw) if unit_raw else None
    note = _join_texts(getattr(parsed, "comment", None)) or _join_texts(getattr(parsed, "preparation", None))

    if not food and quantity is None:
        return None  # 什么都没解析出来，交给规则解析

    confidence = 0.9 if quantity is not None and food else 0.7
    return IngredientParsed(
        raw=text,
        quantity=quantity,
        unit=unit or None,
        food=food or None,
        note=note or None,
        confidence=confidence,
        confidence_pct=int(round(confidence * 100)),
    )


def _join_texts(seq: object) -> str:
    """把 ingredient-parser-nlp 的 [IngredientText,...] 拼成字符串。"""
    if not seq:
        return ""
    parts: list[str] = []
    for item in seq:  # type: ignore[union-attr]
        text = getattr(item, "text", None)
        if text:
            parts.append(str(text))
    return " ".join(parts).strip()


def _first_amount(amounts: object) -> float | None:
    """取第一个数量值，兼容 None / 字符串 / 分数对象。"""
    if not amounts:
        return None
    for amount in amounts:  # type: ignore[union-attr]
        value = getattr(amount, "quantity", None)
        if value is None:
            continue
        if isinstance(value, (int, float)):
            return float(value)
        try:
            return float(value)  # Fraction 等
        except (TypeError, ValueError):
            continue
    return None


def _first_unit(amounts: object) -> str:
    """从 amount 列表里取第一个单位文本。"""
    if not amounts:
        return ""
    for amount in amounts:  # type: ignore[union-attr]
        unit = getattr(amount, "unit", None)
        text = getattr(unit, "text", None) if unit is not None else None
        if text:
            return str(text)
    return ""


# ---------------------------------------------------------------------------
# 对外统一入口
# ---------------------------------------------------------------------------
# CJK 统一表意文字（判断是否中文文本）
_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")


def _has_cjk(text: str) -> bool:
    """是否含中文字符。"""
    return bool(_CJK_RE.search(text or ""))


def parse_ingredient(text: str, use_nlp: bool = True) -> tuple[IngredientParsed, str]:
    """解析单条食材文本，返回 (结果, 实际引擎名)。

    规格要求「优先用 ingredient-parser-nlp」，但它基于英文语料：
      - 文本含中文 → 直接用自写规则解析器（中文更准）；
      - 非中文（英文等）→ 优先 NLP，NLP 不可用或无产出时退回规则解析器。
    """
    rule_result = parse_with_rules(text)
    if not use_nlp or _has_cjk(text):
        return rule_result, "rules"

    nlp_result = parse_with_nlp(text)
    if nlp_result is not None:
        return nlp_result, "ingredient-parser-nlp"
    return rule_result, "rules"


# ---------------------------------------------------------------------------
# 单位换算（规格 C3：单位换算表 / 每 100g 营养计算的基础）
# ---------------------------------------------------------------------------
# 各维度以基准单位为 1：质量→克，容积→毫升
_UNIT_FACTORS: dict[str, tuple[str, float]] = {
    "克": ("mass", 1.0), "g": ("mass", 1.0),
    "千克": ("mass", 1000.0), "kg": ("mass", 1000.0),
    "毫克": ("mass", 0.001), "mg": ("mass", 0.001),
    "斤": ("mass", 500.0), "两": ("mass", 50.0),
    "磅": ("mass", 453.592), "lb": ("mass", 453.592),
    "盎司": ("mass", 28.3495), "oz": ("mass", 28.3495),
    "毫升": ("volume", 1.0), "ml": ("volume", 1.0),
    "升": ("volume", 1000.0), "l": ("volume", 1000.0),
    "茶匙": ("volume", 5.0), "tsp": ("volume", 5.0), "小勺": ("volume", 5.0),
    "汤匙": ("volume", 15.0), "tbsp": ("volume", 15.0), "大勺": ("volume", 15.0),
    "勺": ("volume", 15.0),
    "杯": ("volume", 240.0), "cup": ("volume", 240.0),
    "碗": ("volume", 250.0),   # 中式饭碗约 250ml（近似值）
    "滴": ("volume", 0.05),
}


def resolve_unit(unit: str) -> str:
    """把单位别名解析为基准表中的键。"""
    if not unit:
        return ""
    key = unit.strip()
    key = UNIT_ALIASES.get(key, UNIT_ALIASES.get(key.lower(), key))
    return key


def convert_quantity(value: float, from_unit: str, to_unit: str) -> dict[str, object]:
    """单位换算，返回 dict（供 pydantic 模型组装）。

    同维度（质量↔质量、容积↔容积）可换算；跨维度（个 → 克）不可换算，
    此时 ``ok=False``、``result=None``，并给出说明，绝不返回错误数字。
    """
    src = resolve_unit(from_unit)
    dst = resolve_unit(to_unit)

    if src == dst and src:
        return {"result": float(value), "dimension": _dimension_of(src), "ok": True, "note": None}

    src_def = _UNIT_FACTORS.get(src)
    dst_def = _UNIT_FACTORS.get(dst)

    if src_def is None or dst_def is None:
        missing = src if src_def is None else dst
        return {
            "result": None,
            "dimension": None,
            "ok": False,
            "note": f"单位「{missing}」不在可换算表中（计数类单位如 个/片 无法换算为克/毫升）",
        }

    src_dim, src_factor = src_def
    dst_dim, dst_factor = dst_def
    if src_dim != dst_dim:
        return {
            "result": None,
            "dimension": None,
            "ok": False,
            "note": f"跨维度换算不支持：{from_unit}（{src_dim}）→ {to_unit}（{dst_dim}）",
        }

    result = float(value) * src_factor / dst_factor
    return {"result": round(result, 6), "dimension": src_dim, "ok": True, "note": None}


def _dimension_of(unit: str) -> str | None:
    """查单位维度。"""
    info = _UNIT_FACTORS.get(unit)
    if info:
        return info[0]
    return UNIT_DIMENSIONS.get(unit)
