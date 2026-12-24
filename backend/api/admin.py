"""
管理员专属接口：数据库 CRUD、公告发布、联系方式配置。
"""

import asyncio
import json
import logging
import re
import sqlite3
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from api.auth import get_auth_db_connection, require_admin
from api.auth.guest_token import revoke_guest_uid
from api.auth.system_config import (
    _get_default_basemap_index_sync,
    _set_default_basemap_index_sync,
    _get_system_config_value_sync,
    _set_system_config_value_sync,
    invalidate_system_config_cache,
)
from config import get_settings, l3_status_flags
from core.time_utils import iso_now

logger = logging.getLogger(__name__)

IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class InsertRowRequest(BaseModel):
    row: Dict[str, Any]


class UpdateRowRequest(BaseModel):
    where: Dict[str, Any]
    values: Dict[str, Any]


class DeleteRowRequest(BaseModel):
    where: Dict[str, Any]


class PublishAnnouncementRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=2000)


class UpdateContactRequest(BaseModel):
    contact: str = Field(..., min_length=1, max_length=500)


class UpdateDefaultBasemapIndexRequest(BaseModel):
    """管理员设置全局默认底图索引"""
    index: int = Field(..., ge=0, le=99)


class UpdateDownloadTtlRequest(BaseModel):
    """管理员设置下载任务 TTL（分钟）"""
    ttl_minutes: int = Field(..., ge=1, le=1440)


def _db_connection() -> sqlite3.Connection:
    return get_auth_db_connection()


def _validate_identifier(name: str) -> str:
    raw = str(name or "").strip()
    if not IDENTIFIER_PATTERN.fullmatch(raw):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"非法标识符: {name}",
        )
    return raw


def _quote_identifier(name: str) -> str:
    safe = _validate_identifier(name)
    return f'"{safe}"'


def _normalize_sql_value(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


def _invalidate_table_cache(table_name: str) -> None:
    """管理员直改配置/密钥表后失效对应进程内缓存。"""
    normalized = str(table_name or "").strip().lower()
    if normalized == "system_config":
        invalidate_system_config_cache()
    elif normalized in {"api_keys", "api_key_backups"}:
        from api.api_keys_management import invalidate_api_key_cache

        invalidate_api_key_cache()


def _list_tables_sync() -> List[Dict[str, Any]]:
    with _db_connection() as conn:
        table_rows = conn.execute(
            """
            SELECT name
            FROM sqlite_master
            WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
            ORDER BY name ASC
            """
        ).fetchall()

        result: List[Dict[str, Any]] = []
        for table_row in table_rows:
            table_name = str(dict(table_row).get("name") or "")
            if not table_name:
                continue

            columns = conn.execute(f"PRAGMA table_info({_quote_identifier(table_name)})").fetchall()
            result.append(
                {
                    "name": table_name,
                    "columns": [
                        {
                            "name": str(dict(col).get("name") or ""),
                            "type": str(dict(col).get("type") or ""),
                            "notnull": int(dict(col).get("notnull") or 0),
                            "pk": int(dict(col).get("pk") or 0),
                        }
                        for col in columns
                    ],
                }
            )

    return result


def _list_table_rows_sync(
    table_name: str,
    limit: int,
    offset: int,
    search: str = "",
    sort_key: str = "",
    sort_dir: str = "desc",
) -> Dict[str, Any]:
    """分页读取表数据，同时返回全表总行数（供前端分页器使用）。

    支持 search 关键词：对所有列做 LIKE 过滤（% / _ / \\ 转义，参数化防注入），
    COUNT 与 SELECT 共用同一 WHERE，保证总数与分页一致。
    支持 sort_key / sort_dir 跨页排序：列名必须命中 PRAGMA table_info 真实列集合
    （白名单防注入，ORDER BY 无法参数化绑定列名），方向仅允许 asc/desc 字面量，
    未命中或非法时回退 rowid DESC。
    """
    safe_table = _quote_identifier(table_name)
    safe_limit = max(1, min(int(limit), 200))
    safe_offset = max(0, int(offset))
    keyword = str(search or "").strip()

    with _db_connection() as conn:
        columns = [
            str(dict(col).get("name") or "")
            for col in conn.execute(f"PRAGMA table_info({safe_table})").fetchall()
        ]
        if not columns:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"表不存在: {table_name}",
            )

        where_clause = ""
        params: List[Any] = []
        if keyword:
            escaped = keyword.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"%{escaped}%"
            clauses = [f"{_quote_identifier(col)} LIKE ? ESCAPE '\\'" for col in columns]
            where_clause = "WHERE " + " OR ".join(clauses)
            params = [pattern] * len(columns)

        # 跨页排序：白名单校验 + 方向字面量兜底
        order_clause = "ORDER BY rowid DESC"
        if sort_key and sort_key in columns:
            safe_dir = "ASC" if str(sort_dir).lower() == "asc" else "DESC"
            order_clause = f"ORDER BY {_quote_identifier(sort_key)} {safe_dir}, rowid DESC"

        try:
            total = int(
                conn.execute(
                    f"SELECT COUNT(*) FROM {safe_table} {where_clause}", params
                ).fetchone()[0]
            )
            rows = conn.execute(
                f"SELECT rowid AS __rowid, * FROM {safe_table} {where_clause} "
                f"{order_clause} LIMIT ? OFFSET ?",
                (*params, safe_limit, safe_offset),
            ).fetchall()
        except sqlite3.OperationalError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"查询失败: {exc}",
            ) from exc

    # V3.7.11：按用户明确指令，管理员接口返回真实值，便于直接管理 API key 与数据库。
    # 该接口受 require_admin 保护；不再做敏感列掩码。
    return {
        "total": total,
        "rows": [dict(row) for row in rows],
    }


