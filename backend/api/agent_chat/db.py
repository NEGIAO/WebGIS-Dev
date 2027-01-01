"""
Agent Chat 数据库 schema、config CRUD、API key 解析、运行时解析。
"""

import json
import logging
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status

from api.auth import auth_db_generation, get_auth_db_connection
from config import get_settings
from core.time_utils import iso_now

from .constants import (
    AGENT_API_KEY_PRIMARY,
    CONFIG_KEY_AGENT_STREAM_MODE,
    CONFIG_KEY_AVAILABLE_MODELS,
    CONFIG_KEY_BASE_URL,
    CONFIG_KEY_DEFAULT_AI_API_KEY,
    CONFIG_KEY_DEFAULT_AI_BASE_URL,
    CONFIG_KEY_DEFAULT_AI_EXTRA_BODY,
    CONFIG_KEY_DEFAULT_AI_MAX_TOKENS,
    CONFIG_KEY_DEFAULT_AI_MODEL,
    CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS,
    CONFIG_KEY_TOP_P,
    CONFIG_KEY_EXTRA_BODY,
    CONFIG_KEY_MAX_TOKENS,
    CONFIG_KEY_MODEL,
    CONFIG_KEY_SYSTEM_PROMPT,
    CONFIG_KEY_TEMPERATURE,
    CONFIG_KEY_TIMEOUT_SECONDS,
    DEFAULT_AGENT_BASE_URL,
    DEFAULT_AGENT_MAX_TOKENS,
    DEFAULT_AGENT_MODEL,
    DEFAULT_AGENT_SYSTEM_PROMPT,
    DEFAULT_AGENT_TEMPERATURE,
    DEFAULT_AGENT_TIMEOUT_SECONDS,
    DEFAULT_AGENT_TOP_P,
    DEFAULT_AGENT_EXTRA_BODY,
    DEFAULT_AI_MAX_TOKENS,
    DEFAULT_AI_TIMEOUT_SECONDS,
    USER_CONFIG_TABLE,
    logger,
)
from .upstream import normalize_stream_mode
from .utils import (
    _normalize_available_models,
    _normalize_base_url,
    _normalize_model,
    _normalize_system_prompt,
    _pick_runtime_model,
    _safe_parse_float,
    _safe_parse_int,
)

def _safe_parse_extra_body(raw: Any, fallback: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    if raw is None:
        return fallback
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return fallback


def _db_connection() -> sqlite3.Connection:
    return get_auth_db_connection()


def _ensure_system_config_table_sync(conn: sqlite3.Connection) -> None:
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS system_config (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
    except Exception as e:
        logger.error(f"Failed to ensure system_config table: {e}")
        raise


def _ensure_api_keys_table_sync(conn: sqlite3.Connection) -> None:
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_keys (
                key_name TEXT PRIMARY KEY,
                key_value TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                updated_by TEXT
            )
            """
        )
    except Exception as e:
        logger.error(f"Failed to ensure api_keys table: {e}")
        raise


_ensure_agent_chat_tables_ready_gen = -1

# 短 TTL 代际感知 system_config 缓存：消除每次对话/配置读取重复查询 SQLite。
_SYSTEM_CONFIG_CACHE_TTL_SECONDS = 15.0
_SYSTEM_CONFIG_CACHE_LOCK = threading.Lock()
_SYSTEM_CONFIG_CACHE: Dict[Tuple[int, Tuple[str, ...]], Tuple[float, Dict[str, str]]] = {}


def _invalidate_agent_config_cache() -> None:
    """清空 Agent system_config 进程内缓存（配置写入或库重建后调用）。"""
    with _SYSTEM_CONFIG_CACHE_LOCK:
        _SYSTEM_CONFIG_CACHE.clear()


def _ensure_agent_chat_tables_sync() -> None:
    """确保 Agent 对话域各表存在（V3.7.7 批次 A：代际守卫，库重建后自动重跑 DDL）"""
    global _ensure_agent_chat_tables_ready_gen
    if _ensure_agent_chat_tables_ready_gen == auth_db_generation():
        return
    try:
        with _db_connection() as conn:
            _ensure_system_config_table_sync(conn)
            _ensure_api_keys_table_sync(conn)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS agent_user_config (
                    username TEXT PRIMARY KEY,
                    api_key TEXT,
                    base_url TEXT,
                    model TEXT,
                    system_prompt TEXT,
                    timeout_seconds INTEGER,
                    max_tokens INTEGER,
                    temperature REAL,
                    top_p REAL,
                    extra_body TEXT,
                    updated_at TEXT NOT NULL,
                    updated_by TEXT
                )
            """)

            try:
                user_cfg_cols = conn.execute("PRAGMA table_info(agent_user_config)").fetchall()
                user_cfg_col_names = {str(dict(row).get("name") or "") for row in user_cfg_cols}
            except Exception as e:
                logger.warning(f"Failed to get user_config columns: {e}")
                user_cfg_col_names = set()

            cols_to_add = [
                ("api_key", "TEXT"),
                ("base_url", "TEXT"),
                ("model", "TEXT"),
                ("system_prompt", "TEXT"),
                ("timeout_seconds", "INTEGER"),
                ("max_tokens", "INTEGER"),
                ("temperature", "REAL"),
                ("top_p", "REAL"),
                ("extra_body", "TEXT"),
                ("updated_by", "TEXT")
            ]
            for col_name, col_type in cols_to_add:
                if col_name not in user_cfg_col_names:
                    try:
                        conn.execute(f"ALTER TABLE agent_user_config ADD COLUMN {col_name} {col_type}")
                    except Exception as e:
                        logger.debug(f"{col_name} may exist: {e}")

            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_agent_user_config_updated_at ON agent_user_config(updated_at)"
            )
            conn.commit()
            _ensure_agent_chat_tables_ready_gen = auth_db_generation()
            logger.debug("Agent chat tables synced successfully")
    except Exception as e:
        logger.error(f"Failed to ensure agent chat tables: {e}")
        raise


