"""Shared sync/async helper functions for agent_chat routes."""

import sys
from typing import Any, Dict, List, Optional

from fastapi import Request

from api.auth.quota import _consume_api_quota_sync
from api.auth.system_config import _get_system_config_value_sync
from config.load import get_int

from .upstream import (
    _build_agent_system_prompt,
    _extract_client_ip,
    _try_get_location_from_ip_async,
)


def _routes():
    return sys.modules["api.agent_chat.routes"]


def _get_agent_tokens_per_unit() -> int:
    """实时从 system_config 读取 Agent 每额度对应 token 数（管理员 L2 配置），无记录时回退到 env/catalog 默认。"""
    try:
        raw = _get_system_config_value_sync("agent_tokens_per_unit", "")
        if raw:
            value = int(raw)
            if value > 0:
                return value
    except Exception:
        pass
    return get_int("AGENT_TOKENS_PER_UNIT")


def _load_chat_config_bundle_sync(
    username: str,
    role: str,
    quota_subject: str,
) -> tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """单次线程池切换读取 /chat/config 所需的 runtime / quota / provider。"""
    r = _routes()
    runtime = r._resolve_effective_agent_runtime_sync(username)
    quota = r.get_user_quota_snapshot_sync(username, role, quota_subject)
    provider = r._get_agent_provider_config_sync()
    return runtime, quota, provider


def _load_user_config_bundle_sync(
    username: str,
) -> tuple[Dict[str, Any], Optional[Dict[str, Any]], Dict[str, Any]]:
    """单次线程池切换读取 /user-config 所需的三份数据（保留模块级引用以便单测 monkeypatch）。"""
    r = _routes()
    runtime = r._resolve_effective_agent_runtime_sync(username)
    user_cfg = r._read_agent_user_config_row_sync(username)
    provider = r._get_agent_provider_config_sync()
    return runtime, user_cfg, provider


def _load_completions_context_sync(
    username: str,
    role: str,
    quota_subject: str,
) -> tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """单次线程池切换完成配额预检 + runtime 解析（配额耗尽时不查 runtime）。"""
    r = _routes()
    quota_snapshot = r.get_user_quota_snapshot_sync(username, role, quota_subject)
    if quota_snapshot["remaining"] is not None and quota_snapshot["remaining"] <= 0:
        return quota_snapshot, None
    runtime = r._resolve_effective_agent_runtime_sync(username)
    return quota_snapshot, runtime


def _consume_agent_quota_sync(
    username: str,
    role: str,
    quota_subject: str,
    usage: Optional[Dict[str, Any]],
) -> tuple[int, Dict[str, Any]]:
    """单次线程池切换完成 tokens_per_unit 读取与按 usage 折算扣费。"""
    tokens_per_unit = _get_agent_tokens_per_unit()
    total_tokens = int(usage.get("total_tokens", 0) if isinstance(usage, dict) else 0)
    agent_cost = max(1, (total_tokens + tokens_per_unit - 1) // tokens_per_unit)
    quota_after = _consume_api_quota_sync(
        username, role, quota_subject, cost=agent_cost, action="agent", cap_on_exceed=True,
    )
    return agent_cost, quota_after


async def _resolve_location_context(raw_location: Optional[str], request: Request) -> str:
    location_context = str(raw_location or "").strip()
    if location_context:
        return location_context
    client_ip = _extract_client_ip(request)
    ip_location = await _try_get_location_from_ip_async(client_ip, request)
    return ip_location or ""


def _build_chat_messages(
    base_prompt: str,
    location_context: str,
    map_context: Any,
    history_items: List[Dict[str, Any]],
    user_message: str,
) -> List[Dict[str, Any]]:
    system_prompt = _build_agent_system_prompt(base_prompt, location_context, map_context)
    request_messages: List[Dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    request_messages.extend(history_items)
    request_messages.append({"role": "user", "content": str(user_message or "").strip()})
    return request_messages


def _append_ttft_param(request_params: str, ttft_ms: Optional[float]) -> str:
    """将首字耗时 ttft_ms 安全写入调用日志 JSON（失败时原样回退）。"""
    if ttft_ms is None:
        return request_params
    try:
        import json

        params_obj = json.loads(request_params)
        params_obj["ttft_ms"] = ttft_ms
        return json.dumps(params_obj, ensure_ascii=False)
    except Exception:
        return request_params
