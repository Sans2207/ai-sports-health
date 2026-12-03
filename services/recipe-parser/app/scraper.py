"""菜谱网页抓取降级链（规格 §4.6 C2，顺序不可换）。

    httpx 抓取（浏览器 UA 伪装）
      → ① schema.org JSON-LD（@type: Recipe，覆盖 80%+ 站点）
      → ② OpenGraph / 微数据（extruct）
      → ③ 大模型兜底（正文 → 结构化 JSON，OpenAI 兼容协议，预留接口）
      → 清洗（去广告 / 无关段落）
      → 食材文本结构化（复用 parser）
      → 图片下载本地化（失败不阻断）

无外网时不会崩：所有 httpx 调用都带 timeout=10 且异常兜底，
任何一层失败都只记 warning 并继续下一层。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from html import unescape
from typing import Any
from urllib.parse import urlparse

import httpx

from . import config
from .models import IngredientParsed, NutritionFacts, ScrapedImage, ScrapeRequest, ScrapeResponse
from .parser import parse_ingredient

# ---------------------------------------------------------------------------
# 可选依赖探测
# ---------------------------------------------------------------------------
try:  # pragma: no cover
    import extruct as _extruct  # type: ignore

    EXTRUCT_AVAILABLE = True
except Exception:  # noqa: BLE001
    _extruct = None
    EXTRUCT_AVAILABLE = False

try:  # pragma: no cover
    # selectolax 1.0 起推荐 lexbor 后端（Modest 后端已废弃并会在导入时抛错）
    from selectolax.lexbor import LexborHTMLParser as _SelectolaxParser  # type: ignore

    SELECTOLAX_AVAILABLE = True
except Exception:  # noqa: BLE001
    try:
        from selectolax.parser import HTMLParser as _SelectolaxParser  # type: ignore

        SELECTOLAX_AVAILABLE = True
    except Exception:  # noqa: BLE001
        _SelectolaxParser = None
        SELECTOLAX_AVAILABLE = False

try:  # pragma: no cover
    from bs4 import BeautifulSoup as _BeautifulSoup  # type: ignore

    BS4_AVAILABLE = True
except Exception:  # noqa: BLE001
    _BeautifulSoup = None
    BS4_AVAILABLE = False


class ScraperError(Exception):
    """抓取相关错误，携带机器可读错误码。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


# 广告 / 无关段落关键词（清洗用）
_AD_KEYWORDS = (
    "广告", "赞助", "关注我们", "订阅", "扫码", "微信公众号", "点击查看",
    "转载请注明", "转载", "版权", "分享到", "猜你喜欢", "相关阅读", "免责声明",
    "本文由", "原文链接", "更多精彩", "下载App", "下载 APP",
)

_JSONLD_SCRIPT_RE = re.compile(
    r'<script[^>]*type\s*=\s*["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.IGNORECASE | re.DOTALL,
)
_OG_META_RE = re.compile(
    r'<meta[^>]+property\s*=\s*["\']og:([a-z:_]+)["\'][^>]+content\s*=\s*["\'](.*?)["\']',
    re.IGNORECASE | re.DOTALL,
)
_IMG_SRC_RE = re.compile(r'<img[^>]+src\s*=\s*["\'](.*?)["\']', re.IGNORECASE)

_MAX_IMAGE_BYTES = 8 * 1024 * 1024  # 单图上限 8MB，避免撑爆 2C2G 内存


# ---------------------------------------------------------------------------
# HTTP 抓取
# ---------------------------------------------------------------------------
def _validate_url(url: str) -> str:
    """校验 URL，仅允许 http/https。"""
    url = (url or "").strip()
    if not url:
        raise ScraperError("invalid_url", "缺少 url 参数")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ScraperError("invalid_url", f"不支持的 URL：{url}（仅允许 http/https）")
    return url


def _headers(settings: config.Settings, referer: str | None = None) -> dict[str, str]:
    """构造浏览器指纹伪装请求头（规格 §4.6 ①）。"""
    headers = {
        "User-Agent": settings.user_agent,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept-Encoding": "gzip, deflate",
        "Connection": "keep-alive",
        "Upgrade-Insecure-Requests": "1",
    }
    if referer:
        headers["Referer"] = referer
    return headers


