"""
API 管理与调用统计模块 - 仅管理员可访问

功能：
1. 查看所有用户的 API 调用统计（按用户/按 API 类型）
2. 查看外部 API 的实时调用日志
3. 查看/配置各角色的 API 配额
4. API 调用趋势分析
"""

import asyncio
import json
import logging
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, Query

from api.auth import (
    auth_db_generation,
    get_auth_db_connection,
    get_role_daily_quota,
    normalize_role,
    require_admin,
    ROLE_ADMIN,
    ROLE_REGISTERED,
    ROLE_GUEST,
)
from core.time_utils import BEIJING_TZ, beijing_now, iso_now

_BEIJING_TZ = BEIJING_TZ

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/admin", tags=["API Management"])


def _db_connection() -> sqlite3.Connection:
    return get_auth_db_connection()


_ensure_api_log_table_ready_gen = -1


def _ensure_api_log_table_sync() -> None:
    """确保 API 调用日志表存在（V3.7.7 批次 A：代际守卫，库重建后自动重跑 DDL）"""
    global _ensure_api_log_table_ready_gen
    if _ensure_api_log_table_ready_gen == auth_db_generation():
        return
    with _db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_call_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                username TEXT NOT NULL,
                role TEXT NOT NULL,
                api_endpoint TEXT NOT NULL,
                status_code INTEGER,
                response_time_ms REAL,
                request_params TEXT,
                created_at TEXT DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        # 为常用查询添加索引
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_api_logs_timestamp
            ON api_call_logs(timestamp DESC)
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_api_logs_username
            ON api_call_logs(username)
            """
        )
        conn.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_api_logs_endpoint
            ON api_call_logs(api_endpoint)
            """
        )
        # api_usage_daily 由 auth/schema.py 主路径创建；此处兜底，避免该模块首次先于 auth 初始化时报错
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS api_usage_daily (
                username TEXT NOT NULL,
                role TEXT NOT NULL,
                usage_date TEXT NOT NULL,
                calls INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (username, usage_date)
            )
            """
        )
        conn.commit()
        _ensure_api_log_table_ready_gen = auth_db_generation()


def _record_api_call_sync(
    username: str,
    role: str,
    endpoint: str,
    status_code: int,
    response_time_ms: float,
    request_params: Optional[str] = None,
) -> None:
    """记录外部 API 调用"""
    _ensure_api_log_table_sync()
    
    with _db_connection() as conn:
        conn.execute(
            """
            INSERT INTO api_call_logs
            (timestamp, username, role, api_endpoint, status_code, response_time_ms, request_params)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                iso_now(),
                username,
                role,
                endpoint,
                status_code,
                response_time_ms,
                request_params,
            ),
        )
        conn.commit()


def _get_api_usage_by_user_sync(days: int = 7, limit: int = 100) -> List[Dict[str, Any]]:
    """按用户查看 API 调用统计（最近 N 天）"""
    _ensure_api_log_table_sync()

    cutoff_time = datetime.now(_BEIJING_TZ) - timedelta(days=days)
    cutoff_iso = cutoff_time.isoformat()

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                username,
                role,
                COUNT(*) as call_count,
                COUNT(DISTINCT SUBSTR(timestamp, 1, 10)) as active_days,
                AVG(CAST(response_time_ms AS FLOAT)) as avg_response_time_ms,
                MAX(timestamp) as last_called_at
            FROM api_call_logs
            WHERE timestamp > ?
            GROUP BY username, role
            ORDER BY call_count DESC, username ASC
            LIMIT ?
            """,
            (cutoff_iso, limit),
        ).fetchall()

    return [dict(row) for row in rows]


def _get_quota_usage_by_user_sync(days: int = 7, limit: int = 100) -> List[Dict[str, Any]]:
    """按用户查看配额消耗统计（最近 N 天，基于统一配额池 api_usage_daily）"""
    _ensure_api_log_table_sync()

    cutoff_time = datetime.now(_BEIJING_TZ) - timedelta(days=days)
    cutoff_date = cutoff_time.strftime('%Y-%m-%d')

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                username,
                role,
                SUM(calls) as total_cost,
                SUM(CASE WHEN usage_date = ? THEN calls ELSE 0 END) as today_cost,
                COUNT(DISTINCT usage_date) as active_days,
                MAX(updated_at) as last_used_at
            FROM api_usage_daily
            WHERE usage_date >= ?
            GROUP BY username, role
            ORDER BY total_cost DESC, username ASC
            LIMIT ?
            """,
            (_utc_date_str(), cutoff_date, limit),
        ).fetchall()

    return [dict(row) for row in rows]


