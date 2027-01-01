"""
Agent Chat route facade & registration entry.

保持单一顶层 router / admin_router（规避 FastAPI 0.165 嵌套 include_router 丢前缀）
与共享 _BACKGROUND_TASKS 集合，并承载全部可被单测 monkeypatch 的模块级依赖符号。
"""

import asyncio
from typing import Any

from fastapi import APIRouter

from api.auth.quota import get_user_quota_snapshot_sync

from .db import (
    _get_agent_provider_config_sync,
    _get_default_ai_config_sync,
    _read_agent_user_config_row_sync,
    _resolve_effective_agent_runtime_sync,
    _upsert_agent_user_config_sync,
)
from .upstream import (
    _call_upstream_chat,
    _call_upstream_models_with_key_candidates,
    _iter_upstream_chat_events,
    _record_agent_call_safe,
)
from .routes_chat import (
    agent_chat_completions,
    agent_chat_completions_stream,
    agent_chat_default_proxy,
    agent_chat_default_proxy_stream,
    agent_chat_proxy,
    agent_chat_proxy_stream,
    register_chat_routes,
)
from .routes_config import (
    admin_get_agent_config,
    admin_get_default_ai_config,
    admin_update_agent_config,
    admin_update_default_ai_config,
    get_agent_chat_config,
    get_agent_user_config,
    get_default_ai_config,
    register_admin_routes,
    register_config_routes,
    update_agent_user_config,
)
from .routes_helpers import (
    _append_ttft_param,
    _build_chat_messages,
    _consume_agent_quota_sync,
    _get_agent_tokens_per_unit,
    _load_chat_config_bundle_sync,
    _load_completions_context_sync,
    _load_user_config_bundle_sync,
    _resolve_location_context,
)
from .routes_models import (
    UpdateUserModelPreferenceRequest,
    _cache_models_async,
    _save_user_model_preference_sync,
    get_available_models,
    register_model_routes,
    update_user_model_preference,
)

router = APIRouter(prefix="/api/agent", tags=["agent-chat"])
admin_router = APIRouter(prefix="/api/admin/agent", tags=["agent-chat-admin"])
# 持有后台缓存任务强引用，避免任务在完成前被垃圾回收
_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()


async def drain_agent_background_tasks(timeout: float = 3.0) -> None:
    """优雅等待 Agent 后台审计/缓存任务完成，避免停机丢统计。"""
    pending = [t for t in _BACKGROUND_TASKS if not t.done()]
    if not pending:
        return
    _done, not_done = await asyncio.wait(pending, timeout=timeout)
    for task in not_done:
        task.cancel()
    if not_done:
        await asyncio.gather(*not_done, return_exceptions=True)

register_config_routes(router)
register_admin_routes(admin_router)
register_chat_routes(router)
register_model_routes(router)

__all__ = [
    "router",
    "admin_router",
    "_BACKGROUND_TASKS",
    "drain_agent_background_tasks",
    "UpdateUserModelPreferenceRequest",
    "get_user_quota_snapshot_sync",
    "_get_agent_provider_config_sync",
    "_get_default_ai_config_sync",
    "_read_agent_user_config_row_sync",
    "_resolve_effective_agent_runtime_sync",
    "_upsert_agent_user_config_sync",
    "_call_upstream_chat",
    "_call_upstream_models_with_key_candidates",
    "_iter_upstream_chat_events",
    "_record_agent_call_safe",
    "_get_agent_tokens_per_unit",
    "_load_chat_config_bundle_sync",
    "_load_user_config_bundle_sync",
    "_load_completions_context_sync",
    "_consume_agent_quota_sync",
    "_resolve_location_context",
    "_build_chat_messages",
    "_cache_models_async",
    "_save_user_model_preference_sync",
    "get_agent_chat_config",
    "agent_chat_completions",
    "agent_chat_completions_stream",
    "agent_chat_default_proxy",
    "agent_chat_default_proxy_stream",
    "agent_chat_proxy",
    "agent_chat_proxy_stream",
    "admin_get_agent_config",
    "admin_update_agent_config",
    "admin_get_default_ai_config",
    "admin_update_default_ai_config",
    "get_default_ai_config",
    "get_agent_user_config",
    "update_agent_user_config",
    "get_available_models",
    "update_user_model_preference",
]
