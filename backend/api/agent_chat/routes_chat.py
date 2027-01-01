"""Chat completion and proxy endpoints (non-streaming and SSE streaming)."""

import asyncio
import json
import sys
import time
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse

from api.auth import (
    STATUS_QUOTA_EXHAUSTED,
    normalize_role,
    quota_exceeded_detail,
    require_api_access_or_guest_noconsume,
    resolve_quota_subject,
)

from .constants import (
    DEFAULT_AGENT_BASE_URL,
    DEFAULT_AGENT_EXTRA_BODY,
    DEFAULT_AGENT_MAX_TOKENS,
    DEFAULT_AGENT_SYSTEM_PROMPT,
    DEFAULT_AGENT_TEMPERATURE,
    DEFAULT_AGENT_TIMEOUT_SECONDS,
    DEFAULT_AGENT_TOP_P,
    DEFAULT_AI_MAX_TOKENS,
    DEFAULT_AI_TIMEOUT_SECONDS,
    logger,
)
from .schemas import AgentChatProxyRequest, AgentChatRequest
from .upstream import (
    _build_agent_system_prompt,
    _call_upstream_chat_with_key_candidates,
    _extract_client_ip,
    _extract_reply_and_tools,
    _sanitize_history,
    _sse_event,
    _try_get_location_from_ip_async,
    describe_empty_upstream,
    normalize_stream_mode,
)
from .utils import _validate_override_base_url_async


def _routes():
    return sys.modules["api.agent_chat.routes"]


