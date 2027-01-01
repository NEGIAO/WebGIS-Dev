"""Platform, admin, default AI, and personal user configuration endpoints."""

import asyncio
import sys
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, status

from api.auth import (
    normalize_role,
    require_admin,
    require_api_access_or_guest_noconsume,
    resolve_quota_subject,
)

from .constants import (
    DEFAULT_AGENT_EXTRA_BODY,
    DEFAULT_AGENT_MAX_TOKENS,
    DEFAULT_AGENT_TEMPERATURE,
    DEFAULT_AGENT_TIMEOUT_SECONDS,
    DEFAULT_AGENT_TOP_P,
)
from .db import (
    _get_agent_key_status_sync,
    _safe_parse_extra_body,
    _set_agent_provider_config_sync,
    _set_default_ai_config_sync,
)
from .schemas import (
    AgentConfigUpdateRequest,
    AgentUserConfigUpdateRequest,
    DefaultAIConfigUpdateRequest,
)
from .upstream import normalize_stream_mode
from .utils import _model_dump_compat, _validate_override_base_url_async


def _routes():
    return sys.modules["api.agent_chat.routes"]


async def get_agent_chat_config(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """获取当前登录用户的 Agent 服务状态、模型和当日配额快照。"""
    r = _routes()
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    runtime, quota, provider = await asyncio.to_thread(
        r._load_chat_config_bundle_sync, username, role, quota_subject,
    )

    return {
        "status": "success",
        "data": {
            "service_ready": bool(runtime.get("api_key")) and bool(runtime.get("base_url")) and bool(runtime.get("model")),
            "model": str(runtime.get("model") or ""),
            "model_source": str(runtime.get("model_source") or "missing"),
            "model_locked": bool(runtime.get("model_locked")),
            "available_models": runtime.get("available_models") if isinstance(runtime.get("available_models"), list) else [],
            "quota": quota,
            "key_status": {
                "is_set": bool(str(runtime.get("api_key") or "").strip()),
                "source": str(runtime.get("api_key_source") or "missing"),
                "has_personal_key": bool(runtime.get("has_personal_key")),
            },
            "provider": {
                "base_url": str(runtime.get("base_url") or ""),
                "timeout_seconds": int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS),
                "max_tokens": int(runtime.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS),
                "temperature": float(runtime.get("temperature")) if runtime.get("temperature") is not None else DEFAULT_AGENT_TEMPERATURE,
                "top_p": float(runtime.get("top_p")) if runtime.get("top_p") is not None else DEFAULT_AGENT_TOP_P,
                "extra_body": runtime.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY,
                "stream_mode": normalize_stream_mode(provider.get("stream_mode")),
            },
        },
    }


async def admin_get_agent_config(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员读取平台级 Agent 配置、密钥状态和配额策略。"""
    r = _routes()
    config = await asyncio.to_thread(r._get_agent_provider_config_sync)
    key_status = await asyncio.to_thread(_get_agent_key_status_sync)

    return {
        "status": "success",
        "data": {
            "provider": config,
            "key_status": key_status,
        },
    }


async def admin_update_agent_config(
    payload: AgentConfigUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员更新平台级 Agent 默认配置。"""
    updates = _model_dump_compat(payload, exclude_none=True, exclude_unset=True)

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No agent config fields provided.",
        )

    saved = await asyncio.to_thread(_set_agent_provider_config_sync, updates)

    return {
        "status": "success",
        "message": "Agent config updated.",
        "data": {
            "provider": saved,
        },
    }


async def admin_get_default_ai_config(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员读取默认 AI 专属配置（含 api_key 完整值）。"""
    r = _routes()
    config = await asyncio.to_thread(r._get_default_ai_config_sync)

    return {
        "status": "success",
        "data": {
            "api_key": config.get("api_key", ""),
            "base_url": config.get("base_url", ""),
            "model": config.get("model", ""),
            "timeout_seconds": config.get("timeout_seconds"),
            "max_tokens": config.get("max_tokens"),
            "extra_body": config.get("extra_body") or {},
            "is_configured": bool(config.get("is_configured")),
        },
    }


async def admin_update_default_ai_config(
    payload: DefaultAIConfigUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员更新默认 AI 专属配置（base_url / model / api_key）。"""
    updates = _model_dump_compat(payload, exclude_none=True, exclude_unset=True)

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No default AI config fields provided. Please set api_key, base_url, or model.",
        )

    saved = await asyncio.to_thread(_set_default_ai_config_sync, updates)

    return {
        "status": "success",
        "message": "Default AI config updated.",
        "data": {
            "base_url": saved.get("base_url", ""),
            "model": saved.get("model", ""),
            "timeout_seconds": saved.get("timeout_seconds"),
            "max_tokens": saved.get("max_tokens"),
            "extra_body": saved.get("extra_body") or {},
            "is_configured": bool(saved.get("is_configured")),
        },
    }


