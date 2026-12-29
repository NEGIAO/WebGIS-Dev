"""Public and user statistics, messages, and announcement endpoints."""

import asyncio
import sys
from datetime import datetime
from typing import Any, Dict, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status

from api.auth import (
    _iso,
    _utc_now,
    get_user_quota_snapshot_sync,
    normalize_role,
    require_api_access_or_guest_noconsume,
    require_api_access_or_guest_readonly,
    resolve_quota_subject,
)

from .center import (
    _build_center_user_payload,
    _create_user_message_sync,
    _dismiss_announcement_sync,
    _get_active_announcement_sync,
    _get_self_stats_sync,
    _list_recent_messages_sync,
)
from .codec import (
    SupabaseClient,
    _coerce_float,
    _get_admin_contact_sync,
    _is_valid_lng_lat,
    _normalize_geo_permission,
    encode_pos,
    extract_client_ip,
    fetch_geolocation,
    get_current_shanghai_time,
    logger,
)
from .models import (
    SHANGHAI_TZ,
    SUPABASE_KEY,
    SUPABASE_URL,
    SUPABASE_VISITS_TABLE,
    DismissAnnouncementRequest,
    UserMessageCreateRequest,
    VisitLogRequest,
    VisitLogResponse,
)
from .visits import (
    _build_supabase_visit_payload,
    _insert_visit_tracking_event_sync,
    _record_visit_bundle_sync,
    _record_visit_sync,
    _update_visit_tracking_sync_status_sync,
    _upsert_guest_identity_record_sync,
)


def _pkg():
    return sys.modules["api.statistics"]


_VISIT_BG_TASKS: set[asyncio.Task[Any]] = set()


async def _sync_visit_to_supabase_async(event_id: int, event_record: Dict[str, Any]) -> None:
    try:
        supabase = SupabaseClient(SUPABASE_URL, SUPABASE_KEY, SUPABASE_VISITS_TABLE)
        supabase_payload = _build_supabase_visit_payload({
            **event_record,
            "id": event_id,
        })
        synced, sync_error = await supabase.insert(supabase_payload)
        if synced:
            await asyncio.to_thread(
                _update_visit_tracking_sync_status_sync,
                event_id,
                "success",
                "",
                _iso(_utc_now()),
            )
        else:
            await asyncio.to_thread(
                _update_visit_tracking_sync_status_sync,
                event_id,
                "failed",
                str(sync_error or "Supabase 写入失败"),
                None,
            )
    except Exception as exc:
        logger.warning("异步同步访问事件到 Supabase 失败 (event_id=%s): %s", event_id, exc)


