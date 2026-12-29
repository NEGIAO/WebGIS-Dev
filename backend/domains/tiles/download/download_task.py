from __future__ import annotations

import logging
import sqlite3
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from api.auth.system_config import _get_system_config_value_sync, _set_system_config_value_sync
from config import get_str

logger = logging.getLogger(__name__)

_db_path = get_str("DOWNLOAD_TASK_DB_PATH")
# 兼容占位：若单测替换 _engine（如带 .url.database），_resolve_db_path 自动跟随
_engine: Any = None
_db_lock = threading.RLock()

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))


def _now_beijing() -> datetime:
    """当前北京时间（与 download.py 同口径）。"""
    return datetime.now(_BEIJING_TZ)


def _dt_to_sql(value: Optional[datetime]) -> str:
    """与 SQLAlchemy 历史写入格式兼容（固定 26 位北京时间 naive ISO `YYYY-MM-DD HH:MM:SS.ffffff`）。"""
    dt = value if value is not None else _now_beijing()
    if dt.tzinfo is not None:
        dt = dt.astimezone(_BEIJING_TZ).replace(tzinfo=None)
    return dt.isoformat(sep=" ", timespec="microseconds")


def _dt_from_sql(raw: Any) -> datetime:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo is not None else raw.replace(tzinfo=_BEIJING_TZ)
    text = str(raw or "").strip()
    if not text:
        return _now_beijing()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return _now_beijing()
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=_BEIJING_TZ)


@dataclass
class DownloadTask:
    id: str
    username: Optional[str] = None
    status: str = "pending"
    progress: float = 0.0
    message: Optional[str] = None
    file_path: Optional[str] = None
    tile_count: Optional[int] = None
    tiles_downloaded: Optional[int] = None
    estimated_seconds: Optional[int] = None
    basemap_name: Optional[str] = None
    created_at: datetime = field(default_factory=_now_beijing)
    updated_at: datetime = field(default_factory=_now_beijing)


_ALLOWED_UPDATE_FIELDS = frozenset({
    "username",
    "status",
    "progress",
    "message",
    "file_path",
    "tile_count",
    "tiles_downloaded",
    "estimated_seconds",
    "basemap_name",
    "created_at",
    "updated_at",
})