async def get_default_ai_config() -> Dict[str, Any]:
    """公开端点：获取默认 AI 配置（不含 api_key，仅供前端展示和构建代理请求）。"""
    r = _routes()
    config = await asyncio.to_thread(r._get_default_ai_config_sync)

    return {
        "status": "success",
        "data": {
            "base_url": config.get("base_url", ""),
            "model": config.get("model", ""),
            "timeout_seconds": config.get("timeout_seconds"),
            "max_tokens": config.get("max_tokens"),
            "is_configured": bool(config.get("is_configured")),
        },
    }


async def get_agent_user_config(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """读取当前用户的 Agent 配置（个人覆盖 + 生效结果）。"""
    r = _routes()
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)

    runtime, user_cfg, provider = await asyncio.to_thread(r._load_user_config_bundle_sync, username)

    return {
        "status": "success",
        "data": {
            "username": username,
            "role": role,
            "has_personal_key": bool(runtime.get("has_personal_key")),
            "effective": {
                "base_url": str(runtime.get("base_url") or ""),
                "model": str(runtime.get("model") or ""),
                "model_source": str(runtime.get("model_source") or "missing"),
                "model_locked": bool(runtime.get("model_locked")),
                "available_models": runtime.get("available_models") if isinstance(runtime.get("available_models"), list) else [],
                "timeout_seconds": int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS),
                "max_tokens": int(runtime.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS),
                "temperature": float(runtime.get("temperature")) if runtime.get("temperature") is not None else DEFAULT_AGENT_TEMPERATURE,
                "top_p": float(runtime.get("top_p")) if runtime.get("top_p") is not None else DEFAULT_AGENT_TOP_P,
                "extra_body": runtime.get("extra_body"),
                "api_key_source": str(runtime.get("api_key_source") or "missing"),
            },
            "personal": {
                "base_url": str((user_cfg or {}).get("base_url") or ""),
                "model": str((user_cfg or {}).get("model") or ""),
                "system_prompt": str((user_cfg or {}).get("system_prompt") or ""),
                "timeout_seconds": (user_cfg or {}).get("timeout_seconds"),
                "max_tokens": (user_cfg or {}).get("max_tokens"),
                "temperature": (user_cfg or {}).get("temperature"),
                "top_p": (user_cfg or {}).get("top_p"),
                "extra_body": _safe_parse_extra_body((user_cfg or {}).get("extra_body")),
            },
            "default_provider": provider,
        },
    }


async def update_agent_user_config(
    payload: AgentUserConfigUpdateRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """更新当前用户或游客的个人 Agent 配置（支持游客与登录账号）。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "SESSION_EXPIRED", "message": "登录状态异常，请重新登录"},
        )
    updates = _model_dump_compat(payload, exclude_unset=True)

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No user agent config fields provided.",
        )

    pending_base_url = str(updates.get("base_url") or "").strip()
    if pending_base_url:
        pending_api_key = str(updates.get("api_key") or "").strip()
        if not pending_api_key and not bool(updates.get("clear_personal_key")):
            existing_row = await asyncio.to_thread(r._read_agent_user_config_row_sync, username) or {}
            pending_api_key = str(existing_row.get("api_key") or "").strip()
        await _validate_override_base_url_async(pending_base_url, has_override_key=bool(pending_api_key))

    saved = await asyncio.to_thread(r._upsert_agent_user_config_sync, username, updates, username)
    runtime = await asyncio.to_thread(r._resolve_effective_agent_runtime_sync, username)

    return {
        "status": "success",
        "message": "User agent config updated.",
        "data": {
            "saved": saved,
            "effective": {
                "base_url": str(runtime.get("base_url") or ""),
                "model": str(runtime.get("model") or ""),
                "model_source": str(runtime.get("model_source") or "missing"),
                "model_locked": bool(runtime.get("model_locked")),
                "available_models": runtime.get("available_models") if isinstance(runtime.get("available_models"), list) else [],
                "timeout_seconds": int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS),
                "max_tokens": int(runtime.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS),
                "temperature": float(runtime.get("temperature")) if runtime.get("temperature") is not None else DEFAULT_AGENT_TEMPERATURE,
                "top_p": float(runtime.get("top_p")) if runtime.get("top_p") is not None else DEFAULT_AGENT_TOP_P,
                "extra_body": runtime.get("extra_body"),
                "api_key_source": str(runtime.get("api_key_source") or "missing"),
            },
        },
    }


def register_config_routes(router: APIRouter) -> None:
    router.add_api_route("/chat/config", get_agent_chat_config, methods=["GET"])
    router.add_api_route("/default-ai-config", get_default_ai_config, methods=["GET"])
    router.add_api_route("/user-config", get_agent_user_config, methods=["GET"])
    router.add_api_route("/user-config", update_agent_user_config, methods=["POST"])


def register_admin_routes(admin_router: APIRouter) -> None:
    admin_router.add_api_route("/config", admin_get_agent_config, methods=["GET"])
    admin_router.add_api_route("/config", admin_update_agent_config, methods=["POST"])
    admin_router.add_api_route("/default-ai-config", admin_get_default_ai_config, methods=["GET"])
    admin_router.add_api_route("/default-ai-config", admin_update_default_ai_config, methods=["POST"])
