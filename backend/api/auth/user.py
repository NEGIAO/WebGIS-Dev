"""
用户 CRUD、访客身份管理、用户指标记录。
"""

import asyncio
import logging
import re
import secrets
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, Optional

from config import get_effective_int

from .constants import (
    _normalize_avatar_index,
    _normalize_avatar_url,
    _normalize_display_name,
    _safe_username_for_path,
)
from .db import _db_connection, _iso, _utc_now
from .email_avatar import derive_email_avatar_url, is_github_avatar_url, is_gravatar_avatar_url
from .password import _hash_password

logger = logging.getLogger(__name__)


def _get_user_sync(username: str) -> Optional[Dict[str, Any]]:
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at
            FROM users
            WHERE username = ?
            """,
            (username,),
        ).fetchone()
        return dict(row) if row else None


def _get_user_by_id_sync(user_id: int) -> Optional[Dict[str, Any]]:
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, username, display_name, password_hash, role, avatar_index, avatar_url, email, email_verified, created_at
            FROM users
            WHERE id = ?
            """,
            (int(user_id),),
        ).fetchone()
        return dict(row) if row else None


def _generate_account_username_sync(conn, email: str, display_name: str) -> str:
    """为邮箱账号生成内部兼容 username，避免昵称重复影响历史关联键。"""
    local_part = str(email or "").split("@", 1)[0]
    base = _safe_username_for_path(display_name or local_part or "user").lower()
    if len(base) < 3:
        base = f"user_{base}"
    base = base[:18].strip("._-") or "user"
    # V3.7.12 Code Review：guest_ 前缀专属于游客身份（username = guest_<id>），
    # OAuth 昵称若恰为 guest_xxx 会撞名并污染按前缀识别游客的管理路径。
    if base.startswith("guest_"):
        base = f"user{base[5:]}"

    for index in range(20):
        suffix = secrets.token_hex(3) if index == 0 else secrets.token_hex(4)
        candidate = f"{base}_{suffix}"[:24]
        row = conn.execute("SELECT 1 FROM users WHERE username = ?", (candidate,)).fetchone()
        if row is None:
            return candidate

    return f"user_{secrets.token_hex(9)}"[:24]


def _create_user_sync(
    username: str,
    password: str,
    avatar_index: int = 0,
    email: str = "",
    email_verified: int = 0,
    display_name: str = "",
    avatar_url: Optional[str] = None,
) -> str:
    """
    创建注册用户。

    参数：
    - username: 兼容用户名，为空时自动生成内部键
    - password: 明文密码（内部自动哈希）
    - avatar_index: 头像索引
    - email: 绑定邮箱（可为空）
    - email_verified: 邮箱是否已验证（0/1）
    - avatar_url: 外部头像 URL（可选；未传且邮箱已验证时自动尝试纯数字 QQ 派生；无结果时保留 NULL）

    返回：
    - "ok" 创建成功
    - "username_taken" 用户名已存在
    - "email_taken" 邮箱已被绑定
    """
    created_at = _iso(_utc_now())
    password_hash = _hash_password(password)
    normalized_avatar_index = _normalize_avatar_index(avatar_index)
    normalized_email = email.lower().strip() if email else ""
    normalized_display_name = _normalize_display_name(display_name or username or normalized_email.split("@", 1)[0])
    if avatar_url is not None:
        normalized_avatar_url: Optional[str] = _normalize_avatar_url(avatar_url) or None
    elif int(email_verified or 0) == 1 and normalized_email:
        normalized_avatar_url = derive_email_avatar_url(normalized_email) or None
    else:
        normalized_avatar_url = None

    try:
        with _db_connection() as conn:
            resolved_username = str(username or "").strip()
            if not resolved_username:
                resolved_username = _generate_account_username_sync(conn, normalized_email, normalized_display_name)

            conn.execute(
                """
                INSERT INTO users (
                    username,
                    display_name,
                    password_hash,
                    role,
                    avatar_index,
                    avatar_url,
                    email,
                    email_verified,
                    created_at
                )
                VALUES (?, ?, ?, 'registered', ?, ?, ?, ?, ?)
                """,
                (
                    resolved_username,
                    normalized_display_name,
                    password_hash,
                    normalized_avatar_index,
                    normalized_avatar_url,
                    normalized_email,
                    email_verified,
                    created_at,
                ),
            )
            conn.commit()
        return "ok"
    except sqlite3.IntegrityError as e:
        error_msg = str(e).lower()
        if "email" in error_msg:
            return "email_taken"
        return "username_taken"


