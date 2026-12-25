"""管理员概览统计单查询与代际感知短 TTL 缓存。"""

from __future__ import annotations

import threading
import time as _time
from typing import Any, Dict

from api.auth import auth_db_generation, get_auth_db_connection
from config import l3_status_flags
from core.time_utils import iso_now

ADMIN_OVERVIEW_CACHE_TTL_SECONDS = 5.0
_admin_overview_cache_lock = threading.Lock()
_admin_overview_cache: Dict[str, Any] = {
    "populated": False,
    "ts": 0.0,
    "gen": -1,
    "data": None,
}


def invalidate_admin_overview_cache() -> None:
    """管理员改表/发布公告/用户变更后失效概览短 TTL 缓存。"""
    with _admin_overview_cache_lock:
        _admin_overview_cache["populated"] = False
        _admin_overview_cache["ts"] = 0.0
        _admin_overview_cache["gen"] = -1
        _admin_overview_cache["data"] = None


def get_admin_overview_sync(db_connection_factory=None) -> Dict[str, Any]:
    """合并 5 项统计为单条标量子查询，并按 DB 代际 + 短 TTL 缓存。"""
    now_mono = _time.monotonic()
    gen = auth_db_generation()
    with _admin_overview_cache_lock:
        if (
            _admin_overview_cache["populated"]
            and _admin_overview_cache["gen"] == gen
            and (now_mono - float(_admin_overview_cache["ts"])) < ADMIN_OVERVIEW_CACHE_TTL_SECONDS
            and _admin_overview_cache["data"] is not None
        ):
            cached = dict(_admin_overview_cache["data"])
            cached["snapshot_at"] = iso_now()
            return cached

    factory = db_connection_factory or get_auth_db_connection
    with factory() as conn:
        row = conn.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%') AS table_count,
                (SELECT COUNT(*) FROM users) AS total_users,
                (SELECT COUNT(*) FROM sessions) AS total_sessions,
                (SELECT COUNT(*) FROM user_messages) AS total_messages,
                (SELECT COUNT(*) FROM announcements WHERE is_active = 1) AS active_announcement
            """
        ).fetchone()

    row_dict = dict(row) if row is not None else {}
    data = {
        "table_count": int(row_dict.get("table_count") or 0),
        "total_users": int(row_dict.get("total_users") or 0),
        "total_sessions": int(row_dict.get("total_sessions") or 0),
        "total_messages": int(row_dict.get("total_messages") or 0),
        "active_announcement": int(row_dict.get("active_announcement") or 0),
        "l3_env_status": l3_status_flags(),
        "snapshot_at": iso_now(),
    }
    with _admin_overview_cache_lock:
        if auth_db_generation() == gen:
            _admin_overview_cache["populated"] = True
            _admin_overview_cache["ts"] = _time.monotonic()
            _admin_overview_cache["gen"] = gen
            _admin_overview_cache["data"] = dict(data)
    return data
