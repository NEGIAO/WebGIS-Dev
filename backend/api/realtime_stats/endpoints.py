"""FastAPI endpoints for SSE realtime statistics, presence ping/verify/offline, and admin debug."""

import asyncio
import json
import math
import secrets
import sys
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse

from api.auth.constants import ROLE_GUEST, _normalize_guest_device_id
from api.auth.dependencies import (
    _auth_error_detail,
    require_admin,
    require_api_access_or_guest_noconsume,
    require_api_access_or_guest_readonly,
)

from .broadcaster import _compute_snapshot
from .constants import (
    STREAM_TICKET_TTL_SECONDS,
    device_presence_id,
    logger,
    normalize_client_id,
    presence_id_from_request,
    presence_id_from_session,
    session_signature,
)
from .tickets import allow_presence_ping, consume_stream_ticket_with_meta, create_stream_ticket


def _pkg():
    return sys.modules["api.realtime_stats"]


async def _parse_presence_beacon(request: Request) -> Dict[str, Any]:
    """解析 /presence/{ping,offline} 附带的身份与可选前端活跃信号（兼容 sendBeacon JSON body）。"""
    client_id = normalize_client_id(
        request.headers.get("X-Presence-Client-Id")
        or request.query_params.get("client_id")
    )
    guest_device_id = _normalize_guest_device_id(
        request.headers.get("X-Guest-Device-Id")
        or request.query_params.get("guest_device_id")
    )
    client_idle = False
    client_has_activity = False
    client_idle_seconds: Optional[float] = None
    client_activity_reason = ""
    try:
        raw = await request.body()
        if raw and len(raw) <= 4096:
            parsed = json.loads(raw.decode("utf-8", errors="ignore"))
            if isinstance(parsed, dict):
                if not client_id:
                    client_id = normalize_client_id(parsed.get("client_id"))
                if not guest_device_id:
                    guest_device_id = _normalize_guest_device_id(parsed.get("guest_device_id"))
                client_idle = bool(parsed.get("client_idle"))
                client_has_activity = bool(parsed.get("client_has_activity"))
                raw_idle_sec = parsed.get("client_idle_seconds")
                if raw_idle_sec is not None and not isinstance(raw_idle_sec, bool):
                    try:
                        val = float(raw_idle_sec)
                        if math.isfinite(val) and val >= 0:
                            client_idle_seconds = min(val, 86400.0)
                    except (TypeError, ValueError):
                        pass
                client_activity_reason = str(parsed.get("client_activity_reason") or "").strip()[:32]
    except Exception:
        pass
    return {
        "client_id": client_id,
        "guest_device_id": guest_device_id,
        "client_idle": client_idle,
        "client_has_activity": client_has_activity,
        "client_idle_seconds": client_idle_seconds,
        "client_activity_reason": client_activity_reason,
    }


async def _resolve_presence_context(
    request: Request,
    *,
    require_identity: bool = False,
    reject_invalid_token: bool = False,
    beacon: Optional[Dict[str, Any]] = None,
) -> Tuple[str, str, str, str, str]:
    """从请求解析 (presence_id, client_id, session_sig, device_presence_id, role)。"""
    from api.auth.constants import _extract_token
    from api.auth.session import _get_session_sync

    resolved_beacon = beacon if beacon is not None else await _parse_presence_beacon(request)
    client_id = str(resolved_beacon.get("client_id") or "")
    guest_device_id = str(resolved_beacon.get("guest_device_id") or "")
    device_pid = device_presence_id(guest_device_id)

    token = _extract_token(request)
    sig = session_signature(token)
    pid = ""
    role = ""
    session_query_failed = False
    if token:
        try:
            session = await asyncio.to_thread(_get_session_sync, token, False, False)
        except Exception:
            session_query_failed = True
            session = None
        if session:
            pid = presence_id_from_session(session, guest_device_id=guest_device_id)
            role = str(session.get("role") or "")
        elif reject_invalid_token:
            if session_query_failed:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=_auth_error_detail(
                        "AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"
                    ),
                )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
            )

    if not pid:
        guest_token = ""
        try:
            from api.auth.dependencies import _extract_guest_token

            guest_token = _extract_guest_token(request)
        except Exception:
            guest_token = ""
        if guest_token:
            import api.auth.guest_token as _guest_token_mod

            try:
                if _guest_token_mod.verify_guest_token_active is _guest_token_mod._DEFAULT_VERIFY_GUEST_TOKEN_ACTIVE:
                    guest_uid = await asyncio.to_thread(
                        _guest_token_mod.verify_guest_token_active_strict, guest_token
                    )
                else:
                    guest_uid = await asyncio.to_thread(
                        _guest_token_mod.verify_guest_token_active, guest_token
                    )
            except _guest_token_mod.GuestTokenDbUnavailable:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
                )
            except Exception:
                guest_uid = None
            if guest_uid:
                pid = presence_id_from_session(
                    {
                        "username": guest_uid,
                        "role": ROLE_GUEST,
                        "guest_uid": guest_uid,
                        "guest_device_id": guest_device_id,
                    },
                    guest_device_id=guest_device_id,
                )
                sig = session_signature(guest_token)
                role = ROLE_GUEST
            elif reject_invalid_token:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
                )

    if not pid:
        pid = presence_id_from_request(request, guest_device_id=guest_device_id)
        if require_identity and pid.startswith("g:"):
            pid = f"e:{pid[2:]}"
    return pid, client_id, sig, device_pid, role


