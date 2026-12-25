"""One-time SSE stream ticket store and presence ping rate-limiter."""

import secrets
import sys
from threading import Lock as _ThreadLock
from typing import Dict, Optional, Tuple

from .constants import (
    PRESENCE_PING_MAX_TABS_PER_IDENTITY,
    PRESENCE_PING_MIN_INTERVAL_SECONDS,
    STREAM_TICKET_TTL_SECONDS,
    _PRESENCE_PING_STATE_MAX,
    normalize_client_id,
)

_stream_tickets: Dict[str, Tuple[str, float, str, str, str]] = {}
_tickets_lock = _ThreadLock()
_STREAM_TICKETS_MAX = 4096

_presence_ping_last: Dict[Tuple[str, str], float] = {}
_presence_ping_tabs: Dict[str, Dict[str, float]] = {}
_presence_ping_lock = _ThreadLock()


def _pkg():
    return sys.modules["api.realtime_stats"]


def create_stream_ticket(
    username: str,
    presence_id: str = "",
    *,
    client_id: str = "",
    session_sig: str = "",
    device_presence_id_val: str = "",
) -> str:
    """生成一次性 SSE ticket（STREAM_TICKET_TTL_SECONDS 秒有效，有界防内存膨胀）。"""
    ticket = secrets.token_urlsafe(24)
    expires_at = _pkg()._time.monotonic() + STREAM_TICKET_TTL_SECONDS
    key = (presence_id or username or "").strip() or username
    meta = (
        key,
        expires_at,
        normalize_client_id(client_id),
        str(session_sig or "").strip(),
        str(device_presence_id_val or "").strip(),
    )
    with _tickets_lock:
        _prune_tickets_locked()
        if len(_stream_tickets) >= _STREAM_TICKETS_MAX:
            oldest_key = next(iter(_stream_tickets), None)
            if oldest_key is not None:
                _stream_tickets.pop(oldest_key, None)
        _stream_tickets[ticket] = meta
    return ticket


def consume_stream_ticket_with_meta(
    ticket: str,
) -> Optional[Tuple[str, Dict[str, str]]]:
    """消费 ticket：有效则返回 (presence_id, {client_id, session_sig, device_presence_id})。"""
    if not ticket:
        return None
    with _tickets_lock:
        entry = _stream_tickets.pop(ticket, None)
        if entry is None:
            return None
        key = entry[0]
        expires_at = entry[1]
        if _pkg()._time.monotonic() > expires_at:
            return None
        meta = {
            "client_id": entry[2] if len(entry) > 2 else "",
            "session_sig": entry[3] if len(entry) > 3 else "",
            "device_presence_id": entry[4] if len(entry) > 4 else "",
        }
        return key, meta


def _prune_tickets_locked() -> None:
    """清理过期 ticket（须持有 _tickets_lock 调用）。"""
    now = _pkg()._time.monotonic()
    expired = [t for t, entry in _stream_tickets.items() if now > entry[1]]
    for t in expired:
        _stream_tickets.pop(t, None)


def _prune_presence_ping_state_locked(now: float) -> None:
    """容量兜底：先清过期项；仍超限则整体清空。"""
    pkg = _pkg()
    ping_last = pkg._presence_ping_last
    ping_tabs = pkg._presence_ping_tabs
    if (
        len(ping_last) <= _PRESENCE_PING_STATE_MAX
        and len(ping_tabs) <= _PRESENCE_PING_STATE_MAX
    ):
        return
    cutoff = now - PRESENCE_PING_MIN_INTERVAL_SECONDS
    for stale_key in [k for k, ts in ping_last.items() if ts < cutoff]:
        ping_last.pop(stale_key, None)
    for stale_pid in [
        pid for pid, tabs in ping_tabs.items() if not tabs or max(tabs.values()) < cutoff
    ]:
        ping_tabs.pop(stale_pid, None)
    if len(ping_last) > _PRESENCE_PING_STATE_MAX:
        ping_last.clear()
    if len(ping_tabs) > _PRESENCE_PING_STATE_MAX:
        ping_tabs.clear()


def allow_presence_ping(presence_id: str, client_id: str = "") -> bool:
    """判断该身份/该标签页的本次 presence ping 是否放行（1 次/5s）。"""
    if not presence_id:
        return False
    pkg = _pkg()
    now = pkg._time.monotonic()
    window_start = now - PRESENCE_PING_MIN_INTERVAL_SECONDS
    key = (presence_id, client_id)
    with _presence_ping_lock:
        ping_last = pkg._presence_ping_last
        ping_tabs = pkg._presence_ping_tabs
        last = ping_last.get(key)
        if last is not None and now - last < PRESENCE_PING_MIN_INTERVAL_SECONDS:
            return False
        tabs = ping_tabs.setdefault(presence_id, {})
        for stale_cid in [cid for cid, ts in tabs.items() if ts < window_start]:
            tabs.pop(stale_cid, None)
        if client_id not in tabs and len(tabs) >= PRESENCE_PING_MAX_TABS_PER_IDENTITY:
            return False
        tabs[client_id] = now
        ping_last[key] = now
        _prune_presence_ping_state_locked(now)
    return True
