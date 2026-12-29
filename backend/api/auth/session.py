"""
会话管理：创建、读取、删除会话，用户密码/头像更新。
"""

import hashlib
import logging
import secrets
import sqlite3
from datetime import timedelta
from typing import Any, Dict, Optional

from services.request_geo import RequestGeo

from .constants import (
    SESSION_EXPIRE_HOURS,
    SESSION_TOUCH_THROTTLE_SECONDS,
    _normalize_avatar_index,
    _normalize_guest_device_id,
    normalize_role,
)
from .db import _db_connection, _iso, _safe_parse_iso, _utc_now
from .password import _hash_password
from .session_archive import (
    ARCHIVE_REASON_EXPIRED,
    ARCHIVE_REASON_REVOKED,
    archive_and_delete_tokens_locked,
    supersede_sessions_locked,
)
from .user import _ensure_user_metric_row_sync

logger = logging.getLogger(__name__)


def _apply_logout_duration_sync(
    conn,
    username: str,
    session_created_at_text: str,
    logout_at,
) -> None:
    created_dt = _safe_parse_iso(session_created_at_text)
    if created_dt is None:
        return

    seconds = max(0, int((logout_at - created_dt).total_seconds()))
    now_iso = _iso(logout_at)

    _ensure_user_metric_row_sync(conn, username)
    conn.execute(
        """
        UPDATE user_metrics
        SET total_login_seconds = total_login_seconds + ?,
            last_logout_at = ?,
            updated_at = ?
        WHERE username = ?
        """,
        (seconds, now_iso, now_iso, username),
    )


def compute_session_token_sig(token: str) -> str:
    """计算会话 token 的 16 位 SHA-256 短指纹（用于 sessions.token_sig 索引与在线追踪）。"""
    raw = str(token or "").strip()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16] if raw else ""


def _create_session_sync(
    username: str,
    role: str,
    ip: str,
    user_agent: str,
    guest_uid: str = "",
    guest_device_id: str = "",
    requires_email_binding: bool = False,
    geo: Optional[RequestGeo] = None,
) -> Dict[str, Any]:
    now = _utc_now()
    expires_at = now + timedelta(hours=SESSION_EXPIRE_HOURS)
    token = secrets.token_urlsafe(32)
    token_sig = compute_session_token_sig(token)
    resolved_role = normalize_role(role, username)

    with _db_connection() as conn:
        # V3.7.12：同一设备重复登录只保留最新一枚 token；旧 token 先归档再删除，
        # 便于回源排查，同时避免 sessions 表被历史 token 无限堆积。
        try:
            supersede_sessions_locked(
                conn,
                keep_token=token,
                guest_uid=str(guest_uid or "").strip() if resolved_role == "guest" else "",
                username=username,
                ip=ip,
                user_agent=user_agent,
                duration_recorder=lambda row: _apply_logout_duration_sync(
                    conn,
                    str(row.get("username") or ""),
                    str(row.get("created_at") or ""),
                    now,
                ),
            )
        except Exception:
            logger.warning("清理同设备旧会话失败，继续签发新 token", exc_info=True)
        try:
            conn.execute(
                """
                INSERT INTO sessions (
                    token,
                    token_sig,
                    username,
                    role,
                    guest_uid,
                    guest_device_id,
                    ip,
                    user_agent,
                    requires_email_binding,
                    created_at,
                    expires_at,
                    last_seen_at,
                    ip_city,
                    ip_region,
                    ip_country
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    token,
                    token_sig,
                    username,
                    resolved_role,
                    str(guest_uid or "").strip(),
                    _normalize_guest_device_id(guest_device_id),
                    ip,
                    user_agent,
                    1 if requires_email_binding else 0,
                    _iso(now),
                    _iso(expires_at),
                    _iso(now),  # 登录即在线（V3.4.60 在线判定心跳基点）
                    str(geo.city if geo else "") or "",
                    str(geo.region if geo else "") or "",
                    str(geo.country if geo else "") or "",
                ),
            )
        except sqlite3.OperationalError:
            conn.execute(
                """
                INSERT INTO sessions (
                    token,
                    username,
                    role,
                    guest_uid,
                    guest_device_id,
                    ip,
                    user_agent,
                    requires_email_binding,
                    created_at,
                    expires_at,
                    last_seen_at,
                    ip_city,
                    ip_region,
                    ip_country
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    token,
                    username,
                    resolved_role,
                    str(guest_uid or "").strip(),
                    _normalize_guest_device_id(guest_device_id),
                    ip,
                    user_agent,
                    1 if requires_email_binding else 0,
                    _iso(now),
                    _iso(expires_at),
                    _iso(now),
                    str(geo.city if geo else "") or "",
                    str(geo.region if geo else "") or "",
                    str(geo.country if geo else "") or "",
                ),
            )
        conn.commit()

    return {
        "token": token,
        "username": username,
        "role": resolved_role,
        "guest_uid": str(guest_uid or "").strip(),
        "guest_device_id": _normalize_guest_device_id(guest_device_id),
        "requires_email_binding": bool(requires_email_binding),
        "created_at": _iso(now),
        "expires_at": _iso(expires_at),
    }