def _read_agent_user_config_row_sync(username: str) -> Optional[Dict[str, Any]]:
    _ensure_agent_chat_tables_sync()
    try:
        with _db_connection() as conn:
            row = conn.execute(
                """
                SELECT username, api_key, base_url, model, system_prompt,
                       timeout_seconds, max_tokens, temperature, top_p, extra_body, updated_at, updated_by
                FROM agent_user_config
                WHERE username = ?
                """,
                (str(username or "").strip(),),
            ).fetchone()

        return dict(row) if row else None
    except Exception as e:
        logger.error(f"Failed to read agent user config for {username}: {e}")
        return None


def _upsert_agent_user_config_sync(username: str, updates: Dict[str, Any], updated_by: str = "self") -> Dict[str, Any]:
    _ensure_agent_chat_tables_sync()

    normalized_username = str(username or "").strip()
    if not normalized_username:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid username.")

    try:
        existing = _read_agent_user_config_row_sync(normalized_username) or {"username": normalized_username}
    except Exception as e:
        logger.error(f"Failed to read existing user config: {e}")
        existing = {"username": normalized_username}
    merged = dict(existing)

    def _normalize_optional_text(key: str, max_len: int) -> Optional[str]:
        raw = updates.get(key)
        if raw is None:
            return merged.get(key)
        text = str(raw).strip()
        if not text:
            return None
        return text[:max_len]

    merged["api_key"] = _normalize_optional_text("api_key", 5000)
    merged["base_url"] = _normalize_optional_text("base_url", 240)
    merged["model"] = _normalize_optional_text("model", 160)
    merged["system_prompt"] = _normalize_optional_text("system_prompt", 2000)

    if "timeout_seconds" in updates:
        raw_val = updates.get("timeout_seconds")
        merged["timeout_seconds"] = None if raw_val is None else _safe_parse_int(raw_val, DEFAULT_AGENT_TIMEOUT_SECONDS, 5, 360)
    if "max_tokens" in updates:
        raw_val = updates.get("max_tokens")
        merged["max_tokens"] = None if raw_val is None else _safe_parse_int(raw_val, DEFAULT_AGENT_MAX_TOKENS, 1, 131072)
    if "temperature" in updates:
        raw_val = updates.get("temperature")
        merged["temperature"] = None if raw_val is None else _safe_parse_float(raw_val, DEFAULT_AGENT_TEMPERATURE, 0.0, 2.0)
    if "top_p" in updates:
        raw_val = updates.get("top_p")
        merged["top_p"] = None if raw_val is None else _safe_parse_float(raw_val, DEFAULT_AGENT_TOP_P, 0.0, 1.0)
    if "extra_body" in updates:
        raw_extra_body = updates.get("extra_body")
        if raw_extra_body is None:
            merged["extra_body"] = None
        elif isinstance(raw_extra_body, dict):
            merged["extra_body"] = json.dumps(raw_extra_body, ensure_ascii=False)
        else:
            merged["extra_body"] = str(raw_extra_body)

    if bool(updates.get("clear_personal_key")):
        merged["api_key"] = None

    if bool(updates.get("reset_provider_overrides")):
        merged["base_url"] = None
        merged["model"] = None
        merged["system_prompt"] = None
        merged["timeout_seconds"] = None
        merged["max_tokens"] = None
        merged["temperature"] = None
        merged["top_p"] = None
        merged["extra_body"] = None

    merged["updated_at"] = iso_now()
    merged["updated_by"] = str(updated_by or "self")[:64]

    try:
        with _db_connection() as conn:
            conn.execute(
                """
                INSERT INTO agent_user_config (
                    username, api_key, base_url, model, system_prompt,
                    timeout_seconds, max_tokens, temperature, top_p, extra_body, updated_at, updated_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(username)
                DO UPDATE SET
                    api_key = excluded.api_key,
                    base_url = excluded.base_url,
                    model = excluded.model,
                    system_prompt = excluded.system_prompt,
                    timeout_seconds = excluded.timeout_seconds,
                    max_tokens = excluded.max_tokens,
                    temperature = excluded.temperature,
                    top_p = excluded.top_p,
                    extra_body = excluded.extra_body,
                    updated_at = excluded.updated_at,
                    updated_by = excluded.updated_by
                """,
                (
                    normalized_username,
                    merged.get("api_key"),
                    merged.get("base_url"),
                    merged.get("model"),
                    merged.get("system_prompt"),
                    merged.get("timeout_seconds"),
                    merged.get("max_tokens"),
                    merged.get("temperature"),
                    merged.get("top_p"),
                    merged.get("extra_body"),
                    merged.get("updated_at"),
                    merged.get("updated_by"),
                ),
            )
            conn.commit()
            logger.info(f"User agent config updated for {normalized_username}")
    except Exception as e:
        logger.error(f"Failed to upsert user agent config: {e}")
        raise

    return {
        "username": normalized_username,
        "has_personal_key": bool(str(merged.get("api_key") or "").strip()),
        "provider_overrides": {
            "base_url": str(merged.get("base_url") or "").strip(),
            "model": str(merged.get("model") or "").strip(),
            "system_prompt": str(merged.get("system_prompt") or "").strip(),
            "timeout_seconds": merged.get("timeout_seconds"),
            "max_tokens": merged.get("max_tokens"),
            "temperature": merged.get("temperature"),
            "top_p": merged.get("top_p"),
            "extra_body": _safe_parse_extra_body(merged.get("extra_body")),
        },
        "updated_at": str(merged.get("updated_at") or ""),
        "updated_by": str(merged.get("updated_by") or ""),
    }


