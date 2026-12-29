"""User messages, announcements, and personal center statistics DB helpers."""

import sys
import threading
import time as _time
from typing import Any, Dict, List, Optional

from api.auth import (
    ROLE_ADMIN,
    auth_db_generation,
    _get_admin_avatar_index_sync,
    _iso,
    _normalize_avatar_index,
    _safe_parse_iso,
    _utc_now,
)

ACTIVE_ANNOUNCEMENT_CACHE_TTL_SECONDS = 30.0
RECENT_MESSAGES_CACHE_TTL_SECONDS = 15.0
_announcement_cache_lock = threading.Lock()
_announcement_cache: Dict[str, Any] = {"populated": False, "ts": 0.0, "gen": -1, "data": None}
_messages_cache_lock = threading.Lock()
_messages_cache: Dict[str, Any] = {"populated": False, "ts": 0.0, "gen": -1, "items": []}


def invalidate_recent_messages_cache() -> None:
    """用户发表留言或管理员改写 user_messages 表后失效近期留言缓存。"""
    with _messages_cache_lock:
        _messages_cache["populated"] = False
        _messages_cache["ts"] = 0.0
        _messages_cache["gen"] = -1
        _messages_cache["items"] = []


def invalidate_active_announcement_cache() -> None:
    """管理员发布或修改公告后失效进程内缓存。"""
    with _announcement_cache_lock:
        _announcement_cache["populated"] = False
        _announcement_cache["ts"] = 0.0
        _announcement_cache["gen"] = -1
        _announcement_cache["data"] = None


def _pkg():
    return sys.modules["api.statistics"]


def _list_recent_messages_sync(limit: int = 30) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 100))
    now_mono = _time.monotonic()
    gen = auth_db_generation()
    with _messages_cache_lock:
        if (
            _messages_cache["populated"]
            and _messages_cache["gen"] == gen
            and (now_mono - float(_messages_cache["ts"])) < RECENT_MESSAGES_CACHE_TTL_SECONDS
        ):
            return [dict(item) for item in _messages_cache["items"][:safe_limit]]

    with _pkg()._db_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, username, content, created_at
            FROM user_messages
            WHERE is_visible = 1
            ORDER BY id DESC
            LIMIT 100
            """,
        ).fetchall()

    items = [dict(row) for row in rows]
    with _messages_cache_lock:
        if auth_db_generation() == gen:
            _messages_cache["populated"] = True
            _messages_cache["ts"] = _time.monotonic()
            _messages_cache["gen"] = gen
            _messages_cache["items"] = [dict(item) for item in items]
    return items[:safe_limit]


def _create_user_message_sync(username: str, content: str) -> int:
    now_iso = _iso(_utc_now())

    with _pkg()._db_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO user_messages (username, content, created_at, is_visible)
            VALUES (?, ?, ?, 1)
            """,
            (username, content, now_iso),
        )
        conn.commit()
        row_id = int(cursor.lastrowid or 0)
    invalidate_recent_messages_cache()
    return row_id


def _get_active_announcement_sync(username: str) -> Optional[Dict[str, Any]]:
    now_mono = _time.monotonic()
    gen = auth_db_generation()
    announcement: Optional[Dict[str, Any]] = None
    cache_hit = False

    with _announcement_cache_lock:
        if (
            _announcement_cache["populated"]
            and _announcement_cache["gen"] == gen
            and (now_mono - float(_announcement_cache["ts"])) < ACTIVE_ANNOUNCEMENT_CACHE_TTL_SECONDS
        ):
            cached = _announcement_cache["data"]
            announcement = dict(cached) if cached is not None else None
            cache_hit = True

    if cache_hit and announcement is None:
        return None

    with _pkg()._db_connection() as conn:
        if not cache_hit:
            row = conn.execute(
                """
                SELECT id, message, created_by, created_at, updated_at
                FROM announcements
                WHERE is_active = 1
                ORDER BY updated_at DESC, id DESC
                LIMIT 1
                """
            ).fetchone()
            announcement = dict(row) if row is not None else None
            with _announcement_cache_lock:
                if auth_db_generation() == gen:
                    _announcement_cache["populated"] = True
                    _announcement_cache["ts"] = _time.monotonic()
                    _announcement_cache["gen"] = gen
                    _announcement_cache["data"] = dict(announcement) if announcement is not None else None

        if announcement is None:
            return None

        dismissed = conn.execute(
            """
            SELECT 1 FROM announcement_dismissals
            WHERE username = ? AND announcement_id = ?
            """,
            (username, int(announcement.get("id") or 0)),
        ).fetchone()

    if dismissed is not None:
        return None

    return announcement


