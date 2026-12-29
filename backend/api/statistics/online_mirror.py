"""Admin online presence mirror table maintenance and full user statistics list."""

import asyncio
import hashlib
import json
import sqlite3
import sys
import threading
import time
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple

from api.auth import ROLE_ADMIN, _iso, _utc_now, normalize_role
from api.auth.constants import SESSION_EXPIRE_HOURS
from api.auth import db as _auth_db_mod
from api.auth.db import auth_db_generation
from api.auth.user import _guest_visible_username
from api.realtime_stats import device_presence_id

from .codec import (
    _db_connection as _DEFAULT_STATS_DB_CONN,
    _normalize_coord_source,
    _public_ip_for_display,
    logger,
)

ONLINE_MIRROR_REFRESH_SECONDS = 10
_MIRROR_MAX_SKIP_SECONDS = 60.0

_mirror_state_lock = threading.Lock()
_last_mirror_snapshot: Dict[str, Any] = {
    "gen": None,
    "populated": False,
    "rows_fp": None,
    "last_write_mono": 0.0,
}


def reset_online_mirror_cache() -> None:
    """重置镜像脏比对缓存（测试或手动重建镜像时调用）。"""
    with _mirror_state_lock:
        _last_mirror_snapshot["gen"] = None
        _last_mirror_snapshot["populated"] = False
        _last_mirror_snapshot["rows_fp"] = None
        _last_mirror_snapshot["last_write_mono"] = 0.0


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
                "SELECT id, display_name FROM guest_identity_records WHERE guest_uid = ? OR username = ? LIMIT 1",
                (str(session.get("guest_uid") or username), username),
            ).fetchone()
            if row is not None:
                rd = dict(row)
                display_name = str(rd.get("display_name") or "").strip() or _guest_visible_username(
                    int(rd.get("id") or 0)
                )
        except sqlite3.OperationalError:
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