def _get_system_config_values_sync(keys: List[str]) -> Dict[str, str]:
    _ensure_agent_chat_tables_sync()
    if not keys:
        return {}

    unique_keys = tuple(sorted({str(k).strip() for k in keys if str(k).strip()}))
    if not unique_keys:
        return {}

    gen = auth_db_generation()
    cache_key = (gen, unique_keys)
    now = time.monotonic()
    with _SYSTEM_CONFIG_CACHE_LOCK:
        cached = _SYSTEM_CONFIG_CACHE.get(cache_key)
        if cached is not None and (now - cached[0]) <= _SYSTEM_CONFIG_CACHE_TTL_SECONDS:
            return dict(cached[1])

    placeholders = ", ".join(["?"] * len(unique_keys))
    sql = f"SELECT key, value FROM system_config WHERE key IN ({placeholders})"

    try:
        with _db_connection() as conn:
            rows = conn.execute(sql, unique_keys).fetchall()

        result: Dict[str, str] = {}
        for row in rows:
            item = dict(row)
            key = str(item.get("key") or "").strip()
            value = str(item.get("value") or "")
            if key:
                result[key] = value
        with _SYSTEM_CONFIG_CACHE_LOCK:
            if len(_SYSTEM_CONFIG_CACHE) > 64:
                _SYSTEM_CONFIG_CACHE.clear()
            _SYSTEM_CONFIG_CACHE[cache_key] = (now, dict(result))
        return result
    except Exception as e:
        logger.error(f"Failed to get system config values: {e}")
        return {}