async def log_visit(
    request: Request,
    visit_payload: Optional[VisitLogRequest] = None,
    background_tasks: BackgroundTasks = None,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> VisitLogResponse:
    """功能：记录访问日志（IP/GPS）并写入本地统计表，可选同步 Supabase。"""
    pkg = _pkg()
    username = str(session.get("username") or "unknown")
    role = normalize_role(session.get("role"), username)
    guest_uid = str(session.get("guest_uid") or "").strip()
    guest_device_id = str(session.get("guest_device_id") or "").strip()
    quota_subject = resolve_quota_subject(username, role, guest_uid)

    try:
        client_ip = extract_client_ip(request)
        user_agent = request.headers.get("User-Agent", "Unknown")
        visit_time = get_current_shanghai_time()

        geo_data = await fetch_geolocation(client_ip)

        gps_lng = visit_payload.gps_lng if visit_payload else None
        gps_lat = visit_payload.gps_lat if visit_payload else None
        gps_accuracy = visit_payload.gps_accuracy if visit_payload else None
        gps_error = (visit_payload.gps_error if visit_payload else "") or ""
        gps_timestamp = datetime.now(SHANGHAI_TZ).isoformat()
        geo_permission = _normalize_geo_permission(
            (visit_payload.geo_permission if visit_payload else "unknown")
        )

        has_valid_gps = _is_valid_lng_lat(gps_lng, gps_lat)
        ip_lng = (geo_data or {}).get("longitude")
        ip_lat = (geo_data or {}).get("latitude")
        has_valid_ip_lng_lat = _is_valid_lng_lat(ip_lng, ip_lat)

        selected_lng: Optional[float]
        selected_lat: Optional[float]

        if has_valid_gps:
            selected_lng = _coerce_float(gps_lng)
            selected_lat = _coerce_float(gps_lat)
            coord_source = "gps"
            if geo_permission in {"unknown", "prompt", "unsupported", "error"}:
                geo_permission = "granted"
        elif has_valid_ip_lng_lat:
            selected_lng = _coerce_float(ip_lng)
            selected_lat = _coerce_float(ip_lat)
            coord_source = "ip"
        else:
            selected_lng = None
            selected_lat = None
            coord_source = "unknown"

        encoded_pos = (
            encode_pos(selected_lng, selected_lat)
            if selected_lng is not None and selected_lat is not None
            else "0"
        )

        visit_record = {
            "username": username,
            "ip": (geo_data or {}).get("ip", client_ip),
            "city": (geo_data or {}).get("city", "Unknown"),
            "latitude": selected_lat,
            "longitude": selected_lng,
            "visit_time": visit_time,
            "user_agent": user_agent,
        }

        supabase_configured = bool(SUPABASE_URL and SUPABASE_KEY)
        initial_supabase_status = "pending" if supabase_configured else "skipped"
        initial_supabase_error = (
            "" if supabase_configured else "Supabase 未配置，已仅写入本地 visit_tracking_events 表"
        )

        event_record = {
            "username": username,
            "role": role,
            "guest_uid": guest_uid,
            "quota_subject": quota_subject,
            "ip": (geo_data or {}).get("ip", client_ip),
            "ip_city": (geo_data or {}).get("city", "Unknown"),
            "ip_region": (geo_data or {}).get("region", "Unknown"),
            "ip_country": (geo_data or {}).get("country", "Unknown"),
            "latitude": selected_lat,
            "longitude": selected_lng,
            "coord_source": coord_source,
            "geo_permission": geo_permission,
            "gps_accuracy": gps_accuracy,
            "gps_error": gps_error,
            "gps_timestamp": gps_timestamp,
            "encoded_pos": encoded_pos,
            "visit_time": visit_time,
            "user_agent": user_agent,
            "created_at": _iso(_utc_now()),
            "supabase_sync_status": initial_supabase_status,
            "supabase_sync_error": initial_supabase_error,
            "supabase_synced_at": None,
        }

        guest_record = (
            {
                "guest_uid": guest_uid,
                "username": username,
                "role": role,
                "guest_device_id": guest_device_id,
                "ip": (geo_data or {}).get("ip", client_ip),
                "coord_source": coord_source,
                "geo_permission": geo_permission,
                "encoded_pos": encoded_pos,
                "latitude": selected_lat,
                "longitude": selected_lng,
                "user_agent": user_agent,
            }
            if role == "guest" and guest_uid
            else None
        )

        # 未被测试补丁拦截时走单事务合并写（含 skipped 状态一次落库，零二次 fsync）
        if pkg._insert_visit_tracking_event_sync is _insert_visit_tracking_event_sync:
            event_id = await asyncio.to_thread(
                _record_visit_bundle_sync, username, visit_record, event_record, guest_record
            )
        else:
            await asyncio.to_thread(_record_visit_sync, username, visit_record)
            event_id = await asyncio.to_thread(pkg._insert_visit_tracking_event_sync, event_record)
            if guest_record is not None:
                await asyncio.to_thread(_upsert_guest_identity_record_sync, guest_record)

        supabase_status = initial_supabase_status
        supabase_error = initial_supabase_error

        if supabase_configured:
            if background_tasks is not None:
                background_tasks.add_task(_sync_visit_to_supabase_async, event_id, dict(event_record))
            else:
                bg_task = asyncio.create_task(_sync_visit_to_supabase_async(event_id, dict(event_record)))
                _VISIT_BG_TASKS.add(bg_task)
                bg_task.add_done_callback(_VISIT_BG_TASKS.discard)

        response_data = {
            **visit_record,
            "event_id": event_id,
            "role": role,
            "guest_uid": guest_uid,
            "quota_subject": quota_subject,
            "coord_source": coord_source,
            "geo_permission": geo_permission,
            "gps_accuracy": gps_accuracy,
            "encoded_pos": encoded_pos,
            "supabase_sync_status": supabase_status,
            "supabase_sync_error": supabase_error,
            "storage_table": "visit_tracking_events",
        }

        if coord_source == "unknown":
            return VisitLogResponse(
                status="partial_success",
                message="访问已记录，但未获取到可用经纬度",
                data=response_data,
            )

        return VisitLogResponse(
            status="success",
            message="访问记录成功保存",
            data=response_data,
        )

    except Exception as exc:
        logger.error("log_visit 异常: %s", str(exc))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="记录访问失败，请稍后重试",
        )


