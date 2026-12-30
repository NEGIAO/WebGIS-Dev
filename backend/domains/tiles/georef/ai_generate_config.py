# -*- coding: utf-8 -*-
"""AI 影像重建平台级生图 API 的 L2 运行时配置（存入 system_config 表）。

约定：
- 与 default_ai_* 保持一致，管理员在后台配置平台生图 API，普通/游客调用公开接口时
  仅返回 `is_configured / model / protocol / api_host`，绝不暴露 `api_key` 或完整路径。
- `extra_body` 必须是合法 JSON 对象且 UTF-8 长度 ≤ 16 KB。
"""

from __future__ import annotations

import json
from typing import Any, Dict
from urllib.parse import urlparse

from api.auth.system_config import (
    _get_system_config_value_sync,
    _set_system_config_value_sync,
)
from config import get_int

CONFIG_KEY_URL = "georef_image_api_url"
CONFIG_KEY_API_KEY = "georef_image_api_key"
CONFIG_KEY_MODEL = "georef_image_api_model"
CONFIG_KEY_PROTOCOL = "georef_image_api_protocol"
CONFIG_KEY_EXTRA_BODY = "georef_image_api_extra_body"
CONFIG_KEY_QUOTA_COST = "georef_ai_quota_cost"

DEFAULT_QUOTA_COST = 10
MIN_QUOTA_COST = 1
MAX_QUOTA_COST = 1000

SUPPORTED_PROTOCOLS = (
    "auto",
    "openai_edits",
    "openai_chat",
    "openai_generations",
    "gemini",
    "generic_multipart",
)

MAX_EXTRA_BODY_BYTES = 16 * 1024
MAX_API_URL_LENGTH = 500
MAX_MODEL_LENGTH = 160
MAX_API_KEY_LENGTH = 5000


def normalize_protocol(value: Any) -> str:
    """归一协议标识，未知取值抛 ValueError。"""
    text = str(value or "auto").strip().lower() or "auto"
    if text not in SUPPORTED_PROTOCOLS:
        raise ValueError(
            f"不支持的生图协议：{text}，可选：{', '.join(SUPPORTED_PROTOCOLS)}"
        )
    return text


def parse_extra_body_json(raw: Any) -> Dict[str, Any]:
    """严格解析 extra_body 为 dict（空值返回 {}；非法 JSON 或非对象抛 ValueError）。"""
    if raw is None:
        return {}
    if isinstance(raw, dict):
        encoded = json.dumps(raw, ensure_ascii=False)
        if len(encoded.encode("utf-8")) > MAX_EXTRA_BODY_BYTES:
            raise ValueError("extra_body 超过 16 KB 上限")
        return dict(raw)
    text = str(raw).strip()
    if not text:
        return {}
    if len(text.encode("utf-8")) > MAX_EXTRA_BODY_BYTES:
        raise ValueError("extra_body 超过 16 KB 上限")
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("extra_body 不是合法的 JSON 对象") from exc
    if not isinstance(parsed, dict):
        raise ValueError("extra_body 必须是 JSON 对象（例如 {\"quality\":\"high\"}）")
    return parsed


def _extract_api_host(api_url: str) -> str:
    text = str(api_url or "").strip()
    if not text:
        return ""
    try:
        parsed = urlparse(text if "//" in text else f"https://{text}")
        return (parsed.hostname or "").strip().lower()
    except ValueError:
        return ""


def get_georef_ai_quota_cost_sync() -> int:
    """读取平台生图 API 每次调用消耗的 API 额度（优先 L2 system_config，回退 env/catalog 默认）。"""
    raw = _get_system_config_value_sync(CONFIG_KEY_QUOTA_COST, "").strip()
    if raw:
        try:
            parsed = int(raw)
            return max(MIN_QUOTA_COST, min(MAX_QUOTA_COST, parsed))
        except ValueError:
            pass
    return get_int("GEOREF_AI_QUOTA_COST", 10, minimum=MIN_QUOTA_COST, maximum=MAX_QUOTA_COST)


