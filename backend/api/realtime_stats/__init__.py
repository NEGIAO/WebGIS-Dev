"""
实时统计 SSE 推送包门面。

保持原模块命名空间与单实例状态引用（_online_tracker、_stream_tickets、
_presence_ping_last/_presence_ping_tabs），子模块通过本门面动态解析可被单测
monkeypatch 的符号（asyncio、_time、get_int、request_immediate_broadcast、
request_evict_conn_ids、get_broadcaster、SSE_KEEPALIVE_SECONDS、
_compute_and_broadcast_once）。
"""

import asyncio
import time as _time

from fastapi import APIRouter

from config import get_int

from .constants import (
    BROADCAST_COALESCE_SECONDS,
    BROADCAST_INTERVAL_SECONDS,
    HEARTBEAT_EXPIRY_SCAN_SECONDS,
    HEARTBEAT_WINDOW_SECONDS,
    PRESENCE_PING_MAX_TABS_PER_IDENTITY,
    PRESENCE_PING_MIN_INTERVAL_SECONDS,
    SSE_CONNECTION_TTL_SECONDS,
    SSE_KEEPALIVE_SECONDS,
    STREAM_TICKET_TTL_SECONDS,
    _CLIENT_ID_PATTERN,
    _PRESENCE_PING_STATE_MAX,
    _is_countable_presence,
    device_presence_id,
    logger,
    normalize_client_id,
    normalize_presence_role,
    presence_id_from_fields,
    presence_id_from_request,
    presence_id_from_session,
    session_signature,
)
from .tracker import (
    OnlineUserTracker,
    get_online_tracker,
    mark_presence_active,
    mark_user_active,
)
from .broadcaster import (
    StatsBroadcaster,
    _compute_and_broadcast_once,
    _compute_snapshot,
    _handle_expired_presence_challenge,
    _heartbeat_expiry_watch_loop,
    _periodic_broadcast_loop,
    _process_presence_challenges,
    _schedule_coalesced_broadcast,
    get_broadcaster,
    init_broadcaster,
    request_evict_conn_ids,
    request_immediate_broadcast,
    start_periodic_broadcast,
    stop_periodic_broadcast,
)
from .tickets import (
    _STREAM_TICKETS_MAX,
    _presence_ping_last,
    _presence_ping_lock,
    _presence_ping_tabs,
    _prune_presence_ping_state_locked,
    _prune_tickets_locked,
    _stream_tickets,
    _tickets_lock,
    allow_presence_ping,
    consume_stream_ticket_with_meta,
    create_stream_ticket,
)

# ─── 全局单例 ───
_online_tracker = OnlineUserTracker()
_DEFAULT_COMPUTE_AND_BROADCAST_ONCE = _compute_and_broadcast_once

router = APIRouter(prefix="/api", tags=["realtime-stats"])

from .endpoints import (  # noqa: E402
    _parse_presence_beacon,
    _resolve_presence_context,
    register_realtime_routes,
    statistics_heartbeat,
    statistics_online_debug,
    statistics_presence_offline,
    statistics_presence_ping,
    statistics_presence_verify,
    statistics_stream,
    statistics_ticket,
)

register_realtime_routes(router)

__all__ = [
    "asyncio",
    "_time",
    "get_int",
    "logger",
    "router",
    "HEARTBEAT_WINDOW_SECONDS",
    "SSE_CONNECTION_TTL_SECONDS",
    "BROADCAST_INTERVAL_SECONDS",
    "BROADCAST_COALESCE_SECONDS",
    "HEARTBEAT_EXPIRY_SCAN_SECONDS",
    "STREAM_TICKET_TTL_SECONDS",
    "SSE_KEEPALIVE_SECONDS",
    "PRESENCE_PING_MIN_INTERVAL_SECONDS",
    "PRESENCE_PING_MAX_TABS_PER_IDENTITY",
    "_PRESENCE_PING_STATE_MAX",
    "_CLIENT_ID_PATTERN",
    "normalize_client_id",
    "session_signature",
    "device_presence_id",
    "normalize_presence_role",
    "presence_id_from_fields",
    "presence_id_from_session",
    "presence_id_from_request",
    "_is_countable_presence",
    "OnlineUserTracker",
    "_online_tracker",
    "get_online_tracker",
    "mark_user_active",
    "mark_presence_active",
    "StatsBroadcaster",
    "get_broadcaster",
    "init_broadcaster",
    "request_evict_conn_ids",
    "request_immediate_broadcast",
    "_schedule_coalesced_broadcast",
    "_heartbeat_expiry_watch_loop",
    "_process_presence_challenges",
    "_handle_expired_presence_challenge",
    "_compute_snapshot",
    "_compute_and_broadcast_once",
    "_DEFAULT_COMPUTE_AND_BROADCAST_ONCE",
    "_periodic_broadcast_loop",
    "start_periodic_broadcast",
    "stop_periodic_broadcast",
    "_stream_tickets",
    "_tickets_lock",
    "_STREAM_TICKETS_MAX",
    "create_stream_ticket",
    "consume_stream_ticket_with_meta",
    "_prune_tickets_locked",
    "_presence_ping_last",
    "_presence_ping_tabs",
    "_presence_ping_lock",
    "_prune_presence_ping_state_locked",
    "allow_presence_ping",
    "_parse_presence_beacon",
    "_resolve_presence_context",
    "statistics_ticket",
    "statistics_stream",
    "statistics_heartbeat",
    "statistics_presence_ping",
    "statistics_presence_verify",
    "statistics_presence_offline",
    "statistics_online_debug",
]
