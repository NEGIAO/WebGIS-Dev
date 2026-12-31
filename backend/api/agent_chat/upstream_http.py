"""HTTP client pooling, endpoint/model caches, non-streaming chat, and upstream /models fetching."""

from __future__ import annotations

import hashlib
import sys
import time as _time
from contextlib import asynccontextmanager
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx
from fastapi import HTTPException, Request, status

from core.log_sanitizer import sanitize_log_text
from .constants import logger
from .upstream_parse import (
    _GENERIC_NOT_FOUND_MESSAGES,
    _extract_error_message,
    _safe_json,
    _sanitize_extra_body,
    _sanitize_temperature,
)

# ─── 上游连接池 / 端点探测缓存 / 模型列表缓存 ───
_CHAT_ENDPOINT_CACHE: Dict[str, Tuple[float, str]] = {}
_CHAT_ENDPOINT_CACHE_TTL_SECONDS = 600.0
_CHAT_ENDPOINT_CACHE_MAX_SIZE = 256

_MODELS_CACHE: Dict[Tuple[str, str], Tuple[float, List[Dict[str, Any]], str]] = {}
_MODELS_CACHE_TTL_SECONDS = 180.0
_MODELS_CACHE_MAX_SIZE = 64


def _upstream():
    return sys.modules["api.agent_chat.upstream"]


@asynccontextmanager
async def _http_client_ctx(
    request: Optional[Request],
    timeout: Optional[httpx.Timeout] = None,
) -> AsyncGenerator[httpx.AsyncClient, None]:
    """复用 app.state.http_client；不可用时回退创建禁用重定向的临时客户端。"""
    shared = getattr(getattr(getattr(request, "app", None), "state", None), "http_client", None)
    if isinstance(shared, httpx.AsyncClient):
        yield shared
        return
    kwargs: Dict[str, Any] = {"follow_redirects": False}
    if timeout is not None:
        kwargs["timeout"] = timeout
    async with httpx.AsyncClient(**kwargs) as client:
        yield client


def _ordered_chat_endpoints(normalized_base: str) -> List[str]:
    """按端点缓存重排 /chat/completions 候选，避免每次请求重复探测 404。"""
    default_endpoints = [f"{normalized_base}/chat/completions"]
    if not normalized_base.endswith("/v1"):
        default_endpoints.append(f"{normalized_base}/v1/chat/completions")

    entry = _CHAT_ENDPOINT_CACHE.get(normalized_base)
    if entry is not None:
        ts, cached_ep = entry
        if (_time.monotonic() - ts) <= _CHAT_ENDPOINT_CACHE_TTL_SECONDS and cached_ep in default_endpoints:
            return [cached_ep] + [ep for ep in default_endpoints if ep != cached_ep]
        _CHAT_ENDPOINT_CACHE.pop(normalized_base, None)
    return default_endpoints