def _drop_presence_on_session_delete(
    *,
    username: str = "",
    session_sig: str = "",
) -> None:
    """会话注销或密码重置使令牌失效时，同步撤销内存实时在线追踪器中的对应信号。"""
    try:
        from api.realtime_stats import get_online_tracker, presence_id_from_fields

        tracker = get_online_tracker()
        if session_sig:
            tracker.drop_presence("", session_sig=session_sig)
        elif username:
            pid = presence_id_from_fields(username=username, role="registered")
            if pid:
                tracker.drop_presence(pid)
    except Exception:
        pass


def _get_session_sync(
    token: str,
    touch_presence: bool = True,
    update_last_seen: bool = True,
) -> Optional[Dict[str, Any]]:
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT token, username, role, guest_uid, guest_device_id, ip, user_agent,
                   requires_email_binding, created_at, expires_at, last_seen_at
            FROM sessions
            WHERE token = ?
            """,
            (token,),
        ).fetchone()

        if row is None:
            return None

        data = dict(row)
        now = _utc_now()
        expires_at = _safe_parse_iso(str(data.get("expires_at") or ""))
        # 旧版本签发的 token 可能带 72h expires_at。无论库里写的是多久，
        # 以 created_at 起算超过 4 小时一律强制作废并删除，三类身份同口径。
        created_at = _safe_parse_iso(str(data.get("created_at") or ""))
        hard_deadline = (
            created_at + timedelta(hours=SESSION_EXPIRE_HOURS) if created_at is not None else None
        )
        if expires_at is None or expires_at <= now or (hard_deadline is not None and hard_deadline <= now):
            _apply_logout_duration_sync(
                conn,
                str(data.get("username") or ""),
                str(data.get("created_at") or ""),
                now,
            )
            # V3.7.12：过期会话先写入 expired_sessions 再删除，保留回源依据
            archive_and_delete_tokens_locked(conn, [token], ARCHIVE_REASON_EXPIRED)
            conn.commit()
            return None

        # 心跳触活（V3.4.60）：节流刷新 last_seen_at，统计侧据此按活跃窗口判在线。
        # 注：注销/离线 beacon/可选追踪路径显式传入 update_last_seen=False，避免无意义写库。
        if update_last_seen:
            last_seen = _safe_parse_iso(str(data.get("last_seen_at") or ""))
            if last_seen is None or (now - last_seen).total_seconds() >= SESSION_TOUCH_THROTTLE_SECONDS:
                try:
                    now_iso = _iso(now)
                    conn.execute(
                        "UPDATE sessions SET last_seen_at = ? WHERE token = ?",
                        (now_iso, token),
                    )
                    conn.commit()
                    data["last_seen_at"] = now_iso
                except Exception:
                    pass  # 心跳属尽力而为，不因统计辅助字段影响鉴权

        # 直接调用 _get_session_sync 的历史路径仍兼容标记活跃；
        #FastAPI 依赖注入路径由 dependencies._mark_active_safe 携带 client_id 统一处理。
        if touch_presence:
            try:
                from api.realtime_stats import (
                    device_presence_id,
                    presence_id_from_fields,
                    session_signature,
                )

                pid = presence_id_from_fields(
                    username=str(data.get("username") or ""),
                    role=str(data.get("role") or ""),
                    guest_uid=str(data.get("guest_uid") or ""),
                    guest_device_id=str(data.get("guest_device_id") or ""),
                    client_ip=str(data.get("ip") or ""),
                    user_agent=str(data.get("user_agent") or ""),
                )
                if pid:
                    from api.realtime_stats import get_online_tracker

                    get_online_tracker().mark_authenticated_activity(
                        pid,
                        session_sig=session_signature(token),
                        device_presence_id=device_presence_id(data.get("guest_device_id")),
                    )
            except Exception:
                pass  # 在线统计为辅助功能，任何异常不影响鉴权

        old_role = str(data.get("role") or "")
        resolved_role = normalize_role(old_role, str(data.get("username") or ""))
        data["role"] = resolved_role
        if old_role != resolved_role:
            conn.execute(
                "UPDATE sessions SET role = ? WHERE token = ?",
                (resolved_role, token),
            )
            conn.commit()

        if resolved_role not in {"guest", "admin"}:
            user_row = conn.execute(
                """
                SELECT id, username, display_name, email, email_verified, avatar_index, avatar_url, created_at
                FROM users
                WHERE username = ?
                """,
                (str(data.get("username") or ""),),
            ).fetchone()
            if user_row is not None:
                user_data = dict(user_row)
                email = str(user_data.get("email") or "").strip()
                email_verified = int(user_data.get("email_verified") or 0)
                requires_binding = not (email and email_verified == 1)
                stored_requires = bool(int(data.get("requires_email_binding") or 0))
                if stored_requires != requires_binding:
                    conn.execute(
                        "UPDATE sessions SET requires_email_binding = ? WHERE token = ?",
                        (1 if requires_binding else 0, token),
                    )
                    conn.commit()

                data.update(
                    {
                        "user_id": int(user_data.get("id") or 0),
                        "display_name": str(user_data.get("display_name") or user_data.get("username") or ""),
                        "email": email,
                        "email_verified": bool(email_verified),
                        "avatar_index": _normalize_avatar_index(user_data.get("avatar_index")),
                        "avatar_url": str(user_data.get("avatar_url") or "").strip(),
                        "user_created_at": str(user_data.get("created_at") or ""),
                        "requires_email_binding": requires_binding,
                        "_user_row": dict(user_data),
                    }
                )
        else:
            data["requires_email_binding"] = False
            if resolved_role == "guest":
                try:
                    guest_uid_val = str(data.get("guest_uid") or "").strip()
                    uname_val = str(data.get("username") or "").strip()
                    if guest_uid_val:
                        guest_row = conn.execute(
                            "SELECT id, display_name, avatar_index FROM guest_identity_records WHERE guest_uid = ?",
                            (guest_uid_val,),
                        ).fetchone()
                    elif uname_val:
                        guest_row = conn.execute(
                            "SELECT id, display_name, avatar_index FROM guest_identity_records WHERE username = ?",
                            (uname_val,),
                        ).fetchone()
                    else:
                        guest_row = None
                    if guest_row is not None:
                        g = dict(guest_row)
                        data["guest_no"] = max(0, int(g.get("id") or 0))
                        data["avatar_index"] = _normalize_avatar_index(g.get("avatar_index"))
                        g_display = str(g.get("display_name") or "").strip()
                        if g_display:
                            data["display_name"] = g_display
                except Exception:
                    pass

        data["_verified_active"] = True
        return data


def _update_session_geo_if_active_sync(token: str, geo: RequestGeo) -> bool:
    """后台异步解析完成后回填会话 IP 归属地（仅更新未过期且尚无城市的活跃会话）。"""
    clean_token = str(token or "").strip()
    if not clean_token or geo is None or not getattr(geo, "resolved", False):
        return False
    city = str(geo.city or "")
    region = str(geo.region or "")
    country = str(geo.country or "")
    if not (city or region or country):
        return False
    now_iso = _iso(_utc_now())
    try:
        with _db_connection() as conn:
            cursor = conn.execute(
                """
                UPDATE sessions
                SET ip_city = ?, ip_region = ?, ip_country = ?
                WHERE token = ? AND expires_at > ? AND (ip_city IS NULL OR ip_city = '')
                """,
                (city, region, country, clean_token, now_iso),
            )
            conn.commit()
            return int(cursor.rowcount or 0) > 0
    except Exception:
        logger.debug("异步回填会话 IP 归属地失败", exc_info=True)
        return False


def is_session_signature_active_sync(session_sig: str) -> bool:
    """检查给定会话短指纹是否在 sessions 表中仍存在未过期有效会话（优先走 token_sig 索引）。"""
    sig = str(session_sig or "").strip()
    if not sig:
        return False
    now = _utc_now()
    now_iso = _iso(now)
    created_cutoff_iso = _iso(now - timedelta(hours=SESSION_EXPIRE_HOURS))
    with _db_connection() as conn:
        try:
            hit = conn.execute(
                "SELECT 1 FROM sessions WHERE token_sig = ? AND expires_at > ? AND created_at > ? LIMIT 1",
                (sig, now_iso, created_cutoff_iso),
            ).fetchone()
            if hit is not None:
                return True
            legacy_rows = conn.execute(
                "SELECT token FROM sessions WHERE (token_sig IS NULL OR token_sig = '') AND expires_at > ? AND created_at > ?",
                (now_iso, created_cutoff_iso),
            ).fetchall()
            matched_tokens = []
            backfills = []
            for row in legacy_rows:
                token = str(row["token"] if hasattr(row, "keys") else row[0] or "")
                if not token:
                    continue
                computed = compute_session_token_sig(token)
                backfills.append((computed, token))
                if computed == sig:
                    matched_tokens.append(token)
            if backfills:
                try:
                    conn.executemany(
                        "UPDATE sessions SET token_sig = ? WHERE token = ?",
                        backfills,
                    )
                    conn.commit()
                except Exception:
                    pass
            return bool(matched_tokens)
        except sqlite3.OperationalError:
            rows = conn.execute(
                "SELECT token FROM sessions WHERE expires_at > ? AND created_at > ?",
                (now_iso, created_cutoff_iso),
            ).fetchall()
    for row in rows:
        token = str(row["token"] if hasattr(row, "keys") else row[0] or "")
        if token and compute_session_token_sig(token) == sig:
            return True
    return False


_DEFAULT_IS_SESSION_SIGNATURE_ACTIVE_SYNC = is_session_signature_active_sync


def revoke_sessions_by_signature_sync(session_sig: str) -> int:
    """按会话令牌短指纹提前失效 sessions 行（优先走 token_sig 索引）。"""
    sig = str(session_sig or "").strip()
    if not sig:
        return 0
    now_iso = _iso(_utc_now())
    with _db_connection() as conn:
        try:
            cursor = conn.execute(
                "UPDATE sessions SET expires_at = ? WHERE token_sig = ?",
                (now_iso, sig),
            )
            revoked = int(cursor.rowcount or 0)
            legacy_rows = conn.execute(
                "SELECT token FROM sessions WHERE token_sig IS NULL OR token_sig = ''"
            ).fetchall()
            matched = []
            backfills = []
            for row in legacy_rows:
                token = str(row["token"] if hasattr(row, "keys") else row[0] or "")
                if not token:
                    continue
                computed = compute_session_token_sig(token)
                backfills.append((computed, token))
                if computed == sig:
                    matched.append(token)
            if backfills:
                conn.executemany(
                    "UPDATE sessions SET token_sig = ? WHERE token = ?",
                    backfills,
                )
            if matched:
                conn.executemany(
                    "UPDATE sessions SET expires_at = ? WHERE token = ?",
                    [(now_iso, token) for token in matched],
                )
                revoked += len(matched)
            if revoked or backfills:
                conn.commit()
            return revoked
        except sqlite3.OperationalError:
            rows = conn.execute("SELECT token FROM sessions").fetchall()
            matched = []
            for row in rows:
                token = str(row["token"] if hasattr(row, "keys") else row[0] or "")
                if not token:
                    continue
                if compute_session_token_sig(token) == sig:
                    matched.append(token)
            if not matched:
                return 0
            conn.executemany(
                "UPDATE sessions SET expires_at = ? WHERE token = ?",
                [(now_iso, token) for token in matched],
            )
            conn.commit()
            return len(matched)


def _delete_session_sync(token: str) -> None:
    now = _utc_now()
    username = ""

    with _db_connection() as conn:
        row = conn.execute(
            "SELECT username, created_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()
        if row is None:
            return

        data = dict(row)
        username = str(data.get("username") or "")
        _apply_logout_duration_sync(
            conn,
            username,
            str(data.get("created_at") or ""),
            now,
        )
        # V3.7.12：注销的 token 同样归档，便于排查「会话为何失效」
        archive_and_delete_tokens_locked(conn, [token], ARCHIVE_REASON_REVOKED)
        conn.commit()

    try:
        from api.realtime_stats import session_signature

        sig = session_signature(token)
    except Exception:
        sig = ""
    _drop_presence_on_session_delete(username=username, session_sig=sig)


def _delete_sessions_by_username_sync(username: str) -> None:
    now = _utc_now()

    with _db_connection() as conn:
        rows = conn.execute(
            "SELECT token, username, created_at FROM sessions WHERE username = ?",
            (username,),
        ).fetchall()

        for row in rows:
            data = dict(row)
            _apply_logout_duration_sync(
                conn,
                str(data.get("username") or ""),
                str(data.get("created_at") or ""),
                now,
            )

        # V3.7.12：整账号注销前先归档全部 token（含游客 uid 命中的行）
        archive_and_delete_tokens_locked(
            conn,
            [str(dict(row).get("token") or "") for row in rows],
            ARCHIVE_REASON_REVOKED,
        )
        conn.commit()

    _drop_presence_on_session_delete(username=username)


def _update_user_password_sync(username: str, new_password: str) -> bool:
    next_password_hash = _hash_password(new_password)

    with _db_connection() as conn:
        cursor = conn.execute(
            "UPDATE users SET password_hash = ? WHERE username = ?",
            (next_password_hash, username),
        )
        conn.commit()
        return int(cursor.rowcount or 0) > 0


def _update_user_avatar_index_sync(username: str, avatar_index: int) -> bool:
    normalized_avatar_index = _normalize_avatar_index(avatar_index)

    with _db_connection() as conn:
        # 用户主动改选预设头像：avatar_url 置为 ''（区别于 NULL=从未设置），
        # 后续 OAuth 登录不再用第三方头像覆盖用户的选择。
        cursor = conn.execute(
            "UPDATE users SET avatar_index = ?, avatar_url = '' WHERE username = ?",
            (normalized_avatar_index, username),
        )
        conn.commit()
        return int(cursor.rowcount or 0) > 0


def _get_user_by_email_sync(email: str) -> Optional[Dict[str, Any]]:
    """
    通过邮箱查询用户信息。

    参数：
    - email: 邮箱地址

    返回：
    - 用户字典（username, password_hash, role, avatar_index, email, email_verified, created_at），未找到返回 None
    """
    normalized_email = email.lower().strip()
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at
            FROM users
            WHERE email = ?
            """,
            (normalized_email,),
        ).fetchone()
        return dict(row) if row else None