def fetch_html(url: str, settings: config.Settings | None = None) -> str:
    """抓取网页 HTML。失败抛 ScraperError（带错误码）。"""
    settings = settings or config.get_settings()
    url = _validate_url(url)
    try:
        with httpx.Client(
            timeout=settings.http_timeout,
            follow_redirects=True,
            headers=_headers(settings),
        ) as client:
            response = client.get(url)
    except httpx.TimeoutException as exc:
        raise ScraperError("fetch_timeout", f"请求超时（>{settings.http_timeout}s）：{url}") from exc
    except httpx.HTTPError as exc:
        raise ScraperError("fetch_failed", f"网络请求失败：{exc}") from exc

    if response.status_code >= 400:
        raise ScraperError("http_error", f"目标返回 HTTP {response.status_code}")
    return response.text


# ---------------------------------------------------------------------------
# ① JSON-LD（schema.org/Recipe）
# ---------------------------------------------------------------------------
def _iter_jsonld_objects(html: str) -> list[Any]:
    """不依赖 HTML 解析库，用正则抠出所有 JSON-LD 块并反序列化。"""
    objects: list[Any] = []
    for block in _JSONLD_SCRIPT_RE.findall(html):
        text = unescape(block).strip()
        if not text:
            continue
        try:
            objects.append(json.loads(text))
        except json.JSONDecodeError:
            # 有些站点在 JSON 里塞了 HTML 注释或多余逗号，做一次宽松清理
            cleaned = re.sub(r"//.*", "", text)
            cleaned = re.sub(r",\s*([}\]])", r"\1", cleaned)
            try:
                objects.append(json.loads(cleaned))
            except json.JSONDecodeError:
                continue
    return objects


def _is_recipe_type(node: dict[str, Any]) -> bool:
    """判断 @type 是否包含 Recipe（容忍 str / list / 带前缀）。"""
    node_type = node.get("@type")
    if isinstance(node_type, str):
        return node_type.split("/")[-1].lower() == "recipe"
    if isinstance(node_type, list):
        return any(isinstance(t, str) and t.split("/")[-1].lower() == "recipe" for t in node_type)
    return False


def _find_recipe_in_jsonld(node: Any) -> dict[str, Any] | None:
    """在 JSON-LD 树中递归查找 Recipe 节点。"""
    if isinstance(node, dict):
        if _is_recipe_type(node):
            return node
        graph = node.get("@graph")
        if graph is not None:
            found = _find_recipe_in_jsonld(graph)
            if found:
                return found
        for value in node.values():
            if isinstance(value, (dict, list)):
                found = _find_recipe_in_jsonld(value)
                if found:
                    return found
    elif isinstance(node, list):
        for item in node:
            found = _find_recipe_in_jsonld(item)
            if found:
                return found
    return None


def extract_jsonld_recipe(html: str) -> dict[str, Any] | None:
    """① 从 JSON-LD 中抽取 Recipe。命中返回原始 dict。"""
    for obj in _iter_jsonld_objects(html):
        recipe = _find_recipe_in_jsonld(obj)
        if recipe:
            return recipe
    return None


# ---------------------------------------------------------------------------
# ② OpenGraph / 微数据（extruct）
# ---------------------------------------------------------------------------
def _og_from_regex(html: str) -> dict[str, Any]:
    """无 extruct 时的 OpenGraph 兜底（纯正则）。"""
    og: dict[str, Any] = {}
    for prop, content in _OG_META_RE.findall(html):
        og[prop.lower()] = unescape(content).strip()
    image = og.get("image")
    return {
        "name": og.get("title") or og.get("site_name"),
        "description": og.get("description"),
        "image": [image] if image else [],
    }


def extract_microdata_recipe(html: str, url: str) -> dict[str, Any] | None:
    """② 用 extruct 抽取微数据 / OpenGraph。extruct 不可用时退回正则 OG。"""
    if not EXTRUCT_AVAILABLE or _extruct is None:
        og = _og_from_regex(html)
        return og if og.get("name") else None

    try:
        data = _extruct.extract(html, base_url=url, syntaxes=["microdata", "opengraph", "json-ld"])
    except Exception:  # noqa: BLE001 - 第三方解析异常不影响整体
        og = _og_from_regex(html)
        return og if og.get("name") else None

    # 微数据里找 Recipe
    for item in data.get("microdata", []) or []:
        recipe = _find_recipe_in_jsonld(item)
        if recipe:
            return recipe
    # 退回 OpenGraph
    og_list = data.get("opengraph", []) or []
    if og_list:
        props = og_list[0].get("properties", {}) or {}
        image = props.get("og:image")
        return {
            "name": props.get("og:title"),
            "description": props.get("og:description"),
            "image": [image] if image else [],
        }
    og = _og_from_regex(html)
    return og if og.get("name") else None