def _get_agent_provider_config_sync() -> Dict[str, Any]:
    config_values = _get_system_config_values_sync(
        [
            CONFIG_KEY_BASE_URL,
            CONFIG_KEY_MODEL,
            CONFIG_KEY_AVAILABLE_MODELS,
            CONFIG_KEY_SYSTEM_PROMPT,
            CONFIG_KEY_TIMEOUT_SECONDS,
            CONFIG_KEY_MAX_TOKENS,
            CONFIG_KEY_TEMPERATURE,
            CONFIG_KEY_TOP_P,
            CONFIG_KEY_EXTRA_BODY,
            CONFIG_KEY_AGENT_STREAM_MODE,
        ]
    )

    base_url = _normalize_base_url(config_values.get(CONFIG_KEY_BASE_URL, DEFAULT_AGENT_BASE_URL))
    model = _normalize_model(config_values.get(CONFIG_KEY_MODEL, DEFAULT_AGENT_MODEL))
    available_models = _normalize_available_models(config_values.get(CONFIG_KEY_AVAILABLE_MODELS, ""))
    system_prompt = _normalize_system_prompt(
        config_values.get(CONFIG_KEY_SYSTEM_PROMPT, DEFAULT_AGENT_SYSTEM_PROMPT)
    )

    timeout_seconds = _safe_parse_int(
        config_values.get(CONFIG_KEY_TIMEOUT_SECONDS),
        DEFAULT_AGENT_TIMEOUT_SECONDS,
        5,
        360,
    )
    max_tokens = _safe_parse_int(
        config_values.get(CONFIG_KEY_MAX_TOKENS),
        DEFAULT_AGENT_MAX_TOKENS,
        1,
        131072,
    )
    temperature = _safe_parse_float(
        config_values.get(CONFIG_KEY_TEMPERATURE),
        DEFAULT_AGENT_TEMPERATURE,
        0.0,
        2.0,
    )
    top_p = _safe_parse_float(
        config_values.get(CONFIG_KEY_TOP_P),
        DEFAULT_AGENT_TOP_P,
        0.0,
        1.0,
    )
    extra_body = _safe_parse_extra_body(config_values.get(CONFIG_KEY_EXTRA_BODY))

    return {
        "base_url": base_url,
        "model": model,
        "available_models": available_models,
        "system_prompt": system_prompt,
        "timeout_seconds": timeout_seconds,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "top_p": top_p,
        "extra_body": extra_body,
        # V3.7.25：管理员流式默认值（三态，非法值回落 auto）。用户偏好为 default 时继承此值。
        "stream_mode": normalize_stream_mode(config_values.get(CONFIG_KEY_AGENT_STREAM_MODE)),
    }