def _utc_date_str() -> str:
    """返回北京时间（Asia/Shanghai）业务日 YYYY-MM-DD（与 quota.py 的配额日口径一致）。"""
    return datetime.now(_BEIJING_TZ).strftime('%Y-%m-%d')


def _get_api_usage_by_endpoint_sync(days: int = 7, limit: int = 50) -> List[Dict[str, Any]]:
    """按 API 端点查看调用统计"""
    _ensure_api_log_table_sync()
    
    cutoff_time = datetime.now(_BEIJING_TZ) - timedelta(days=days)
    cutoff_iso = cutoff_time.isoformat()

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                api_endpoint,
                COUNT(*) as call_count,
                SUM(CASE WHEN status_code >= 200 AND status_code < 300 THEN 1 ELSE 0 END) as success_count,
                SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) as error_count,
                AVG(CAST(response_time_ms AS FLOAT)) as avg_response_time_ms,
                MAX(response_time_ms) as max_response_time_ms,
                MIN(response_time_ms) as min_response_time_ms
            FROM api_call_logs
            WHERE timestamp > ?
            GROUP BY api_endpoint
            ORDER BY call_count DESC
            LIMIT ?
            """,
            (cutoff_iso, limit),
        ).fetchall()

    return [dict(row) for row in rows]


def _get_api_usage_by_model_sync(days: int = 7, limit: int = 50) -> List[Dict[str, Any]]:
    """按 base_url + model 维度在 SQL 层直接聚合（避免按 request_params 截断漏计）"""
    _ensure_api_log_table_sync()

    cutoff_time = beijing_now() - timedelta(days=days)
    cutoff_iso = cutoff_time.isoformat()

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                COALESCE(NULLIF(TRIM(CASE WHEN json_valid(request_params) THEN json_extract(request_params, '$.base_url') ELSE NULL END), ''), 'unknown') as base_url,
                COALESCE(NULLIF(TRIM(CASE WHEN json_valid(request_params) THEN json_extract(request_params, '$.model') ELSE NULL END), ''), 'unknown') as model,
                COUNT(*) as call_count,
                SUM(CASE WHEN status_code >= 200 AND status_code < 300 THEN 1 ELSE 0 END) as success_count,
                SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) as error_count,
                AVG(CAST(response_time_ms AS FLOAT)) as avg_response_time_ms,
                MAX(response_time_ms) as max_response_time_ms,
                MIN(response_time_ms) as min_response_time_ms,
                MAX(timestamp) as last_used_at
            FROM api_call_logs
            WHERE timestamp > ?
            GROUP BY base_url, model
            ORDER BY call_count DESC
            LIMIT ?
            """,
            (cutoff_iso, max(1, int(limit))),
        ).fetchall()

    result = []
    for row in rows:
        min_ms = row["min_response_time_ms"]
        result.append({
            "base_url": str(row["base_url"] or "unknown"),
            "model": str(row["model"] or "unknown"),
            "call_count": int(row["call_count"] or 0),
            "success_count": int(row["success_count"] or 0),
            "error_count": int(row["error_count"] or 0),
            "avg_response_time_ms": round(float(row["avg_response_time_ms"] or 0), 2),
            "max_response_time_ms": round(float(row["max_response_time_ms"] or 0), 2),
            "min_response_time_ms": round(float(min_ms), 2) if min_ms is not None else 0,
            "last_used_at": str(row["last_used_at"] or ""),
        })
    return result