async def agent_chat_completions(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """代理用户对话请求到上游 LLM，并执行配额与安全控制。"""
    r = _routes()
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    quota_snapshot, runtime = await asyncio.to_thread(
        r._load_completions_context_sync, username, role, quota_subject,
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
    location_context = await r._resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = r._build_chat_messages(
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

        if not reply and not tool_calls:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Agent upstream returned empty content. {describe_empty_upstream(upstream_data)}",
            )

        usage = upstream_data.get("usage") if isinstance(upstream_data, dict) else None
        agent_cost, quota_after = await asyncio.to_thread(
            r._consume_agent_quota_sync, username, role, quota_subject, usage,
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
        await r._record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/completions",
        )


async def agent_chat_default_proxy(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """使用管理员配置的默认 AI 专属 Key 代理聊天。"""
    r = _routes()
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    default_config = await asyncio.to_thread(r._get_default_ai_config_sync)
    if not default_config.get("is_configured"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="默认 AI 专属配置未完成，请联系管理员配置 api_key / base_url / model。",
        )

    api_key = str(default_config.get("api_key") or "").strip()
    api_key_candidates = [api_key] if api_key else []
    base_url = str(default_config.get("base_url") or "").strip()
    model = str(default_config.get("model") or "").strip()

    override_model = str(payload.override_model or "").strip()
    if override_model:
        model = override_model

    override_timeout = (
        int(payload.override_timeout_seconds)
        if payload.override_timeout_seconds is not None
        else int(default_config.get("timeout_seconds") or DEFAULT_AI_TIMEOUT_SECONDS)
    )
    override_max_tokens = (
        int(payload.override_max_tokens)
        if payload.override_max_tokens is not None
        else int(default_config.get("max_tokens") or DEFAULT_AI_MAX_TOKENS)
    )
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else DEFAULT_AGENT_TEMPERATURE
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else float(DEFAULT_AGENT_TOP_P)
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
        await r._record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/default-proxy",
        )


async def agent_chat_default_proxy_stream(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版 default-proxy（V3.7.7 批次 E）：SSE 转发上游增量，首字秒回。"""
    r = _routes()
    username = str(session.get("username") or "anonymous")
    role = normalize_role(session.get("role"), username)

    default_config = await asyncio.to_thread(r._get_default_ai_config_sync)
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

    override_timeout = (
        int(payload.override_timeout_seconds)
        if payload.override_timeout_seconds is not None
        else int(default_config.get("timeout_seconds") or DEFAULT_AI_TIMEOUT_SECONDS)
    )
    override_max_tokens = (
        int(payload.override_max_tokens)
        if payload.override_max_tokens is not None
        else int(default_config.get("max_tokens") or DEFAULT_AI_MAX_TOKENS)
    )
    override_temp = float(payload.override_temperature) if payload.override_temperature is not None else DEFAULT_AGENT_TEMPERATURE
    override_top_p = float(payload.override_top_p) if payload.override_top_p is not None else float(DEFAULT_AGENT_TOP_P)
    override_extra_body = (
        payload.override_extra_body
        if payload.override_extra_body is not None
        else (default_config.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY)
    )

    history_items = _sanitize_history(payload.history)
    location_context = await r._resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = r._build_chat_messages(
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
        ttft_ms = None
        yield ": connected\n\n"
        try:
            async for evt in r._iter_upstream_chat_events(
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
                if evt_type in ("delta", "reasoning") and ttft_ms is None:
                    ttft_ms = round((time.perf_counter() - started_at) * 1000.0, 1)
                if evt_type == "error":
                    upstream_status = 502
                yield _sse_event(evt)
        except asyncio.CancelledError:
            upstream_status = 499
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                r._record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=r._append_ttft_param(request_params, ttft_ms),
                    endpoint="/api/agent/chat/default-proxy/stream",
                )
            )
            r._BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(r._BACKGROUND_TASKS.discard)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def agent_chat_proxy_stream(
    payload: AgentChatProxyRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版个人 Key 聊天（V3.7.7 批次 F）：SSE 转发上游增量；使用自备 Key，不消耗平台配额。"""
    r = _routes()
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
    base_url = await _validate_override_base_url_async(base_url, has_override_key=True, enforce_host_allowlist=False)

    history_items = _sanitize_history(payload.history)
    location_context = await r._resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    if not user_system_prompt:
        user_system_prompt = "You are a helpful AI assistant. Reply in concise Chinese unless the user asks for another language."
    request_messages = r._build_chat_messages(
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
        ttft_ms = None
        yield ": connected\n\n"
        try:
            async for evt in r._iter_upstream_chat_events(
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
                if evt_type in ("delta", "reasoning") and ttft_ms is None:
                    ttft_ms = round((time.perf_counter() - started_at) * 1000.0, 1)
                if evt_type == "error":
                    upstream_status = 502
                yield _sse_event(evt)
        except asyncio.CancelledError:
            upstream_status = 499
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                r._record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=r._append_ttft_param(request_params, ttft_ms),
                    endpoint="/api/agent/chat/proxy/stream",
                )
            )
            r._BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(r._BACKGROUND_TASKS.discard)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def agent_chat_completions_stream(
    payload: AgentChatRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> StreamingResponse:
    """流式版后端代理通道（V3.7.7 批次 F）。"""
    r = _routes()
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    quota_snapshot, runtime = await asyncio.to_thread(
        r._load_completions_context_sync, username, role, quota_subject,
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
    location_context = await r._resolve_location_context(payload.location_context, request)
    user_system_prompt = str(payload.system_prompt or "").strip()
    request_messages = r._build_chat_messages(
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
        ttft_ms = None
        yield ": connected\n\n"
        try:
            async for evt in r._iter_upstream_chat_events(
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
                    if ttft_ms is None:
                        ttft_ms = round((time.perf_counter() - started_at) * 1000.0, 1)
                    streamed_chars += len(str(evt.get("delta") or ""))
                if evt_type == "final":
                    usage = evt.get("usage")
                    if not isinstance(usage, dict) or not usage:
                        raw_data = evt.get("rawData")
                        usage = raw_data.get("usage") if isinstance(raw_data, dict) else None
                    if not isinstance(usage, dict):
                        usage = {}
                    agent_cost, quota_after = await asyncio.to_thread(
                        r._consume_agent_quota_sync, username, role, quota_subject, usage,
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
                        asyncio.to_thread(r._consume_agent_quota_sync, username, role, quota_subject, {})
                    )
                    quota_consumed = True
                except Exception as q_exc:
                    logger.warning("流式中断最低配额扣减失败: %s", q_exc)
            raise
        finally:
            elapsed_ms = (time.perf_counter() - started_at) * 1000.0
            record_task = asyncio.create_task(
                r._record_agent_call_safe(
                    username=username,
                    role=role,
                    status_code=upstream_status,
                    elapsed_ms=elapsed_ms,
                    request_params=r._append_ttft_param(request_params, ttft_ms),
                    endpoint="/api/agent/chat/completions/stream",
                )
            )
            r._BACKGROUND_TASKS.add(record_task)
            record_task.add_done_callback(r._BACKGROUND_TASKS.discard)

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def agent_chat_proxy(
    payload: AgentChatProxyRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """用户个人 API Key 聊天端点（后端转发以支持浏览器跨域调用，使用自备 Key，不消耗平台配额）。"""
    r = _routes()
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
        upstream_data = await r._call_upstream_chat(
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
        await r._record_agent_call_safe(
            username=username,
            role=role,
            status_code=upstream_status,
            elapsed_ms=elapsed_ms,
            request_params=request_params,
            endpoint="/api/agent/chat/proxy",
        )


def register_chat_routes(router: APIRouter) -> None:
    router.add_api_route("/chat/completions", agent_chat_completions, methods=["POST"])
    router.add_api_route("/chat/default-proxy", agent_chat_default_proxy, methods=["POST"])
    router.add_api_route("/chat/default-proxy/stream", agent_chat_default_proxy_stream, methods=["POST"])
    router.add_api_route("/chat/proxy/stream", agent_chat_proxy_stream, methods=["POST"])
    router.add_api_route("/chat/completions/stream", agent_chat_completions_stream, methods=["POST"])
    router.add_api_route("/chat/proxy", agent_chat_proxy, methods=["POST"])