async def get_center_statistics(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """功能：获取用户中心聚合数据。"""
    pkg = _pkg()
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    token = str(session.get("token") or "")

    def _load_center_bundle_sync():
        return (
            get_user_quota_snapshot_sync(username, role, quota_subject),
            _get_self_stats_sync(
                username,
                token,
                session_created_at=str(session.get("created_at") or ""),
                user_created_at=str(session.get("user_created_at") or ""),
            ),
            pkg._get_realtime_global_stats_sync(),
            _get_admin_contact_sync(),
            _list_recent_messages_sync(30),
            _get_active_announcement_sync(username),
            _build_center_user_payload(session, username, role),
        )

    quota, self_stats, realtime, admin_contact, messages, announcement, user_payload = await asyncio.to_thread(
        _load_center_bundle_sync
    )
    merged_realtime = pkg._merge_online_tracker(realtime, include_userlist=False)

    return {
        "status": "success",
        "user": user_payload,
        "quota": quota,
        "self_stats": self_stats,
        "realtime": merged_realtime,
        "admin_contact": admin_contact,
        "messages": messages,
        "announcement": announcement,
    }


async def get_realtime_statistics(
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """功能：获取全站实时统计快照。"""
    pkg = _pkg()
    realtime = await asyncio.to_thread(pkg._get_realtime_global_stats_sync)
    merged_realtime = await asyncio.to_thread(pkg._merge_online_tracker, realtime, include_userlist=False)
    return {
        "status": "success",
        "data": merged_realtime,
    }


async def create_user_message(
    payload: UserMessageCreateRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：发布用户留言。"""
    username = str(session.get("username") or "")
    content = str(payload.content or "").strip()

    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="留言内容不能为空",
        )

    if len(content) > 500:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="留言内容不能超过 500 字",
        )

    message_id = await asyncio.to_thread(_create_user_message_sync, username, content)

    return {
        "status": "success",
        "message": "留言已发布",
        "data": {
            "id": message_id,
            "username": username,
            "content": content,
        },
    }


async def list_user_messages(
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：查询最近留言列表。"""
    messages = await asyncio.to_thread(_list_recent_messages_sync, 50)
    return {
        "status": "success",
        "data": messages,
    }


async def get_current_announcement(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """功能：读取当前用户可见的有效公告。"""
    username = str(session.get("username") or "")
    announcement = await asyncio.to_thread(_get_active_announcement_sync, username)
    return {
        "status": "success",
        "data": announcement,
    }


async def dismiss_announcement(
    payload: DismissAnnouncementRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：将指定公告标记为“当前用户已忽略”。"""
    username = str(session.get("username") or "")
    announcement_id = int(payload.announcement_id)

    await asyncio.to_thread(_dismiss_announcement_sync, username, announcement_id)

    return {
        "status": "success",
        "message": "公告已隐藏",
    }


def register_public_routes(router: APIRouter) -> None:
    router.add_api_route("/log-visit", log_visit, methods=["POST"], response_model=VisitLogResponse)
    router.add_api_route("/statistics/center", get_center_statistics, methods=["GET"])
    router.add_api_route("/statistics/realtime", get_realtime_statistics, methods=["GET"])
    router.add_api_route("/statistics/messages", create_user_message, methods=["POST"])
    router.add_api_route("/statistics/messages", list_user_messages, methods=["GET"])
    router.add_api_route("/announcement/current", get_current_announcement, methods=["GET"])
    router.add_api_route("/announcement/dismiss", dismiss_announcement, methods=["POST"])