def _adopt_email_avatar_if_unset_sync(
    user_id: int,
    avatar_url: str,
    *,
    replace_if_url: str = "",
) -> bool:
    """仅当 users.avatar_url 为 NULL（从未设置）或命中低优先级 URL（GitHub / Gravatar）时写入。

    严格遵循三态契约：用户主动改选预设头像后 avatar_url 为 ''，以及 Google / HF / 自定义 URL，均不会被覆盖。
    """
    normalized = _normalize_avatar_url(avatar_url)
    if not normalized or int(user_id or 0) <= 0:
        return False
    replace_target = str(replace_if_url or "").strip()
    can_replace = bool(
        replace_target
        and (is_github_avatar_url(replace_target) or is_gravatar_avatar_url(replace_target))
    )
    with _db_connection() as conn:
        if can_replace:
            cursor = conn.execute(
                "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url = ?",
                (normalized, int(user_id), replace_if_url),
            )
        else:
            cursor = conn.execute(
                "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url IS NULL",
                (normalized, int(user_id)),
            )
        conn.commit()
        return int(cursor.rowcount or 0) > 0


def _update_user_avatar_url_sync(username: str, avatar_url: str) -> bool:
    """显式更新用户外部头像 URL（供用户主动触发同步邮箱头像）。"""
    normalized = _normalize_avatar_url(avatar_url)
    if not normalized or not str(username or "").strip():
        return False
    with _db_connection() as conn:
        cursor = conn.execute(
            "UPDATE users SET avatar_url = ? WHERE username = ?",
            (normalized, username),
        )
        conn.commit()
        return int(cursor.rowcount or 0) > 0


def _update_user_display_name_sync(username: str, display_name: str) -> Optional[Dict[str, Any]]:
    """更新注册用户昵称并返回最新用户记录。"""
    normalized_display_name = _normalize_display_name(display_name)
    with _db_connection() as conn:
        cursor = conn.execute(
            "UPDATE users SET display_name = ? WHERE username = ?",
            (normalized_display_name, username),
        )
        conn.commit()
        if int(cursor.rowcount or 0) <= 0:
            return None

    return _get_user_sync(username)


def _guest_username_from_uid(guest_uid: str) -> str:
    """由 guest_uid 派生稳定用户名，避免 MAX(id)+1 并发撞名。"""
    uid = str(guest_uid or "").strip()
    if not uid:
        return "guest_anon"
    # guest_uid 形如 guest_{hex16}；压成合法用户名字符并截断
    compact = re.sub(r"[^A-Za-z0-9_]", "", uid)[:24]
    return compact or "guest_anon"


def _guest_visible_username(row_id: int) -> str:
    """游客的可读用户名：guest_<guest_identity_records.id>。

    与前端 getUserDisplayName 的 guest_<no> 同口径，DB 内不再出现
    guest_<hex16> 这类无法人工区分的标识。

    ⚠️ 仅用于**展示/关联**的 username；guest_uid（设备/IP 派生的 hex）
    仍是 HMAC token 验签、在线 presence 去重与配额桶的稳定主键，不得替换。
    """
    try:
        resolved_id = int(row_id or 0)
    except (TypeError, ValueError):
        resolved_id = 0
    return f"guest_{resolved_id}" if resolved_id > 0 else "guest_anon"


def _sync_guest_session_usernames(conn: sqlite3.Connection, guest_uid: str, visible: str) -> None:
    """把同一游客的历史会话 username 对齐为展示名，避免 DB 内两套标识并存。

    尽力而为：老库可能缺 guest_uid 列，测试用内存库可能缺 sessions 表，
    任一失败都不影响身份主流程。历史归档表 expired_sessions 不改写（保留审计原貌）。
    """
    try:
        conn.execute(
            "UPDATE sessions SET username = ? WHERE guest_uid = ? AND role = 'guest' AND username != ?",
            (visible, guest_uid, visible),
        )
        conn.commit()
    except Exception:
        pass