# ---------------------------------------------------------------------------
# ③ 大模型兜底（预留接口，OpenAI 兼容）
# ---------------------------------------------------------------------------
_LLM_SYSTEM_PROMPT = (
    "你是一个菜谱结构化抽取器。请从用户提供的网页正文中抽取菜谱，"
    "只输出 JSON，不要输出任何解释。JSON 结构如下："
    '{"name": "", "description": "", "servings": "", "prepTime": "", "cookTime": "",'
    ' "totalTime": "", "category": "", "cuisine": "",'
    ' "ingredients": ["原样食材行", ...], "instructions": ["步骤1", ...],'
    ' "images": ["https://..."]}。'
    "找不到的字段留空字符串或空数组。"
)


def llm_extract_recipe(html: str, settings: config.Settings | None = None) -> tuple[dict[str, Any] | None, str | None]:
    """③ 大模型兜底。返回 (recipe dict 或 None, 失败说明或 None)。

    通过环境变量配置 OpenAI 兼容端点：
      RECIPE_PARSER_LLM_BASE_URL / RECIPE_PARSER_LLM_API_KEY / RECIPE_PARSER_LLM_MODEL
    未配置时返回 (None, 说明)，不算错误。
    """
    settings = settings or config.get_settings()
    if not settings.llm_enabled:
        return None, "未配置大模型（RECIPE_PARSER_LLM_BASE_URL / _MODEL），已跳过 AI 兜底"

    content = _extract_body_text(html)[:6000]  # 截断，避免超长 + 省 token
    if not content:
        return None, "正文为空，无法进行 AI 兜底"

    endpoint = settings.llm_base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": settings.llm_model,
        "messages": [
            {"role": "system", "content": _LLM_SYSTEM_PROMPT},
            {"role": "user", "content": content},
        ],
        "temperature": 0,
        "response_format": {"type": "json_object"},
    }
    headers = {"Content-Type": "application/json"}
    if settings.llm_api_key:
        headers["Authorization"] = f"Bearer {settings.llm_api_key}"

    try:
        with httpx.Client(timeout=settings.http_timeout) as client:
            response = client.post(endpoint, json=payload, headers=headers)
        if response.status_code >= 400:
            return None, f"大模型返回 HTTP {response.status_code}"
        data = response.json()
        text = data["choices"][0]["message"]["content"]
        return json.loads(text), None
    except (httpx.HTTPError, KeyError, ValueError, json.JSONDecodeError) as exc:
        return None, f"大模型兜底失败：{exc}"


def _extract_body_text(html: str) -> str:
    """提取网页正文文本（去掉 script/style）。优先用 HTML 解析库，否则正则。"""
    text = ""
    if SELECTOLAX_AVAILABLE and _SelectolaxParser is not None:
        try:
            tree = _SelectolaxParser(html)
            for tag in tree.css("script,style,nav,footer,header"):
                tag.decompose()
            node = tree.body
            if node is not None:
                text = node.text(separator="\n")
        except Exception:  # noqa: BLE001
            text = ""
    elif BS4_AVAILABLE and _BeautifulSoup is not None:
        try:
            soup = _BeautifulSoup(html, "html.parser")
            for tag in soup(["script", "style", "nav", "footer", "header"]):
                tag.decompose()
            text = soup.get_text("\n")
        except Exception:  # noqa: BLE001
            text = ""
    if not text:
        text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.IGNORECASE | re.DOTALL)
        text = re.sub(r"<[^>]+>", "\n", text)
        text = unescape(text)
    return _clean_text(text)


# ---------------------------------------------------------------------------
# 清洗（去广告 / 无关段落）
# ---------------------------------------------------------------------------
def _clean_text(text: str) -> str:
    """逐行清洗：去空白行、去广告/无关段落、去重。"""
    seen: set[str] = set()
    lines: list[str] = []
    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if any(keyword.lower() in line.lower() for keyword in _AD_KEYWORDS):
            continue
        if line in seen:
            continue
        seen.add(line)
        lines.append(line)
    return "\n".join(lines)


def _clean_description(text: str) -> str | None:
    """按句清洗描述：只丢掉含广告词的句子，保留其余正文。"""
    if not text:
        return None
    segments = re.split(r"(?<=[。！？!?；;])\s*", text)
    kept = [
        seg.strip()
        for seg in segments
        if seg.strip() and not any(keyword.lower() in seg.lower() for keyword in _AD_KEYWORDS)
    ]
    return " ".join(kept).strip() or None