def _escape_like_pattern(raw: str) -> str:
    return raw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _get_api_logs_with_total_sync(
    limit: int = 500,
    offset: int = 0,
    username_filter: Optional[str] = None,
    endpoint_filter: Optional[str] = None,
    days: int = 7,
) -> Tuple[List[Dict[str, Any]], int]:
    """获取 API 调用日志与真实筛选总数"""
    _ensure_api_log_table_sync()

    cutoff_time = beijing_now() - timedelta(days=days)
    cutoff_iso = cutoff_time.isoformat()

    where_clauses = ["timestamp > ?"]
    params: List[Any] = [cutoff_iso]

    if username_filter:
        safe_filter = _escape_like_pattern(str(username_filter).strip())
        where_clauses.append("username LIKE ? ESCAPE '\\'")
        params.append(f"%{safe_filter}%")

    if endpoint_filter:
        safe_filter = _escape_like_pattern(str(endpoint_filter).strip())
        where_clauses.append("api_endpoint LIKE ? ESCAPE '\\'")
        params.append(f"%{safe_filter}%")

    where_sql = " AND ".join(where_clauses)
    safe_limit = max(1, min(int(limit), 1000))
    safe_offset = max(0, int(offset))

    with _db_connection() as conn:
        total_row = conn.execute(
            f"SELECT COUNT(*) FROM api_call_logs WHERE {where_sql}",
            params,
        ).fetchone()
        total_records = int(total_row[0]) if total_row else 0
        rows = conn.execute(
            f"""
            SELECT
                timestamp,
                username,
                role,
                api_endpoint,
                status_code,
                response_time_ms
            FROM api_call_logs
            WHERE {where_sql}
            ORDER BY timestamp DESC
            LIMIT ? OFFSET ?
            """,
            params + [safe_limit, safe_offset],
        ).fetchall()

    return [dict(row) for row in rows], total_records


def _get_api_logs_sync(
    limit: int = 500,
    offset: int = 0,
    username_filter: Optional[str] = None,
    endpoint_filter: Optional[str] = None,
    days: int = 7,
) -> List[Dict[str, Any]]:
    """获取 API 调用日志（兼容旧签名）。"""
    logs, _ = _get_api_logs_with_total_sync(
        limit=limit,
        offset=offset,
        username_filter=username_filter,
        endpoint_filter=endpoint_filter,
        days=days,
    )
    return logs


def _get_api_quota_summary_sync() -> Dict[str, Any]:
    """获取当前配额配置摘要"""
    return {
        "guest": {
            "role": ROLE_GUEST,
            "daily_limit": get_role_daily_quota(ROLE_GUEST),
        },
        "registered": {
            "role": ROLE_REGISTERED,
            "daily_limit": get_role_daily_quota(ROLE_REGISTERED),
        },
        "admin": {
            "role": ROLE_ADMIN,
            "daily_limit": get_role_daily_quota(ROLE_ADMIN),
        },
    }


def _get_user_today_usage_sync(username: str) -> Dict[str, Any]:
    """获取用户今日的 API 调用统计。

    V3.7.26 修复：`api_usage_daily.username` 实际存的是**配额主体**（`quota_subject`），
    游客为 `guest_uid` 而非展示名 `guest_<no>`。原实现直接按展示名查询，导致：
      1. 游客今日用量恒为 0（永远查不到行）；
      2. 游客不在 `users` 表 → 角色回落 `registered` → 限额口径错。
    现先解析身份（正式用户按 username；游客经 `guest_identity_records` 映射回
    `guest_uid` 并判定 guest 角色），再按配额主体查询。
    """
    today = _utc_date_str()

    with _db_connection() as conn:
        usage_subject = username
        role = ""

        user_row = conn.execute(
            "SELECT role FROM users WHERE username = ?",
            (username,),
        ).fetchone()

        if user_row:
            role = str(dict(user_row).get("role") or "")
        else:
            # 非正式用户：尝试按游客展示名映射配额主体
            guest_row = conn.execute(
                "SELECT guest_uid, role FROM guest_identity_records WHERE username = ? LIMIT 1",
                (username,),
            ).fetchone()
            if guest_row:
                guest = dict(guest_row)
                usage_subject = str(guest.get("guest_uid") or "").strip() or username
                role = str(guest.get("role") or "") or ROLE_GUEST

        usage_row = conn.execute(
            """
            SELECT calls FROM api_usage_daily
            WHERE username = ? AND usage_date = ?
            """,
            (usage_subject, today),
        ).fetchone()

    calls = int((dict(usage_row).get("calls") if usage_row else 0) or 0)
    normalized_role = normalize_role(role, username)
    daily_limit = get_role_daily_quota(normalized_role)
    remaining = None if daily_limit is None else max(0, daily_limit - calls)

    return {
        "username": username,
        "role": normalized_role,
        "today": today,
        "used": calls,
        "limit": daily_limit,
        "remaining": remaining,
    }