def _canonicalize_guest_username(conn: sqlite3.Connection, guest_uid: str, row_id: int) -> str:
    """把 guest_identity_records.username 规范化为 guest_<id> 并同步会话。

    采用懒迁移：只在游客下次访问时改一行，不做全表 UPDATE，
    避免生产库一次性写入造成锁表或破坏历史审计快照。
    """
    visible = _guest_visible_username(row_id)
    try:
        conn.execute(
            "UPDATE guest_identity_records SET username = ? WHERE id = ? AND username != ?",
            (visible, row_id, visible),
        )
        conn.commit()
    except Exception:
        pass
    _sync_guest_session_usernames(conn, guest_uid, visible)
    return visible


def _get_guest_profile_sync(guest_uid: str = "", username: str = "") -> Optional[Dict[str, Any]]:
    """读取游客资料（兼容缺少 display_name / avatar_index 列的旧库或精简测试库）。"""
    uid = str(guest_uid or "").strip()
    uname = str(username or "").strip()
    if not uid and not uname:
        return None
    where_col = "guest_uid" if uid else "username"
    where_val = uid if uid else uname
    with _db_connection() as conn:
        try:
            row = conn.execute(
                f"SELECT id, guest_uid, username, display_name, avatar_index FROM guest_identity_records WHERE {where_col} = ?",
                (where_val,),
            ).fetchone()
        except sqlite3.OperationalError:
            row = conn.execute(
                f"SELECT id, guest_uid, username FROM guest_identity_records WHERE {where_col} = ?",
                (where_val,),
            ).fetchone()
        if not row:
            return None
        data = dict(row)
        return {
            "id": int(data.get("id") or 0),
            "guest_uid": str(data.get("guest_uid") or "").strip(),
            "username": str(data.get("username") or "").strip(),
            "display_name": str(data.get("display_name") or "").strip(),
            "avatar_index": _normalize_avatar_index(data.get("avatar_index")),
        }


def _update_guest_avatar_index_sync(guest_uid: str, username: str, avatar_index: int) -> bool:
    """更新游客预设头像索引（写入 guest_identity_records）。"""
    normalized_avatar_index = _normalize_avatar_index(avatar_index)
    uid = str(guest_uid or "").strip()
    uname = str(username or "").strip()
    if not uid and not uname:
        return False
    where_col = "guest_uid" if uid else "username"
    where_val = uid if uid else uname
    with _db_connection() as conn:
        cursor = conn.execute(
            f"UPDATE guest_identity_records SET avatar_index = ? WHERE {where_col} = ?",
            (normalized_avatar_index, where_val),
        )
        conn.commit()
        if int(cursor.rowcount or 0) > 0:
            return True
    if uid:
        _get_or_create_guest_username_sync(uid)
        with _db_connection() as conn:
            cursor = conn.execute(
                "UPDATE guest_identity_records SET avatar_index = ? WHERE guest_uid = ?",
                (normalized_avatar_index, uid),
            )
            conn.commit()
            return int(cursor.rowcount or 0) > 0
    return False


def _update_guest_display_name_sync(
    guest_uid: str, username: str, display_name: str
) -> Optional[Dict[str, Any]]:
    """更新游客展示昵称并返回最新游客资料。"""
    normalized_display_name = _normalize_display_name(display_name)
    uid = str(guest_uid or "").strip()
    uname = str(username or "").strip()
    if not uid and not uname:
        return None
    where_col = "guest_uid" if uid else "username"
    where_val = uid if uid else uname
    updated = False
    with _db_connection() as conn:
        cursor = conn.execute(
            f"UPDATE guest_identity_records SET display_name = ? WHERE {where_col} = ?",
            (normalized_display_name, where_val),
        )
        conn.commit()
        updated = int(cursor.rowcount or 0) > 0
    if not updated and uid:
        _get_or_create_guest_username_sync(uid)
        with _db_connection() as conn:
            cursor = conn.execute(
                "UPDATE guest_identity_records SET display_name = ? WHERE guest_uid = ?",
                (normalized_display_name, uid),
            )
            conn.commit()
            updated = int(cursor.rowcount or 0) > 0
    if not updated:
        return None
    return _get_guest_profile_sync(guest_uid=uid, username=uname)


