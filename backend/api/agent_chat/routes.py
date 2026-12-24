"""
Agent Chat route handlers.
"""

import asyncio
import json
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from api.auth import (
    STATUS_QUOTA_EXHAUSTED,
    normalize_role,
    quota_exceeded_detail,
    require_account,
    require_admin,
    require_api_access_or_guest_noconsume,
    resolve_quota_subject,
)
from api.auth.quota import (
    _consume_api_quota_sync,
    get_user_quota_snapshot_sync,
)
from api.auth.system_config import _get_system_config_value_sync

from pydantic import BaseModel, Field

from config.load import get_int
from core.time_utils import iso_now

from .constants import (
    CONFIG_KEY_AVAILABLE_MODELS,
    DEFAULT_AGENT_BASE_URL,
    DEFAULT_AGENT_MAX_TOKENS,
    DEFAULT_AGENT_MODEL,
    DEFAULT_AGENT_SYSTEM_PROMPT,
    DEFAULT_AGENT_TEMPERATURE,
    DEFAULT_AGENT_TIMEOUT_SECONDS,
    DEFAULT_AGENT_TOP_P,
    DEFAULT_AGENT_EXTRA_BODY,
    logger,
)
from .db import (
    _cache_available_models_sync,
    _get_agent_key_status_sync,
    _get_agent_provider_config_sync,
    _get_default_ai_config_sync,
    _get_system_config_values_sync,
    _read_agent_user_config_row_sync,
    _resolve_effective_agent_runtime_sync,
    _set_agent_provider_config_sync,
    _set_default_ai_config_sync,
    _upsert_agent_user_config_sync,
    _db_connection,
    _safe_parse_extra_body,
)
from .schemas import (
    AgentChatProxyRequest,
    AgentChatRequest,
    AgentConfigUpdateRequest,
    AgentUserConfigUpdateRequest,
    DefaultAIConfigUpdateRequest,
)
from fastapi.responses import StreamingResponse
from .upstream import (
    _call_upstream_chat,
    _call_upstream_chat_with_key_candidates,
    _iter_upstream_chat_events,
    _models_cache_get,
    _models_cache_put,
    _sse_event,
    _stream_upstream_chat_events,
    _call_upstream_models_with_key_candidates,
    _build_agent_system_prompt,
    _extract_assistant_reply,
    _extract_client_ip,
    _extract_reply_and_tools,
    _record_agent_call_safe,
    _sanitize_history,
    _try_get_location_from_ip_async,
    describe_empty_upstream,
    normalize_stream_mode,
)
from .utils import (
    _model_dump_compat,
    _normalize_available_models,
    _normalize_base_url,
    _normalize_model,
    _safe_parse_float,
    _validate_override_base_url_async,
)

router = APIRouter(prefix="/api/agent", tags=["agent-chat"])
admin_router = APIRouter(prefix="/api/admin/agent", tags=["agent-chat-admin"])
# 持有后台缓存任务强引用，避免任务在完成前被垃圾回收
_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()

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
    # system_config 无记录：回退到 env 变量 / catalog 默认（默认 1000），避免写死
    return get_int("AGENT_TOKENS_PER_UNIT")


def _load_chat_config_bundle_sync(
    username: str,
    role: str,
    quota_subject: str,
) -> tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    """单次线程池切换读取 /chat/config 所需的 runtime / quota / provider。"""
    runtime = _resolve_effective_agent_runtime_sync(username)
    quota = get_user_quota_snapshot_sync(username, role, quota_subject)
    provider = _get_agent_provider_config_sync()
    return runtime, quota, provider


def _load_user_config_bundle_sync(
    username: str,
) -> tuple[Dict[str, Any], Optional[Dict[str, Any]], Dict[str, Any]]:
    """单次线程池切换读取 /user-config 所需的三份数据（保留模块级引用以便单测 monkeypatch）。"""
    runtime = _resolve_effective_agent_runtime_sync(username)
    user_cfg = _read_agent_user_config_row_sync(username)
    provider = _get_agent_provider_config_sync()
    return runtime, user_cfg, provider


def _load_completions_context_sync(
    username: str,
    role: str,
    quota_subject: str,
) -> tuple[Dict[str, Any], Optional[Dict[str, Any]]]:
    """单次线程池切换完成配额预检 + runtime 解析（配额耗尽时不查 runtime）。"""
    quota_snapshot = get_user_quota_snapshot_sync(username, role, quota_subject)
    if quota_snapshot["remaining"] is not None and quota_snapshot["remaining"] <= 0:
        return quota_snapshot, None
    runtime = _resolve_effective_agent_runtime_sync(username)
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


@router.get("/chat/config")
async def get_agent_chat_config(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """获取当前登录用户的 Agent 服务状态、模型和当日配额快照。"""

    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    runtime, quota, provider = await asyncio.to_thread(
        _load_chat_config_bundle_sync, username, role, quota_subject,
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
                # 用 is None 判定而非 `or`：temperature/top_p 合法取值可为 0.0，
                # `0.0 or DEFAULT` 会把用户显式设置的 0（确定性输出）静默改回默认值。
                "temperature": float(runtime.get("temperature")) if runtime.get("temperature") is not None else DEFAULT_AGENT_TEMPERATURE,
                "top_p": float(runtime.get("top_p")) if runtime.get("top_p") is not None else DEFAULT_AGENT_TOP_P,
                "extra_body": runtime.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY,
                # V3.7.25：管理员流式默认值（用户偏好 default 时继承）
                "stream_mode": normalize_stream_mode(provider.get("stream_mode")),
            },
        },
    }