# ==================== 管理员 API 端点 ====================


@router.get("/api-management/usage/by-user")
async def get_api_usage_by_user(
    days: int = Query(7, ge=1, le=90, description="统计天数"),
    limit: int = Query(100, ge=1, le=500, description="返回用户数"),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取所有用户的 API 调用统计（按用户排序）"""
    stats = await asyncio.to_thread(_get_api_usage_by_user_sync, days, limit)
    return {
        "status": "success",
        "data": stats,
        "period_days": days,
        "total_records": len(stats),
    }


@router.get("/api-management/usage/quota-by-user")
async def get_quota_usage_by_user(
    days: int = Query(7, ge=1, le=90, description="统计天数"),
    limit: int = Query(100, ge=1, le=500, description="返回用户数"),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取所有用户的配额消耗统计（基于统一配额池 api_usage_daily）"""
    stats = await asyncio.to_thread(_get_quota_usage_by_user_sync, days, limit)
    return {
        "status": "success",
        "data": stats,
        "period_days": days,
        "total_records": len(stats),
    }


@router.get("/api-management/usage/by-endpoint")
async def get_api_usage_by_endpoint(
    days: int = Query(7, ge=1, le=90, description="统计天数"),
    limit: int = Query(50, ge=1, le=200, description="返回端点数"),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取所有 API 端点的调用统计"""
    stats = await asyncio.to_thread(_get_api_usage_by_endpoint_sync, days, limit)
    return {
        "status": "success",
        "data": stats,
        "period_days": days,
        "total_records": len(stats),
    }


@router.get("/api-management/usage/by-model")
async def get_api_usage_by_model(
    days: int = Query(7, ge=1, le=90, description="统计天数"),
    limit: int = Query(50, ge=1, le=200, description="返回模型数"),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取按 base_url + model 聚合的调用统计"""
    stats = await asyncio.to_thread(_get_api_usage_by_model_sync, days, limit)
    return {
        "status": "success",
        "data": stats,
        "period_days": days,
        "total_records": len(stats),
    }


@router.get("/api-management/logs")
async def get_api_logs(
    limit: int = Query(500, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    username: Optional[str] = Query(None, description="按用户名过滤"),
    endpoint: Optional[str] = Query(None, description="按 API 端点过滤"),
    days: int = Query(7, ge=1, le=90),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取 API 调用日志（支持过滤和分页）"""
    logs, total_records = await asyncio.to_thread(
        _get_api_logs_with_total_sync,
        limit,
        offset,
        username,
        endpoint,
        days,
    )
    return {
        "status": "success",
        "data": logs,
        "pagination": {
            "limit": limit,
            "offset": offset,
            "total_records": total_records,
        },
    }


@router.get("/api-management/quota-config")
async def get_quota_config(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取当前配额配置"""
    config = await asyncio.to_thread(_get_api_quota_summary_sync)
    return {
        "status": "success",
        "data": config,
        "note": "配额由 L2 system_config 实时配置（环境变量仅作缺省兜底），修改后立即生效",
    }


@router.get("/api-management/user/{username}/today-usage")
async def get_user_today_usage(
    username: str,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """获取指定用户今日的 API 使用情况"""
    usage = await asyncio.to_thread(_get_user_today_usage_sync, username)
    return {
        "status": "success",
        "data": usage,
    }


# ==================== 导出函数供外部模块调用 ====================


async def record_api_call(
    username: str,
    role: str,
    endpoint: str,
    status_code: int,
    response_time_ms: float,
    request_params: Optional[str] = None,
) -> None:
    """异步记录 API 调用（供外部模块使用）"""
    await asyncio.to_thread(
        _record_api_call_sync,
        username,
        role,
        endpoint,
        status_code,
        response_time_ms,
        request_params,
    )
