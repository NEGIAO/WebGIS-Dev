"""User messages, announcements, and personal center statistics DB helpers."""

import sys
from typing import Any, Dict, List, Optional

from api.auth import (
    ROLE_ADMIN,
    _get_admin_avatar_index_sync,
    _iso,
    _normalize_avatar_index,
    _safe_parse_iso,
    _utc_now,
)


def _pkg():
    return sys.modules["api.statistics"]


def _list_recent_messages_sync(limit: int = 30) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 100))

    with _pkg()._db_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, username, content, created_at
            FROM user_messages
            WHERE is_visible = 1
            ORDER BY id DESC
            LIMIT ?
            """,
            (safe_limit,),
        ).fetchall()

    return [dict(row) for row in rows]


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
        return int(cursor.lastrowid or 0)


def _get_active_announcement_sync(username: str) -> Optional[Dict[str, Any]]:
    with _pkg()._db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, message, created_by, created_at, updated_at
            FROM announcements
            WHERE is_active = 1
            ORDER BY updated_at DESC, id DESC
            LIMIT 1
            """
        ).fetchone()

        if row is None:
            return None

        announcement = dict(row)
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


def _get_self_stats_sync(username: str, token: str) -> Dict[str, Any]:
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

        created_row = conn.execute(
            "SELECT created_at FROM users WHERE username = ?",
            (username,),
        ).fetchone()

        session_row = conn.execute(
            "SELECT created_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()

    metrics = dict(metrics_row) if metrics_row else {}
    session_started_at = str((dict(session_row).get("created_at") if session_row else "") or "")

    current_session_seconds = 0
    session_start_dt = _safe_parse_iso(session_started_at)
    if session_start_dt is not None:
        current_session_seconds = max(0, int((_utc_now() - session_start_dt).total_seconds()))

    return {
        "registered_at": str((dict(created_row).get("created_at") if created_row else "") or ""),
        "login_count": int(metrics.get("login_count") or 0),
        "total_login_seconds": int(metrics.get("total_login_seconds") or 0),
        "total_api_calls": int(metrics.get("total_api_calls") or 0),
        "total_visit_count": int(metrics.get("total_visit_count") or 0),
        "last_login_at": metrics.get("last_login_at"),
        "last_logout_at": metrics.get("last_logout_at"),
        "metrics_updated_at": metrics.get("updated_at"),
        "current_session_seconds": current_session_seconds,
    }