def _get_or_create_guest_username_sync(guest_uid: str) -> Dict[str, Any]:
    """
    获取或创建游客记录，返回用户名、展示序号与已保存的昵称/头像索引。

    - username：规范化为 guest_<id>（guest_identity_records.id），与用户中心展示一致；
      插入时仍先用 guest_uid 派生的临时值占位（此时 id 未知），随后在同一连接内
      用数据库分配的 autoincrement id 回写——不会重现旧版 MAX(id)+1 并发撞名。
    - no：guest_identity_records.id 自增列，即该游客在库内的真序号，
      登录 payload 以 guest_no 回传，前端展示为 guest_<no>。
    """
    resolved = _guest_username_from_uid(guest_uid)
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        try:
            existing = conn.execute(
                "SELECT id, username, last_seen_at, display_name, avatar_index "
                "FROM guest_identity_records WHERE guest_uid = ?",
                (guest_uid,),
            ).fetchone()
        except sqlite3.OperationalError:
            existing = conn.execute(
                "SELECT id, username, last_seen_at FROM guest_identity_records WHERE guest_uid = ?",
                (guest_uid,),
            ).fetchone()
        if existing:
            row = dict(existing)
            row_id = int(row.get("id") or 0)
            stored = str(row.get("username") or "")
            visible = _guest_visible_username(row_id)
            if stored != visible:
                visible = _canonicalize_guest_username(conn, guest_uid, row_id)
            # 活跃游客定期刷新 last_seen_at，避免仅续签/调 API 而未访问 /log-visit 的游客 7 天后被误清
            last_seen_raw = str(row.get("last_seen_at") or "").strip()
            should_touch = not last_seen_raw
            if not should_touch:
                try:
                    last_dt = datetime.fromisoformat(last_seen_raw.replace("Z", "+00:00"))
                    if last_dt.tzinfo is None:
                        last_dt = last_dt.replace(tzinfo=_utc_now().tzinfo)
                    should_touch = (_utc_now() - last_dt).total_seconds() >= 3600
                except ValueError:
                    should_touch = True
            if should_touch:
                try:
                    conn.execute(
                        "UPDATE guest_identity_records SET last_seen_at = ? WHERE guest_uid = ?",
                        (now_iso, guest_uid),
                    )
                    conn.commit()
                except Exception:
                    pass
            return {
                "username": visible,
                "no": row_id,
                "display_name": str(row.get("display_name") or "").strip(),
                "avatar_index": _normalize_avatar_index(row.get("avatar_index")),
            }

        try:
            conn.execute(
                """
                INSERT INTO guest_identity_records (
                    guest_uid,
                    username,
                    role,
                    visit_count,
                    first_seen_at,
                    last_seen_at
                ) VALUES (?, ?, 'guest', 0, ?, ?)
                ON CONFLICT(guest_uid) DO UPDATE SET
                    last_seen_at = excluded.last_seen_at
                """,
                (guest_uid, resolved, now_iso, now_iso),
            )
            conn.commit()
        except Exception:
            pass

        try:
            row = conn.execute(
                "SELECT id, username, display_name, avatar_index "
                "FROM guest_identity_records WHERE guest_uid = ?",
                (guest_uid,),
            ).fetchone()
        except sqlite3.OperationalError:
            row = conn.execute(
                "SELECT id, username FROM guest_identity_records WHERE guest_uid = ?",
                (guest_uid,),
            ).fetchone()
        if row:
            data = dict(row)
            row_id = int(data.get("id") or 0)
            stored = str(data.get("username") or "")
            visible = _guest_visible_username(row_id)
            if stored != visible:
                visible = _canonicalize_guest_username(conn, guest_uid, row_id)
            return {
                "username": visible,
                "no": row_id,
                "display_name": str(data.get("display_name") or "").strip(),
                "avatar_index": _normalize_avatar_index(data.get("avatar_index")),
            }
        return {"username": resolved, "no": 0, "display_name": "", "avatar_index": 0}


def _get_guest_no_sync(guest_uid: str) -> int:
    """
    按 guest_uid 查游客展示序号（guest_identity_records.id 自增真序号）。
    记录不存在返回 0，由调用方兜底（如按 username 再查或取 0）。
    """
    normalized = str(guest_uid or "").strip()
    if not normalized:
        return 0
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT id FROM guest_identity_records WHERE guest_uid = ?",
            (normalized,),
        ).fetchone()
        if not row:
            return 0
        return int(dict(row).get("id") or 0)