def _build_where_clause(where: Dict[str, Any]) -> Dict[str, Any]:
    if not where:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="where 条件不能为空",
        )

    clauses: List[str] = []
    values: List[Any] = []

    for key, value in where.items():
        if key == "__rowid":
            try:
                rowid_int = int(value)
            except (TypeError, ValueError) as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="无效的 __rowid 参数",
                ) from exc
            clauses.append("rowid = ?")
            values.append(rowid_int)
            continue

        col = _quote_identifier(key)
        if value is None:
            clauses.append(f"{col} IS NULL")
            continue
        clauses.append(f"{col} = ?")
        values.append(_normalize_sql_value(value))

    return {
        "sql": " AND ".join(clauses),
        "values": values,
    }


def _insert_row_sync(table_name: str, row: Dict[str, Any]) -> int:
    if not row:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="插入数据不能为空",
        )

    keys = [_validate_identifier(k) for k in row.keys()]
    cols = ", ".join(_quote_identifier(k) for k in keys)
    holders = ", ".join(["?"] * len(keys))
    values = [_normalize_sql_value(row[k]) for k in keys]

    safe_table = _quote_identifier(table_name)
    sql = f"INSERT INTO {safe_table} ({cols}) VALUES ({holders})"

    try:
        with _db_connection() as conn:
            cursor = conn.execute(sql, values)
            conn.commit()
            row_id = int(cursor.lastrowid or 0)
        _invalidate_table_cache(table_name)
        return row_id
    except sqlite3.IntegrityError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"数据完整性冲突: {exc}",
        ) from exc
    except sqlite3.OperationalError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"数据库操作失败: {exc}",
        ) from exc


def _update_rows_sync(table_name: str, where: Dict[str, Any], values_payload: Dict[str, Any]) -> int:
    if not values_payload:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="更新字段不能为空",
        )

    safe_table = _quote_identifier(table_name)
    where_sql = _build_where_clause(where)

    set_parts: List[str] = []
    set_values: List[Any] = []
    for key, value in values_payload.items():
        if key == "__rowid":
            continue
        col = _quote_identifier(key)
        set_parts.append(f"{col} = ?")
        set_values.append(_normalize_sql_value(value))

    if not set_parts:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="没有可更新字段",
        )

    sql = f"UPDATE {safe_table} SET {', '.join(set_parts)} WHERE {where_sql['sql']}"

    try:
        with _db_connection() as conn:
            cursor = conn.execute(sql, set_values + where_sql["values"])
            conn.commit()
            affected = int(cursor.rowcount or 0)
        _invalidate_table_cache(table_name)
        return affected
    except sqlite3.IntegrityError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"数据完整性冲突: {exc}",
        ) from exc
    except sqlite3.OperationalError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"数据库操作失败: {exc}",
        ) from exc