# ---------------------------------------------------------------------------
# 字段规范化
# ---------------------------------------------------------------------------
def _as_text(value: Any) -> str | None:
    """把 str / list / dict（含 @id、name）统一成字符串。"""
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, list):
        parts = [_as_text(v) for v in value]
        joined = ", ".join(p for p in parts if p)
        return joined or None
    if isinstance(value, dict):
        return _as_text(value.get("name") or value.get("text") or value.get("@id") or value.get("value"))
    return str(value)


def _as_list(value: Any) -> list[str]:
    """把字段统一成字符串列表。"""
    if value is None:
        return []
    if isinstance(value, list):
        result: list[str] = []
        for item in value:
            result.extend(_as_list(item))
        return result
    if isinstance(value, dict):
        # HowToStep / HowToSection / ImageObject
        for key in ("text", "name", "itemListElement", "url"):
            if key in value:
                return _as_list(value[key])
        return []
    return [str(value).strip()] if str(value).strip() else []


def _format_duration(value: Any) -> str | None:
    """ISO 8601 时长（PT1H30M）转中文可读（1小时30分）。"""
    text = _as_text(value)
    if not text:
        return None
    match = re.match(
        r"^P(?:(?P<d>\d+)D)?T?(?:(?P<h>\d+)H)?(?:(?P<m>\d+)M)?(?:(?P<s>\d+)S)?$",
        text.strip(),
        re.IGNORECASE,
    )
    if not match:
        return text  # 已是可读文本，原样返回
    parts: list[str] = []
    if match.group("d"):
        parts.append(f"{int(match.group('d'))}天")
    if match.group("h"):
        parts.append(f"{int(match.group('h'))}小时")
    if match.group("m"):
        parts.append(f"{int(match.group('m'))}分")
    if match.group("s") and not parts:
        parts.append(f"{int(match.group('s'))}秒")
    return "".join(parts) or None


def _extract_nutrition(node: Any) -> NutritionFacts | None:
    """从 schema.org NutritionInformation 抽取营养字段。"""
    if not isinstance(node, dict):
        return None
    facts = NutritionFacts(
        calories=_to_float(node.get("calories")),
        protein_content=_to_float(node.get("proteinContent")),
        fat_content=_to_float(node.get("fatContent")),
        carbohydrate_content=_to_float(node.get("carbohydrateContent")),
        fiber_content=_to_float(node.get("fiberContent")),
        sugar_content=_to_float(node.get("sugarContent")),
        sodium_content=_to_float(node.get("sodiumContent")),
        cholesterol_content=_to_float(node.get("cholesterolContent")),
    )
    if all(v is None for v in facts.model_dump().values()):
        return None
    return facts


def _to_float(value: Any) -> float | None:
    """从「520 kcal」这类字符串里抠出数字。"""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    match = re.search(r"-?\d+(?:\.\d+)?", str(value))
    return float(match.group(0)) if match else None


def _extract_images(node: dict[str, Any]) -> list[str]:
    """抽取图片 URL 列表（兼容 str / list / ImageObject）。"""
    image = node.get("image") or node.get("thumbnailUrl")
    urls = _as_list(image)
    return [u for u in urls if isinstance(u, str) and u.startswith("http")]


def normalize_recipe(raw: dict[str, Any], settings: config.Settings) -> ScrapeResponse:
    """把不同来源的原始 dict 统一成 ScrapeResponse（食材结构化在此完成）。"""
    ingredients_raw = (
        raw.get("ingredients")          # LLM 兜底输出
        or raw.get("recipeIngredient")  # schema.org
        or raw.get("recipeIngredients")
        or []
    )
    if isinstance(ingredients_raw, str):
        ingredients_raw = [line for line in ingredients_raw.splitlines() if line.strip()]

    ingredients: list[IngredientParsed] = []
    for line in _as_list(ingredients_raw):
        parsed, _engine = parse_ingredient(line)
        ingredients.append(parsed)

    steps_raw = raw.get("instructions") or raw.get("recipeInstructions") or []
    steps = [s for s in _as_list(steps_raw) if s]

    return ScrapeResponse(
        source_url=raw.get("_source_url", ""),
        method=raw.get("_method", "none"),
        name=_as_text(raw.get("name")),
        description=_as_text(raw.get("description")),
        servings=_as_text(raw.get("servings") or raw.get("recipeYield")),
        prep_time=_format_duration(raw.get("prepTime")),
        cook_time=_format_duration(raw.get("cookTime")),
        total_time=_format_duration(raw.get("totalTime")),
        category=_as_text(raw.get("category") or raw.get("recipeCategory")),
        cuisine=_as_text(raw.get("cuisine") or raw.get("recipeCuisine")),
        ingredients=ingredients,
        steps=steps,
        images=[ScrapedImage(source_url=u) for u in _extract_images(raw)],
        nutrition=_extract_nutrition(raw.get("nutrition")),
        raw=raw,
    )


