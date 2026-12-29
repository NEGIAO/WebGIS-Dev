"""
前端可安全消费的公开配置。

原则：
- 只输出非密信息与「是否已配置」布尔，绝不回显 L3 明文；
- 供 /api/runtime-config/* 或未来 /api/config/public 端点使用；
- Admin 面板展示 L2 API Key 是否已配置也只取布尔状态。
"""

from __future__ import annotations

import hashlib
import json
import threading
from typing import Any, Dict, Optional, Tuple

from .load import get_int, get_settings, get_str

_public_cache_lock = threading.Lock()
_l2_flags_cache: Dict[str, Any] = {"gen": -1, "ver": -1, "agent_env_key": False, "amap": False}
_public_payload_cache: Dict[str, Any] = {"key": None, "payload": None, "etag": ""}


def invalidate_public_config_cache() -> None:
    """清理公开配置与 L2 布尔状态缓存（测试/变更时调用）。"""
    with _public_cache_lock:
        _l2_flags_cache["gen"] = -1
        _l2_flags_cache["ver"] = -1
        _public_payload_cache["key"] = None
        _public_payload_cache["payload"] = None
        _public_payload_cache["etag"] = ""


def _env_snapshot_for_public_config(version: str = "") -> Tuple[Any, ...]:
    s = get_settings()
    return (
        version,
        s.app_env,
        s.backend_public_url,
        s.frontend_public_url,
        get_str("TURNSTILE_MODE", "off").strip().lower(),
        get_str("TURNSTILE_SITE_KEY", ""),
        get_int("PRESENCE_IDLE_CHALLENGE_SECONDS", 300, minimum=60, maximum=3600),
        get_int("PRESENCE_CHALLENGE_TIMEOUT_SECONDS", 30, minimum=5, maximum=300),
        s.agent_base_url,
        s.agent_model,
        bool(s.google_oauth_client_id and s.google_oauth_client_secret),
        bool(s.github_oauth_client_id and s.github_oauth_client_secret),
        bool(s.huggingface_oauth_client_id and s.huggingface_oauth_client_secret),
        bool(s.smtp_user and s.smtp_password),
        bool(s.supabase_url and s.supabase_key),
    )


def _current_key_versions() -> Tuple[int, int]:
    try:
        from api.api_keys_management import api_key_cache_version
        from api.auth.db import auth_db_generation

        return auth_db_generation(), api_key_cache_version()
    except Exception:
        return -1, -1


def _has_l2_key(key_name: str) -> bool:
    """只返回 L2 API 密钥池是否有候选值，不回显明文。"""
    try:
        from api.api_keys_management import _get_api_key_candidates_sync

        return bool(_get_api_key_candidates_sync(key_name))
    except Exception:
        return False


def _get_l2_feature_flags_sync(gen: int, ver: int) -> Tuple[bool, bool]:
    with _public_cache_lock:
        if _l2_flags_cache["gen"] == gen and _l2_flags_cache["ver"] == ver and gen >= 0 and ver >= 0:
            return bool(_l2_flags_cache["agent_env_key"]), bool(_l2_flags_cache["amap"])
    has_agent = bool(_has_l2_key("agent_api_key"))
    has_amap = bool(_has_l2_key("amap_key"))
    cur_gen, cur_ver = _current_key_versions()
    with _public_cache_lock:
        if gen >= 0 and ver >= 0 and cur_gen == gen and cur_ver == ver:
            _l2_flags_cache["gen"] = gen
            _l2_flags_cache["ver"] = ver
            _l2_flags_cache["agent_env_key"] = has_agent
            _l2_flags_cache["amap"] = has_amap
    return has_agent, has_amap


def get_public_config_cached_fast(version: str = "") -> Optional[Tuple[Dict[str, Any], str]]:
    """纯内存读取已缓存的公开配置与 ETag（零 DB 锁、零线程池切换）。"""
    gen, ver = _current_key_versions()
    if gen < 0 or ver < 0:
        return None
    cache_key = (gen, ver, _env_snapshot_for_public_config(version))
    with _public_cache_lock:
        if _public_payload_cache["key"] == cache_key and _public_payload_cache["payload"] is not None:
            return _public_payload_cache["payload"], str(_public_payload_cache["etag"])
    return None