def _set_agent_provider_config_sync(updates: Dict[str, Any]) -> Dict[str, Any]:
    _ensure_agent_chat_tables_sync()

    now_iso = iso_now()
    rows_to_upsert: List[Tuple[str, str, str]] = []

    if "base_url" in updates:
        rows_to_upsert.append((CONFIG_KEY_BASE_URL, _normalize_base_url(str(updates["base_url"])), now_iso))
    if "model" in updates:
        rows_to_upsert.append((CONFIG_KEY_MODEL, _normalize_model(str(updates["model"])), now_iso))
    if "available_models" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_AVAILABLE_MODELS,
                json.dumps(_normalize_available_models(updates.get("available_models")), ensure_ascii=False),
                now_iso,
            )
        )
    if "system_prompt" in updates:
        rows_to_upsert.append(
            (CONFIG_KEY_SYSTEM_PROMPT, _normalize_system_prompt(str(updates["system_prompt"])), now_iso)
        )
    if "timeout_seconds" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_TIMEOUT_SECONDS,
                str(_safe_parse_int(updates["timeout_seconds"], DEFAULT_AGENT_TIMEOUT_SECONDS, 5, 360)),
                now_iso,
            )
        )
    if "max_tokens" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_MAX_TOKENS,
                str(_safe_parse_int(updates["max_tokens"], DEFAULT_AGENT_MAX_TOKENS, 1, 131072)),
                now_iso,
            )
        )
    if "temperature" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_TEMPERATURE,
                str(_safe_parse_float(updates["temperature"], DEFAULT_AGENT_TEMPERATURE, 0.0, 2.0)),
                now_iso,
            )
        )
    if "top_p" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_TOP_P,
                str(_safe_parse_float(updates["top_p"], DEFAULT_AGENT_TOP_P, 0.0, 1.0)),
                now_iso,
            )
        )
    if "extra_body" in updates:
        extra_body_val = updates.get("extra_body")
        rows_to_upsert.append(
            (
                CONFIG_KEY_EXTRA_BODY,
                json.dumps(extra_body_val, ensure_ascii=False) if extra_body_val is not None else "",
                now_iso,
            )
        )
    if "stream_mode" in updates:
        rows_to_upsert.append(
            (
                CONFIG_KEY_AGENT_STREAM_MODE,
                normalize_stream_mode(updates["stream_mode"]),
                now_iso,
            )
        )

    if rows_to_upsert:
        try:
            with _db_connection() as conn:
                _ensure_system_config_table_sync(conn)
                conn.executemany(
                    """
                    INSERT INTO system_config (key, value, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key)
                    DO UPDATE SET
                        value = excluded.value,
                        updated_at = excluded.updated_at
                    """,
                    rows_to_upsert,
                )
                conn.commit()
                _invalidate_agent_config_cache()
                logger.info(f"Agent config updated with {len(rows_to_upsert)} rows")
        except Exception as e:
            logger.error(f"Failed to set agent provider config: {e}")
            raise

    return _get_agent_provider_config_sync()


def _get_api_key_row_sync(key_name: str) -> Optional[Dict[str, Any]]:
    _ensure_agent_chat_tables_sync()

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT key_name, key_value, updated_at FROM api_keys WHERE key_name = ?",
            (key_name,),
        ).fetchone()

    if row is None:
        return None

    raw = dict(row)
    return {
        "key_name": str(raw.get("key_name") or "").strip(),
        "key_value": str(raw.get("key_value") or ""),
        "updated_at": str(raw.get("updated_at") or ""),
    }


def _resolve_agent_api_key_sync() -> Dict[str, Any]:
    primary = _get_api_key_row_sync(AGENT_API_KEY_PRIMARY)
    if primary and str(primary.get("key_value") or "").strip():
        try:
            from api.api_keys_management import _get_api_key_candidates_sync

            candidates = _get_api_key_candidates_sync(AGENT_API_KEY_PRIMARY)
        except Exception:
            candidates = [str(primary.get("key_value") or "").strip()]
        return {
            "key_name": AGENT_API_KEY_PRIMARY,
            "key_value": str(primary.get("key_value") or "").strip(),
            "key_values": candidates,
            "updated_at": str(primary.get("updated_at") or ""),
            "source": "db-primary",
        }

    env_key = get_settings().agent_api_key
    if env_key:
        return {
            "key_name": "env",
            "key_value": env_key,
            "key_values": [env_key],
            "updated_at": "",
            "source": "env",
        }

    return {
        "key_name": AGENT_API_KEY_PRIMARY,
        "key_value": "",
        "key_values": [],
        "updated_at": "",
        "source": "missing",
    }


def _get_agent_key_status_sync() -> Dict[str, Any]:
    resolved = _resolve_agent_api_key_sync()
    return {
        "key_name": str(resolved.get("key_name") or AGENT_API_KEY_PRIMARY),
        "is_set": bool(str(resolved.get("key_value") or "").strip()),
        "updated_at": str(resolved.get("updated_at") or ""),
        "source": str(resolved.get("source") or "missing"),
        "backup_count": max(0, len(resolved.get("key_values") or []) - 1),
    }


