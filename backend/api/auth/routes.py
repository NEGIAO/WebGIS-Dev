"""
认证路由门面与聚合入口。

保持单一顶层 APIRouter（规避 FastAPI 0.165 嵌套 include_router 丢前缀）、
头像同步冷却状态，以及全部可被单测 monkeypatch 的模块级依赖符号。
"""

import threading
import time as _t
from typing import Dict

from config import get_effective_int
from fastapi import APIRouter

from .constants import (
    GUEST_PASSWORD,
    GUEST_USERNAME,
    _extract_identity_ip,
)
from .dependencies import _extract_guest_token
from .email_avatar import (
    probe_gravatar_avatar_url,
    resolve_email_avatar_url_async,
)
from .email_service import check_smtp_configured
from .guest_token import (
    GUEST_ISSUE_LIMITER,
    guest_token_issuance_enabled,
    register_guest_session,
    sign_guest_token,
)
from .oauth import (
    bind_oauth_account_to_username_sync,
    build_frontend_redirect,
    consume_oauth_login_ticket,
    consume_oauth_ticket,
    create_oauth_ticket,
    list_user_oauth_accounts_sync,
    parse_oauth_state,
)
from .oauth_providers import fetch_oauth_profile
from .password import _verify_password
from .preferences import _get_user_preferences_sync
from .quota import get_user_quota_snapshot_sync
from .session import _check_email_taken_sync, _get_user_by_email_sync
from .throttle import check_login_allowed
from .turnstile import verify_turnstile
from .user import _get_or_create_guest_username_sync, _get_user_sync
from .verification import generate_code, rate_limit_check

_AVATAR_SYNC_COOLDOWN_SECONDS = 15.0
_AVATAR_SYNC_COOLDOWN_MAX = 2048
_avatar_sync_cooldown_lock = threading.Lock()
_avatar_sync_last_at: Dict[str, float] = {}


def _check_avatar_sync_cooldown(username: str) -> float:
    """检查显式头像同步冷却；返回需等待秒数（0 表示允许）。"""
    key = str(username or "").strip()
    now = _t.monotonic()
    with _avatar_sync_cooldown_lock:
        last = _avatar_sync_last_at.get(key)
        if last is not None and (now - last) < _AVATAR_SYNC_COOLDOWN_SECONDS:
            return round(_AVATAR_SYNC_COOLDOWN_SECONDS - (now - last), 1)
        if len(_avatar_sync_last_at) >= _AVATAR_SYNC_COOLDOWN_MAX:
            expired = [k for k, ts in _avatar_sync_last_at.items() if (now - ts) >= _AVATAR_SYNC_COOLDOWN_SECONDS]
            for k in expired:
                _avatar_sync_last_at.pop(k, None)
            if len(_avatar_sync_last_at) >= _AVATAR_SYNC_COOLDOWN_MAX:
                _avatar_sync_last_at.clear()
        _avatar_sync_last_at[key] = now
    return 0.0


router = APIRouter(prefix="/api/auth", tags=["auth"])

from .routes_account import (  # noqa: E402
    bind_email,
    change_avatar,
    change_display_name,
    change_password,
    estimate_download_quota_cost,
    get_user_preferences,
    register_account_routes,
    reset_password,
    sync_email_avatar,
    update_user_preferences,
)
from .routes_helpers import (  # noqa: E402
    _build_login_response,
    _ensure_email_avatar_async,
    _is_verified_email_user,
    _oauth_public_profile,
    _public_user_payload,
    _reject_binding_required,
    _resolve_user_avatar_fallback_sync,
)
from .routes_oauth import (  # noqa: E402
    GoogleOneTapRequest,
    OAuthTicketRequest,
    complete_oauth_bind,
    exchange_oauth_login_ticket,
    get_google_client_id,
    google_one_tap_login,
    handle_oauth_callback,
    list_oauth_accounts,
    register_oauth_routes,
    start_oauth_bind,
    start_oauth_login,
    unlink_oauth_account,
)
from .routes_session import (  # noqa: E402
    GuestSessionRequest,
    create_guest_session,
    get_current_user,
    login_user,
    logout_user,
    register_session_routes,
)
from .routes_verification import (  # noqa: E402
    check_username_availability,
    register_user,
    register_verification_routes,
    send_verification_code,
    verify_verification_code,
)

register_oauth_routes(router)
register_verification_routes(router)
register_session_routes(router)
register_account_routes(router)

__all__ = [
    "router",
    "OAuthTicketRequest",
    "GoogleOneTapRequest",
    "GuestSessionRequest",
    "GUEST_USERNAME",
    "GUEST_PASSWORD",
    "GUEST_ISSUE_LIMITER",
    "get_effective_int",
    "guest_token_issuance_enabled",
    "_extract_identity_ip",
    "_extract_guest_token",
    "sign_guest_token",
    "register_guest_session",
    "_get_or_create_guest_username_sync",
    "_get_user_sync",
    "_get_user_by_email_sync",
    "_verify_password",
    "check_login_allowed",
    "parse_oauth_state",
    "fetch_oauth_profile",
    "create_oauth_ticket",
    "build_frontend_redirect",
    "consume_oauth_login_ticket",
    "consume_oauth_ticket",
    "bind_oauth_account_to_username_sync",
    "list_user_oauth_accounts_sync",
    "verify_turnstile",
    "check_smtp_configured",
    "generate_code",
    "_check_email_taken_sync",
    "rate_limit_check",
    "get_user_quota_snapshot_sync",
    "_get_user_preferences_sync",
    "resolve_email_avatar_url_async",
    "probe_gravatar_avatar_url",
    "_AVATAR_SYNC_COOLDOWN_SECONDS",
    "_AVATAR_SYNC_COOLDOWN_MAX",
    "_avatar_sync_cooldown_lock",
    "_avatar_sync_last_at",
    "_check_avatar_sync_cooldown",
    "_oauth_public_profile",
    "_is_verified_email_user",
    "_reject_binding_required",
    "_resolve_user_avatar_fallback_sync",
    "_ensure_email_avatar_async",
    "_public_user_payload",
    "_build_login_response",
    "list_oauth_accounts",
    "start_oauth_login",
    "start_oauth_bind",
    "handle_oauth_callback",
    "get_google_client_id",
    "google_one_tap_login",
    "exchange_oauth_login_ticket",
    "complete_oauth_bind",
    "unlink_oauth_account",
    "send_verification_code",
    "verify_verification_code",
    "register_user",
    "check_username_availability",
    "create_guest_session",
    "login_user",
    "get_current_user",
    "logout_user",
    "change_password",
    "change_avatar",
    "sync_email_avatar",
    "change_display_name",
    "bind_email",
    "reset_password",
    "get_user_preferences",
    "update_user_preferences",
    "estimate_download_quota_cost",
]