@router.post("/chat/completions")
async def agent_chat_completions(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """代理用户对话请求到上游 LLM，并执行配额与安全控制。"""
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    # 统一 API 配额预检 + runtime 解析（单次线程池切换；扣费仅在成功调用上游后执行）
    quota_snapshot, runtime = await asyncio.to_thread(
        _load_completions_context_sync, username, role, quota_subject,
    )
    if runtime is None:
        # V3.7.27：额度耗尽用 402（区别于上游限流 429），前端据此提示登录提升额度
        raise HTTPException(
            status_code=STATUS_QUOTA_EXHAUSTED,
            detail=quota_exceeded_detail(quota_snapshot, role),
        )

    override_api_key = str(payload.override_api_key or "").strip()
    override_base_url = str(payload.override_base_url or "").strip()
    override_model = str(payload.override_model or "").strip()

    api_key = override_api_key if override_api_key else str(runtime.get("api_key") or "").strip()
    api_key_candidates = (
        [override_api_key]
        if override_api_key
        else list(runtime.get("api_key_candidates") or [api_key])
    )
    runtime_model = override_model if override_model else str(runtime.get("model") or "").strip()
    # 自定义上游必须自带 Key（否则平台/个人 Key 会被发往调用方指定的地址），并过协议/私网/白名单护栏。
    base_url = (
        await _validate_override_base_url_async(override_base_url, has_override_key=bool(override_api_key))
        if override_base_url
        else str(runtime.get("base_url") or DEFAULT_AGENT_BASE_URL).strip()
    )
    override_timeout = int(payload.override_timeout_seconds) if payload.override_timeout_seconds is not None else int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS)
    override_max_tokens = int(payload.override_max_tokens) if payload.override_max_tokens is not None else int(runtime.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS)
    # 回退分支同样用 is None 判定：runtime 中存储的 0.0 不应被 `or` 折叠回默认值。
    _rt_temp = runtime.get("temperature")
    _rt_top_p = runtime.get("top_p")
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else (float(_rt_temp) if _rt_temp is not None else DEFAULT_AGENT_TEMPERATURE)
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else (float(_rt_top_p) if _rt_top_p is not None else DEFAULT_AGENT_TOP_P)
    override_extra_body = payload.override_extra_body if payload.override_extra_body is not None else runtime.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY

    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please contact admin.",
        )

    if not runtime_model:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent model is not configured. Please set model or available_models in backend config.",
        )

    history_items = _sanitize_history(payload.history)
    location_context = await _resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = _build_chat_messages(
        user_system_prompt or str(runtime.get("system_prompt") or DEFAULT_AGENT_SYSTEM_PROMPT),
        location_context,
        payload.map_context,
        history_items,
        payload.message,
    )

    request_params = json.dumps(
        {
            "model": runtime_model,
            "base_url": base_url,
            "history_len": len(history_items),
            "quota_subject": quota_subject,
            "api_key_source": runtime.get("api_key_source"),
            "model_source": runtime.get("model_source"),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "map_schema_version": getattr(payload.map_context, "schema_version", None),
            "map_view": getattr(payload.map_context, "view", None),
            "has_overrides": bool(override_api_key or override_base_url or override_model),
        },
        ensure_ascii=False,
    )

    started_at = time.perf_counter()
    upstream_status = 200
    try:
        upstream_data = await _call_upstream_chat_with_key_candidates(
            request,
            base_url=base_url,
            api_keys=api_key_candidates,
            model=runtime_model,
            messages=request_messages,
            timeout_seconds=override_timeout,
            max_tokens=override_max_tokens,
            temperature=override_temp,
            top_p=override_top_p,
            extra_body=override_extra_body,
            tools=payload.tools,
            tool_choice=payload.tool_choice,
        )

        reply, tool_calls = _extract_reply_and_tools(upstream_data)

        # 当有 tool_calls 时，reply 可能为空（LLM 只返回工具调用），这是正常的
        if not reply and not tool_calls:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Agent upstream returned empty content. {describe_empty_upstream(upstream_data)}",
            )

        # 按 token 消耗折算 API 配额（单次线程池切换）。
        usage = upstream_data.get("usage") if isinstance(upstream_data, dict) else None
        agent_cost, quota_after = await asyncio.to_thread(
            _consume_agent_quota_sync, username, role, quota_subject, usage,
        )

        data = {
            "reply": reply,
            "model": runtime_model,
            "model_source": str(runtime.get("model_source") or "unknown"),
            "quota": quota_after,
            "cost": agent_cost,
            "usage": usage,
            "api_key_source": str(runtime.get("api_key_source") or "unknown"),
        }
        if tool_calls:
            data["tool_calls"] = tool_calls

        return {"status": "success", "data": data}
    except HTTPException as exc:
        detail_text = str(exc.detail or "")
        if (
            int(exc.status_code) == status.HTTP_502_BAD_GATEWAY
            and "does not support apiType:openai.chat" in detail_text
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    "当前模型不支持 openai.chat（chat/completions）。"
                    '请在"我的 Agent 配置"中改为上游可用聊天模型，'
                    "或切换支持 chat 的平台模型。"
                ),
            ) from exc

        upstream_status = int(exc.status_code)
        raise
    finally:
        elapsed_ms = (time.perf_counter() - started_at) * 1000.0
        await _record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/completions",
        )