def _resolve_effective_agent_runtime_sync(username: str) -> Dict[str, Any]:
    provider = _get_agent_provider_config_sync()
    key_info = _resolve_agent_api_key_sync()
    user_cfg = _read_agent_user_config_row_sync(username) or {}

    pref_row = None
    try:
        with _db_connection() as conn:
            pref_row = conn.execute(
                "SELECT preferred_agent_model FROM user_preferences WHERE username = ?",
                (str(username or "").strip(),),
            ).fetchone()
    except Exception:
        pref_row = None

    preferred_model = ""
    if pref_row:
        preferred_model = _normalize_model((dict(pref_row).get("preferred_agent_model") or ""))

    personal_key = str(user_cfg.get("api_key") or "").strip()
    use_personal_key = bool(personal_key)
    available_models = _normalize_available_models(provider.get("available_models") or [])
    runtime_model, runtime_model_source, runtime_model_locked = _pick_runtime_model(
        user_override_model=str(user_cfg.get("model") or ""),
        preference_model=preferred_model,
        provider_model=str(provider.get("model") or ""),
    )

    # 个人 base_url 仅在同时配了个人 Key 时生效：否则出站请求会把**平台 Key** 发往该地址
    # （与请求体 override_base_url 同一泄漏语义）。写入侧已在 POST /user-config 用同一护栏拦截，
    # 此处兜住护栏上线前已存库的历史行——无个人 Key 时静默回退平台上游。
    personal_base_url = str(user_cfg.get("base_url") or "").strip() if use_personal_key else ""

    effective = {
        "base_url": _normalize_base_url(str(personal_base_url or provider.get("base_url") or DEFAULT_AGENT_BASE_URL)),
        "model": runtime_model,
        "model_source": runtime_model_source,
        "model_locked": bool(runtime_model_locked),
        "available_models": available_models,
        "system_prompt": _normalize_system_prompt(str(user_cfg.get("system_prompt") or provider.get("system_prompt") or DEFAULT_AGENT_SYSTEM_PROMPT)),
        "timeout_seconds": _safe_parse_int(user_cfg.get("timeout_seconds"), int(provider.get("timeout_seconds") or DEFAULT_AGENT_TIMEOUT_SECONDS), 5, 360),
        # V3.7.15：运行时 clamp 上限对齐 schema（131072）——原跟随 DEFAULT（65536），
        # 管理面保存 131072 会被此处静默压回（分层不一致陷阱）
        "max_tokens": _safe_parse_int(user_cfg.get("max_tokens"), int(provider.get("max_tokens") or DEFAULT_AGENT_MAX_TOKENS), 1, 131072),
        # 用 is None 判定而非 `or`：temperature/top_p 合法取值可为 0.0，
        # `0.0 or DEFAULT` 会把管理员/用户显式设置的 0（确定性输出）静默改回默认值。
        "temperature": _safe_parse_float(
            user_cfg.get("temperature"),
            float(provider.get("temperature")) if provider.get("temperature") is not None else DEFAULT_AGENT_TEMPERATURE,
            0.0,
            2.0,
        ),
        "top_p": _safe_parse_float(
            user_cfg.get("top_p"),
            float(provider.get("top_p")) if provider.get("top_p") is not None else DEFAULT_AGENT_TOP_P,
            0.0,
            1.0,
        ),
        "extra_body": _safe_parse_extra_body(user_cfg.get("extra_body"), provider.get("extra_body") or DEFAULT_AGENT_EXTRA_BODY),
        "api_key": personal_key if use_personal_key else str(key_info.get("key_value") or "").strip(),
        "api_key_candidates": [personal_key] if use_personal_key else list(key_info.get("key_values") or []),
        "api_key_source": "user-personal" if use_personal_key else str(key_info.get("source") or "missing"),
        "has_personal_key": use_personal_key,
    }

    return effective


def _cache_available_models_sync(models: List[Dict[str, Any]]) -> None:
    """缓存当前可用模型列表到 system_config 数据库。"""
    try:
        _ensure_agent_chat_tables_sync()
        model_ids = []
        seen: set[str] = set()
        for model in models:
            model_id = str(model.get("id") or "").strip()
            if model_id and model_id not in seen:
                model_ids.append(model_id)
                seen.add(model_id)

        if not model_ids:
            return

        cache_value = json.dumps(model_ids)

        from core.time_utils import iso_now

        now_iso = iso_now()
        with _db_connection() as conn:
            _ensure_system_config_table_sync(conn)
            conn.execute(
                """
                INSERT INTO system_config (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key)
                DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                """,
                (CONFIG_KEY_AVAILABLE_MODELS, cache_value, now_iso),
            )
            conn.commit()
            _invalidate_agent_config_cache()
            logger.debug(f"Cached {len(model_ids)} models to system_config")
    except Exception as e:
        logger.warning(f"Failed to cache available models: {e}")