def _build_center_user_payload(session: Dict[str, Any], username: str, role: str) -> Dict[str, Any]:
    """构造用户中心所需用户对象，避免覆盖认证接口返回的昵称/头像字段。"""
    display_name = str(session.get("display_name") or username or "").strip()
    email = str(session.get("email") or "").strip()
    avatar_index = (
        _get_admin_avatar_index_sync()
        if role == ROLE_ADMIN
        else _normalize_avatar_index(session.get("avatar_index"))
    )
    return {
        "user_id": int(session.get("user_id") or 0),
        "username": username,
        "display_name": display_name or username,
        "guest_no": max(0, int(session.get("guest_no") or 0)),
        "email": email,
        "email_verified": bool(session.get("email_verified")),
        "requires_email_binding": bool(session.get("requires_email_binding")),
        "role": role,
        "guest_uid": str(session.get("guest_uid") or ""),
        "avatar_index": avatar_index,
        "session_created_at": session.get("created_at"),
        "expires_at": session.get("expires_at"),
        "is_temporary": bool(session.get("is_temporary")),
        "temporary_credential": str(session.get("temporary_credential") or ""),
    }


def _dismiss_announcement_sync(username: str, announcement_id: int) -> None:
    now_iso = _iso(_utc_now())

    with _pkg()._db_connection() as conn:
        conn.execute(
            """
            INSERT INTO announcement_dismissals (username, announcement_id, dismissed_at)
            VALUES (?, ?, ?)
            ON CONFLICT(username, announcement_id)
            DO UPDATE SET dismissed_at = excluded.dismissed_at
            """,
            (username, announcement_id, now_iso),
        )
        conn.commit()


def _get_self_stats_sync(
    username: str,
    token: str,
    *,
    session_created_at: str = "",
    user_created_at: str = "",
) -> Dict[str, Any]:
    need_user_created = not bool(user_created_at)
    need_session_created = not bool(session_created_at)
    with _pkg()._db_connection() as conn:
        metrics_row = conn.execute(
            """
            SELECT
                login_count,
                total_login_seconds,
                total_api_calls,
                total_visit_count,
                last_login_at,
                last_logout_at,
                updated_at
            FROM user_metrics
            WHERE username = ?
            """,
            (username,),
        ).fetchone()

        created_row = (
            conn.execute(
                "SELECT created_at FROM users WHERE username = ?",
                (username,),
            ).fetchone()
            if need_user_created
            else None
        )

        session_row = (
            conn.execute(
                "SELECT created_at FROM sessions WHERE token = ?",
                (token,),
            ).fetchone()
            if need_session_created
            else None
        )

    metrics = dict(metrics_row) if metrics_row else {}
    session_started_at = (
        str(session_created_at)
        if not need_session_created
        else str((dict(session_row).get("created_at") if session_row else "") or "")
    )
    registered_at = (
        str(user_created_at)
        if not need_user_created
        else str((dict(created_row).get("created_at") if created_row else "") or "")
    )

    current_session_seconds = 0
    session_start_dt = _safe_parse_iso(session_started_at)
    if session_start_dt is not None:
        current_session_seconds = max(0, int((_utc_now() - session_start_dt).total_seconds()))

    return {
        "registered_at": registered_at,
        "login_count": int(metrics.get("login_count") or 0),
        "total_login_seconds": int(metrics.get("total_login_seconds") or 0),
        "total_api_calls": int(metrics.get("total_api_calls") or 0),
        "total_visit_count": int(metrics.get("total_visit_count") or 0),
        "last_login_at": metrics.get("last_login_at"),
        "last_logout_at": metrics.get("last_logout_at"),
        "metrics_updated_at": metrics.get("updated_at"),
        "current_session_seconds": current_session_seconds,
    }