@admin_router.get("/config")
async def admin_get_agent_config(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员读取平台级 Agent 配置、密钥状态和配额策略。"""
    config = await asyncio.to_thread(_get_agent_provider_config_sync)
    key_status = await asyncio.to_thread(_get_agent_key_status_sync)

    return {
        "status": "success",
        "data": {
            "provider": config,
            "key_status": key_status,
        },
    }


@admin_router.post("/config")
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


@admin_router.get("/default-ai-config")
async def admin_get_default_ai_config(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员读取默认 AI 专属配置（含 api_key 完整值）。"""
    config = await asyncio.to_thread(_get_default_ai_config_sync)

    return {
        "status": "success",
        "data": {
            "api_key": config.get("api_key", ""),
            "base_url": config.get("base_url", ""),
            "model": config.get("model", ""),
            "is_configured": bool(config.get("is_configured")),
        },
    }


@admin_router.post("/default-ai-config")
async def admin_update_default_ai_config(
    payload: DefaultAIConfigUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员更新默认 AI 专属配置（base_url / model / api_key）。
    
    这些配置用于前端默认的"个人 Key 模式"，前端无需硬编码敏感信息。
    api_key 存储在后端数据库中，前端通过后端代理转发请求，不直接暴露 key。
    """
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
            "is_configured": bool(saved.get("is_configured")),
        },
    }


@router.get("/default-ai-config")
async def get_default_ai_config(
) -> Dict[str, Any]:
    """公开端点：获取默认 AI 配置（不含 api_key，仅供前端展示和构建代理请求）。"""
    config = await asyncio.to_thread(_get_default_ai_config_sync)

    return {
        "status": "success",
        "data": {
            "base_url": config.get("base_url", ""),
            "model": config.get("model", ""),
            "is_configured": bool(config.get("is_configured")),
        },
    }


@router.post("/chat/default-proxy")
async def agent_chat_default_proxy(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """使用管理员配置的默认 AI 专属 Key 代理聊天（api_key 存储在后端数据库，前端无需传 key）。

    与 /chat/proxy 不同，此端点从数据库读取管理员配置的 api_key / base_url / model，
    前端只需发送消息内容，无需知道或传递 API Key。
    """
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    # 默认 AI 模式（管理员配置的免费服务）：不设配额限制，不扣减额度。

    # 从数据库读取管理员配置的默认 AI 配置
    default_config = await asyncio.to_thread(_get_default_ai_config_sync)
    if not default_config.get("is_configured"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="默认 AI 专属配置未完成，请联系管理员配置 api_key / base_url / model。",
        )

    api_key = str(default_config.get("api_key") or "").strip()
    api_key_candidates = [api_key] if api_key else []
    base_url = str(default_config.get("base_url") or "").strip()
    model = str(default_config.get("model") or "").strip()

    # 允许前端覆盖 model（但不允许覆盖 api_key 和 base_url）
    override_model = str(payload.override_model or "").strip()
    if override_model:
        model = override_model

    override_timeout = int(payload.override_timeout_seconds) if payload.override_timeout_seconds is not None else DEFAULT_AGENT_TIMEOUT_SECONDS
    override_max_tokens = int(payload.override_max_tokens) if payload.override_max_tokens is not None else DEFAULT_AGENT_MAX_TOKENS
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else DEFAULT_AGENT_TEMPERATURE
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else float(DEFAULT_AGENT_TOP_P)
    # V3.7.25：默认 AI 模式读取管理员配置的 extra_body（思考开关在此），
    # 旧实现恒用空常量 {}，导致默认 AI 模式思考过程消失。
    override_extra_body = (
        payload.override_extra_body
        if payload.override_extra_body is not None
        else (default_config.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY)
    )

    history_items = _sanitize_history(payload.history)

    location_context = str(payload.location_context or "").strip()
    if not location_context:
        client_ip = _extract_client_ip(request)
        ip_location = await _try_get_location_from_ip_async(client_ip, request)
        if ip_location:
            location_context = ip_location

    # V3.7.11：优先使用前端构建的系统提示词（含 16 工具清单、选型规则与「先 list_layers
    # 拿 id」约束），缺失时回退默认。此前恒用 DEFAULT_AGENT_SYSTEM_PROMPT（一句话通用角色），
    # 前端 buildSystemPromptWithTools() 的内容被整段丢弃。
    user_system_prompt = str(payload.system_prompt or "").strip()
    system_prompt = _build_agent_system_prompt(
        user_system_prompt or DEFAULT_AGENT_SYSTEM_PROMPT,
        location_context,
        payload.map_context,
    )

    request_messages: List[Dict[str, str]] = [{"role": "system", "content": system_prompt}]
    request_messages.extend(history_items)
    request_messages.append({"role": "user", "content": str(payload.message or "").strip()})

    request_params = json.dumps(
        {
            "endpoint": "/api/agent/chat/default-proxy",
            "model": model,
            "base_url": base_url,
            "history_len": len(history_items),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "map_schema_version": getattr(payload.map_context, "schema_version", None),
            "map_view": getattr(payload.map_context, "view", None),
            "has_model_override": bool(override_model),
        },
        ensure_ascii=False,
    )

    started_at = time.perf_counter()
    upstream_status = 200
    try:
        upstream_data = await _call_upstream_chat_with_key_candidates(
            request,
            base_url=base_url,
            api_keys=api_key_candidates,
            model=model,
            messages=request_messages,
            timeout_seconds=override_timeout,
            max_tokens=override_max_tokens,
            temperature=override_temp,
            top_p=override_top_p,
            extra_body=override_extra_body,
            tools=payload.tools,
            tool_choice=payload.tool_choice,
        )

        reply, tool_calls = _extract_reply_and_tools(upstream_data)

        if not reply and not tool_calls:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Agent upstream returned empty content. {describe_empty_upstream(upstream_data)}",
            )

        # 默认 AI 模式：免费服务，不扣减额度，仅记录 usage 供展示
        usage = upstream_data.get("usage") if isinstance(upstream_data, dict) else None
        data = {
            "reply": reply,
            "model": model,
            "usage": usage,
            "mode": "default-proxy",
            "quota": None,
            "cost": 0,
        }
        if tool_calls:
            data["tool_calls"] = tool_calls

        return {"status": "success", "data": data}
    except HTTPException as exc:
        upstream_status = int(exc.status_code)
        raise
    finally:
        elapsed_ms = (time.perf_counter() - started_at) * 1000.0
        await _record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/default-proxy",
        )


@router.post("/chat/default-proxy/stream")
async def agent_chat_default_proxy_stream(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版 default-proxy（V3.7.7 批次 E）：SSE 转发上游增量，首字秒回。

    鉴权/配置/模型解析/位置上下文与 /chat/default-proxy 完全一致；
    事件协议见 upstream._stream_upstream_chat_events docstring；
    默认 AI 模式不扣额度；事件终止帧 data: [DONE]。
    """
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    default_config = await asyncio.to_thread(_get_default_ai_config_sync)
    if not default_config.get("is_configured"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="默认 AI 专属配置未完成，请联系管理员配置 api_key / base_url / model。",
        )

    api_key = str(default_config.get("api_key") or "").strip()
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="默认 AI 专属 api_key 未配置。",
        )
    base_url = str(default_config.get("base_url") or "").strip()
    model = str(default_config.get("model") or "").strip()

    override_model = str(payload.override_model or "").strip()
    if override_model:
        model = override_model

    override_timeout = int(payload.override_timeout_seconds) if payload.override_timeout_seconds is not None else DEFAULT_AGENT_TIMEOUT_SECONDS
    override_max_tokens = int(payload.override_max_tokens) if payload.override_max_tokens is not None else DEFAULT_AGENT_MAX_TOKENS
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else DEFAULT_AGENT_TEMPERATURE
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else float(DEFAULT_AGENT_TOP_P)
    # V3.7.25：默认 AI 模式读取管理员配置的 extra_body（思考开关在此），
    # 旧实现恒用空常量 {}，导致默认 AI 模式思考过程消失。
    override_extra_body = (
        payload.override_extra_body
        if payload.override_extra_body is not None
        else (default_config.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY)
    )

    history_items = _sanitize_history(payload.history)
    location_context = await _resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = _build_chat_messages(
        user_system_prompt or DEFAULT_AGENT_SYSTEM_PROMPT,
        location_context,
        payload.map_context,
        history_items,
        payload.message,
    )

    request_params = json.dumps(
        {
            "endpoint": "/api/agent/chat/default-proxy/stream",
            "model": model,
            "base_url": base_url,
            "history_len": len(history_items),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "stream": True,
            "has_model_override": bool(override_model),
        },
        ensure_ascii=False,
    )
    started_at = time.perf_counter()

    async def _event_generator():
        upstream_status = 200
        # 立即输出 SSE 注释心跳刷新响应头，避免上游等待首包期间浏览器一直显示 (pending)
        yield ": connected\n\n"
        try:
            async for evt in _iter_upstream_chat_events(
                request,
                base_url=base_url,
                api_keys=[api_key],
                model=model,
                messages=request_messages,
                timeout_seconds=override_timeout,
                max_tokens=override_max_tokens,
                temperature=override_temp,
                top_p=override_top_p,
                extra_body=override_extra_body,
                tools=payload.tools,
                tool_choice=payload.tool_choice,
                stream_mode=normalize_stream_mode(payload.stream_mode),
            ):
                evt_type = evt.get("type")
                if evt_type == "_done":
                    yield "data: [DONE]\n\n"
                    continue
                if evt_type == "error":
                    upstream_status = 502
                yield _sse_event(evt)
        except asyncio.CancelledError:
            upstream_status = 499
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                _record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=request_params,
                    endpoint="/api/agent/chat/default-proxy/stream",
                )
            )
            _BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(_BACKGROUND_TASKS.discard)
            await asyncio.shield(record_task)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/chat/proxy/stream")