def get_public_config_payload_with_etag(version: str = "") -> Tuple[Dict[str, Any], str]:
    """构建并缓存公开配置响应体与稳定 ETag（按 auth DB 代际、Key 版本号与非密环境快照失效）。"""
    gen, ver = _current_key_versions()
    env_snap = _env_snapshot_for_public_config(version)
    cache_key = (gen, ver, env_snap)
    if gen >= 0 and ver >= 0:
        with _public_cache_lock:
            if _public_payload_cache["key"] == cache_key and _public_payload_cache["payload"] is not None:
                return _public_payload_cache["payload"], str(_public_payload_cache["etag"])

    has_agent, has_amap = _get_l2_feature_flags_sync(gen, ver)
    (
        ver_str,
        app_env,
        backend_public_url,
        frontend_public_url,
        turnstile_mode,
        turnstile_site_key,
        idle_challenge_seconds,
        challenge_timeout_seconds,
        agent_base_url,
        agent_model,
        oauth_google,
        oauth_github,
        oauth_huggingface,
        email_verification,
        supabase_enabled,
    ) = env_snap
    data: Dict[str, Any] = {
        "app_env": app_env,
        "backend_public_url": backend_public_url,
        "frontend_public_url": frontend_public_url,
        "turnstile": {
            "mode": turnstile_mode,
            "site_key": turnstile_site_key,
        },
        "presence": {
            "idle_challenge_seconds": idle_challenge_seconds,
            "challenge_timeout_seconds": challenge_timeout_seconds,
        },
        "agent": {
            "base_url": agent_base_url,
            "model": agent_model,
        },
        "features": {
            "oauth_google": oauth_google,
            "oauth_github": oauth_github,
            "oauth_huggingface": oauth_huggingface,
            "email_verification": email_verification,
            "agent_env_key": has_agent,
            "amap": has_amap,
            "supabase": supabase_enabled,
        },
    }
    if ver_str:
        data["version"] = ver_str
    payload = {"code": 200, "message": "success", "data": data}
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    etag = f'"{hashlib.sha256(raw).hexdigest()[:16]}"'
    if gen >= 0 and ver >= 0:
        with _public_cache_lock:
            cur_gen, cur_ver = _current_key_versions()
            if cur_gen == gen and cur_ver == ver:
                _public_payload_cache["key"] = cache_key
                _public_payload_cache["payload"] = payload
                _public_payload_cache["etag"] = etag
    return payload, etag


def build_public_config() -> Dict[str, Any]:
    """构建前端安全公开配置字典（无任何 secret 明文）。"""
    s = get_settings()
    return {
        "app_env": s.app_env,
        "backend_public_url": s.backend_public_url,
        "frontend_public_url": s.frontend_public_url,
        "turnstile": {
            "mode": get_str("TURNSTILE_MODE", "off").strip().lower(),
            "site_key": get_str("TURNSTILE_SITE_KEY", ""),
        },
        "presence": {
            "idle_challenge_seconds": get_int(
                "PRESENCE_IDLE_CHALLENGE_SECONDS", 300, minimum=60, maximum=3600
            ),
            "challenge_timeout_seconds": get_int(
                "PRESENCE_CHALLENGE_TIMEOUT_SECONDS", 30, minimum=5, maximum=300
            ),
        },
        "agent": {
            # 非密默认；常变项以 L2 Admin（system_config）为准
            "base_url": s.agent_base_url,
            "model": s.agent_model,
        },
        "features": {
            "oauth_google": bool(s.google_oauth_client_id and s.google_oauth_client_secret),
            "oauth_github": bool(s.github_oauth_client_id and s.github_oauth_client_secret),
            "oauth_huggingface": bool(s.huggingface_oauth_client_id and s.huggingface_oauth_client_secret),
            "email_verification": bool(s.smtp_user and s.smtp_password),
            # 兼容旧字段名：值已改为 L2 管理员 key 池是否配置，不再表示 env/HF Secrets。
            "agent_env_key": bool(_has_l2_key("agent_api_key")),
            "amap": bool(_has_l2_key("amap_key")),
            "supabase": bool(s.supabase_url and s.supabase_key),
        },
    }
