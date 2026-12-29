"""Available model listing, background model caching, and user model preference endpoints."""

import asyncio
import hashlib
import sys
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field

from api.auth import auth_db_generation, require_api_access_or_guest_noconsume
from core.time_utils import iso_now

from .constants import (
    CONFIG_KEY_AVAILABLE_MODELS,
    DEFAULT_AGENT_BASE_URL,
    DEFAULT_AGENT_TIMEOUT_SECONDS,
    logger,
)
from .db import (
    _cache_available_models_sync,
    _db_connection,
    _get_system_config_values_sync,
)
from .upstream import _models_cache_get, _models_cache_put
from .utils import _normalize_available_models, _normalize_model, _validate_override_base_url_async


def _routes():
    return sys.modules["api.agent_chat.routes"]


class UpdateUserModelPreferenceRequest(BaseModel):
    preferred_model: str = Field(default="", max_length=160)


async def _cache_models_async(models: List[Dict[str, Any]]) -> None:
    """异步包装器，在后台缓存模型列表不阻塞响应。"""
    try:
        await asyncio.to_thread(_cache_available_models_sync, models)
    except Exception as e:
        logger.debug(f"Background model caching failed: {e}")


_pref_table_ready_gen = -1
_MODELS_INFLIGHT: Dict[str, asyncio.Future[Tuple[List[Dict[str, Any]], str]]] = {}


def _models_inflight_key(base_url: str, api_key: str) -> str:
    digest = hashlib.sha256(f"{base_url}|{api_key}".encode("utf-8")).hexdigest()[:24]
    return digest


def _save_user_model_preference_sync(username: str, preferred_model: str) -> None:
    """在工作线程中校验并保存用户模型偏好，避免阻塞事件循环。"""
    global _pref_table_ready_gen
    if preferred_model:
        cached_raw = _get_system_config_values_sync([CONFIG_KEY_AVAILABLE_MODELS]).get(CONFIG_KEY_AVAILABLE_MODELS, "")
        allowed = _normalize_available_models(cached_raw)
        if allowed and preferred_model not in allowed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"不支持的模型: {preferred_model}",
            )

    now_iso = iso_now()
    gen = auth_db_generation()
    with _db_connection() as conn:
        if _pref_table_ready_gen != gen:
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
            _pref_table_ready_gen = gen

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


async def get_available_models(
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
    override_base_url: Optional[str] = Query(default=None, max_length=500),
    override_api_key: Optional[str] = Query(default=None, max_length=5000),
    use_default_ai: bool = False,
    refresh: bool = Query(default=False),
) -> Dict[str, Any]:
    """请求上游模型端点并返回"当前账号真实可用"的模型列表。"""
    r = _routes()
    username = str(session.get("username") or "")
    fallback_reason = None

    override_base_url_clean = str(override_base_url or "").strip()
    override_api_key_clean = str(override_api_key or "").strip()

    if use_default_ai:
        default_config = await asyncio.to_thread(r._get_default_ai_config_sync)
        if not default_config.get("is_configured"):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="默认 AI 专属配置未完成，请联系管理员配置 api_key / base_url / model。",
            )
        base_url = str(default_config.get("base_url") or "").strip()
        api_key = str(default_config.get("api_key") or "").strip()
        api_key_candidates = [api_key] if api_key else []
        current_model = str(default_config.get("model") or "").strip()
        timeout_seconds = DEFAULT_AGENT_TIMEOUT_SECONDS
        api_key_source = "default_ai"
        has_personal_key = False
        override_base_url_clean = ""
        override_api_key_clean = ""
    else:
        runtime = await asyncio.to_thread(r._resolve_effective_agent_runtime_sync, username)
        if override_base_url_clean:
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
        timeout_seconds = int(runtime.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS)
        api_key_source = str(runtime.get("api_key_source") or "missing")
        has_personal_key = bool(runtime.get("has_personal_key"))

    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent key is not configured on backend. Please set platform key or personal key first.",
        )

    upstream_models = []
    upstream_endpoint = ""
    upstream_error = None
    is_leader = False
    cached_hit = None if refresh else _models_cache_get(base_url, api_key)
    if cached_hit is not None:
        upstream_models, upstream_endpoint = cached_hit
    else:
        inflight_key = _models_inflight_key(base_url, api_key)
        existing_fut = None if refresh else _MODELS_INFLIGHT.get(inflight_key)
        if existing_fut is not None:
            try:
                upstream_models, upstream_endpoint = await asyncio.shield(existing_fut)
            except Exception as e:
                upstream_error = str(e)
                logger.warning(f"Failed to fetch models from upstream (shared): {e}, will try fallback cache")
        else:
            is_leader = True
            loop = asyncio.get_running_loop()
            fut: asyncio.Future[Tuple[List[Dict[str, Any]], str]] = loop.create_future()

            def _consume_models_exc(f: asyncio.Future) -> None:
                if not f.cancelled():
                    f.exception()

            fut.add_done_callback(_consume_models_exc)
            if not refresh:
                _MODELS_INFLIGHT[inflight_key] = fut
            try:
                upstream_models, upstream_endpoint = await r._call_upstream_models_with_key_candidates(
                    request,
                    base_url=base_url,
                    api_keys=api_key_candidates,
                    timeout_seconds=timeout_seconds,
                )
                if upstream_models:
                    _models_cache_put(base_url, api_key, upstream_models, upstream_endpoint)
                if not fut.done():
                    fut.set_result((upstream_models, upstream_endpoint))
            except asyncio.CancelledError:
                if not fut.done():
                    fut.set_exception(RuntimeError("upstream models request cancelled"))
                raise
            except BaseException as e:
                if not fut.done():
                    fut.set_exception(e)
                if not isinstance(e, Exception):
                    raise
                upstream_error = str(e)
                logger.warning(f"Failed to fetch models from upstream: {e}, will try fallback cache")
            finally:
                if not refresh:
                    _MODELS_INFLIGHT.pop(inflight_key, None)

    is_custom_upstream = (
        use_default_ai
        or bool(override_base_url_clean or override_api_key_clean)
        or has_personal_key
    )
    if upstream_models and not upstream_error:
        compatible_upstream_models = [
            item for item in upstream_models if bool(item.get("chat_compatible", True))
        ]
        if is_leader and cached_hit is None and not is_custom_upstream:
            cache_task = asyncio.create_task(r._cache_models_async(compatible_upstream_models))
            r._BACKGROUND_TASKS.add(cache_task)
            cache_task.add_done_callback(r._BACKGROUND_TASKS.discard)
    elif upstream_error:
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
            "api_key_source": api_key_source,
            "model_count": len(models),
            "upstream_model_total": len(upstream_models),
            "excluded_non_chat_models": len(incompatible_upstream_models),
            **({"fallback_reason": fallback_reason} if fallback_reason else {}),
        },
    }


async def update_user_model_preference(
    payload: UpdateUserModelPreferenceRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """保存用户或游客的模型偏好设置到 user_preferences 表。"""
    if session.get("requires_email_binding"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="请先绑定并验证邮箱后再保存模型偏好",
        )
    username = str(session.get("username") or "").strip()
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "SESSION_EXPIRED", "message": "登录状态异常，请重新登录"},
        )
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


def register_model_routes(router: APIRouter) -> None:
    router.add_api_route("/models", get_available_models, methods=["GET"])
    router.add_api_route("/user/preference", update_user_model_preference, methods=["PATCH"])