def _resolve_db_path() -> str:
    if _engine is not None:
        url = getattr(_engine, "url", None)
        database = getattr(url, "database", None) if url is not None else None
        if database:
            return str(database)
    return _db_path


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(_resolve_db_path(), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
    except Exception:
        pass
    return conn


def _row_to_task(row: sqlite3.Row) -> DownloadTask:
    data = dict(row)
    return DownloadTask(
        id=str(data.get("id") or ""),
        username=data.get("username"),
        status=str(data.get("status") or "pending"),
        progress=float(data.get("progress") or 0.0),
        message=data.get("message"),
        file_path=data.get("file_path"),
        tile_count=data.get("tile_count"),
        tiles_downloaded=data.get("tiles_downloaded"),
        estimated_seconds=data.get("estimated_seconds"),
        basemap_name=data.get("basemap_name"),
        created_at=_dt_from_sql(data.get("created_at")),
        updated_at=_dt_from_sql(data.get("updated_at")),
    )


def _ensure_table_and_migrate_locked(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS downloadtask (
            id VARCHAR NOT NULL PRIMARY KEY,
            username VARCHAR,
            status VARCHAR NOT NULL DEFAULT 'pending',
            progress FLOAT NOT NULL DEFAULT 0.0,
            message VARCHAR,
            file_path VARCHAR,
            tile_count INTEGER,
            tiles_downloaded INTEGER,
            estimated_seconds INTEGER,
            basemap_name VARCHAR,
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL
        )
        """
    )
    existing_columns = {
        row[1] for row in conn.execute("PRAGMA table_info(downloadtask)").fetchall()
    }
    new_columns = {
        "username": "TEXT DEFAULT NULL",
        "tile_count": "INTEGER DEFAULT NULL",
        "tiles_downloaded": "INTEGER DEFAULT NULL",
        "estimated_seconds": "INTEGER DEFAULT NULL",
        "basemap_name": "TEXT DEFAULT NULL",
    }
    added = []
    for col_name, col_def in new_columns.items():
        if col_name not in existing_columns:
            try:
                conn.execute(f"ALTER TABLE downloadtask ADD COLUMN {col_name} {col_def}")
                added.append(col_name)
            except sqlite3.OperationalError as e:
                logger.info("迁移跳过列 %s: %s", col_name, e)
    if added:
        logger.info("下载任务表迁移完成，新增列: %s", ", ".join(added))

    conn.execute("CREATE INDEX IF NOT EXISTS ix_downloadtask_id ON downloadtask (id)")
    conn.execute("CREATE INDEX IF NOT EXISTS ix_downloadtask_username ON downloadtask (username)")
    conn.execute("CREATE INDEX IF NOT EXISTS ix_downloadtask_status ON downloadtask (status)")
    conn.commit()


def init_download_task_db() -> None:
    """Initialize the download task table in the local sqlite database (stdlib sqlite3)."""
    with _db_lock:
        conn = _connect()
        try:
            _ensure_table_and_migrate_locked(conn)
        finally:
            conn.close()

    if not _get_system_config_value_sync("download_task_ttl_minutes", ""):
        _set_system_config_value_sync("download_task_ttl_minutes", "30")
    if not _get_system_config_value_sync("api_guest_daily_quota", ""):
        _set_system_config_value_sync("api_guest_daily_quota", "100")
    if not _get_system_config_value_sync("api_registered_daily_quota", ""):
        _set_system_config_value_sync("api_registered_daily_quota", "1000")


def _migrate_columns() -> None:
    """兼容旧调用：执行幂等表结构迁移。"""
    with _db_lock:
        conn = _connect()
        try:
            _ensure_table_and_migrate_locked(conn)
        except Exception as e:
            logger.error("下载任务表迁移异常: %s", str(e), exc_info=True)
        finally:
            conn.close()


def get_engine() -> Any:
    """兼容占位：不再创建 SQLAlchemy Engine（已迁移至 stdlib sqlite3）。"""
    return _engine


def create_task(
    task_id: str,
    file_path: Optional[str] = None,
    username: Optional[str] = None,
    tile_count: Optional[int] = None,
    estimated_seconds: Optional[int] = None,
    basemap_name: Optional[str] = None,
) -> DownloadTask:
    """Create a new download task row and return the persisted task."""
    now = _now_beijing()
    now_sql = _dt_to_sql(now)
    with _db_lock:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO downloadtask (
                    id, username, status, progress, message, file_path,
                    tile_count, tiles_downloaded, estimated_seconds, basemap_name,
                    created_at, updated_at
                ) VALUES (?, ?, 'pending', 0.0, NULL, ?, ?, NULL, ?, ?, ?, ?)
                """,
                (task_id, username, file_path, tile_count, estimated_seconds, basemap_name, now_sql, now_sql),
            )
            conn.commit()
            return DownloadTask(
                id=task_id,
                username=username,
                status="pending",
                progress=0.0,
                file_path=file_path,
                tile_count=tile_count,
                estimated_seconds=estimated_seconds,
                basemap_name=basemap_name,
                created_at=now,
                updated_at=now,
            )
        finally:
            conn.close()


def get_task(task_id: str) -> Optional[DownloadTask]:
    """Fetch a download task by id, or None if missing."""
    with _db_lock:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT * FROM downloadtask WHERE id = ?",
                (task_id,),
            ).fetchone()
            return _row_to_task(row) if row is not None else None
        finally:
            conn.close()