async def agent_chat_proxy_stream(
    payload: AgentChatProxyRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版个人 Key 聊天（V3.7.7 批次 F）：SSE 转发上游增量；使用自备 Key，不消耗平台配额。"""
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    api_key = str(payload.api_key or "").strip()
    base_url = str(payload.base_url or "").strip().rstrip("/")
    model = str(payload.model or "").strip()

    if not api_key or not base_url or not model:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="api_key, base_url, model are required.",
        )
    # SSRF 护栏：个人 Key 通道允许任意公网 OpenAI 兼容服务商，但禁止回环/私网/元数据地址
    # 与 DNS 指向内网的域名（与 override_base_url 共用同一校验，含协议与可选 host 白名单）。
    # 个人 Key 通道只走 SSRF 护栏，不套平台 override 白名单（否则配置平台服务商白名单会
    # 让「个人 Key 接任意 OpenAI 兼容服务商」失效）；私网/DNS 复判与 https 仍 fail-closed。
    base_url = await _validate_override_base_url_async(base_url, has_override_key=True, enforce_host_allowlist=False)

    history_items = _sanitize_history(payload.history)
    location_context = await _resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    if not user_system_prompt:
        user_system_prompt = "You are a helpful AI assistant. Reply in concise Chinese unless the user asks for another language."
    request_messages = _build_chat_messages(
        user_system_prompt, location_context, payload.map_context, history_items, payload.message,
    )

    request_params = json.dumps(
        {
            "endpoint": "/api/agent/chat/proxy/stream",
            "model": model,
            "base_url": base_url,
            "history_len": len(history_items),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "stream": True,
        },
        ensure_ascii=False,
    )
    started_at = time.perf_counter()

    async def _event_generator():
        upstream_status = 200
        yield ": connected\n\n"
        try:
            async for evt in _iter_upstream_chat_events(
                request,
                base_url=base_url,
                api_keys=[api_key],
                model=model,
                messages=request_messages,
                timeout_seconds=int(payload.timeout_seconds),
                max_tokens=int(payload.max_tokens),
                temperature=float(payload.temperature),
                top_p=float(payload.top_p),
                extra_body=payload.extra_body,
                tools=payload.tools,
                tool_choice=payload.tool_choice,
                stream_mode=normalize_stream_mode(payload.stream_mode),
            ):
                evt_type = evt.get("type")
                if evt_type == "_done":
                    yield "data: [DONE]\n\n"
                    continue
                if evt_type == "error":
                    upstream_status = 502
                yield _sse_event(evt)
        except asyncio.CancelledError:
            upstream_status = 499
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                _record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=request_params,
                    endpoint="/api/agent/chat/proxy/stream",
                )
            )
            _BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(_BACKGROUND_TASKS.discard)
            await asyncio.shield(record_task)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/chat/completions/stream")
async def agent_chat_completions_stream(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版后端代理通道（V3.7.7 批次 F）：配额语义与非流式一致——
    预检 402 在建连前（额度耗尽专用码，与上游限流 429 区分）；扣费在流正常结束后
    按实际 usage 折算（缺失按最低 1 额度）。"""
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    quota_snapshot, runtime = await asyncio.to_thread(
        _load_completions_context_sync, username, role, quota_subject,
    )
    if runtime is None:
        raise HTTPException(
            status_code=STATUS_QUOTA_EXHAUSTED,
            detail=quota_exceeded_detail(quota_snapshot, role),
        )

    override_api_key = str(payload.override_api_key or "").strip()
    override_base_url = str(payload.override_base_url or "").strip()
    override_model = str(payload.override_model or "").strip()

    api_key = override_api_key if override_api_key else str(runtime.get("api_key") or "").strip()
    api_key_candidates = (
        [override_api_key]
        if override_api_key
        else list(runtime.get("api_key_candidates") or [api_key])
    )
    runtime_model = override_model if override_model else str(runtime.get("model") or "").strip()
    base_url = (
        await _validate_override_base_url_async(override_base_url, has_override_key=bool(override_api_key))
        if override_base_url
        else str(runtime.get("base_url") or DEFAULT_AGENT_BASE_URL).strip()
    )
    override_timeout = int(payload.override_timeout_seconds) if payload.override_timeout_seconds is not None else int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS)
    override_max_tokens = int(payload.override_max_tokens) if payload.override_max_tokens is not None else int(runtime.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS)
    _rt_temp = runtime.get("temperature")
    _rt_top_p = runtime.get("top_p")
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else (float(_rt_temp) if _rt_temp is not None else DEFAULT_AGENT_TEMPERATURE)
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else (float(_rt_top_p) if _rt_top_p is not None else DEFAULT_AGENT_TOP_P)
    override_extra_body = payload.override_extra_body if payload.override_extra_body is not None else runtime.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY

    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please contact admin.",
        )

    if not runtime_model:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent model is not configured. Please set model or available_models in backend config.",
        )

    history_items = _sanitize_history(payload.history)
    location_context = await _resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = _build_chat_messages(
        user_system_prompt or str(runtime.get("system_prompt") or DEFAULT_AGENT_SYSTEM_PROMPT),
        location_context,
        payload.map_context,
        history_items,
        payload.message,
    )

    request_params = json.dumps(
        {
            "model": runtime_model,
            "base_url": base_url,
            "history_len": len(history_items),
            "quota_subject": quota_subject,
            "api_key_source": runtime.get("api_key_source"),
            "model_source": runtime.get("model_source"),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "stream": True,
            "has_overrides": bool(override_api_key or override_base_url or override_model),
        },
        ensure_ascii=False,
    )
    started_at = time.perf_counter()

    async def _event_generator():
        upstream_status = 200
        streamed_chars = 0
        quota_consumed = False
        yield ": connected\n\n"
        try:
            async for evt in _iter_upstream_chat_events(
                request,
                base_url=base_url,
                api_keys=api_key_candidates,
                model=runtime_model,
                messages=request_messages,
                timeout_seconds=override_timeout,
                max_tokens=override_max_tokens,
                temperature=override_temp,
                top_p=override_top_p,
                extra_body=override_extra_body,
                tools=payload.tools,
                tool_choice=payload.tool_choice,
                stream_mode=normalize_stream_mode(payload.stream_mode),
            ):
                evt_type = evt.get("type")
                if evt_type == "_done":
                    yield "data: [DONE]\n\n"
                    continue
                if evt_type in ("delta", "reasoning"):
                    streamed_chars += len(str(evt.get("delta") or ""))
                if evt_type == "final":
                    usage = evt.get("usage")
                    if not isinstance(usage, dict) or not usage:
                        raw_data = evt.get("rawData")
                        usage = raw_data.get("usage") if isinstance(raw_data, dict) else None
                    if not isinstance(usage, dict):
                        usage = {}
                    agent_cost, quota_after = await asyncio.to_thread(
                        _consume_agent_quota_sync, username, role, quota_subject, usage,
                    )
                    quota_consumed = True
                    evt_out = dict(evt)
                    evt_out["quota"] = quota_after
                    evt_out["cost"] = agent_cost
                    evt_out["usage"] = usage
                    evt_out["model_source"] = str(runtime.get("model_source") or "unknown")
                    evt_out["api_key_source"] = str(runtime.get("api_key_source") or "unknown")
                    yield _sse_event(evt_out)
                    continue
                if evt_type == "error":
                    upstream_status = 502
                yield _sse_event(evt)
        except asyncio.CancelledError:
            upstream_status = 499
            if streamed_chars > 0 and not quota_consumed:
                try:
                    await asyncio.shield(
                        asyncio.to_thread(_consume_agent_quota_sync, username, role, quota_subject, {})
                    )
                    quota_consumed = True
                except Exception as q_exc:
                    logger.warning("流式中断最低配额扣减失败: %s", q_exc)
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                _record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=request_params,
                    endpoint="/api/agent/chat/completions/stream",
                )
            )
            _BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(_BACKGROUND_TASKS.discard)
            await asyncio.shield(record_task)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/user-config")
