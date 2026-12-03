"""环境变量配置。

设计原则：全部通过 ``os.getenv`` 读取，缺失时给出安全的默认值，
绝不因为「没配某个 Key」而在导入阶段抛异常——只影响对应能力的可用性，
并在 ``/health`` 里如实报告（规格 §4.5、§10.3：密钥只走环境变量）。
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def _env(*names: str, default: str = "") -> str:
    """按给定名称顺序读取环境变量，返回第一个非空的（去首尾空白）。"""
    for name in names:
        value = os.getenv(name)
        if value is not None and value.strip() != "":
            return value.strip()
    return default


def _env_bool(name: str, default: bool = False) -> bool:
    """读取布尔型环境变量，接受 1/true/yes/on（大写不敏感）。"""
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on", "y"}


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw.strip())
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    """sidecar 运行时配置。"""

    # ---- 鉴权（规格：简单 Bearer Token；为空则跳过校验，方便本地开发）----
    token: str = field(default_factory=lambda: _env("RECIPE_PARSER_TOKEN"))

    # ---- 服务监听 ----
    host: str = field(default_factory=lambda: _env("RECIPE_PARSER_HOST", default="0.0.0.0"))
    port: int = field(default_factory=lambda: _env_int("RECIPE_PARSER_PORT", 8000))
    log_level: str = field(default_factory=lambda: _env("RECIPE_PARSER_LOG_LEVEL", default="info"))

    # ---- 出网通用设置（无外网时不能崩：统一 10s 超时）----
    http_timeout: float = field(default_factory=lambda: float(_env("RECIPE_PARSER_HTTP_TIMEOUT", default="10")))

    # ---- 浏览器指纹伪装（防反爬，规格 §4.6 ①）----
    user_agent: str = field(
        default_factory=lambda: _env(
            "RECIPE_PARSER_USER_AGENT",
            default=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
            ),
        )
    )

    # ---- 图片本地化目录（规格 §10.1 决策 #2：本地磁盘）----
    upload_dir: str = field(default_factory=lambda: _env("UPLOAD_DIR", default="./uploads"))

    # ---- 大模型兜底（预留接口，OpenAI 兼容协议；规格 §4.6 ③）----
    llm_base_url: str = field(
        default_factory=lambda: _env("RECIPE_PARSER_LLM_BASE_URL", "LLM_BASE_URL", "AI_DEFAULT_CHAT_BASE_URL")
    )
    llm_api_key: str = field(default_factory=lambda: _env("RECIPE_PARSER_LLM_API_KEY", "LLM_API_KEY"))
    llm_model: str = field(default_factory=lambda: _env("RECIPE_PARSER_LLM_MODEL", "LLM_MODEL", default="gpt-4o-mini"))

    # ---- USDA FoodData Central ----
    usda_api_key: str = field(default_factory=lambda: _env("USDA_FDC_API_KEY"))
    # 未配 Key 时是否允许退回官方 DEMO_KEY（限速严格，仅供演示）
    usda_allow_demo_key: bool = field(default_factory=lambda: _env_bool("USDA_FDC_ALLOW_DEMO_KEY", True))
    usda_base_url: str = field(
        default_factory=lambda: _env("USDA_FDC_BASE_URL", default="https://api.nal.usda.gov/fdc/v1")
    )

    # ---- Open Food Facts（公开端点，无需 Key，只需合法 UA）----
    off_base_url: str = field(
        default_factory=lambda: _env("OFF_BASE_URL", default="https://world.openfoodfacts.org")
    )
    off_user_agent: str = field(
        default_factory=lambda: _env("OFF_USER_AGENT", default="ai-sports-health/0.1 (recipe-parser sidecar)")
    )

    @property
    def auth_enabled(self) -> bool:
        """是否启用 Bearer 鉴权（Token 非空才启用）。"""
        return bool(self.token)

    @property
    def llm_enabled(self) -> bool:
        """大模型兜底是否可用（base_url 与 model 都配了才算）。"""
        return bool(self.llm_base_url and self.llm_model)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """进程内单例配置（lru_cache 保证只构造一次）。"""
    return Settings()