def update_task(task_id: str, **fields: Any) -> Optional[DownloadTask]:
    """Update selected fields on a task and return the refreshed row."""
    updates: dict[str, Any] = {}
    for key, value in fields.items():
        if key not in _ALLOWED_UPDATE_FIELDS:
            continue
        updates[key] = _dt_to_sql(value) if isinstance(value, datetime) else value
    if "updated_at" not in updates:
        updates["updated_at"] = _dt_to_sql(_now_beijing())
    set_clause = ", ".join(f"{col} = ?" for col in updates)
    params = list(updates.values()) + [task_id]

    with _db_lock:
        conn = _connect()
        try:
            cursor = conn.execute(
                f"UPDATE downloadtask SET {set_clause} WHERE id = ?",
                params,
            )
            conn.commit()
            if int(cursor.rowcount or 0) <= 0:
                return None
            row = conn.execute("SELECT * FROM downloadtask WHERE id = ?", (task_id,)).fetchone()
            return _row_to_task(row) if row is not None else None
        finally:
            conn.close()


def update_task_if_active(
    task_id: str,
    exclude_statuses: tuple[str, ...] = ("cancelled", "failed", "expired"),
    **fields: Any,
) -> bool:
    """Atomically update a task unless its status is in exclude_statuses."""
    updates: dict[str, Any] = {}
    for key, value in fields.items():
        if key not in _ALLOWED_UPDATE_FIELDS:
            continue
        updates[key] = _dt_to_sql(value) if isinstance(value, datetime) else value
    if "updated_at" not in updates:
        updates["updated_at"] = _dt_to_sql(_now_beijing())
    set_clause = ", ".join(f"{col} = ?" for col in updates)
    params: list[Any] = list(updates.values()) + [task_id]
    if exclude_statuses:
        ph = ",".join("?" for _ in exclude_statuses)
        where_status = f"AND status NOT IN ({ph})"
        params.extend(exclude_statuses)
    else:
        where_status = ""

    with _db_lock:
        conn = _connect()
        try:
            cursor = conn.execute(
                f"UPDATE downloadtask SET {set_clause} WHERE id = ? {where_status}",
                params,
            )
            conn.commit()
            return bool(cursor.rowcount)
        finally:
            conn.close()


def list_active_tasks_by_user(username: str, cutoff: datetime) -> list[DownloadTask]:
    """获取用户未过期的有效任务列表（按创建时间倒序，最多 100 条）。"""
    cutoff_sql = _dt_to_sql(cutoff)
    with _db_lock:
        conn = _connect()
        try:
            rows = conn.execute(
                """
                SELECT * FROM downloadtask
                WHERE username = ? AND updated_at >= ?
                ORDER BY created_at DESC
                LIMIT 100
                """,
                (username, cutoff_sql),
            ).fetchall()
            return [_row_to_task(r) for r in rows]
        finally:
            conn.close()


def delete_expired_tasks_sync(
    cutoff: datetime,
    zombie_cutoff: datetime,
    terminal_statuses: set[str],
    batch_size: int = 100,
) -> tuple[list[str], list[str]]:
    """原子筛选并删除超期终态与僵尸任务行，返回 (removed_ids, file_paths)。"""
    cutoff_sql = _dt_to_sql(cutoff)
    zombie_sql = _dt_to_sql(zombie_cutoff)
    statuses = list(terminal_statuses)
    ph = ",".join("?" for _ in statuses)
    removed_ids: list[str] = []
    file_paths: list[str] = []

    with _db_lock:
        conn = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            term_rows = conn.execute(
                f"""
                SELECT id, file_path FROM downloadtask
                WHERE updated_at < ? AND status IN ({ph})
                LIMIT ?
                """,
                [cutoff_sql, *statuses, int(batch_size)],
            ).fetchall()
            zombie_rows = conn.execute(
                f"""
                SELECT id, file_path FROM downloadtask
                WHERE updated_at < ? AND status NOT IN ({ph})
                LIMIT ?
                """,
                [zombie_sql, *statuses, int(batch_size)],
            ).fetchall()
            all_rows = list(term_rows) + list(zombie_rows)
            if not all_rows:
                return [], []
            for row in all_rows:
                removed_ids.append(str(row["id"]))
                if row["file_path"]:
                    file_paths.append(str(row["file_path"]))
            id_ph = ",".join("?" for _ in removed_ids)
            conn.execute(f"DELETE FROM downloadtask WHERE id IN ({id_ph})", removed_ids)
            conn.commit()
            return removed_ids, file_paths
        finally:
            conn.close()
