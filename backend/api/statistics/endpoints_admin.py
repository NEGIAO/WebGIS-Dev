"""Admin statistics, online presence mirror, and visit-event CRUD endpoints."""

import asyncio
import sys
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Query, status

from api.auth import _iso, _utc_now, require_admin

from .codec import SupabaseClient
from .models import (
    SUPABASE_KEY,
    SUPABASE_URL,
    SUPABASE_VISITS_TABLE,
    AdminVisitEventCreateRequest,
    AdminVisitEventUpdateRequest,
)
from .online_mirror import (
    _list_all_user_stats_sync,
    _load_admin_online_mirror_sync,
    _refresh_admin_online_mirror_sync,
)
from .visits import (
    _build_supabase_visit_payload,
    _build_visit_events_where,
    _create_visit_tracking_event_admin_sync,
    _delete_visit_tracking_event_sync,
    _get_visit_tracking_event_sync,
    _list_visit_tracking_events_sync,
    _update_visit_tracking_event_admin_sync,
    _update_visit_tracking_sync_status_sync,
)


def _pkg():
    return sys.modules["api.statistics"]


async def list_all_user_statistics(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员查看全体用户统计指标列表。"""
    rows = await asyncio.to_thread(_list_all_user_stats_sync, 800)
    return {
        "status": "success",
        "data": rows,
    }


async def admin_list_online_users(
    refresh: int = Query(default=0, ge=0, le=1),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员查看“当前在线”用户明细。"""
    if refresh:
        await asyncio.to_thread(_refresh_admin_online_mirror_sync)
    rows = await asyncio.to_thread(_load_admin_online_mirror_sync)
    return {
        "status": "success",
        "count": len(rows),
        "data": rows,
    }


async def admin_list_visit_events(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    username: str = Query(default=""),
    coord_source: str = Query(default=""),
    geo_permission: str = Query(default=""),
    sync_status: str = Query(default=""),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员分页查询访问事件。"""
    pkg = _pkg()

    def _list_events_with_total_sync():
        rows_data = _list_visit_tracking_events_sync(
            limit, offset, username, coord_source, geo_permission, sync_status
        )
        where_sql, params = _build_visit_events_where(
            username, coord_source, geo_permission, sync_status
        )
        with pkg._db_connection() as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) FROM visit_tracking_events WHERE {where_sql}",
                params,
            ).fetchone()
        return rows_data, int(total_row[0]) if total_row else 0

    rows, total = await asyncio.to_thread(_list_events_with_total_sync)
    return {
        "status": "success",
        "data": rows,
        "total": total,
    }


async def admin_get_visit_event(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员按 ID 查询单条访问事件。"""
    row = await asyncio.to_thread(_get_visit_tracking_event_sync, event_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )
    return {
        "status": "success",
        "data": row,
    }


async def admin_create_visit_event(
    payload: AdminVisitEventCreateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员手工创建访问事件。"""
    row_id = await asyncio.to_thread(_create_visit_tracking_event_admin_sync, payload)
    return {
        "status": "success",
        "message": "访问记录创建成功",
        "data": {"id": row_id},
    }


async def admin_update_visit_event(
    event_id: int,
    payload: AdminVisitEventUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员更新指定访问事件。"""
    affected = await asyncio.to_thread(_update_visit_tracking_event_admin_sync, event_id, payload)
    if affected <= 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录或没有可更新字段",
        )
    return {
        "status": "success",
        "message": "访问记录更新成功",
        "data": {"affected": affected},
    }


async def admin_delete_visit_event(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员删除指定访问事件。"""
    affected = await asyncio.to_thread(_delete_visit_tracking_event_sync, event_id)
    if affected <= 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )
    return {
        "status": "success",
        "message": "访问记录删除成功",
        "data": {"affected": affected},
    }


async def admin_sync_visit_event_to_supabase(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员手工触发单条访问事件同步到 Supabase。"""
    row = await asyncio.to_thread(_get_visit_tracking_event_sync, event_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )

    if not SUPABASE_URL or not SUPABASE_KEY:
        await asyncio.to_thread(
            _update_visit_tracking_sync_status_sync,
            event_id,
            "skipped",
            "Supabase 未配置，无法同步",
            None,
        )
        return {
            "status": "partial_success",
            "message": "Supabase 未配置，已保留本地记录",
            "data": {
                "event_id": event_id,
                "synced": False,
                "reason": "missing supabase config",
            },
        }

    supabase = SupabaseClient(SUPABASE_URL, SUPABASE_KEY, SUPABASE_VISITS_TABLE)
    payload = _build_supabase_visit_payload(row)
    synced, sync_error = await supabase.insert(payload)

    if synced:
        await asyncio.to_thread(
            _update_visit_tracking_sync_status_sync,
            event_id,
            "success",
            "",
            _iso(_utc_now()),
        )
        return {
            "status": "success",
            "message": "已同步到 Supabase",
            "data": {
                "event_id": event_id,
                "synced": True,
            },
        }

    await asyncio.to_thread(
        _update_visit_tracking_sync_status_sync,
        event_id,
        "failed",
        str(sync_error or "Supabase 同步失败"),
        None,
    )
    return {
        "status": "partial_success",
        "message": "Supabase 同步失败，已保留本地记录",
        "data": {
            "event_id": event_id,
            "synced": False,
            "error": str(sync_error or "Supabase sync failed"),
        },
    }


def register_admin_routes(router: APIRouter) -> None:
    router.add_api_route("/statistics/users", list_all_user_statistics, methods=["GET"])
    router.add_api_route("/statistics/admin/online-users", admin_list_online_users, methods=["GET"])
    router.add_api_route("/statistics/admin/visit-events", admin_list_visit_events, methods=["GET"])
    router.add_api_route("/statistics/admin/visit-events/{event_id}", admin_get_visit_event, methods=["GET"])
    router.add_api_route("/statistics/admin/visit-events", admin_create_visit_event, methods=["POST"])
    router.add_api_route("/statistics/admin/visit-events/{event_id}", admin_update_visit_event, methods=["PUT"])
    router.add_api_route("/statistics/admin/visit-events/{event_id}", admin_delete_visit_event, methods=["DELETE"])
    router.add_api_route(
        "/statistics/admin/visit-events/{event_id}/sync-supabase",
        admin_sync_visit_event_to_supabase,
        methods=["POST"],
    )