def _ensure_user_metric_row_sync(conn: sqlite3.Connection, username: str) -> None:
    conn.execute(
        """
        INSERT INTO user_metrics (username, updated_at)
        VALUES (?, ?)
        ON CONFLICT(username) DO NOTHING
        """,
        (username, _iso(_utc_now())),
    )


def _record_login_sync(username: str) -> None:
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        _ensure_user_metric_row_sync(conn, username)
        conn.execute(
            """
            UPDATE user_metrics
            SET login_count = login_count + 1,
                last_login_at = ?,
                updated_at = ?
            WHERE username = ?
            """,
            (now_iso, now_iso, username),
        )
        conn.commit()


# ─── 游客身份记录保留期清理（V3.7.6 游客身份治理 §3.4）───

def _purge_stale_guest_identities_sync(retention_days: int = 7) -> int:
    """删除 last_seen_at 超过保留期的游客记录，返回删除行数。

    兜底默认与 catalog 登记默认（GUEST_IDENTITY_RETENTION_DAYS=7）对齐，
    实际生效值由 guest_identity_retention_task 每轮经 L2 get_effective_int 读取。
    last_seen_at 由 _get_or_create_guest_username_sync 的 UPSERT 随每次游客
    请求刷新，保留期内活跃的身份不受影响；`_iso` 输出带固定 +08:00 时区后缀，
    ISO 字符串字典序与时间序一致，可直接比较。
    """
    days = int(retention_days or 0)
    if days <= 0:
        return 0
    cutoff_iso = _iso(_utc_now() - timedelta(days=days))
    with _db_connection() as conn:
        stale_usernames: list[str] = []
        try:
            stale_rows = conn.execute(
                "SELECT username FROM guest_identity_records WHERE last_seen_at < ?",
                (cutoff_iso,),
            ).fetchall()
            stale_usernames = [
                str((r["username"] if hasattr(r, "keys") else r[0]) or "").strip()
                for r in stale_rows
                if str((r["username"] if hasattr(r, "keys") else r[0]) or "").strip()
            ]
        except sqlite3.OperationalError:
            stale_usernames = []
        cursor = conn.execute(
            "DELETE FROM guest_identity_records WHERE last_seen_at < ?",
            (cutoff_iso,),
        )
        if stale_usernames:
            safe_guest_usernames = [u for u in stale_usernames if u.startswith("guest_")]
            for i in range(0, len(safe_guest_usernames), 500):
                batch = safe_guest_usernames[i : i + 500]
                placeholders = ", ".join(["?"] * len(batch))
                for table in ("user_preferences", "agent_user_config"):
                    try:
                        conn.execute(
                            f"DELETE FROM {table} WHERE username IN ({placeholders})",
                            tuple(batch),
                        )
                    except sqlite3.OperationalError:
                        pass
        conn.commit()
        return int(cursor.rowcount or 0)


async def guest_identity_retention_task() -> None:
    """游客身份记录保留期清理后台任务：启动即清一次，此后每 24 小时一轮。

    取消安全（CancelledError 原样上抛供 lifespan 收尾）；单轮失败仅告警，
    不终止循环——下个周期自然重试。
    """
    try:
        while True:
            try:
                # 每轮重读 L2 配置：管理员在 DB 调整保留天数后无需重启即可生效。
                # 显式默认取 catalog 登记值（7）：get_effective_int 不传默认时回落 0
                # 而非 catalog 默认，因此必须显式对齐，不得残留旧 90 兜底。
                retention_days = await asyncio.to_thread(
                    get_effective_int,
                    "GUEST_IDENTITY_RETENTION_DAYS",
                    7,
                    minimum=1,
                    maximum=3650,
                )
                deleted = await asyncio.to_thread(_purge_stale_guest_identities_sync, retention_days)
                if deleted:
                    logger.info("游客身份保留期清理完成：删除 %d 条超期记录（保留 %d 天）", deleted, retention_days)
            except Exception:
                logger.warning("游客身份保留期清理失败，等待下个周期重试", exc_info=True)
            await asyncio.sleep(24 * 3600)
    except asyncio.CancelledError:
        raise