async def statistics_ticket(
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
):
    """换取 SSE 实时统计流的一次性 ticket。"""
    from api.auth.constants import _extract_token

    username = str(session.get("username") or "")
    raw_guest_device_id = (
        request.headers.get("X-Guest-Device-Id")
        or request.query_params.get("guest_device_id")
        or session.get("guest_device_id")
    )
    pid = presence_id_from_session(session, guest_device_id=raw_guest_device_id)
    client_id = normalize_client_id(
        request.query_params.get("client_id")
        or request.headers.get("X-Presence-Client-Id")
    )
    sig = session_signature(_extract_token(request) or str(session.get("token") or "").strip())
    device_pid = device_presence_id(raw_guest_device_id)
    return {
        "ticket": create_stream_ticket(
            username,
            presence_id=pid,
            client_id=client_id,
            session_sig=sig,
            device_presence_id_val=device_pid,
        ),
        "presence_id": pid,
        "expires_in": STREAM_TICKET_TTL_SECONDS,
    }


async def statistics_stream(
    request: Request,
    ticket: str = Query("", description="一次性 SSE 流 ticket（由 /statistics/ticket 换取）"),
):
    """SSE 实时统计流。"""
    pkg = _pkg()
    consumed = consume_stream_ticket_with_meta(ticket)
    if not consumed:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="流凭据无效、已过期或已被使用，请重新换取",
        )

    presence_id, meta = consumed
    ticket_sig = str(meta.get("session_sig") or "").strip()
    if ticket_sig and presence_id.startswith(("u:", "g:")):
        from api.auth.session import is_session_signature_active_sync

        is_active = await asyncio.to_thread(is_session_signature_active_sync, ticket_sig)
        if not is_active:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="会话已失效，请重新登录",
            )
    conn_id = f"conn_{secrets.token_hex(8)}"
    broadcaster = pkg.get_broadcaster()
    tracker = pkg._online_tracker

    async def event_generator():
        queue = None
        try:
            queue = await broadcaster.register(presence_id, conn_id=conn_id)
            tracker.mark_connection(
                presence_id,
                conn_id=conn_id,
                client_id=meta.get("client_id", ""),
                session_sig=ticket_sig,
                device_presence_id=meta.get("device_presence_id", ""),
            )

            try:
                if pkg._compute_and_broadcast_once is not pkg._DEFAULT_COMPUTE_AND_BROADCAST_ONCE:
                    await pkg._compute_and_broadcast_once()
                else:
                    initial_stats = await _compute_snapshot()
                    initial_frame = f"event: online_stats\ndata: {json.dumps(initial_stats, ensure_ascii=False)}\n\n"
                    queue.put_nowait(initial_frame)
            except Exception as e:
                logger.warning("SSE 初始快照失败: %s", e)

            while True:
                try:
                    payload = await asyncio.wait_for(
                        queue.get(), timeout=pkg.SSE_KEEPALIVE_SECONDS
                    )
                    if payload is None:
                        break
                    if await request.is_disconnected():
                        logger.debug("SSE 客户端已断开（事件推送前探测）")
                        break
                    tracker.touch_connection(presence_id, conn_id)
                    yield payload
                except asyncio.TimeoutError:
                    if await request.is_disconnected():
                        logger.debug("SSE 客户端已断开（disconnect 探测）")
                        break
                    tracker.touch_connection(presence_id, conn_id)
                    yield ": keep-alive\n\n"
        except asyncio.CancelledError:
            pass
        except Exception as e:
            logger.warning("SSE 连接异常断开: %s", e)
        finally:
            if queue is not None:
                owner, registered_conn_id = await broadcaster.unregister(queue)
                tracker.drop_stream_connection(
                    owner or presence_id,
                    registered_conn_id or conn_id,
                    client_id=meta.get("client_id", ""),
                    session_sig=meta.get("session_sig", ""),
                )

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