async def get_agent_user_config(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """读取当前用户的 Agent 配置（个人覆盖 + 生效结果）。"""
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)

    runtime, user_cfg, provider = await asyncio.to_thread(_load_user_config_bundle_sync, username)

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


@router.post("/user-config")
async def update_agent_user_config(
    payload: AgentUserConfigUpdateRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """更新当前用户的个人 Agent 配置（账号级：游客 403）。"""
    username = str(session.get("username") or "")
    updates = _model_dump_compat(payload, exclude_unset=True)

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No user agent config fields provided.",
        )

    # 持久化 base_url 是 override_base_url 之外的第二道入口：写进本表后 runtime 会直接采用，
    # 而个人 Key 为空时挂的是平台 Key —— 与请求体 override 同一泄漏语义，故用同一护栏校验。
    # has_override_key 取「本次提交的 api_key」或「库中已存的个人 Key」。
    pending_base_url = str(updates.get("base_url") or "").strip()
    if pending_base_url:
        pending_api_key = str(updates.get("api_key") or "").strip()
        if not pending_api_key and not bool(updates.get("clear_personal_key")):
            existing_row = await asyncio.to_thread(_read_agent_user_config_row_sync, username) or {}
            pending_api_key = str(existing_row.get("api_key") or "").strip()
        await _validate_override_base_url_async(pending_base_url, has_override_key=bool(pending_api_key))

    saved = await asyncio.to_thread(_upsert_agent_user_config_sync, username, updates, username)
    runtime = await asyncio.to_thread(_resolve_effective_agent_runtime_sync, username)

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


