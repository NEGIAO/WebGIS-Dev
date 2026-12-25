"""Global realtime DB aggregation snapshot (10s TTL cache) and tracker merge logic."""

import sys
import threading
import time as _time
from datetime import timedelta
from typing import Any, Dict

from api.auth import (
    ONLINE_WINDOW_MINUTES,
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _iso,
    _utc_now,
    normalize_role,
)
from api.auth.constants import SESSION_EXPIRE_HOURS

STATS_DB_CACHE_TTL_SECONDS = 10
_stats_db_cache_lock = threading.Lock()
_stats_db_cache: Dict[str, Any] = {"data": None, "ts": 0.0}


def _pkg():
    return sys.modules["api.statistics"]


def _get_realtime_global_stats_sync() -> Dict[str, Any]:
    pkg = _pkg()
    now = _utc_now()
    now_iso = _iso(now)
    mono_now = _time.monotonic()
    online_cutoff_iso = _iso(now - timedelta(minutes=ONLINE_WINDOW_MINUTES))
    session_created_cutoff_iso = _iso(now - timedelta(hours=SESSION_EXPIRE_HOURS))

    with pkg._stats_db_cache_lock:
        cache = pkg._stats_db_cache
        cache_ts = float(cache.get("ts") or 0.0)
        if cache.get("data") is not None and (mono_now - cache_ts) < STATS_DB_CACHE_TTL_SECONDS:
            return dict(cache["data"])

    with pkg._db_connection() as conn:
        online_sessions = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM sessions
            WHERE expires_at > ? AND last_seen_at > ? AND created_at > ?
            """,
            (now_iso, online_cutoff_iso, session_created_cutoff_iso),
        ).fetchone()

        total_registered_users = conn.execute(
            "SELECT COUNT(*) AS cnt FROM users"
        ).fetchone()

        total_visits = conn.execute(
            "SELECT COUNT(*) AS cnt FROM user_visits"
        ).fetchone()

        total_api_calls = conn.execute(
            "SELECT COALESCE(SUM(total_api_calls), 0) AS total FROM user_metrics"
        ).fetchone()

        total_messages = conn.execute(
            "SELECT COUNT(*) AS cnt FROM user_messages WHERE is_visible = 1"
        ).fetchone()

        try:
            guest_records_row = conn.execute(
                """
                SELECT COUNT(*) AS cnt FROM guest_identity_records
                WHERE last_seen_at > ?
                """,
                (online_cutoff_iso,),
            ).fetchone()
            guest_records_online = int((dict(guest_records_row).get("cnt") if guest_records_row else 0) or 0)
        except Exception:
            guest_records_online = 0

        role_rows = conn.execute(
            """
            SELECT DISTINCT username, role
            FROM sessions
            WHERE expires_at > ? AND last_seen_at > ? AND created_at > ?
            """,
            (now_iso, online_cutoff_iso, session_created_cutoff_iso),
        ).fetchall()

    roles_by_username: Dict[str, set] = {}
    for row in role_rows:
        row_data = dict(row)
        username = str(row_data.get("username") or "")
        if not username:
            continue
        roles_by_username.setdefault(username, set()).add(
            normalize_role(row_data.get("role"), username)
        )

    role_online: Dict[str, int] = {}
    for normalized_roles in roles_by_username.values():
        if ROLE_ADMIN in normalized_roles:
            resolved = ROLE_ADMIN
        elif ROLE_REGISTERED in normalized_roles:
            resolved = ROLE_REGISTERED
        else:
            resolved = ROLE_GUEST
        role_online[resolved] = int(role_online.get(resolved, 0) + 1)
    online_guests_count = int(role_online.get(ROLE_GUEST, 0))
    online_users_count = len(roles_by_username) - online_guests_count

    result = {
        "online_users": online_users_count,
        "online_guests": online_guests_count,
        "online_guest_records_db": guest_records_online,
        "online_sessions": int((dict(online_sessions).get("cnt") if online_sessions else 0) or 0),
        "total_registered_users": int((dict(total_registered_users).get("cnt") if total_registered_users else 0) or 0),
        "total_visit_count": int((dict(total_visits).get("cnt") if total_visits else 0) or 0),
        "total_api_calls": int((dict(total_api_calls).get("total") if total_api_calls else 0) or 0),
        "total_messages": int((dict(total_messages).get("cnt") if total_messages else 0) or 0),
        "online_by_role": role_online,
        "snapshot_at": now_iso,
    }

    with pkg._stats_db_cache_lock:
        cache = pkg._stats_db_cache
        cache["data"] = dict(result, online_by_role=dict(role_online))
        cache["ts"] = _time.monotonic()

    return dict(result, online_by_role=dict(role_online))


def _merge_online_tracker(
    stats: Dict[str, Any], include_userlist: bool = False
) -> Dict[str, Any]:
    """将内存实时在线口径（OnlineUserTracker）合并进 DB 口径快照。"""
    tracker = _pkg().get_online_tracker()
    realtime_count, realtime_list, realtime_by_role = tracker.snapshot_online_with_roles()

    db_online = int(stats.get("online_users") or 0)
    db_guests = int(stats.get("online_guests") or 0)
    db_sessions = stats.get("online_sessions")
    db_by_role = stats.get("online_by_role")
    guest_online = int(stats.get("online_guest_records_db") or 0)

    stats["online_users_db"] = db_online
    stats["online_guests_db"] = db_guests
    stats["online_sessions_db"] = db_sessions
    stats["online_by_role_db"] = db_by_role
    stats["online_guest_records_db"] = guest_online
    stats["realtime_online_users"] = realtime_count
    if include_userlist:
        stats["realtime_online_userlist"] = realtime_list
    else:
        stats.pop("realtime_online_userlist", None)
    stats["online_users"] = realtime_count
    admin_online = int(realtime_by_role.get(ROLE_ADMIN, 0) or 0)
    registered_online = int(realtime_by_role.get(ROLE_REGISTERED, 0) or 0)
    stats["online_login"] = admin_online + registered_online
    stats["online_guest"] = int(realtime_by_role.get(ROLE_GUEST, 0) or 0)
    stats["online_sessions_presence"] = realtime_count
    stats["online_by_role"] = dict(realtime_by_role)
    return stats
