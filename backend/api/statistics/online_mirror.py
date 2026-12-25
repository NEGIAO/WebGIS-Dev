"""Admin online presence mirror table maintenance and full user statistics list."""

import asyncio
import hashlib
import json
import sqlite3
import sys
from datetime import timedelta
from typing import Any, Dict, List, Optional

from api.auth import ROLE_ADMIN, _iso, _utc_now, normalize_role
from api.auth.constants import SESSION_EXPIRE_HOURS
from api.auth.user import _guest_visible_username
from api.realtime_stats import device_presence_id

from .codec import _normalize_coord_source, _public_ip_for_display, logger

ONLINE_MIRROR_REFRESH_SECONDS = 10


def _pkg():
    return sys.modules["api.statistics"]


def _session_token_sig(token: str) -> str:
    """会话 token 指纹（与 realtime_stats.session_signature 同口径，用于子集校验）。"""
    raw = str(token or "").strip()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16] if raw else ""


def _load_live_session_rows_sync(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """读取当前有效会话（与 auth.session._get_session_sync 的 SESSION_EXPIRE_HOURS 硬截止同口径）。"""
    now = _utc_now()
    cutoff = _iso(now - timedelta(hours=SESSION_EXPIRE_HOURS))
    now_iso = _iso(now)
    rows = conn.execute(
        """
        SELECT token, username, role, guest_uid, guest_device_id, ip, user_agent,
               created_at, expires_at, last_seen_at, ip_city, ip_region, ip_country
        FROM sessions
        WHERE expires_at > ? AND created_at > ?
        """,
        (now_iso, cutoff),
    ).fetchall()
    return [dict(row) for row in rows]


def _match_session_for_presence(
    presence_id: str,
    session_sigs: List[str],
    sessions: List[Dict[str, Any]],
    sessions_by_sig: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    """按 tracker 指纹优先匹配有效 session（支持预索引字典 O(1) 匹配）；回退 username / 设备派生 uid。"""
    if session_sigs:
        if sessions_by_sig is not None:
            for sig in session_sigs:
                if sig and sig in sessions_by_sig:
                    return sessions_by_sig[sig]
        else:
            sig_set = {str(sig) for sig in session_sigs if sig}
            for session in sessions:
                if _session_token_sig(session.get("token")) in sig_set:
                    return session

    if presence_id.startswith("u:"):
        username = presence_id[2:]
        matches = [
            s
            for s in sessions
            if str(s.get("username") or "") == username
            and normalize_role(s.get("role"), username) != "guest"
        ]
        return max(
            matches,
            key=lambda s: str(s.get("last_seen_at") or s.get("created_at") or ""),
            default=None,
        )

    matches = []
    for session in sessions:
        if normalize_role(session.get("role"), str(session.get("username") or "")) != "guest":
            continue
        if str(session.get("guest_uid") or "") == presence_id[2:]:
            matches.append(session)
        elif device_presence_id(session.get("guest_device_id")) == presence_id:
            matches.append(session)
    return max(
        matches,
        key=lambda s: str(s.get("last_seen_at") or s.get("created_at") or ""),
        default=None,
    )


def _mirror_identity_from_session_sync(
    conn: sqlite3.Connection,
    presence_id: str,
    session: Dict[str, Any],
) -> Dict[str, Any]:
    """从命中的有效 session 行派生镜像身份字段；历史身份表不再提供身份真值。"""
    info: Dict[str, Any] = {
        "session_token_sig": _session_token_sig(session.get("token")),
        "display_name": "",
        "role": "guest",
        "identity_type": "guest",
        "guest_uid": "",
        "guest_device_id": "",
        "ip": "",
        "ip_city": "",
        "ip_region": "",
        "ip_country": "",
        "latitude": None,
        "longitude": None,
        "coord_source": "unknown",
        "user_agent": "",
        "first_seen_at": "",
        "last_seen_at": "",
    }
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    display_name = ""
    if role == "guest":
        try:
            row = conn.execute(
                "SELECT id FROM guest_identity_records WHERE guest_uid = ? OR username = ? LIMIT 1",
                (str(session.get("guest_uid") or username), username),
            ).fetchone()
            if row is not None:
                display_name = _guest_visible_username(int(dict(row).get("id") or 0))
        except sqlite3.OperationalError:
            pass
        display_name = display_name or username
    else:
        try:
            row = conn.execute(
                "SELECT display_name FROM users WHERE username = ? LIMIT 1",
                (username,),
            ).fetchone()
            if row is not None:
                display_name = str(dict(row).get("display_name") or "").strip()
        except sqlite3.OperationalError:
            pass
        display_name = display_name or username

    info.update(
        {
            "display_name": display_name,
            "role": role,
            "identity_type": "admin" if role == ROLE_ADMIN else ("guest" if role == "guest" else "registered"),
            "guest_uid": str(session.get("guest_uid") or ""),
            "guest_device_id": str(session.get("guest_device_id") or ""),
            "ip": str(session.get("ip") or ""),
            "ip_city": str(session.get("ip_city") or ""),
            "ip_region": str(session.get("ip_region") or ""),
            "ip_country": str(session.get("ip_country") or ""),
            "user_agent": str(session.get("user_agent") or ""),
            "first_seen_at": str(session.get("created_at") or ""),
            "last_seen_at": str(session.get("last_seen_at") or ""),
        }
    )

    geo_key = str(session.get("guest_uid") or "") if role == "guest" else username
    if geo_key:
        geo_column = "guest_uid" if role == "guest" else "username"
        try:
            geo = conn.execute(
                f"""
                SELECT ip_city, ip_region, ip_country, latitude, longitude, coord_source
                FROM visit_tracking_events
                WHERE {geo_column} = ?
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (geo_key,),
            ).fetchone()
        except sqlite3.OperationalError:
            geo = None
        if geo:
            g = dict(geo)
            if not info["ip_city"]:
                info["ip_city"] = str(g.get("ip_city") or "")
                info["ip_region"] = str(g.get("ip_region") or "")
                info["ip_country"] = str(g.get("ip_country") or "")
            info["latitude"] = g.get("latitude")
            info["longitude"] = g.get("longitude")
            info["coord_source"] = _normalize_coord_source(g.get("coord_source"))
    return info


def _mirror_identity_from_db_sync(conn: sqlite3.Connection, presence_id: str) -> Dict[str, Any]:
    """兼容别名：按 presence_id 查有效 session 后委托新函数（无会话时返回空身份）。"""
    try:
        sessions = _load_live_session_rows_sync(conn)
        session = _match_session_for_presence(presence_id, [], sessions)
    except (sqlite3.OperationalError, AttributeError):
        username = presence_id[2:] if presence_id.startswith("u:") else ""
        if username:
            row = conn.execute(
                "SELECT username, role, guest_uid, guest_device_id, ip, user_agent, "
                "created_at, last_seen_at FROM sessions WHERE username = ? LIMIT 1",
                (username,),
            ).fetchone()
            session = dict(row) if row is not None else None
        else:
            session = None
    if session is not None and not str(session.get("ip_city") or ""):
        try:
            geo_row = conn.execute(
                "SELECT ip_city, ip_region, ip_country FROM sessions "
                "WHERE username = ? ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 1",
                (str(session.get("username") or ""),),
            ).fetchone()
            if geo_row is not None:
                g = dict(geo_row)
                session = dict(session)
                session["ip_city"] = str(g.get("ip_city") or "")
                session["ip_region"] = str(g.get("ip_region") or "")
                session["ip_country"] = str(g.get("ip_country") or "")
        except (sqlite3.OperationalError, AttributeError):
            pass
    if session is None:
        return {
            "session_token_sig": "",
            "display_name": presence_id[2:] if ":" in presence_id else presence_id,
            "role": "guest" if presence_id.startswith("g:") else "registered",
            "identity_type": "guest" if presence_id.startswith("g:") else "registered",
            "guest_uid": presence_id[2:] if presence_id.startswith("g:") else "",
            "guest_device_id": "",
            "ip": "", "ip_city": "", "ip_region": "", "ip_country": "",
            "latitude": None, "longitude": None, "coord_source": "unknown",
            "user_agent": "", "first_seen_at": "", "last_seen_at": "",
        }
    return _mirror_identity_from_session_sync(conn, presence_id, session)


def _refresh_admin_online_mirror_sync() -> int:
    """以 tracker 候选 + sessions 有效行为准重建镜像表（V3.7.16 子集约束）。"""
    pkg = _pkg()
    details = pkg.get_online_tracker().snapshot_details()
    refreshed_at = _iso(_utc_now())
    now_dt = _utc_now()
    active_ids: List[str] = []
    with pkg._db_connection() as conn:
        sessions = _load_live_session_rows_sync(conn)
        sessions_by_sig = {
            _session_token_sig(s.get("token")): s
            for s in sessions
            if s.get("token")
        }
        for item in details:
            presence_id = str(item["presence_id"])
            session = _match_session_for_presence(
                presence_id,
                list(item.get("session_sigs") or []),
                sessions,
                sessions_by_sig=sessions_by_sig,
            )
            if session is None:
                continue
            info = _mirror_identity_from_session_sync(conn, presence_id, session)
            age = float(item.get("last_seen_age_seconds") or 0.0)
            heartbeat_at = _iso(now_dt - timedelta(seconds=age))
            active_ids.append(presence_id)
            conn.execute(
                """
                INSERT OR REPLACE INTO admin_online_presence (
                    presence_id, display_name, role, identity_type, guest_uid,
                    guest_device_id, device_presence_id, client_ids, session_count,
                    sse_connections, ip, ip_city, ip_region, ip_country,
                    latitude, longitude, coord_source, user_agent,
                    first_seen_at, last_seen_at, last_heartbeat_at, refreshed_at,
                    session_token_sig
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    presence_id,
                    info["display_name"],
                    info["role"],
                    info["identity_type"],
                    info["guest_uid"],
                    info["guest_device_id"],
                    ",".join(item.get("device_presence_ids") or []),
                    json.dumps(item.get("client_ids") or []),
                    int(item.get("session_count") or 0),
                    int(item.get("sse_connections") or 0),
                    _public_ip_for_display(info["ip"]),
                    info["ip_city"],
                    info["ip_region"],
                    info["ip_country"],
                    info["latitude"],
                    info["longitude"],
                    info["coord_source"],
                    info["user_agent"],
                    info["first_seen_at"],
                    info["last_seen_at"],
                    heartbeat_at,
                    refreshed_at,
                    info["session_token_sig"],
                ),
            )
        if active_ids:
            placeholders = ",".join("?" for _ in active_ids)
            conn.execute(
                f"DELETE FROM admin_online_presence WHERE presence_id NOT IN ({placeholders})",
                active_ids,
            )
        else:
            conn.execute("DELETE FROM admin_online_presence")
    return len(active_ids)


def _load_admin_online_mirror_sync() -> List[Dict[str, Any]]:
    with _pkg()._db_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM admin_online_presence ORDER BY last_heartbeat_at DESC, presence_id"
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        try:
            item["client_ids"] = json.loads(item.get("client_ids") or "[]")
        except Exception:
            item["client_ids"] = []
        result.append(item)
    return result


async def online_presence_mirror_task(
    interval_seconds: int = ONLINE_MIRROR_REFRESH_SECONDS,
) -> None:
    """后台动态维护管理员在线镜像表；退出时由 lifespan 取消。"""
    while True:
        try:
            await asyncio.to_thread(_refresh_admin_online_mirror_sync)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("管理员在线镜像刷新失败: %s", exc)
        await asyncio.sleep(interval_seconds)


def _list_all_user_stats_sync(limit: int = 500) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 1000))

    with _pkg()._db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                username,
                login_count,
                total_login_seconds,
                total_api_calls,
                total_visit_count,
                last_login_at,
                last_logout_at,
                updated_at
            FROM user_metrics
            ORDER BY total_api_calls DESC, login_count DESC, username ASC
            LIMIT ?
            """,
            (safe_limit,),
        ).fetchall()

    return [dict(row) for row in rows]