async def statistics_heartbeat(
    request: Request,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
):
    """兜底活跃心跳端点（向后兼容保留）。"""
    from api.auth.constants import _extract_token

    tracker = _pkg()._online_tracker
    raw_guest_device_id = (
        request.headers.get("X-Guest-Device-Id")
        or session.get("guest_device_id")
    )
    pid = presence_id_from_session(session, guest_device_id=raw_guest_device_id)
    presented_token = _extract_token(request)
    sig = session_signature(presented_token or str(session.get("token") or "").strip())
    if sig and pid.startswith(("u:", "g:")):
        from api.auth.session import (
            _DEFAULT_IS_SESSION_SIGNATURE_ACTIVE_SYNC,
            is_session_signature_active_sync,
        )

        already_verified = (
            session.get("_verified_active") is True
            and bool(presented_token)
            and presented_token == str(session.get("token") or "").strip()
            and is_session_signature_active_sync is _DEFAULT_IS_SESSION_SIGNATURE_ACTIVE_SYNC
        )
        if not already_verified:
            is_active = await asyncio.to_thread(is_session_signature_active_sync, sig)
            if not is_active:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
                )
    if pid:
        tracker.mark_heartbeat(
            pid,
            client_id=normalize_client_id(
                request.headers.get("X-Presence-Client-Id")
                or request.query_params.get("client_id")
            ),
            session_sig=sig,
            device_presence_id=device_presence_id(raw_guest_device_id),
            role=str(session.get("role") or ""),
        )
    return {"ok": True, "online": tracker.get_online_count_cached()}


async def statistics_presence_ping(request: Request):
    """轻量在线保活。"""
    pkg = _pkg()
    tracker = pkg._online_tracker
    beacon = await _parse_presence_beacon(request)
    pid, client_id, sig, device_pid, role = await _resolve_presence_context(
        request, require_identity=True, reject_invalid_token=True, beacon=beacon
    )
    idle_seconds = pkg.get_int(
        "PRESENCE_IDLE_CHALLENGE_SECONDS", 300, minimum=60, maximum=3600
    )
    timeout_seconds = pkg.get_int(
        "PRESENCE_CHALLENGE_TIMEOUT_SECONDS", 30, minimum=5, maximum=300
    )
    allowed = False
    now = pkg._time.monotonic()
    if pid:
        allowed = allow_presence_ping(pid, client_id)
        if allowed:
            tracker.mark_heartbeat(
                pid,
                client_id=client_id,
                session_sig=sig,
                device_presence_id=device_pid,
                role=role,
            )
            client_idle_sec = beacon.get("client_idle_seconds")
            client_has_activity = bool(beacon.get("client_has_activity"))
            idle_within_window = (
                client_idle_sec is None or float(client_idle_sec) < float(idle_seconds)
            )
            effective_has_activity = client_has_activity and idle_within_window
            if not beacon.get("client_idle") and (
                effective_has_activity
                or (client_idle_sec is not None and idle_within_window)
            ):
                tracker.record_client_activity(
                    pid,
                    client_id,
                    idle_seconds=0.0 if client_idle_sec is None else float(client_idle_sec),
                    reason=str(beacon.get("client_activity_reason") or ""),
                    has_activity=effective_has_activity,
                    now=now,
                )
    verification = None
    if pid and client_id:
        if beacon.get("client_idle"):
            verification = tracker.create_client_idle_challenge(
                pid,
                client_id,
                now,
                float(timeout_seconds),
                session_sig=sig,
                device_presence_id=device_pid,
                role=role,
            )
        else:
            verification = tracker.challenge_for_client(
                pid, client_id, now, float(timeout_seconds)
            )
    response: Dict[str, Any] = {
        "ok": True,
        "online": tracker.get_online_count_cached(),
        "presence_id": pid,
        "throttled": bool(pid) and not allowed,
    }
    if verification:
        response["verification"] = verification
    return response