@router.get("/models")
async def get_available_models(
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
    override_base_url: Optional[str] = Query(default=None, max_length=500),
    override_api_key: Optional[str] = Query(default=None, max_length=5000),
    use_default_ai: bool = False,
    refresh: bool = Query(default=False),
) -> Dict[str, Any]:
    """请求上游模型端点并返回"当前账号真实可用"的模型列表。"""
    username = str(session.get("username") or "")
    fallback_reason = None

    runtime = await asyncio.to_thread(_resolve_effective_agent_runtime_sync, username)

    override_base_url_clean = str(override_base_url or "").strip()
    override_api_key_clean = str(override_api_key or "").strip()

    if use_default_ai:
        default_config = await asyncio.to_thread(_get_default_ai_config_sync)
        if not default_config.get("is_configured"):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="默认 AI 专属配置未完成，请联系管理员配置 api_key / base_url / model。",
            )
        base_url = str(default_config.get("base_url") or "").strip()
        api_key = str(default_config.get("api_key") or "").strip()
        api_key_candidates = [api_key] if api_key else []
        current_model = str(default_config.get("model") or "").strip()
        override_base_url_clean = ""
        override_api_key_clean = ""
    else:
        if override_base_url_clean:
            # 同 /chat/completions：query 形式同样会把平台 Key 发往调用方地址，护栏口径必须一致。
            # 传入自备 Key 时跳过平台服务商白名单（与 /chat/proxy 一致），仍强制 https/私网/DNS 校验。
            base_url = await _validate_override_base_url_async(
                override_base_url_clean,
                has_override_key=bool(override_api_key_clean),
                enforce_host_allowlist=not bool(override_api_key_clean),
            )
        else:
            base_url = str(runtime.get("base_url") or DEFAULT_AGENT_BASE_URL).strip()

        if override_api_key_clean:
            api_key = override_api_key_clean
            api_key_candidates = [override_api_key_clean]
        else:
            api_key = str(runtime.get("api_key") or "").strip()
            api_key_candidates = list(runtime.get("api_key_candidates") or [api_key])

        current_model = str(runtime.get("model") or "").strip()

    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please set platform key or personal key first.",
        )

    upstream_models = []
    upstream_endpoint = ""
    upstream_error = None
    cached_hit = None if refresh else _models_cache_get(base_url, api_key)
    if cached_hit is not None:
        upstream_models, upstream_endpoint = cached_hit
    else:
        try:
            upstream_models, upstream_endpoint = await _call_upstream_models_with_key_candidates(
                request,
                base_url=base_url,
                api_keys=api_key_candidates,
                timeout_seconds=int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS),
            )
            if upstream_models:
                _models_cache_put(base_url, api_key, upstream_models, upstream_endpoint)
        except Exception as e:
            upstream_error = str(e)
            logger.warning(f"Failed to fetch models from upstream: {e}, will try fallback cache")

    if upstream_models and not upstream_error:
        compatible_upstream_models = [
            item for item in upstream_models if bool(item.get("chat_compatible", True))
        ]
        # 仅缓存平台自身上游的返回且非内存缓存命中时异步落盘（避免 default AI / 个人 Key / override 污染全局回退列表）
        is_custom_upstream = (
            use_default_ai
            or bool(override_base_url_clean or override_api_key_clean)
            or bool(runtime.get("has_personal_key"))
        )
        if cached_hit is None and not is_custom_upstream:
            cache_task = asyncio.create_task(_cache_models_async(compatible_upstream_models))
            _BACKGROUND_TASKS.add(cache_task)
            cache_task.add_done_callback(_BACKGROUND_TASKS.discard)
    elif upstream_error:
        is_custom_upstream = (
            use_default_ai
            or bool(override_base_url_clean or override_api_key_clean)
            or bool(runtime.get("has_personal_key"))
        )
        if is_custom_upstream:
            fallback_reason = f"自定义或默认 AI 上游服务暂时不可用（{upstream_error}）"
        else:
            fallback_reason = f"上游服务暂时不可用（{upstream_error}），使用缓存模型列表"
            cached_raw = await asyncio.to_thread(
                lambda: _get_system_config_values_sync([CONFIG_KEY_AVAILABLE_MODELS]).get(CONFIG_KEY_AVAILABLE_MODELS, "")
            )
            cached_model_list = _normalize_available_models(cached_raw)
            if cached_model_list:
                upstream_models = [{"id": mid, "name": mid} for mid in cached_model_list]
                logger.info(f"Using cached {len(upstream_models)} models as fallback")
            else:
                fallback_reason = "上游服务不可用，且无可用缓存模型。请检查 Agent 配置或联系管理员。"

    compatible_upstream_models = [
        item for item in upstream_models if bool(item.get("chat_compatible", True))
    ]
    incompatible_upstream_models = [
        item for item in upstream_models if not bool(item.get("chat_compatible", True))
    ]

    models: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for item in compatible_upstream_models:
        model_id = str(item.get("id") or "").strip()
        if not model_id or model_id in seen:
            continue

        normalized = {
            "id": model_id,
            "name": str(item.get("name") or model_id).strip() or model_id,
            "owned_by": str(item.get("owned_by") or "").strip(),
            "source": "upstream",
            "is_current": model_id == current_model,
            "api_types": item.get("api_types") if isinstance(item.get("api_types"), list) else [],
            "chat_compatible": True,
        }
        models.append(normalized)
        seen.add(model_id)

    if current_model and current_model not in seen:
        is_current_chat_compatible = True
        for item in incompatible_upstream_models:
            if str(item.get("id") or "").strip() == current_model:
                is_current_chat_compatible = False
                break

        models.insert(
            0,
            {
                "id": current_model,
                "name": f"{current_model} (当前配置)",
                "owned_by": "",
                "source": "configured",
                "is_current": True,
                "chat_compatible": is_current_chat_compatible,
                "note": (
                    "当前模型不支持 openai.chat，请更换为上游可用聊天模型"
                    if not is_current_chat_compatible
                    else "当前模型未出现在上游 /models 列表中"
                ),
            },
        )

    return {
        "status": "success",
        "data": {
            "models": models,
            "current_model": current_model,
            "upstream_endpoint": upstream_endpoint,
            "api_key_source": str(runtime.get("api_key_source") or "missing"),
            "model_count": len(models),
            "upstream_model_total": len(upstream_models),
            "excluded_non_chat_models": len(incompatible_upstream_models),
            **({"fallback_reason": fallback_reason} if fallback_reason else {}),
        },
    }