def _check_email_taken_sync(email: str) -> bool:
    """
    检查邮箱是否已被其他用户绑定。

    参数：
    - email: 邮箱地址

    返回：
    - True 已被占用，False 可用
    """
    normalized_email = email.lower().strip()
    if not normalized_email:
        return False
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT id FROM users WHERE email = ? AND email != ''",
            (normalized_email,),
        ).fetchone()
        return row is not None


def _update_user_password_by_email_sync(email: str, new_password: str) -> bool:
    """
    通过邮箱更新用户密码（用于密码重置流程）。

    参数：
    - email: 用户绑定的邮箱
    - new_password: 新的明文密码（内部自动哈希）

    返回：
    - True 更新成功，False 未找到用户或更新失败
    """
    normalized_email = email.lower().strip()
    password_hash = _hash_password(new_password)

    try:
        with _db_connection() as conn:
            cursor = conn.execute(
                "UPDATE users SET password_hash = ? WHERE email = ? AND email != ''",
                (password_hash, normalized_email),
            )
            conn.commit()
            return cursor.rowcount > 0
    except Exception:
        return False


def _update_user_email_sync(username: str, email: str, email_verified: int = 1) -> bool | str:
    """
    更新用户的绑定邮箱。

    返回：
    - True 更新成功；"email_taken" 邮箱唯一约束冲突；False 未命中或其它失败
    """
    normalized_email = email.lower().strip()
    try:
        with _db_connection() as conn:
            cursor = conn.execute(
                "UPDATE users SET email = ?, email_verified = ? WHERE username = ?",
                (normalized_email, email_verified, username),
            )
            conn.commit()
            return cursor.rowcount > 0
    except sqlite3.IntegrityError:
        return "email_taken"
    except Exception:
        return False


def _delete_sessions_by_email_sync(email: str) -> None:
    """
    通过邮箱查找用户并注销该账号全部会话（用于密码重置后安全注销）。

    参数：
    - email: 用户绑定的邮箱
    """
    user = _get_user_by_email_sync(email)
    if user:
        _delete_sessions_by_username_sync(str(user.get("username", "")))