def _get_default_ai_config_sync() -> Dict[str, Any]:
    """读取管理员配置的默认 AI（免费共享通道）专属配置。

    完全独立于额度通道（agent_*），不再继承 CONFIG_KEY_EXTRA_BODY，
    防止多渠道网关的思考开关等参数串味至免费上游。
    """
    _ensure_agent_chat_tables_sync()
    config_values = _get_system_config_values_sync(
        [
            CONFIG_KEY_DEFAULT_AI_API_KEY,
            CONFIG_KEY_DEFAULT_AI_BASE_URL,
            CONFIG_KEY_DEFAULT_AI_MODEL,
            CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS,
            CONFIG_KEY_DEFAULT_AI_MAX_TOKENS,
            CONFIG_KEY_DEFAULT_AI_EXTRA_BODY,
        ]
    )

    api_key = str(config_values.get(CONFIG_KEY_DEFAULT_AI_API_KEY, "")).strip()
    base_url = str(config_values.get(CONFIG_KEY_DEFAULT_AI_BASE_URL, "")).strip()
    model = str(config_values.get(CONFIG_KEY_DEFAULT_AI_MODEL, "")).strip()

    timeout_seconds = _safe_parse_int(
        config_values.get(CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS),
        DEFAULT_AI_TIMEOUT_SECONDS,
        minimum=5,
        maximum=360,
    )
    max_tokens = _safe_parse_int(
        config_values.get(CONFIG_KEY_DEFAULT_AI_MAX_TOKENS),
        DEFAULT_AI_MAX_TOKENS,
        minimum=1,
        maximum=131072,
    )
    extra_body_raw = str(config_values.get(CONFIG_KEY_DEFAULT_AI_EXTRA_BODY, "") or "").strip()
    extra_body: Dict[str, Any] = {}
    if extra_body_raw:
        try:
            parsed = json.loads(extra_body_raw)
            if isinstance(parsed, dict):
                extra_body = parsed
        except (json.JSONDecodeError, ValueError):
            pass

    return {
        "api_key": api_key,
        "base_url": base_url,
        "model": model,
        "timeout_seconds": timeout_seconds,
        "max_tokens": max_tokens,
        "extra_body": extra_body,
        "is_configured": bool(api_key and base_url and model),
    }


def _set_default_ai_config_sync(updates: Dict[str, Any]) -> Dict[str, Any]:
    """管理员更新默认 AI（免费共享通道）专属配置到 system_config 表。"""
    _ensure_agent_chat_tables_sync()

    now_iso = iso_now()
    rows_to_upsert: List[Tuple[str, str, str]] = []

    if "api_key" in updates:
        api_key = str(updates["api_key"] or "").strip()
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_API_KEY, api_key, now_iso))
    if "base_url" in updates:
        base_url = _normalize_base_url(str(updates["base_url"] or ""))
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_BASE_URL, base_url, now_iso))
    if "model" in updates:
        model = _normalize_model(str(updates["model"] or ""))
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_MODEL, model, now_iso))
    if "timeout_seconds" in updates:
        timeout_val = _safe_parse_int(updates["timeout_seconds"], DEFAULT_AI_TIMEOUT_SECONDS, minimum=5, maximum=360)
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_TIMEOUT_SECONDS, str(timeout_val), now_iso))
    if "max_tokens" in updates:
        max_tokens_val = _safe_parse_int(updates["max_tokens"], DEFAULT_AI_MAX_TOKENS, minimum=1, maximum=131072)
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_MAX_TOKENS, str(max_tokens_val), now_iso))
    if "extra_body" in updates:
        extra_obj = _safe_parse_extra_body(updates["extra_body"], fallback={})
        if extra_obj is None:
            extra_obj = {}
        rows_to_upsert.append((CONFIG_KEY_DEFAULT_AI_EXTRA_BODY, json.dumps(extra_obj, ensure_ascii=False), now_iso))

    if rows_to_upsert:
        try:
            with _db_connection() as conn:
                _ensure_system_config_table_sync(conn)
                conn.executemany(
                    """
                    INSERT INTO system_config (key, value, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key)
                    DO UPDATE SET
                        value = excluded.value,
                        updated_at = excluded.updated_at
                    """,
                    rows_to_upsert,
                )
                conn.commit()
                _invalidate_agent_config_cache()
                logger.info(f"Default AI config updated with {len(rows_to_upsert)} rows")
        except Exception as e:
            logger.error(f"Failed to set default AI config: {e}")
            raise

    return _get_default_ai_config_sync()