def _chat_endpoint_cache_put(normalized_base: str, endpoint: str) -> None:
    if not normalized_base or not endpoint:
        return
    if len(_CHAT_ENDPOINT_CACHE) >= _CHAT_ENDPOINT_CACHE_MAX_SIZE and normalized_base not in _CHAT_ENDPOINT_CACHE:
        oldest = sorted(_CHAT_ENDPOINT_CACHE.items(), key=lambda kv: kv[1][0])
        for stale_key, _ in oldest[: max(1, len(oldest) // 2)]:
            _CHAT_ENDPOINT_CACHE.pop(stale_key, None)
    _CHAT_ENDPOINT_CACHE[normalized_base] = (_time.monotonic(), endpoint)


def _chat_endpoint_cache_evict(normalized_base: str, endpoint: str) -> None:
    entry = _CHAT_ENDPOINT_CACHE.get(normalized_base)
    if entry is not None and entry[1] == endpoint:
        _CHAT_ENDPOINT_CACHE.pop(normalized_base, None)


def _models_cache_key(base_url: str, api_key: str) -> Tuple[str, str]:
    normalized_base = str(base_url or "").strip().rstrip("/")
    # codeql[py/weak-sensitive-data-hashing] 仅用作进程内短暂模型列表缓存键脱敏，非口令存储或鉴权校验
    key_digest = hashlib.sha256(str(api_key or "").encode("utf-8")).hexdigest()[:12]
    return (normalized_base, key_digest)


def _models_cache_get(base_url: str, api_key: str) -> Optional[Tuple[List[Dict[str, Any]], str]]:
    cache_key = _models_cache_key(base_url, api_key)
    entry = _MODELS_CACHE.get(cache_key)
    if entry is None:
        return None
    ts, models, endpoint = entry
    if (_time.monotonic() - ts) > _MODELS_CACHE_TTL_SECONDS:
        _MODELS_CACHE.pop(cache_key, None)
        return None
    return [dict(m) for m in models], endpoint


def _models_cache_put(base_url: str, api_key: str, models: List[Dict[str, Any]], endpoint: str) -> None:
    cache_key = _models_cache_key(base_url, api_key)
    if len(_MODELS_CACHE) >= _MODELS_CACHE_MAX_SIZE and cache_key not in _MODELS_CACHE:
        oldest = sorted(_MODELS_CACHE.items(), key=lambda kv: kv[1][0])
        for stale_key, _ in oldest[: max(1, len(oldest) // 2)]:
            _MODELS_CACHE.pop(stale_key, None)
    _MODELS_CACHE[cache_key] = (_time.monotonic(), [dict(m) for m in models], endpoint)


def _normalize_key_candidates(api_keys: List[str]) -> List[str]:
    result: List[str] = []
    seen: set[str] = set()
    for value in api_keys or []:
        compact = str(value or "").strip()
        if compact and compact not in seen:
            result.append(compact)
            seen.add(compact)
    return result


def _is_agent_key_retryable_error(exc: HTTPException) -> bool:
    if int(exc.status_code or 0) != status.HTTP_503_SERVICE_UNAVAILABLE:
        return False
    detail = str(exc.detail or "").lower()
    return (
        "key" in detail
        or "rate-limit" in detail
        or "rate-limited" in detail
        or "上游鉴权失败" in detail
        or "unauthorized" in detail
    )


async def _call_upstream_chat(
    request: Request,
    *,
    base_url: str,
    api_key: str,
    model: str,
    messages: List[Dict[str, str]],
    timeout_seconds: int,
    max_tokens: int,
    temperature: float,
    top_p: Optional[float] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
) -> Dict[str, Any]:
    up = _upstream()
    normalized_base = str(base_url or "").strip().rstrip("/")
    endpoints = up._ordered_chat_endpoints(normalized_base)

    payload: Dict[str, Any] = {
        "model": model,
        "messages": messages,
        "stream": False,
        "max_tokens": int(max_tokens),
        "temperature": _sanitize_temperature(temperature),
    }
    if top_p is not None:
        payload["top_p"] = float(top_p)
    sanitized_extra_body = _sanitize_extra_body(extra_body)
    if sanitized_extra_body:
        forbidden = {"model", "messages", "max_tokens", "temperature", "api_key", "tools", "tool_choice", "stream", "stream_options"}
        for k, v in sanitized_extra_body.items():
            if not k or k in forbidden:
                continue
            if isinstance(payload.get(k), dict) and isinstance(v, dict):
                merged = dict(payload.get(k))
                merged.update(v)
                payload[k] = merged
                continue
            payload[k] = v

    if tools and isinstance(tools, list) and len(tools) > 0:
        payload["tools"] = tools
        payload["tool_choice"] = tool_choice if tool_choice is not None else "auto"

    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }

    try:
        response = None
        async with up._http_client_ctx(request) as client:
            for endpoint in endpoints:
                response = await client.post(
                    endpoint,
                    json=payload,
                    headers=headers,
                    timeout=max(5, min(360, int(timeout_seconds))),
                )
                if response.status_code not in (404, 405):
                    if 200 <= response.status_code < 300:
                        _chat_endpoint_cache_put(normalized_base, endpoint)
                    break
                _chat_endpoint_cache_evict(normalized_base, endpoint)
                if "model" in _extract_error_message(_safe_json(response)).lower():
                    break
                if endpoint != endpoints[-1]:
                    logger.info("Agent chat endpoint not found (HTTP %s), trying fallback", response.status_code)
                    continue
                break
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Agent service timeout. Please try again later.",
        ) from exc
    except httpx.RequestError as exc:
        reason = str(exc).strip().splitlines()[0][:200] if str(exc).strip() else ""
        detail = "Agent service request failed."
        if reason:
            detail = f"{detail} ({exc.__class__.__name__}: {reason})"
        logger.warning("Agent upstream request error: %s", sanitize_log_text(reason or exc.__class__.__name__))
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        ) from exc

    if response.status_code == 401 or response.status_code == 403:
        detail = "Agent service key is invalid or expired. Please contact admin."
        err_message = _extract_error_message(_safe_json(response))
        if err_message:
            detail = f"上游鉴权失败（HTTP {response.status_code}）：{err_message}"

        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=detail,
        )

    if response.status_code == 429:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent service is rate-limited upstream. Please try later.",
        )

    if response.status_code < 200 or response.status_code >= 300:
        err_message = _extract_error_message(_safe_json(response))

        if response.status_code in (404, 405):
            if err_message.strip().lower() in _GENERIC_NOT_FOUND_MESSAGES:
                err_message = ""
            if err_message:
                detail = f"上游未找到（HTTP {response.status_code}）：{err_message}"
                lowered = err_message.lower()
                if "model" in lowered or ("function" in lowered and "not found" in lowered):
                    detail = f"{detail}。请检查模型名称"
            else:
                detail = f"上游未找到 chat/completions（HTTP {response.status_code}）。请检查 AGENT_BASE_URL"
                if len(endpoints) > 1:
                    detail = f"{detail} 是否缺少 /v1 后缀"
        elif err_message:
            detail = f"上游返回错误（HTTP {response.status_code}）：{err_message}"
        else:
            detail = f"上游返回错误（HTTP {response.status_code}）"

        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail)

    try:
        data = response.json()
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Agent upstream returned non-JSON response.",
        ) from exc

    if not isinstance(data, dict):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Agent upstream response format is invalid.",
        )

    return data