def _delete_rows_sync(table_name: str, where: Dict[str, Any]) -> int:
    safe_table = _quote_identifier(table_name)
    where_sql = _build_where_clause(where)

    sql = f"DELETE FROM {safe_table} WHERE {where_sql['sql']}"

    try:
        with _db_connection() as conn:
            cursor = conn.execute(sql, where_sql["values"])
            conn.commit()
            affected = int(cursor.rowcount or 0)
        _invalidate_table_cache(table_name)
        return affected
    except sqlite3.IntegrityError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"数据完整性冲突: {exc}",
        ) from exc
    except sqlite3.OperationalError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"数据库操作失败: {exc}",
        ) from exc


def _collect_guest_contexts_before_delete_sync(
    table_name: str, where: Dict[str, Any]
) -> List[Dict[str, str]]:
    """删除 sessions / guest_identity_records 前收集受影响游客的 uid 与设备 ID。

    游客 token 签发时已写入 sessions（role=guest），删行即可让浏览器端失效；
    这里同时取 guest_device_id，才能按设备派生的 presence_id 撤销在线状态。
    """
    if table_name not in {"sessions", "guest_identity_records"}:
        return []
    where_sql = _build_where_clause(where)
    try:
        with _db_connection() as conn:
            rows = conn.execute(
                f"SELECT guest_uid, username, guest_device_id FROM {_quote_identifier(table_name)} "
                f"WHERE {where_sql['sql']}",
                where_sql["values"],
            ).fetchall()
    except sqlite3.Error as exc:
        logger.warning("收集待撤销游客身份失败 (%s): %s", table_name, exc)
        return []
    contexts: List[Dict[str, str]] = []
    seen: set[str] = set()
    for row in rows:
        data = dict(row)
        uid = str(data.get("guest_uid") or "").strip()
        if not uid:
            username = str(data.get("username") or "").strip()
            if username.startswith("guest_"):
                uid = username
        if not uid.startswith("guest_") or uid in seen:
            continue
        seen.add(uid)
        contexts.append(
            {"guest_uid": uid, "guest_device_id": str(data.get("guest_device_id") or "")}
        )
    return contexts


def _publish_announcement_sync(message: str, admin_username: str) -> int:
    now_iso = iso_now()

    with _db_connection() as conn:
        conn.execute(
            "UPDATE announcements SET is_active = 0, updated_at = ? WHERE is_active = 1",
            (now_iso,),
        )

        cursor = conn.execute(
            """
            INSERT INTO announcements (message, created_by, is_active, created_at, updated_at)
            VALUES (?, ?, 1, ?, ?)
            """,
            (message, admin_username, now_iso, now_iso),
        )
        conn.commit()
        return int(cursor.lastrowid or 0)


def _update_admin_contact_sync(contact: str) -> None:
    _set_system_config_value_sync("admin_contact", contact)


def _get_l3_env_status() -> Dict[str, bool]:
    """
    L3 环境密钥「是否已配置」布尔（供 Admin 面板只读展示）。

    自动生成（V3.5.22）：组定义由 catalog 元数据（status_label / layer=L3）驱动，
    新增 L3 key 无需再改动此处与前端；仅输出布尔，绝不回显明文。
    """
    return l3_status_flags()