def get_platform_image_gen_config_sync() -> Dict[str, Any]:
    """管理员视角/服务端调用视角读取完整 L2 配置。"""
    api_url = _get_system_config_value_sync(CONFIG_KEY_URL, "").strip()
    api_key = _get_system_config_value_sync(CONFIG_KEY_API_KEY, "").strip()
    model = _get_system_config_value_sync(CONFIG_KEY_MODEL, "").strip()
    raw_protocol = _get_system_config_value_sync(CONFIG_KEY_PROTOCOL, "auto").strip()
    raw_extra = _get_system_config_value_sync(CONFIG_KEY_EXTRA_BODY, "").strip()

    try:
        protocol = normalize_protocol(raw_protocol)
    except ValueError:
        protocol = "auto"

    try:
        extra_body = parse_extra_body_json(raw_extra)
    except ValueError:
        extra_body = {}

    return {
        "api_url": api_url,
        "api_key": api_key,
        "model": model,
        "protocol": protocol,
        "extra_body": extra_body,
        "quota_cost": get_georef_ai_quota_cost_sync(),
        "is_configured": bool(api_url and api_key),
    }


def get_public_platform_image_gen_config_sync() -> Dict[str, Any]:
    """公开只读视角：绝不返回 api_key 或完整 URL 路径/查询串。"""
    cfg = get_platform_image_gen_config_sync()
    return {
        "is_configured": bool(cfg["is_configured"]),
        "model": cfg["model"],
        "protocol": cfg["protocol"],
        "api_host": _extract_api_host(cfg["api_url"]) if cfg["is_configured"] else "",
        "quota_cost": int(cfg["quota_cost"]),
    }


def set_platform_image_gen_config_sync(updates: Dict[str, Any]) -> Dict[str, Any]:
    """保存平台级生图 API L2 配置并返回更新后的完整快照。"""
    if "api_url" in updates and updates["api_url"] is not None:
        api_url = str(updates["api_url"]).strip()[:MAX_API_URL_LENGTH]
        _set_system_config_value_sync(CONFIG_KEY_URL, api_url)

    if updates.get("clear_api_key"):
        _set_system_config_value_sync(CONFIG_KEY_API_KEY, "")
    elif "api_key" in updates and updates["api_key"] is not None:
        api_key = str(updates["api_key"]).strip()[:MAX_API_KEY_LENGTH]
        _set_system_config_value_sync(CONFIG_KEY_API_KEY, api_key)

    if "model" in updates and updates["model"] is not None:
        model = str(updates["model"]).strip()[:MAX_MODEL_LENGTH]
        _set_system_config_value_sync(CONFIG_KEY_MODEL, model)

    if "protocol" in updates and updates["protocol"] is not None:
        protocol = normalize_protocol(updates["protocol"])
        _set_system_config_value_sync(CONFIG_KEY_PROTOCOL, protocol)

    if "extra_body" in updates and updates["extra_body"] is not None:
        parsed_extra = parse_extra_body_json(updates["extra_body"])
        encoded = json.dumps(parsed_extra, ensure_ascii=False) if parsed_extra else ""
        _set_system_config_value_sync(CONFIG_KEY_EXTRA_BODY, encoded)

    if "quota_cost" in updates and updates["quota_cost"] is not None:
        try:
            cost = int(updates["quota_cost"])
        except (TypeError, ValueError) as exc:
            raise ValueError(f"quota_cost 必须是 {MIN_QUOTA_COST}..{MAX_QUOTA_COST} 的整数") from exc
        if cost < MIN_QUOTA_COST or cost > MAX_QUOTA_COST:
            raise ValueError(f"quota_cost 必须在 {MIN_QUOTA_COST}..{MAX_QUOTA_COST} 范围内")
        _set_system_config_value_sync(CONFIG_KEY_QUOTA_COST, str(cost))

    return get_platform_image_gen_config_sync()
