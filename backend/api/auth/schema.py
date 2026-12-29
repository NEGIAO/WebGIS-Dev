"""
认证数据库 DDL 建表与迁移逻辑。
"""

import asyncio
import hashlib
import logging
import sqlite3

from .db import _db_connection, _iso, _safe_execute, _utc_now, AUTH_DB_PATH, backup_auth_db_for_migration
from core.sqlite_maintenance import ensure_maintenance_event_table, sync_recovery_manifests

logger = logging.getLogger(__name__)

_auth_storage_lock = asyncio.Lock()


def _rebuild_guest_identity_records_table(conn) -> None:
    """
    重建 guest_identity_records 表以添加 id PRIMARY KEY 列。
    SQLite 不支持 ALTER TABLE ADD COLUMN ... PRIMARY KEY，必须通过重建表实现。

    使用 SAVEPOINT 隔离事务：失败时只回滚本次重建操作，不影响外层调用方
    （如 init_auth_tables_sync）已执行的其他 DDL。
    """
    # 1. 检查旧表是否存在
    old_table = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='guest_identity_records'"
    ).fetchone()
    if old_table is None:
        return

    savepoint_name = "sp_rebuild_guest_identity"
    try:
        # 使用 SAVEPOINT 隔离本次重建：失败只回滚到此处，不影响外层事务
        conn.execute(f"SAVEPOINT {savepoint_name}")

        # 2. 清理可能的残留临时表，然后创建新表（带 id 列）
        conn.execute("DROP TABLE IF EXISTS guest_identity_records_new")
        conn.execute("""
            CREATE TABLE guest_identity_records_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                guest_uid TEXT UNIQUE NOT NULL,
                username TEXT NOT NULL DEFAULT 'user',
                display_name TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'guest',
                avatar_index INTEGER NOT NULL DEFAULT 0,
                guest_device_id TEXT,
                ip TEXT,
                coord_source TEXT NOT NULL DEFAULT 'unknown',
                geo_permission TEXT NOT NULL DEFAULT 'unknown',
                encoded_pos TEXT NOT NULL DEFAULT '0',
                last_latitude REAL,
                last_longitude REAL,
                user_agent TEXT,
                visit_count INTEGER NOT NULL DEFAULT 0,
                first_seen_at TEXT NOT NULL DEFAULT '',
                last_seen_at TEXT NOT NULL DEFAULT ''
            )
        """)

        # 3. 迁移数据（从旧表读取可用列）
        old_columns_rows = conn.execute("PRAGMA table_info(guest_identity_records)").fetchall()
        old_column_names = [str(dict(row).get("name") or "") for row in old_columns_rows]

        # 新表的目标列（不含 id，它是自增的）
        new_columns = [
            "guest_uid", "username", "display_name", "role", "avatar_index", "guest_device_id", "ip",
            "coord_source", "geo_permission", "encoded_pos",
            "last_latitude", "last_longitude", "user_agent",
            "visit_count", "first_seen_at", "last_seen_at",
        ]
        # 只选择旧表中实际存在的列
        common_columns = [c for c in new_columns if c in old_column_names]

        if common_columns:
            col_list = ", ".join(common_columns)
            conn.execute(f"""
                INSERT INTO guest_identity_records_new ({col_list})
                SELECT {col_list} FROM guest_identity_records
            """)

        # 4. 替换旧表
        conn.execute("DROP TABLE guest_identity_records")
        conn.execute("ALTER TABLE guest_identity_records_new RENAME TO guest_identity_records")

        # 5. 释放 SAVEPOINT（成功：所有变更保留在外层事务中，由外层统一 commit）
        conn.execute(f"RELEASE {savepoint_name}")
        logger.info("guest_identity_records 表重建迁移完成")
    except Exception as e:
        logger.error("guest_identity_records 表重建失败，回滚本次重建: %s", str(e))
        # 回滚到 SAVEPOINT：仅撤销本次重建操作，不影响外层已执行的其他 DDL
        try:
            conn.execute(f"ROLLBACK TO {savepoint_name}")
            conn.execute(f"RELEASE {savepoint_name}")
        except Exception:
            pass
        # 清理可能残留的临时表
        try:
            conn.execute("DROP TABLE IF EXISTS guest_identity_records_new")
        except Exception:
            pass
        raise