def _get_admin_overview_sync() -> Dict[str, Any]:
    with _db_connection() as conn:
        table_count = conn.execute(
            "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        ).fetchone()

        total_users = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
        total_sessions = conn.execute("SELECT COUNT(*) AS cnt FROM sessions").fetchone()
        total_messages = conn.execute("SELECT COUNT(*) AS cnt FROM user_messages").fetchone()
        active_announcement = conn.execute(
            "SELECT COUNT(*) AS cnt FROM announcements WHERE is_active = 1"
        ).fetchone()

    return {
        "table_count": int((dict(table_count).get("cnt") if table_count else 0) or 0),
        "total_users": int((dict(total_users).get("cnt") if total_users else 0) or 0),
        "total_sessions": int((dict(total_sessions).get("cnt") if total_sessions else 0) or 0),
        "total_messages": int((dict(total_messages).get("cnt") if total_messages else 0) or 0),
        "active_announcement": int((dict(active_announcement).get("cnt") if active_announcement else 0) or 0),
        "l3_env_status": _get_l3_env_status(),
        "snapshot_at": iso_now(),
    }


router = APIRouter(prefix="/api/admin", tags=["admin"])


@router.get("/overview")
async def get_admin_overview(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    data = await asyncio.to_thread(_get_admin_overview_sync)
    return {"status": "success", "data": data}


@router.get("/db/tables")
async def list_tables(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    tables = await asyncio.to_thread(_list_tables_sync)
    return {
        "status": "success",
        "data": tables,
    }


@router.get("/db/table/{table_name}/rows")
async def list_table_rows(
    table_name: str,
    limit: int = Query(default=30, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    search: str = Query(default="", max_length=200),
    sort_key: str = Query(default="", max_length=100),
    sort_dir: str = Query(default="desc", max_length=4),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    rows = await asyncio.to_thread(
        _list_table_rows_sync, table_name, limit, offset, search, sort_key, sort_dir
    )
    return {
        "status": "success",
        "data": rows,
    }


@router.post("/db/table/{table_name}/insert")
async def insert_table_row(
    table_name: str,
    payload: InsertRowRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    row_id = await asyncio.to_thread(_insert_row_sync, table_name, payload.row)
    return {
        "status": "success",
        "message": "插入成功",
        "data": {"row_id": row_id},
    }


@router.post("/db/table/{table_name}/update")
async def update_table_rows(
    table_name: str,
    payload: UpdateRowRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    affected = await asyncio.to_thread(
        _update_rows_sync,
        table_name,
        payload.where,
        payload.values,
    )
    return {
        "status": "success",
        "message": "更新完成",
        "data": {"affected": affected},
    }


def _archive_and_delete_sessions_sync(where: Dict[str, Any]) -> Dict[str, Any]:
    """删除 sessions 行前先归档到 expired_sessions 并收集待踢线的 session_sig / guest 上下文。"""
    from api.auth.session_archive import ARCHIVE_REASON_REVOKED, archive_and_delete_tokens_locked
    from api.realtime_stats import session_signature

    built = _build_where_clause(where)
    try:
        with _db_connection() as conn:
            rows = conn.execute(
                f"SELECT token, role, guest_uid, guest_device_id FROM sessions WHERE {built['sql']}",
                built["values"],
            ).fetchall()
            tokens: List[str] = []
            session_sigs: List[str] = []
            guest_contexts: List[Dict[str, str]] = []
            for row in rows:
                tok = str(row["token"] or "")
                if not tok:
                    continue
                tokens.append(tok)
                session_sigs.append(session_signature(tok))
                if str(row["role"] or "") == "guest":
                    uid = str(row["guest_uid"] or "").strip()
                    if uid:
                        guest_contexts.append({
                            "guest_uid": uid,
                            "guest_device_id": str(row["guest_device_id"] or "").strip(),
                        })
            if tokens:
                archive_and_delete_tokens_locked(conn, tokens, ARCHIVE_REASON_REVOKED)
            conn.commit()
    except sqlite3.IntegrityError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"数据完整性冲突: {exc}",
        ) from exc
    except sqlite3.OperationalError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"数据库操作失败: {exc}",
        ) from exc
    return {
        "affected": len(tokens),
        "session_sigs": session_sigs,
        "guest_contexts": guest_contexts,
    }


@router.post("/db/table/{table_name}/delete")
async def delete_table_rows(
    table_name: str,
    payload: DeleteRowRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    revoked_uids: List[str] = []
    if table_name == "sessions":
        result = await asyncio.to_thread(_archive_and_delete_sessions_sync, payload.where)
        affected = result["affected"]
        contexts = result["guest_contexts"]
        session_sigs = result["session_sigs"]
        if session_sigs:
            try:
                from api.realtime_stats import get_online_tracker

                tracker = get_online_tracker()
                for sig in session_sigs:
                    if hasattr(tracker, "drop_session_signature"):
                        tracker.drop_session_signature(sig)
            except Exception:
                pass
    else:
        contexts = await asyncio.to_thread(
            _collect_guest_contexts_before_delete_sync, table_name, payload.where
        )
        affected = await asyncio.to_thread(_delete_rows_sync, table_name, payload.where)
    if affected:
        for context in contexts:
            uid = context["guest_uid"]
            revoked_uids.append(uid)
            await asyncio.to_thread(revoke_guest_uid, uid, f"admin-delete-{table_name}")
            device_id = context.get("guest_device_id", "")
            if not device_id:
                continue
            try:
                from api.realtime_stats import device_presence_id, get_online_tracker

                get_online_tracker().drop_presence(device_presence_id(device_id))
            except Exception:
                pass
    return {
        "status": "success",
        "message": "删除完成",
        "data": {"affected": affected, "revoked_guest_uids": revoked_uids},
    }


@router.post("/announcement/publish")
async def publish_announcement(
    payload: PublishAnnouncementRequest,
    session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    message_text = str(payload.message or "").strip()
    if not message_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="公告内容不能为空",
        )

    created_id = await asyncio.to_thread(
        _publish_announcement_sync,
        message_text,
        str(session.get("username") or "admin"),
    )

    return {
        "status": "success",
        "message": "公告发布成功",
        "data": {"id": created_id},
    }


@router.post("/config/contact")
async def update_admin_contact(
    payload: UpdateContactRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    contact = str(payload.contact or "").strip()
    if not contact:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="联系方式不能为空",
        )

    await asyncio.to_thread(_update_admin_contact_sync, contact)

    return {
        "status": "success",
        "message": "管理员联系方式已更新",
    }


# ========== 默认底图索引配置 ==========

@router.get("/config/default-basemap-index")
async def get_default_basemap_index(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取管理员配置的全局默认底图索引"""
    index = await asyncio.to_thread(_get_default_basemap_index_sync)
    return {"status": "success", "data": {"index": index}}


@router.post("/config/default-basemap-index")
async def update_default_basemap_index(
    payload: UpdateDefaultBasemapIndexRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """设置全局默认底图索引（对应 BASEMAP_PRESETS 数组下标）"""
    await asyncio.to_thread(_set_default_basemap_index_sync, payload.index)
    return {
        "status": "success",
        "message": f"默认底图索引已更新为 {payload.index}",
    }


# ========== 下载任务 TTL 配置 ==========

def _safe_parse_int(raw: Any, default: int) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


@router.get("/config/download-ttl")
async def get_download_ttl(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取下载任务 TTL 配置（分钟）"""
    minutes = await asyncio.to_thread(
        _get_system_config_value_sync, "download_task_ttl_minutes", "30"
    )
    return {"status": "success", "data": {"ttl_minutes": _safe_parse_int(minutes, 30)}}


@router.post("/config/download-ttl")
async def update_download_ttl(
    payload: UpdateDownloadTtlRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """更新下载任务 TTL（分钟），修改后立即生效"""
    ttl = int(payload.ttl_minutes)
    await asyncio.to_thread(
        _set_system_config_value_sync, "download_task_ttl_minutes", str(ttl)
    )
    return {"status": "success", "message": f"下载任务 TTL 已设为 {ttl} 分钟"}


# ========== API 配额配置（统一配额池）==========

class UpdateApiQuotaRequest(BaseModel):
    """管理员设置每日 API 配额"""
    guest_daily_quota: int = Field(..., ge=1, le=100000)
    registered_daily_quota: int = Field(..., ge=1, le=100000)
    # V3.7.26：admin 也纳入配额池（默认 9999）。可选兼容旧前端请求体——
    # 缺省时沿用已存值/默认值，不清零。
    admin_daily_quota: Optional[int] = Field(default=None, ge=1, le=100000)


@router.get("/config/api-quota")
async def get_api_quota(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取当前 API 配额配置"""
    guest = await asyncio.to_thread(_get_system_config_value_sync, "api_guest_daily_quota", "100")
    registered = await asyncio.to_thread(_get_system_config_value_sync, "api_registered_daily_quota", "1000")
    admin = await asyncio.to_thread(_get_system_config_value_sync, "api_admin_daily_quota", "9999")
    return {
        "status": "success",
        "data": {
            "guest_daily_quota": _safe_parse_int(guest, 100),
            "registered_daily_quota": _safe_parse_int(registered, 1000),
            "admin_daily_quota": _safe_parse_int(admin, 9999),
        },
    }


@router.post("/config/api-quota")
async def update_api_quota(
    payload: UpdateApiQuotaRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """更新 API 配额配置，修改后立即生效"""
    guest = int(payload.guest_daily_quota)
    registered = int(payload.registered_daily_quota)
    await asyncio.to_thread(_set_system_config_value_sync, "api_guest_daily_quota", str(guest))
    await asyncio.to_thread(_set_system_config_value_sync, "api_registered_daily_quota", str(registered))
    detail = f"游客 {guest} / 注册用户 {registered}"
    if payload.admin_daily_quota is not None:
        admin = int(payload.admin_daily_quota)
        await asyncio.to_thread(_set_system_config_value_sync, "api_admin_daily_quota", str(admin))
        detail += f" / 管理员 {admin}"
    return {"status": "success", "message": f"API 配额已更新（{detail}）"}


# ========== Agent tokens_per_unit 配置 ==========

class UpdateAgentTokensPerUnitRequest(BaseModel):
    """管理员设置 Agent 每额度对应 token 数"""
    tokens_per_unit: int = Field(..., ge=100, le=100000)


class UpdateProxyRateLimitRequest(BaseModel):
    """管理员设置瓦片/纠偏代理限流（每 IP 每分钟）；0=不限流"""
    rate_limit: int = Field(..., ge=0, le=100000)


@router.get("/config/agent-tokens-per-unit")
async def get_agent_tokens_per_unit(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取 Agent tokens_per_unit 配置"""
    raw = await asyncio.to_thread(
        _get_system_config_value_sync, "agent_tokens_per_unit", "1000"
    )
    try:
        value = int(raw) if raw else 1000
    except (ValueError, TypeError):
        value = 1000
    return {"status": "success", "data": {"tokens_per_unit": value}}


@router.post("/config/agent-tokens-per-unit")
async def update_agent_tokens_per_unit(
    payload: UpdateAgentTokensPerUnitRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """更新 Agent tokens_per_unit 配置，修改后立即生效"""
    value = int(payload.tokens_per_unit)
    await asyncio.to_thread(
        _set_system_config_value_sync, "agent_tokens_per_unit", str(value)
    )
    return {"status": "success", "message": f"Agent tokens_per_unit 已设为 {value}"}


# ========== 瓦片代理限流（L2）==========

@router.get("/config/proxy-rate-limit")
async def get_proxy_rate_limit(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取瓦片/纠偏代理限流配置（每 IP 每分钟；0=不限流）"""
    raw = await asyncio.to_thread(
        _get_system_config_value_sync, "proxy_rate_limit", ""
    )
    if str(raw).strip() == "":
        # 未写入 DB 时展示 env/catalog 有效默认（600）
        from config import get_effective_int

        value = get_effective_int(
            "PROXY_RATE_LIMIT", 600, db_key="proxy_rate_limit", minimum=0, maximum=100000
        )
    else:
        try:
            value = int(raw)
        except (TypeError, ValueError):
            value = 300
    return {"status": "success", "data": {"rate_limit": value}}


@router.post("/config/proxy-rate-limit")
async def update_proxy_rate_limit(
    payload: UpdateProxyRateLimitRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """更新瓦片/纠偏代理限流，写入 system_config 后立即生效"""
    value = int(payload.rate_limit)
    await asyncio.to_thread(
        _set_system_config_value_sync, "proxy_rate_limit", str(value)
    )
    hint = "不限流" if value == 0 else f"{value} 次/分钟/IP"
    return {"status": "success", "message": f"代理限流已设为 {hint}"}
