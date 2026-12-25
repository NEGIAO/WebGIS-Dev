"""Constants and presence-identity normalization helpers for realtime_stats."""

import hashlib
import logging
import re
from typing import Any, Dict, Optional

from fastapi import Request

from api.auth.constants import (
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _build_guest_uid,
    _normalize_guest_device_id,
    is_private_client_ip,
    is_standard_guest_device_id,
    normalize_role,
)

logger = logging.getLogger("api.realtime_stats")

HEARTBEAT_WINDOW_SECONDS = 150
SSE_CONNECTION_TTL_SECONDS = 75
BROADCAST_INTERVAL_SECONDS = 30
BROADCAST_COALESCE_SECONDS = 1.0
HEARTBEAT_EXPIRY_SCAN_SECONDS = 5
STREAM_TICKET_TTL_SECONDS = 60
SSE_KEEPALIVE_SECONDS = 10

PRESENCE_PING_MIN_INTERVAL_SECONDS = 5
PRESENCE_PING_MAX_TABS_PER_IDENTITY = 8
_PRESENCE_PING_STATE_MAX = 4096

_CLIENT_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{6,64}$")


def normalize_client_id(raw: Optional[str]) -> str:
    """规范化前端标签页实例 ID（per-document，非持久化）。"""
    val = str(raw or "").strip()
    if not val or not _CLIENT_ID_PATTERN.match(val):
        return ""
    return val


def session_signature(token: Optional[str]) -> str:
    """计算会话令牌短指纹，用于在注销时精确定位并剔除对应连接。"""
    raw = str(token or "").strip()
    if not raw:
        return ""
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def device_presence_id(guest_device_id: Optional[str]) -> str:
    """从浏览器设备 ID 推导关联游客 presence_id（同浏览器登录/游客去重用）。"""
    normalized = _normalize_guest_device_id(guest_device_id)
    if not normalized:
        return ""
    return f"g:{_build_guest_uid('', '', normalized)}"


def normalize_presence_role(role: Optional[str], presence_id: str) -> str:
    """把会话角色归一为统计口径的 admin / registered / guest 三类。"""
    resolved = str(role or "").strip().lower()
    if resolved in (ROLE_ADMIN, ROLE_REGISTERED, ROLE_GUEST):
        return resolved
    if presence_id.startswith("u:"):
        return ROLE_ADMIN if presence_id == "u:admin" else ROLE_REGISTERED
    return ROLE_GUEST


def presence_id_from_fields(
    username: Optional[str] = None,
    role: Optional[str] = None,
    guest_uid: Optional[str] = None,
    guest_device_id: Optional[str] = None,
    client_ip: str = "",
    user_agent: str = "",
) -> str:
    """从会话/请求字段计算稳定的在线身份键。"""
    name = str(username or "").strip()
    uid = str(guest_uid or "").strip()
    device_id = _normalize_guest_device_id(guest_device_id)
    resolved_role = normalize_role(role, name)

    if name and resolved_role not in (ROLE_GUEST,):
        return f"u:{name}"

    if device_id:
        if is_private_client_ip(client_ip) and not is_standard_guest_device_id(device_id):
            return f"e:{hashlib.sha256(device_id.encode('utf-8')).hexdigest()[:16]}"
        return f"g:{_build_guest_uid('', '', device_id)}"

    if resolved_role == ROLE_GUEST or uid:
        seed = uid or f"eph|{client_ip or ''}|{user_agent or ''}"
        return f"e:{hashlib.sha256(seed.encode('utf-8')).hexdigest()[:16]}"

    return ""


def presence_id_from_session(
    session: Dict[str, Any],
    *,
    guest_device_id: Optional[str] = None,
) -> str:
    """鉴权会话 → presence_id；游客会话允许透传请求侧设备 ID 统一身份键。"""
    resolved_device_id = session.get("guest_device_id") or guest_device_id
    return presence_id_from_fields(
        username=session.get("username"),
        role=session.get("role"),
        guest_uid=session.get("guest_uid"),
        guest_device_id=resolved_device_id,
        client_ip=str(session.get("ip") or ""),
        user_agent=str(session.get("user_agent") or ""),
    )


def presence_id_from_request(
    request: Request,
    *,
    guest_device_id: Optional[str] = None,
) -> str:
    """未登录请求（presence ping/offline）→ presence_id（支持头/查询参数/beacon body）。"""
    from api.auth.constants import _extract_client_ip

    device_id = _normalize_guest_device_id(
        guest_device_id
        or request.headers.get("X-Guest-Device-Id")
        or request.query_params.get("guest_device_id")
    )
    client_ip = _extract_client_ip(request)
    user_agent = str(request.headers.get("User-Agent") or "")
    return presence_id_from_fields(
        username="",
        role=ROLE_GUEST,
        guest_uid="",
        guest_device_id=device_id,
        client_ip=client_ip,
        user_agent=user_agent,
    )


def _is_countable_presence(presence_id: str) -> bool:
    """临时 e: 身份（无 device_id 的脚本/探针）不计入在线人数。"""
    return bool(presence_id) and not presence_id.startswith("e:")