def _batch_load_mirror_lookups_sync(
    conn: sqlite3.Connection,
    matched: List[Tuple[str, Dict[str, Any], Dict[str, Any]]],
) -> Tuple[Dict[str, str], Dict[str, str], Dict[str, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """批量 IN (...) 查询用户显示名、游客展示名与最近访问地理信息，消除 2N+1。"""
    guest_keys: set[str] = set()
    user_names: set[str] = set()
    for _pid, _item, session in matched:
        uname = str(session.get("username") or "")
        role = normalize_role(session.get("role"), uname)
        if role == "guest":
            g_uid = str(session.get("guest_uid") or uname)
            if g_uid:
                guest_keys.add(g_uid)
            if uname:
                guest_keys.add(uname)
        elif uname:
            user_names.add(uname)

    guest_display_map: Dict[str, str] = {}
    if guest_keys:
        keys = list(guest_keys)
        ph = ",".join("?" for _ in keys)
        try:
            try:
                rows = conn.execute(
                    f"SELECT id, guest_uid, username, display_name FROM guest_identity_records "
                    f"WHERE guest_uid IN ({ph}) OR username IN ({ph})",
                    tuple(keys) + tuple(keys),
                ).fetchall()
            except sqlite3.OperationalError:
                rows = conn.execute(
                    f"SELECT id, guest_uid, username FROM guest_identity_records "
                    f"WHERE guest_uid IN ({ph}) OR username IN ({ph})",
                    tuple(keys) + tuple(keys),
                ).fetchall()
            for r in rows:
                rd = dict(r)
                vis = str(rd.get("display_name") or "").strip() or _guest_visible_username(
                    int(rd.get("id") or 0)
                )
                if vis:
                    g_uid = str(rd.get("guest_uid") or "")
                    g_un = str(rd.get("username") or "")
                    if g_uid:
                        guest_display_map[g_uid] = vis
                    if g_un:
                        guest_display_map[g_un] = vis
        except sqlite3.OperationalError:
            pass

    user_display_map: Dict[str, str] = {}
    if user_names:
        unames = list(user_names)
        ph = ",".join("?" for _ in unames)
        try:
            rows = conn.execute(
                f"SELECT username, display_name FROM users WHERE username IN ({ph})",
                tuple(unames),
            ).fetchall()
            for r in rows:
                rd = dict(r)
                un = str(rd.get("username") or "")
                dn = str(rd.get("display_name") or "").strip()
                if un and dn:
                    user_display_map[un] = dn
        except sqlite3.OperationalError:
            pass

    guest_geo_map: Dict[str, Dict[str, Any]] = {}
    guest_geo_keys = sorted(
        {
            str(s.get("guest_uid") or "")
            for _pid, _item, s in matched
            if normalize_role(s.get("role"), str(s.get("username") or "")) == "guest"
            and str(s.get("guest_uid") or "")
        }
    )
    if guest_geo_keys:
        ph = ",".join("?" for _ in guest_geo_keys)
        try:
            rows = conn.execute(
                f"""
                SELECT guest_uid, ip_city, ip_region, ip_country, latitude, longitude, coord_source
                FROM (
                    SELECT guest_uid, ip_city, ip_region, ip_country, latitude, longitude, coord_source,
                           ROW_NUMBER() OVER (PARTITION BY guest_uid ORDER BY created_at DESC) AS rn
                    FROM visit_tracking_events
                    WHERE guest_uid IN ({ph})
                )
                WHERE rn = 1
                """,
                tuple(guest_geo_keys),
            ).fetchall()
            for r in rows:
                rd = dict(r)
                key = str(rd.get("guest_uid") or "")
                if key:
                    guest_geo_map[key] = rd
        except sqlite3.OperationalError:
            pass

    user_geo_map: Dict[str, Dict[str, Any]] = {}
    if user_names:
        unames = sorted(user_names)
        ph = ",".join("?" for _ in unames)
        try:
            rows = conn.execute(
                f"""
                SELECT username, ip_city, ip_region, ip_country, latitude, longitude, coord_source
                FROM (
                    SELECT username, ip_city, ip_region, ip_country, latitude, longitude, coord_source,
                           ROW_NUMBER() OVER (PARTITION BY username ORDER BY created_at DESC) AS rn
                    FROM visit_tracking_events
                    WHERE username IN ({ph})
                )
                WHERE rn = 1
                """,
                tuple(unames),
            ).fetchall()
            for r in rows:
                rd = dict(r)
                key = str(rd.get("username") or "")
                if key:
                    user_geo_map[key] = rd
        except sqlite3.OperationalError:
            pass

    return guest_display_map, user_display_map, guest_geo_map, user_geo_map


def _build_mirror_row_tuple(
    presence_id: str,
    item: Dict[str, Any],
    session: Dict[str, Any],
    now_dt,
    refreshed_at: str,
    guest_display_map: Dict[str, str],
    user_display_map: Dict[str, str],
    guest_geo_map: Dict[str, Dict[str, Any]],
    user_geo_map: Dict[str, Dict[str, Any]],
) -> Tuple[Any, ...]:
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    if role == "guest":
        g_key = str(session.get("guest_uid") or username)
        display_name = guest_display_map.get(g_key) or guest_display_map.get(username) or username
        geo = guest_geo_map.get(str(session.get("guest_uid") or ""))
    else:
        display_name = user_display_map.get(username) or username
        geo = user_geo_map.get(username)

    ip_city = str(session.get("ip_city") or "")
    ip_region = str(session.get("ip_region") or "")
    ip_country = str(session.get("ip_country") or "")
    latitude = None
    longitude = None
    coord_source = "unknown"
    if geo:
        if not ip_city:
            ip_city = str(geo.get("ip_city") or "")
            ip_region = str(geo.get("ip_region") or "")
            ip_country = str(geo.get("ip_country") or "")
        latitude = geo.get("latitude")
        longitude = geo.get("longitude")
        coord_source = _normalize_coord_source(geo.get("coord_source"))

    age = float(item.get("last_seen_age_seconds") or 0.0)
    heartbeat_at = _iso(now_dt - timedelta(seconds=age))
    return (
        presence_id,
        display_name,
        role,
        "admin" if role == ROLE_ADMIN else ("guest" if role == "guest" else "registered"),
        str(session.get("guest_uid") or ""),
        str(session.get("guest_device_id") or ""),
        ",".join(item.get("device_presence_ids") or []),
        json.dumps(item.get("client_ids") or []),
        int(item.get("session_count") or 0),
        int(item.get("sse_connections") or 0),
        _public_ip_for_display(str(session.get("ip") or "")),
        ip_city,
        ip_region,
        ip_country,
        latitude,
        longitude,
        coord_source,
        str(session.get("user_agent") or ""),
        str(session.get("created_at") or ""),
        str(session.get("last_seen_at") or ""),
        heartbeat_at,
        refreshed_at,
        _session_token_sig(session.get("token")),
    )


def _mirror_rows_fingerprint(rows: List[Tuple[Any, ...]]) -> Tuple[Tuple[Any, ...], ...]:
    """忽略 refreshed_at 与亚秒心跳抖动的镜像状态指纹，判定是否真正需要写库。"""
    # index 20=last_heartbeat_at, 21=refreshed_at
    fp: List[Tuple[Any, ...]] = []
    for r in rows:
        fp.append(r[:20] + (r[22],))
    return tuple(fp)


def _refresh_admin_online_mirror_sync() -> int:
    """以 tracker 候选 + sessions 有效行为准重建镜像表（V3.7.16 子集约束 + 脏比对跳写）。"""
    pkg = _pkg()
    details = pkg.get_online_tracker().snapshot_details()
    use_dirty_cache = pkg._db_connection is _DEFAULT_STATS_DB_CONN
    gen = (auth_db_generation(), str(_auth_db_mod.AUTH_DB_PATH)) if use_dirty_cache else None

    # 0 人在线快路径：已知镜像表为空时直接跳过开连接/查库/fsync（消除 8,640 次空转写/天）
    if not details and use_dirty_cache:
        with _mirror_state_lock:
            if (
                _last_mirror_snapshot["populated"]
                and _last_mirror_snapshot["gen"] == gen
                and _last_mirror_snapshot["rows_fp"] == ()
            ):
                return 0

    now_dt = _utc_now()
    refreshed_at = _iso(now_dt)
    with pkg._db_connection() as conn:
        if not details:
            has_any = conn.execute("SELECT 1 FROM admin_online_presence LIMIT 1").fetchone() is not None
            if has_any:
                conn.execute("DELETE FROM admin_online_presence")
                conn.commit()
            if use_dirty_cache:
                with _mirror_state_lock:
                    _last_mirror_snapshot["gen"] = gen
                    _last_mirror_snapshot["populated"] = True
                    _last_mirror_snapshot["rows_fp"] = ()
            return 0

        sessions = _load_live_session_rows_sync(conn)
        sessions_by_sig = {
            _session_token_sig(s.get("token")): s
            for s in sessions
            if s.get("token")
        }
        matched: List[Tuple[str, Dict[str, Any], Dict[str, Any]]] = []
        for item in details:
            presence_id = str(item["presence_id"])
            session = _match_session_for_presence(
                presence_id,
                list(item.get("session_sigs") or []),
                sessions,
                sessions_by_sig=sessions_by_sig,
            )
            if session is not None:
                matched.append((presence_id, item, session))

        if not matched:
            if use_dirty_cache:
                with _mirror_state_lock:
                    if (
                        _last_mirror_snapshot["populated"]
                        and _last_mirror_snapshot["gen"] == gen
                        and _last_mirror_snapshot["rows_fp"] == ()
                    ):
                        return 0
            has_any = conn.execute("SELECT 1 FROM admin_online_presence LIMIT 1").fetchone() is not None
            if has_any:
                conn.execute("DELETE FROM admin_online_presence")
                conn.commit()
            if use_dirty_cache:
                with _mirror_state_lock:
                    _last_mirror_snapshot["gen"] = gen
                    _last_mirror_snapshot["populated"] = True
                    _last_mirror_snapshot["rows_fp"] = ()
            return 0

        g_disp, u_disp, g_geo, u_geo = _batch_load_mirror_lookups_sync(conn, matched)
        row_tuples = [
            _build_mirror_row_tuple(pid, item, sess, now_dt, refreshed_at, g_disp, u_disp, g_geo, u_geo)
            for pid, item, sess in matched
        ]
        fp = _mirror_rows_fingerprint(row_tuples)
        now_mono = time.monotonic()
        if use_dirty_cache:
            with _mirror_state_lock:
                if (
                    _last_mirror_snapshot["populated"]
                    and _last_mirror_snapshot["gen"] == gen
                    and _last_mirror_snapshot["rows_fp"] == fp
                    and (now_mono - float(_last_mirror_snapshot.get("last_write_mono") or 0.0)) < _MIRROR_MAX_SKIP_SECONDS
                ):
                    return len(row_tuples)

        conn.executemany(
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
            row_tuples,
        )
        active_ids = [r[0] for r in row_tuples]
        placeholders = ",".join("?" for _ in active_ids)
        conn.execute(
            f"DELETE FROM admin_online_presence WHERE presence_id NOT IN ({placeholders})",
            active_ids,
        )
        conn.commit()
        if use_dirty_cache:
            with _mirror_state_lock:
                _last_mirror_snapshot["gen"] = gen
                _last_mirror_snapshot["populated"] = True
                _last_mirror_snapshot["rows_fp"] = fp
                _last_mirror_snapshot["last_write_mono"] = now_mono
    return len(row_tuples)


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