async def _call_upstream_chat_with_key_candidates(
    request: Request,
    *,
    base_url: str,
    api_keys: List[str],
    model: str,
    messages: List[Dict[str, str]],
    timeout_seconds: int,
    max_tokens: int,
    temperature: float,
    top_p: Optional[float] = None,
    extra_body: Optional[Dict[str, Any]] = None,
    tools: Optional[List[Dict[str, Any]]] = None,
    tool_choice: Optional[str] = None,
) -> Dict[str, Any]:
    """按主 key、备用 key 顺序调用上游聊天接口。"""
    candidates = _normalize_key_candidates(api_keys)
    if not candidates:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please contact admin.",
        )

    last_exc: Optional[HTTPException] = None
    for index, api_key in enumerate(candidates):
        try:
            return await _call_upstream_chat(
                request,
                base_url=base_url,
                api_key=api_key,
                model=model,
                messages=messages,
                timeout_seconds=timeout_seconds,
                max_tokens=max_tokens,
                temperature=temperature,
                top_p=top_p,
                extra_body=extra_body,
                tools=tools,
                tool_choice=tool_choice,
            )
        except HTTPException as exc:
            last_exc = exc
            if index < len(candidates) - 1 and _is_agent_key_retryable_error(exc):
                continue
            raise

    raise last_exc or HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Agent service is unavailable.",
    )


def _extract_models_from_upstream_payload(payload: Any) -> List[Dict[str, Any]]:
    """从上游 `/models` 响应中提取标准化模型列表。"""
    rows: List[Any] = []
    if isinstance(payload, list):
        rows = payload
    elif isinstance(payload, dict):
        if isinstance(payload.get("data"), list):
            rows = payload.get("data") or []
        elif isinstance(payload.get("models"), list):
            rows = payload.get("models") or []
        elif isinstance(payload.get("result"), list):
            rows = payload.get("result") or []

    def _normalize_api_type_tokens(raw_value: Any) -> List[str]:
        tokens: List[str] = []
        if raw_value is None:
            return tokens
        if isinstance(raw_value, str):
            text = raw_value.strip()
            if not text:
                return tokens
            for piece in text.replace("|", ",").replace(";", ",").split(","):
                normalized = str(piece or "").strip().lower()
                if normalized:
                    tokens.append(normalized)
            return tokens
        if isinstance(raw_value, (list, tuple, set)):
            for item in raw_value:
                tokens.extend(_normalize_api_type_tokens(item))
            return tokens
        if isinstance(raw_value, dict):
            for key, value in raw_value.items():
                key_text = str(key or "").strip().lower()
                if isinstance(value, bool):
                    if value and key_text:
                        tokens.append(key_text)
                elif value is not None:
                    tokens.extend(_normalize_api_type_tokens(value))
            return tokens
        return tokens

    def _extract_api_types(row: Dict[str, Any]) -> List[str]:
        candidates = [
            row.get("apiType"),
            row.get("api_type"),
            row.get("apiTypes"),
            row.get("api_types"),
            row.get("supportedApiTypes"),
            row.get("supported_api_types"),
            row.get("apiTypeList"),
            row.get("api_type_list"),
            row.get("abilities"),
            row.get("capabilities"),
            row.get("ability"),
            row.get("type"),
        ]
        merged: List[str] = []
        for candidate in candidates:
            merged.extend(_normalize_api_type_tokens(candidate))
        unique: List[str] = []
        seen_local: set[str] = set()
        for token in merged:
            if token not in seen_local:
                seen_local.add(token)
                unique.append(token)
        return unique

    def _infer_chat_compatible(model_id: str, api_types: List[str]) -> bool:
        if api_types:
            if any("openai.chat" in token or token == "chat" or "chat.completion" in token for token in api_types):
                return True
            if any(
                "embedding" in token
                or "rerank" in token
                or "image" in token
                or "speech" in token
                or "audio" in token
                or "asr" in token
                or "tts" in token
                for token in api_types
            ):
                return False
        model_key = str(model_id or "").strip().lower()
        if not model_key:
            return True
        non_chat_hints = [
            "embedding", "rerank", "whisper", "tts", "asr", "stt",
            "vision", "image", "dalle", "flux", "midjourney",
        ]
        if any(hint in model_key for hint in non_chat_hints):
            return False
        return True

    models: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        if isinstance(row, str):
            model_id = str(row).strip()
            model_name = model_id
            owned_by = ""
            api_types = []
        elif isinstance(row, dict):
            model_id = str(row.get("id") or row.get("model") or row.get("name") or "").strip()
            model_name = str(row.get("name") or row.get("display_name") or model_id).strip() or model_id
            owned_by = str(row.get("owned_by") or row.get("provider") or "").strip()
            api_types = _extract_api_types(row)
        else:
            continue

        if not model_id or model_id in seen:
            continue

        models.append(
            {
                "id": model_id,
                "name": model_name,
                "owned_by": owned_by,
                "source": "upstream",
                "api_types": api_types,
                "chat_compatible": _infer_chat_compatible(model_id, api_types),
            }
        )
        seen.add(model_id)

    return models