def init_auth_tables_sync(conn) -> None:
    """
    幂等数据库初始化与迁移（接受外部连接）。
    - 所有 CREATE TABLE IF NOT EXISTS 已自动化。
    - 所有列补充采用 PRAGMA table_info 检测；列补充失败时记录但继续。
    - 所有索引创建采用 CREATE INDEX IF NOT EXISTS；失败时记录但继续。
    - 保证服务始终可启动：不因迁移失败而中断。

    注意：此函数不负责 commit/close，由调用方管理事务。
    """
    # 迁移逻辑会使用 sqlite3.Row 的具名字段；空库兜底及部分外部调用方传入的
    # 连接可能尚未设置 row_factory，因此在这里统一设置，避免 tuple 转 dict 失败。
    if getattr(conn, "row_factory", None) is None:
        conn.row_factory = sqlite3.Row

    now_iso = _iso(_utc_now())
    default_contact = "管理员联系方式：请联系系统管理员"
    migration_backup_reason = None

    # 表：users
    users_table_exists = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='users'"
    ).fetchone() is not None
    conn.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL DEFAULT '',
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'registered',
            avatar_index INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)
    user_column_rows = conn.execute("PRAGMA table_info(users)").fetchall()
    user_columns = {str(dict(row).get("name") or "") for row in user_column_rows}
    if users_table_exists and (
        "display_name" not in user_columns
        or "email" not in user_columns
        or "email_verified" not in user_columns
    ):
        migration_backup_reason = "users email account columns"
        backup_auth_db_for_migration(migration_backup_reason)

    if "avatar_index" not in user_columns:
        _safe_execute(conn, "ALTER TABLE users ADD COLUMN avatar_index INTEGER NOT NULL DEFAULT 0")
    if "display_name" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
        conn.execute("UPDATE users SET display_name = username WHERE display_name = ''")
    # 新增：邮箱字段与邮箱验证状态
    if "email" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN email TEXT")
    if "email_verified" not in user_columns:
        conn.execute("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0")
    # 新增：第三方头像 URL（NULL=从未设置，可在 OAuth 首次登录时采用；''=用户已主动改选预设头像，不再覆盖）
    if "avatar_url" not in user_columns:
        _safe_execute(conn, "ALTER TABLE users ADD COLUMN avatar_url TEXT")
    # 幂等回填存量已验证纯数字 QQ 邮箱用户的头像：
    # - avatar_url IS NULL：直接写入 QQ 头像；
    # - avatar_url 为 GitHub 或 Gravatar 头像：按「QQ > GitHub > Gravatar」优先级升级为 QQ 头像；
    # - 严格保留 ''（显式放弃态）与 Google / Hugging Face / 自定义头像。
    try:
        from .email_avatar import derive_email_avatar_url, is_github_avatar_url, is_gravatar_avatar_url

        qq_rows = conn.execute(
            """
            SELECT id, email, avatar_url FROM users
            WHERE role = 'registered'
              AND email_verified = 1
              AND email IS NOT NULL
              AND email != ''
              AND (avatar_url IS NULL OR avatar_url != '')
            """
        ).fetchall()
        for qq_row in qq_rows:
            row_data = dict(qq_row)
            current_avatar = row_data.get("avatar_url")
            current_text = str(current_avatar or "").strip()
            if current_avatar is not None and not (
                is_github_avatar_url(current_text) or is_gravatar_avatar_url(current_text)
            ):
                continue
            derived_url = derive_email_avatar_url(str(row_data.get("email") or ""))
            if not derived_url or current_text == derived_url:
                continue
            user_id = int(row_data.get("id") or 0)
            if current_avatar is None:
                conn.execute(
                    "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url IS NULL",
                    (derived_url, user_id),
                )
            else:
                conn.execute(
                    "UPDATE users SET avatar_url = ? WHERE id = ? AND avatar_url = ?",
                    (derived_url, user_id, current_avatar),
                )
    except Exception:
        logger.warning("存量 QQ 邮箱头像幂等回填跳过", exc_info=True)
    conn.execute("UPDATE users SET display_name = username WHERE display_name IS NULL OR display_name = ''")

    # 表：oauth_accounts
    # 记录 Google/GitHub 第三方身份与本地 users 的绑定关系；不存储 provider access token。
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS oauth_accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            provider TEXT NOT NULL,
            provider_user_id TEXT NOT NULL,
            email TEXT,
            email_verified INTEGER NOT NULL DEFAULT 0,
            display_name TEXT,
            avatar_url TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(provider, provider_user_id),
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    """)
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user_id ON oauth_accounts(user_id)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_oauth_accounts_email ON oauth_accounts(email)")

    # 表：oauth_tickets
    # OAuth 回调 → 前端换取 session 的一次性短期 ticket（TTL 秒级）。
    # 落库替代进程内存字典：多 worker / 容器重启场景下仍可原子消费（P0-3）。
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS oauth_tickets (
            ticket TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            provider TEXT NOT NULL,
            payload TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        )
    """)
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_oauth_tickets_expires ON oauth_tickets(expires_at)")

    # 表：sessions
    sessions_table_exists = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'"
    ).fetchone() is not None
    conn.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            role TEXT NOT NULL,
            guest_uid TEXT,
            guest_device_id TEXT,
            ip TEXT,
            user_agent TEXT,
            requires_email_binding INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        )
    """)
    session_column_rows = conn.execute("PRAGMA table_info(sessions)").fetchall()
    session_columns = {str(dict(row).get("name") or "") for row in session_column_rows}
    if sessions_table_exists and "requires_email_binding" not in session_columns:
        backup_auth_db_for_migration("sessions email binding column")

    if "guest_uid" not in session_columns:
        _safe_execute(conn, "ALTER TABLE sessions ADD COLUMN guest_uid TEXT")
    if "guest_device_id" not in session_columns:
        _safe_execute(conn, "ALTER TABLE sessions ADD COLUMN guest_device_id TEXT")
    if "requires_email_binding" not in session_columns:
        conn.execute("ALTER TABLE sessions ADD COLUMN requires_email_binding INTEGER NOT NULL DEFAULT 0")
    if "last_seen_at" not in session_columns:
        # V3.4.60 在线判定：会话活跃时间戳（鉴权单点节流刷新，统计侧按窗口判在线）
        _safe_execute(conn, "ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''")
        # 存量回填 created_at：僵尸会话 created_at 久远 → 判离线；活跃旧会话首次请求即被心跳刷新
        _safe_execute(conn, "UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at = ''")
    # V3.7.14：统一 IP 地理中枢落库列——签发时解析一次，多处复用（历史行为留空）
    for geo_col in ("ip_city", "ip_region", "ip_country"):
        if geo_col not in session_columns:
            _safe_execute(conn, f"ALTER TABLE sessions ADD COLUMN {geo_col} TEXT NOT NULL DEFAULT ''")
    if "token_sig" not in session_columns:
        _safe_execute(conn, "ALTER TABLE sessions ADD COLUMN token_sig TEXT NOT NULL DEFAULT ''")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_token_sig ON sessions(token_sig)")
    try:
        missing_sigs = conn.execute(
            "SELECT token FROM sessions WHERE token_sig IS NULL OR token_sig = ''"
        ).fetchall()
        if missing_sigs:
            updates = [
                (
                    hashlib.sha256(str(r[0]).encode("utf-8")).hexdigest()[:16],
                    str(r[0]),
                )
                for r in missing_sigs
                if r and r[0]
            ]
            if updates:
                conn.executemany(
                    "UPDATE sessions SET token_sig = ? WHERE token = ?",
                    updates,
                )
    except Exception:
        logger.debug("sessions.token_sig 存量回填跳过", exc_info=True)
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_guest_uid ON sessions(guest_uid)")

    # 表：expired_sessions（V3.7.12 会话历史归档）
    # 只存历史副本，任何鉴权路径都不读取；用于回源排查「这个 token 何时被签发/为何失效」。
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS expired_sessions (
            token TEXT PRIMARY KEY,
            username TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT '',
            guest_uid TEXT,
            guest_device_id TEXT,
            ip TEXT,
            user_agent TEXT,
            requires_email_binding INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT '',
            expires_at TEXT NOT NULL DEFAULT '',
            last_seen_at TEXT NOT NULL DEFAULT '',
            ip_city TEXT NOT NULL DEFAULT '',
            ip_region TEXT NOT NULL DEFAULT '',
            ip_country TEXT NOT NULL DEFAULT '',
            archived_at TEXT NOT NULL,
            archive_reason TEXT NOT NULL DEFAULT ''
        )
    """)
    expired_columns = {
        str(dict(row).get("name") or "")
        for row in conn.execute("PRAGMA table_info(expired_sessions)").fetchall()
    }
    for geo_col in ("ip_city", "ip_region", "ip_country"):
        if geo_col not in expired_columns:
            _safe_execute(conn, f"ALTER TABLE expired_sessions ADD COLUMN {geo_col} TEXT NOT NULL DEFAULT ''")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_expired_sessions_archived_at ON expired_sessions(archived_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_expired_sessions_username ON expired_sessions(username)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_expired_sessions_guest_uid ON expired_sessions(guest_uid)")

    # 表：user_metrics
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS user_metrics (
            username TEXT PRIMARY KEY,
            login_count INTEGER NOT NULL DEFAULT 0,
            total_login_seconds INTEGER NOT NULL DEFAULT 0,
            total_api_calls INTEGER NOT NULL DEFAULT 0,
            total_visit_count INTEGER NOT NULL DEFAULT 0,
            last_login_at TEXT,
            last_logout_at TEXT,
            updated_at TEXT NOT NULL
        )
    """)

    # 表：api_usage_daily
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS api_usage_daily (
            username TEXT NOT NULL,
            role TEXT NOT NULL,
            usage_date TEXT NOT NULL,
            calls INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (username, usage_date)
        )
    """)

    # 表：user_visits
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS user_visits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            ip TEXT,
            city TEXT,
            latitude REAL,
            longitude REAL,
            visit_time TEXT NOT NULL,
            user_agent TEXT,
            created_at TEXT NOT NULL
        )
    """)
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_user_visits_username ON user_visits(username)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_user_visits_created_at ON user_visits(created_at)")

    # 表：visit_tracking_events
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS visit_tracking_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'guest',
            guest_uid TEXT,
            quota_subject TEXT,
            ip TEXT,
            ip_city TEXT,
            ip_region TEXT,
            ip_country TEXT,
            latitude REAL,
            longitude REAL,
            coord_source TEXT NOT NULL DEFAULT 'unknown',
            geo_permission TEXT NOT NULL DEFAULT 'unknown',
            gps_accuracy REAL,
            gps_error TEXT,
            gps_timestamp TEXT,
            encoded_pos TEXT NOT NULL DEFAULT '0',
            visit_time TEXT NOT NULL,
            user_agent TEXT,
            created_at TEXT NOT NULL,
            supabase_sync_status TEXT NOT NULL DEFAULT 'pending',
            supabase_sync_error TEXT,
            supabase_synced_at TEXT
        )
    """)
    visit_tracking_column_rows = conn.execute("PRAGMA table_info(visit_tracking_events)").fetchall()
    visit_tracking_columns = {str(dict(row).get("name") or "") for row in visit_tracking_column_rows}
    if "role" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN role TEXT NOT NULL DEFAULT 'guest'")
    if "guest_uid" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN guest_uid TEXT")
    if "quota_subject" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN quota_subject TEXT")
    if "ip_city" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN ip_city TEXT")
    if "ip_region" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN ip_region TEXT")
    if "ip_country" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN ip_country TEXT")
    if "coord_source" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN coord_source TEXT NOT NULL DEFAULT 'unknown'")
    if "geo_permission" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN geo_permission TEXT NOT NULL DEFAULT 'unknown'")
    if "gps_accuracy" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN gps_accuracy REAL")
    if "gps_error" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN gps_error TEXT")
    if "gps_timestamp" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN gps_timestamp TEXT")
    if "encoded_pos" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN encoded_pos TEXT NOT NULL DEFAULT '0'")
    if "supabase_sync_status" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN supabase_sync_status TEXT NOT NULL DEFAULT 'pending'")
    if "supabase_sync_error" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN supabase_sync_error TEXT")
    if "supabase_synced_at" not in visit_tracking_columns:
        _safe_execute(conn, "ALTER TABLE visit_tracking_events ADD COLUMN supabase_synced_at TEXT")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_username ON visit_tracking_events(username)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_created_at ON visit_tracking_events(created_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_source ON visit_tracking_events(coord_source)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_supabase_sync ON visit_tracking_events(supabase_sync_status)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_guest_uid ON visit_tracking_events(guest_uid)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_tracking_events_quota_subject ON visit_tracking_events(quota_subject)")

    # 表：guest_identity_records
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS guest_identity_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guest_uid TEXT UNIQUE NOT NULL,
            username TEXT NOT NULL DEFAULT 'user',
            display_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'guest',
            avatar_index INTEGER NOT NULL DEFAULT 0,
            guest_device_id TEXT,
            ip TEXT,
            coord_source TEXT NOT NULL DEFAULT 'unknown',
            geo_permission TEXT NOT NULL DEFAULT 'unknown',
            encoded_pos TEXT NOT NULL DEFAULT '0',
            last_latitude REAL,
            last_longitude REAL,
            user_agent TEXT,
            visit_count INTEGER NOT NULL DEFAULT 0,
            first_seen_at TEXT NOT NULL DEFAULT '',
            last_seen_at TEXT NOT NULL DEFAULT ''
        )
    """)
    guest_identity_column_rows = conn.execute("PRAGMA table_info(guest_identity_records)").fetchall()
    guest_identity_columns = {str(dict(row).get("name") or "") for row in guest_identity_column_rows}
    # 注意：SQLite 不支持通过 ALTER TABLE 添加 PRIMARY KEY 列。
    # 如果旧表缺少 id 列，需要用重建表的方式迁移。
    if "id" not in guest_identity_columns:
        logger.info("guest_identity_records 缺少 id 列，执行表重建迁移...")
        backup_auth_db_for_migration("guest_identity_records rebuild")
        try:
            _rebuild_guest_identity_records_table(conn)
            # 重建后重新读取列信息
            guest_identity_column_rows = conn.execute("PRAGMA table_info(guest_identity_records)").fetchall()
            guest_identity_columns = {str(dict(row).get("name") or "") for row in guest_identity_column_rows}
        except Exception as rebuild_err:
            # 重建失败不应阻止服务启动：旧表结构仍可用（SAVEPOINT 已回滚重建操作），
            # 缺少 id 列不影响核心功能。记录错误后继续初始化其他表。
            logger.error(
                "guest_identity_records 表重建失败，服务将继续使用旧表结构（缺少 id 列）: %s",
                str(rebuild_err)
            )
    if "username" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN username TEXT NOT NULL DEFAULT 'user'")
    if "display_name" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
    if "role" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN role TEXT NOT NULL DEFAULT 'guest'")
    if "avatar_index" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN avatar_index INTEGER NOT NULL DEFAULT 0")
    if "guest_device_id" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN guest_device_id TEXT")
    if "ip" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN ip TEXT")
    if "coord_source" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN coord_source TEXT NOT NULL DEFAULT 'unknown'")
    if "geo_permission" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN geo_permission TEXT NOT NULL DEFAULT 'unknown'")
    if "encoded_pos" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN encoded_pos TEXT NOT NULL DEFAULT '0'")
    if "last_latitude" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN last_latitude REAL")
    if "last_longitude" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN last_longitude REAL")
    if "user_agent" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN user_agent TEXT")
    if "visit_count" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN visit_count INTEGER NOT NULL DEFAULT 0")
    if "first_seen_at" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN first_seen_at TEXT NOT NULL DEFAULT ''")
    if "last_seen_at" not in guest_identity_columns:
        _safe_execute(conn, "ALTER TABLE guest_identity_records ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_guest_identity_records_last_seen ON guest_identity_records(last_seen_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_guest_identity_records_encoded_pos ON guest_identity_records(encoded_pos)")

    # 表：announcements
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS announcements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            message TEXT NOT NULL,
            created_by TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    # 表：announcement_dismissals
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS announcement_dismissals (
            username TEXT NOT NULL,
            announcement_id INTEGER NOT NULL,
            dismissed_at TEXT NOT NULL,
            PRIMARY KEY (username, announcement_id)
        )
    """)

    # 表：user_messages
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS user_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL,
            is_visible INTEGER NOT NULL DEFAULT 1
        )
    """)

    # 表：user_preferences
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS user_preferences (
            username TEXT PRIMARY KEY,
            default_basemap TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'zh-CN',
            unit_system TEXT NOT NULL DEFAULT 'metric',
            preferred_agent_model TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        )
    """)
    preference_column_rows = conn.execute("PRAGMA table_info(user_preferences)").fetchall()
    preference_columns = {str(dict(row).get("name") or "") for row in preference_column_rows}
    if "default_basemap" not in preference_columns:
        _safe_execute(conn, "ALTER TABLE user_preferences ADD COLUMN default_basemap TEXT NOT NULL DEFAULT ''")
    if "language" not in preference_columns:
        _safe_execute(conn, "ALTER TABLE user_preferences ADD COLUMN language TEXT NOT NULL DEFAULT 'zh-CN'")
    if "unit_system" not in preference_columns:
        _safe_execute(conn, "ALTER TABLE user_preferences ADD COLUMN unit_system TEXT NOT NULL DEFAULT 'metric'")
    if "preferred_agent_model" not in preference_columns:
        _safe_execute(conn, "ALTER TABLE user_preferences ADD COLUMN preferred_agent_model TEXT NOT NULL DEFAULT ''")
    if "updated_at" not in preference_columns:
        _safe_execute(conn, "ALTER TABLE user_preferences ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_user_preferences_updated_at ON user_preferences(updated_at)")

    # 表：system_config
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS system_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)

    # 初始化系统配置
    _safe_execute(conn, """
        INSERT INTO system_config (key, value, updated_at)
        VALUES ('admin_contact', ?, ?)
        ON CONFLICT(key) DO NOTHING
    """, (default_contact, now_iso))

    # 邮箱唯一索引（排除空字符串，避免多用户未绑定邮箱时冲突）
    _safe_execute(conn, "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email) WHERE email != '' AND email IS NOT NULL")

    # 表：email_verification_codes（邮箱验证码）
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS email_verification_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL,
            code TEXT NOT NULL,
            purpose TEXT NOT NULL,
            username TEXT,
            attempt_count INTEGER NOT NULL DEFAULT 0,
            expires_at TEXT NOT NULL,
            used INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_email_codes_email ON email_verification_codes(email)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_email_codes_expires ON email_verification_codes(expires_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_email_codes_purpose ON email_verification_codes(purpose)")

    # 三类身份（admin / registered / guest）统一由 sessions 表承载会话真值：
    # 游客 HMAC token 签发时同样写入 sessions，管理员删行即失效，不再另建撤销表。
    # idx_sessions_guest_uid 已在 sessions 建表段创建，此处只补 role 索引（避免重复建索引）
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_role ON sessions(role)")

    # 管理员实时在线镜像表：只保留当前在线身份，由后台任务按内存 tracker 动态刷新。
    # 该表是“展示视图”，不参与在线判定；在线真值始终以 tracker 的显式心跳为准。
    _safe_execute(conn, """
        CREATE TABLE IF NOT EXISTS admin_online_presence (
            presence_id TEXT PRIMARY KEY,
            display_name TEXT NOT NULL DEFAULT '',
            role TEXT NOT NULL DEFAULT 'guest',
            identity_type TEXT NOT NULL DEFAULT 'guest',
            guest_uid TEXT NOT NULL DEFAULT '',
            guest_device_id TEXT NOT NULL DEFAULT '',
            device_presence_id TEXT NOT NULL DEFAULT '',
            client_ids TEXT NOT NULL DEFAULT '[]',
            session_count INTEGER NOT NULL DEFAULT 0,
            sse_connections INTEGER NOT NULL DEFAULT 0,
            ip TEXT NOT NULL DEFAULT '',
            ip_city TEXT NOT NULL DEFAULT '',
            ip_region TEXT NOT NULL DEFAULT '',
            ip_country TEXT NOT NULL DEFAULT '',
            latitude REAL,
            longitude REAL,
            coord_source TEXT NOT NULL DEFAULT 'unknown',
            user_agent TEXT NOT NULL DEFAULT '',
            first_seen_at TEXT NOT NULL DEFAULT '',
            last_seen_at TEXT NOT NULL DEFAULT '',
            last_heartbeat_at TEXT NOT NULL DEFAULT '',
            refreshed_at TEXT NOT NULL DEFAULT '',
            session_token_sig TEXT NOT NULL DEFAULT ''
        )
    """)
    # V3.7.16：存量库补列——镜像行必须可追溯到 sessions 中的有效会话指纹。
    presence_column_rows = conn.execute("PRAGMA table_info(admin_online_presence)").fetchall()
    presence_columns = {str(dict(row).get("name") or "") for row in presence_column_rows}
    if "session_token_sig" not in presence_columns:
        _safe_execute(
            conn,
            "ALTER TABLE admin_online_presence ADD COLUMN session_token_sig TEXT NOT NULL DEFAULT ''",
        )
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_admin_online_presence_role ON admin_online_presence(role)")
    _safe_execute(
        conn,
        "CREATE INDEX IF NOT EXISTS idx_admin_online_presence_session_sig ON admin_online_presence(session_token_sig)",
    )
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_admin_online_presence_last_seen ON admin_online_presence(last_seen_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_admin_online_presence_ip ON admin_online_presence(ip)")
    # 热点查询复合/单列索引（避免全表扫描与临时 B-tree 排序）
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_api_usage_daily_date ON api_usage_daily(usage_date)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_guest_identity_records_username ON guest_identity_records(username)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_guest_identity_records_last_seen ON guest_identity_records(last_seen_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_sessions_active_window ON sessions(expires_at, last_seen_at, created_at)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_user_messages_visible_id ON user_messages(is_visible, id DESC)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_announcements_active_updated ON announcements(is_active, updated_at DESC, id DESC)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_events_user_created ON visit_tracking_events(username, created_at DESC)")
    _safe_execute(conn, "CREATE INDEX IF NOT EXISTS idx_visit_events_guest_created ON visit_tracking_events(guest_uid, created_at DESC)")

    # Persist corruption/recovery audit events. Failed attempts are first written as
    # JSON manifests and are synchronized here once a usable database is available.
    ensure_maintenance_event_table(conn)
    imported_events = sync_recovery_manifests(
        conn,
        AUTH_DB_PATH.parent / "recovery_backups",
    )
    if imported_events:
        logger.info("已同步 %d 条数据库损坏/恢复维护记录", imported_events)


def _init_auth_storage_sync() -> None:
    """
    向后兼容的包装函数：创建连接 → 执行 DDL → 提交。
    内部调用 init_auth_tables_sync(conn)。
    """
    with _db_connection() as conn:
        # Journal mode is configured centrally by db._try_connect. Re-enabling WAL
        # here would reintroduce -wal/-shm risks on HF Bucket/NFS/FUSE storage.
        init_auth_tables_sync(conn)
        conn.commit()


async def init_auth_storage() -> None:
    from . import db as _db_module

    if _db_module._auth_storage_ready:
        return

    async with _auth_storage_lock:
        if _db_module._auth_storage_ready:
            return

        try:
            await asyncio.to_thread(_init_auth_storage_sync)
            _db_module._auth_storage_ready = True
            logger.info("认证存储已初始化: %s", str(AUTH_DB_PATH))
        except Exception as e:
            logger.error("认证存储初始化失败 (path=%s): %s", str(AUTH_DB_PATH), str(e), exc_info=True)
            # 确保标志位保持 False，以便下次请求重试
            _db_module._auth_storage_ready = False
            raise