# ---------------------------------------------------------------------------
# 图片下载本地化（失败不阻断）
# ---------------------------------------------------------------------------
def download_images(
    urls: list[str], settings: config.Settings | None = None, referer: str | None = None
) -> list[ScrapedImage]:
    """把图片下载到 UPLOAD_DIR/recipes，返回每条的成功/失败结果。"""
    settings = settings or config.get_settings()
    target_dir = os.path.join(settings.upload_dir, "recipes")
    results: list[ScrapedImage] = []

    for url in urls:
        try:
            os.makedirs(target_dir, exist_ok=True)
            with httpx.Client(timeout=settings.http_timeout, follow_redirects=True) as client:
                response = client.get(url, headers=_headers(settings, referer=referer))
            response.raise_for_status()
            if len(response.content) > _MAX_IMAGE_BYTES:
                raise ValueError(f"图片超过 {_MAX_IMAGE_BYTES // 1024 // 1024}MB 上限")
            ext = _guess_extension(url, response.headers.get("content-type", ""))
            name = hashlib.sha1(url.encode("utf-8")).hexdigest()[:16] + ext
            abs_path = os.path.join(target_dir, name)
            with open(abs_path, "wb") as handle:
                handle.write(response.content)
            # 返回相对 UPLOAD_DIR 的路径，便于主应用拼 URL
            rel_path = os.path.join("recipes", name).replace("\\", "/")
            results.append(ScrapedImage(source_url=url, local_path=rel_path))
        except Exception as exc:  # noqa: BLE001 - 单图失败不影响其它
            results.append(ScrapedImage(source_url=url, error=str(exc)))
    return results


def _guess_extension(url: str, content_type: str) -> str:
    """根据 Content-Type / URL 猜扩展名。"""
    mapping = {
        "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/png": ".png",
        "image/webp": ".webp", "image/gif": ".gif", "image/avif": ".avif",
    }
    for key, ext in mapping.items():
        if key in content_type.lower():
            return ext
    path = urlparse(url).path
    _root, ext = os.path.splitext(path)
    if ext.lower() in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}:
        return ".jpg" if ext.lower() == ".jpeg" else ext.lower()
    return ".jpg"


# ---------------------------------------------------------------------------
# 编排：抓取降级链
# ---------------------------------------------------------------------------
def scrape(request: ScrapeRequest, settings: config.Settings | None = None) -> ScrapeResponse:
    """执行完整抓取链，返回 ScrapeResponse（永不抛网络异常，只记 warning）。"""
    settings = settings or config.get_settings()
    url = _validate_url(request.url)
    warnings: list[str] = []

    html = fetch_html(url, settings)

    raw: dict[str, Any] | None = None
    method = "none"

    # ① JSON-LD
    raw = extract_jsonld_recipe(html)
    if raw:
        method = "json-ld"
    else:
        warnings.append("① JSON-LD 未命中（@type: Recipe），降级到微数据/OpenGraph")

        # ② 微数据 / OpenGraph
        raw = extract_microdata_recipe(html, url)
        if raw:
            method = "microdata"
        else:
            warnings.append("② 微数据/OpenGraph 未命中，尝试大模型兜底")

            # ③ 大模型兜底
            if request.use_llm_fallback:
                llm_raw, llm_warning = llm_extract_recipe(html, settings)
                if llm_raw:
                    raw = llm_raw
                    method = "llm"
                elif llm_warning:
                    warnings.append(f"③ {llm_warning}")
            else:
                warnings.append("③ 已跳过 AI 兜底（use_llm_fallback=false）")

    if not raw:
        warnings.append("未能从页面抽取到菜谱结构，请人工补录")
        raw = {"name": None, "_source_url": url, "_method": "none"}
    else:
        raw["_source_url"] = url
        raw["_method"] = method

    response = normalize_recipe(raw, settings)

    # 清洗描述里的广告段落
    if response.description:
        response.description = _clean_description(response.description)

    # 图片下载本地化
    image_urls = [img.source_url for img in response.images]
    if image_urls and request.download_images:
        response.images = download_images(image_urls, settings, referer=url)
    response.warnings = warnings
    return response
