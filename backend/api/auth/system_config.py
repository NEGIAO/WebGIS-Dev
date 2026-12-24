"""
system_config 表的读写操作（带代际感知线程安全写穿缓存）。
"""

import threading
from typing import Dict, Tuple

from .constants import _normalize_avatar_index
from .db import _db_connection, _iso, _utc_now, auth_db_generation

__all__ = [
    "_get_system_config_value_sync",
    "_set_system_config_value_sync",
    "_set_admin_avatar_index_sync",
    "_get_admin_avatar_index_sync",
    "_get_default_basemap_index_sync",
    "_set_default_basemap_index_sync",
    "invalidate_system_config_cache",
]

_cache_lock = threading.Lock()
_config_cache: Dict[str, str] = {}
_cache_gen: int = -1


def invalidate_system_config_cache(key: str | None = None) -> None:
    """清理 system_config 内存缓存（写入/删除或测试重置时调用）。"""
    with _cache_lock:
        if key is None:
            _config_cache.clear()
        else:
            _config_cache.pop(str(key or "").strip(), None)


def _sync_cache_gen_locked() -> None:
    global _cache_gen
    gen = auth_db_generation()
    if gen != _cache_gen:
        _config_cache.clear()
        _cache_gen = gen


def _get_system_config_value_sync(key: str, default: str = "") -> str:
    norm_key = str(key or "").strip()
    with _cache_lock:
        _sync_cache_gen_locked()
        if norm_key in _config_cache:
            cached = _config_cache[norm_key]
            return cached if cached else str(default or "")

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT value FROM system_config WHERE key = ?",
            (norm_key,),
        ).fetchone()

    raw_val = "" if not row else str(dict(row).get("value") or "")
    with _cache_lock:
        _sync_cache_gen_locked()
        _config_cache[norm_key] = raw_val
    return raw_val if raw_val else str(default or "")


def _set_system_config_value_sync(key: str, value: str) -> None:
    norm_key = str(key or "").strip()
    norm_val = str(value or "")
    now_iso = _iso(_utc_now())
    with _db_connection() as conn:
        conn.execute(
            """
            INSERT INTO system_config (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key)
            DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            """,
            (norm_key, norm_val, now_iso),
        )
        conn.commit()
    with _cache_lock:
        _sync_cache_gen_locked()
        _config_cache[norm_key] = norm_val


def _set_admin_avatar_index_sync(new_avatar_index: int) -> int:
    normalized = _normalize_avatar_index(new_avatar_index)
    _set_system_config_value_sync("admin_avatar_index", str(normalized))
    return normalized


def _get_admin_avatar_index_sync() -> int:
    """读取管理员头像索引，缺省保持原有 admin 头像 1。"""
    return _normalize_avatar_index(_get_system_config_value_sync("admin_avatar_index", "1"))


def _get_default_basemap_index_sync() -> int | None:
    """从 system_config 读取默认底图索引，无记录返回 None"""
    raw = _get_system_config_value_sync("default_basemap_index", "")
    if not raw:
        return None
    try:
        return int(raw)
    except (ValueError, TypeError):
        return None


def _set_default_basemap_index_sync(index: int) -> None:
    """将默认底图索引写入 system_config 表"""
    _set_system_config_value_sync("default_basemap_index", str(index))