async def statistics_presence_verify(request: Request):
    """真人验证挑战提交。"""
    from api.auth.turnstile import verify_turnstile

    pkg = _pkg()
    tracker = pkg._online_tracker
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="请求体格式错误"
        )
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="请求体格式错误"
        )
    challenge_id = str(payload.get("challenge_id") or "").strip()
    mode = str(payload.get("mode") or "turnstile").strip().lower()
    if mode not in ("turnstile", "frontend_activity", "user_dismiss"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="不支持的验证方式"
        )
    turnstile_token = str(payload.get("turnstile_token") or "")
    pid, client_id, _sig, _device_pid, _role = await _resolve_presence_context(
        request, require_identity=True, reject_invalid_token=True
    )
    if not client_id:
        client_id = normalize_client_id(payload.get("client_id"))
    if not challenge_id or not client_id or not pid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战信息无效"
        )
    if not tracker.challenge_belongs_to(challenge_id, pid, client_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战已失效，请重新登录"
        )
    if tracker.is_challenge_expired(challenge_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="验证已超时，请重新登录"
        )
    submitted_at = pkg._time.monotonic()
    if mode == "frontend_activity":
        source = tracker.get_challenge_source(challenge_id, pid, client_id)
        if source == "frontend_idle":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="当前验证需由用户显式确认",
            )
        if not tracker.complete_challenge(
            challenge_id,
            pid,
            client_id,
            submitted_at=submitted_at,
            source="frontend_activity",
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战已失效，请重新登录"
            )
        logger.info(
            "真人验证自动确认（前端活跃）：presence=%s client=%s reason=%s",
            pid,
            client_id,
            str(payload.get("client_activity_reason") or "")[:32],
        )
        return {"ok": True, "online": tracker.get_online_count_cached(), "mode": mode}

    if mode == "user_dismiss":
        if not tracker.complete_challenge(
            challenge_id,
            pid,
            client_id,
            submitted_at=submitted_at,
            source="user_dismiss",
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战已失效，请重新登录"
            )
        logger.info(
            "真人验证用户手动关闭确认：presence=%s client=%s",
            pid,
            client_id,
        )
        return {"ok": True, "online": tracker.get_online_count_cached(), "mode": mode}

    if not tracker.begin_challenge_verification(
        challenge_id, pid, client_id, submitted_at
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战已失效，请重新登录"
        )
    try:
        await verify_turnstile(turnstile_token, action="presence_verify")
        if not tracker.complete_challenge(
            challenge_id, pid, client_id, submitted_at=submitted_at, source="turnstile"
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="验证挑战已失效，请重新登录"
            )
    except BaseException:
        tracker.cancel_challenge_verification(challenge_id)
        raise
    return {"ok": True, "online": tracker.get_online_count_cached(), "mode": mode}


async def statistics_presence_offline(request: Request):
    """关页/注销 beacon：立即撤销该标签页（或指定身份）的在线信号并回收 SSE 队列。"""
    pkg = _pkg()
    tracker = pkg._online_tracker
    pid, client_id, sig, _device_pid, _role = await _resolve_presence_context(request)
    evicted = tracker.drop_presence(pid, client_id=client_id, session_sig=sig)
    if evicted:
        await pkg.get_broadcaster().evict_conn_ids(evicted)
    return {"ok": True, "online": tracker.get_online_count_cached()}


async def statistics_online_debug(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员排查：内存 tracker 在线身份明细。"""
    snapshot = _pkg()._online_tracker.snapshot_debug()
    snapshot["realtime_online_userlist"] = list(snapshot.get("online_presence_ids") or [])
    return {
        "status": "success",
        "data": snapshot,
    }


def register_realtime_routes(router: APIRouter) -> None:
    router.add_api_route("/statistics/ticket", statistics_ticket, methods=["GET"])
    router.add_api_route("/statistics/stream", statistics_stream, methods=["GET"])
    router.add_api_route("/statistics/heartbeat", statistics_heartbeat, methods=["POST"])
    router.add_api_route("/statistics/presence/ping", statistics_presence_ping, methods=["POST"])
    router.add_api_route("/statistics/presence/verify", statistics_presence_verify, methods=["POST"])
    router.add_api_route("/statistics/presence/offline", statistics_presence_offline, methods=["POST"])
    router.add_api_route("/statistics/admin/online-debug", statistics_online_debug, methods=["GET"])