async def _cache_models_async(models: List[Dict[str, Any]]) -> None:
    """异步包装器，在后台缓存模型列表不阻塞响应。"""
    try:
        await asyncio.to_thread(_cache_available_models_sync, models)
    except Exception as e:
        logger.debug(f"Background model caching failed: {e}")


class UpdateUserModelPreferenceRequest(BaseModel):
    preferred_model: str = Field(default="", max_length=160)


def _save_user_model_preference_sync(username: str, preferred_model: str) -> None:
    """在工作线程中校验并保存用户模型偏好，避免阻塞事件循环。"""
    if preferred_model:
        cached_raw = _get_system_config_values_sync([CONFIG_KEY_AVAILABLE_MODELS]).get(CONFIG_KEY_AVAILABLE_MODELS, "")
        allowed = _normalize_available_models(cached_raw)
        if allowed and preferred_model not in allowed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"不支持的模型: {preferred_model}",
            )

    now_iso = iso_now()
    with _db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_preferences (
                username TEXT PRIMARY KEY,
                default_basemap TEXT,
                language TEXT,
                unit_system TEXT,
                preferred_agent_model TEXT,
                updated_at TEXT
            )
            """
        )

        conn.execute(
            """
            INSERT INTO user_preferences (username, preferred_agent_model, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(username)
            DO UPDATE SET preferred_agent_model = excluded.preferred_agent_model, updated_at = excluded.updated_at
            """,
            (username, preferred_model, now_iso),
        )
        conn.commit()
        logger.info(f"User {username} preferred model updated to {preferred_model or '(cleared)'}")


@router.patch("/user/preference")
async def update_user_model_preference(
    payload: UpdateUserModelPreferenceRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """保存用户的模型偏好设置到 user_preferences 表（仅已登录账号）。"""
    if session.get("requires_email_binding"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="请先绑定并验证邮箱后再保存模型偏好",
        )
    username = str(session.get("username") or "")
    preferred_model = _normalize_model(str(payload.preferred_model or ""))

    try:
        await asyncio.to_thread(_save_user_model_preference_sync, username, preferred_model)
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to update user model preference: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="保存模型偏好失败，请稍后重试",
        )

    return {
        "status": "success",
        "message": "Model preference updated.",
        "data": {
            "username": username,
            "preferred_model": preferred_model,
        },
    }


@router.post("/chat/proxy")
async def agent_chat_proxy(
    payload: AgentChatProxyRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """用户个人 API Key 聊天端点（后端转发以支持浏览器跨域调用，使用自备 Key，不消耗平台配额）。"""
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    api_key = str(payload.api_key or "").strip()
    base_url = str(payload.base_url or "").strip().rstrip("/")
    model = str(payload.model or "").strip()

    if not api_key or not base_url or not model:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="api_key, base_url, model are required.",
        )
    # SSRF 护栏：与 /chat/proxy/stream 一致，禁止回环/私网/元数据地址与解析到内网的域名
    # 个人 Key 通道只走 SSRF 护栏，不套平台 override 白名单（否则配置平台服务商白名单会
    # 让「个人 Key 接任意 OpenAI 兼容服务商」失效）；私网/DNS 复判与 https 仍 fail-closed。
    base_url = await _validate_override_base_url_async(base_url, has_override_key=True, enforce_host_allowlist=False)

    history_items = _sanitize_history(payload.history)

    location_context = str(payload.location_context or "").strip()
    if not location_context:
        client_ip = _extract_client_ip(request)
        ip_location = await _try_get_location_from_ip_async(client_ip, request)
        if ip_location:
            location_context = ip_location

    user_system_prompt = str(payload.system_prompt or "").strip()
    if not user_system_prompt:
        user_system_prompt = "You are a helpful AI assistant. Reply in concise Chinese unless the user asks for another language."

    system_prompt = _build_agent_system_prompt(user_system_prompt, location_context, payload.map_context)

    request_messages: List[Dict[str, str]] = [{"role": "system", "content": system_prompt}]
    request_messages.extend(history_items)
    request_messages.append({"role": "user", "content": str(payload.message or "").strip()})

    request_params = json.dumps(
        {
            "endpoint": "/api/agent/chat/proxy",
            "model": model,
            "base_url": base_url,
            "history_len": len(history_items),
            "has_location_context": bool(location_context),
            "has_map_context": payload.map_context is not None,
            "map_schema_version": getattr(payload.map_context, "schema_version", None),
            "map_view": getattr(payload.map_context, "view", None),
        },
        ensure_ascii=False,
    )

    started_at = time.perf_counter()
    upstream_status = 200
    try:
        upstream_data = await _call_upstream_chat(
            request,
            base_url=base_url,
            api_key=api_key,
            model=model,
            messages=request_messages,
            timeout_seconds=int(payload.timeout_seconds),
            max_tokens=int(payload.max_tokens),
            temperature=float(payload.temperature),
            top_p=float(payload.top_p),
            extra_body=payload.extra_body,
            tools=payload.tools,
            tool_choice=payload.tool_choice,
        )

        reply, tool_calls = _extract_reply_and_tools(upstream_data)

        if not reply and not tool_calls:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Agent upstream returned empty content. {describe_empty_upstream(upstream_data)}",
            )

        data = {
            "reply": reply,
            "model": model,
            "usage": upstream_data.get("usage") if isinstance(upstream_data, dict) else None,
            "mode": "personal-proxy",
        }
        if tool_calls:
            data["tool_calls"] = tool_calls

        return {"status": "success", "data": data}
    except HTTPException as exc:
        upstream_status = int(exc.status_code)
        raise
    finally:
        elapsed_ms = (time.perf_counter() - started_at) * 1000.0
        await _record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/proxy",
        )