async def _call_upstream_models(
    request: Request,
    *,
    base_url: str,
    api_key: str,
    timeout_seconds: int,
) -> Tuple[List[Dict[str, Any]], str]:
    """向上游模型服务请求 `/models`。"""
    normalized_base = str(base_url or "").strip().rstrip("/")
    if not normalized_base:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent base URL is not configured.",
        )

    endpoints = [f"{normalized_base}/models"]
    if not normalized_base.endswith("/v1"):
        endpoints.append(f"{normalized_base}/v1/models")

    headers = {
        "Accept": "application/json",
        "Authorization": f"Bearer {api_key}",
    }

    last_status: Optional[int] = None
    last_detail = ""
    try:
        async with _upstream()._http_client_ctx(request) as client:
            for endpoint in endpoints:
                try:
                    response = await client.get(
                        endpoint,
                        headers=headers,
                        timeout=max(5, min(360, int(timeout_seconds))),
                    )
                except httpx.TimeoutException as exc:
                    raise HTTPException(
                        status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                        detail="Agent models endpoint timeout.",
                    ) from exc
                except httpx.RequestError as exc:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail="Agent models request failed.",
                    ) from exc

                if response.status_code == 404:
                    if last_status is None:
                        last_status = 404
                    continue

                if response.status_code in {401, 403}:
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="Agent service key is invalid or expired.",
                    )

                if response.status_code == 429:
                    raise HTTPException(
                        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                        detail="Agent models request is rate-limited upstream.",
                    )

                if response.status_code < 200 or response.status_code >= 300:
                    last_status = int(response.status_code)
                    try:
                        err_payload = response.json()
                        if isinstance(err_payload, dict):
                            last_detail = str(
                                err_payload.get("error", {}).get("message")
                                if isinstance(err_payload.get("error"), dict)
                                else err_payload.get("message")
                                or ""
                            ).strip()
                    except Exception:
                        last_detail = ""
                    continue

                try:
                    payload = response.json()
                except Exception as exc:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail="Agent models endpoint returned non-JSON response.",
                    ) from exc

                models = _extract_models_from_upstream_payload(payload)
                return models, endpoint
    except HTTPException:
        raise

    if last_status == 404:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Agent upstream does not expose a /models endpoint.",
        )

    suffix = f" {last_detail}" if last_detail else ""
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail=f"Agent models request failed (HTTP {last_status or 0}).{suffix}",
    )


async def _call_upstream_models_with_key_candidates(
    request: Request,
    *,
    base_url: str,
    api_keys: List[str],
    timeout_seconds: int,
) -> Tuple[List[Dict[str, Any]], str]:
    """按主 key、备用 key 顺序请求上游模型列表。"""
    candidates = _normalize_key_candidates(api_keys)
    if not candidates:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please contact admin.",
        )

    last_exc: Optional[HTTPException] = None
    for index, api_key in enumerate(candidates):
        try:
            return await _call_upstream_models(
                request,
                base_url=base_url,
                api_key=api_key,
                timeout_seconds=timeout_seconds,
            )
        except HTTPException as exc:
            last_exc = exc
            if index < len(candidates) - 1 and _is_agent_key_retryable_error(exc):
                continue
            raise

    raise last_exc or HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Agent models endpoint is unavailable.",
    )
