"""Guest session issuance, login, current user (/me), and logout endpoints."""

import asyncio
import hmac
import sys
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .constants import (
    ADMIN_USERNAME,
    GUEST_USERNAME,
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _build_guest_uid,
    _derive_uid_from_ip_ua,
    _get_admin_password,
    _normalize_avatar_index,
    _normalize_email,
    _normalize_guest_device_id,
    _normalize_username,
    normalize_role,
    resolve_quota_subject,
)
from .dependencies import (
    _auth_error_detail,
    require_api_access_or_guest_readonly,
    require_login_for_logout,
)
from .guest_token import (
    GUEST_TOKEN_COOKIE_NAME,
    GuestTokenDbUnavailable,
    issue_limit_key,
    peek_guest_token_uid,
    verify_guest_token_active_strict,
)
from .models import LoginRequest
from .session import _delete_session_sync
from .system_config import _get_admin_avatar_index_sync
from .throttle import clear_login_failures, record_login_failure
from .user import _get_user_by_id_sync


class GuestSessionRequest(BaseModel):
    """游客身份签发/续期请求（V3.7.6 游客身份治理）。"""
    device_id: str = Field(default="", max_length=128, description="浏览器稳定设备 ID（可选）")


def _routes():
    return sys.modules["api.auth.routes"]


async def create_guest_session(request: Request, payload: Optional[GuestSessionRequest] = None) -> JSONResponse:
    """功能：签发 / 续期游客身份（V3.7.6 游客身份治理）。"""
    r = _routes()
    if not r.guest_token_issuance_enabled():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail(
                "GUEST_ISSUANCE_DISABLED",
                "游客身份签发未启用（服务端未配置 GUEST_TOKEN_SECRET）",
            ),
        )

    request_user_agent = str(request.headers.get("User-Agent", "unknown"))
    identity_ip = r._extract_identity_ip(request)
    raw_device_id = str(
        (payload.device_id if payload else "")
        or request.headers.get("X-Guest-Device-Id")
        or request.query_params.get("guest_device_id")
        or ""
    )
    device_id = _normalize_guest_device_id(raw_device_id)

    presented_token = r._extract_guest_token(request)
    try:
        existing_uid = (
            await asyncio.to_thread(verify_guest_token_active_strict, presented_token)
            if presented_token
            else None
        )
    except GuestTokenDbUnavailable:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
        )
    if not existing_uid and presented_token and peek_guest_token_uid(presented_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
        )

    if existing_uid:
        guest_uid = existing_uid
    else:
        rate_limit = await asyncio.to_thread(
            r.get_effective_int, "GUEST_ISSUE_RATE_PER_HOUR", 6, minimum=1, maximum=1000
        )
        if not r.GUEST_ISSUE_LIMITER.allow(issue_limit_key(identity_ip, request_user_agent), rate_limit):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_auth_error_detail(
                    "GUEST_ISSUE_LIMITED",
                    "游客身份签发过于频繁，请稍后重试或登录后使用完整功能",
                ),
            )
        guest_uid = (
            _build_guest_uid("", "", device_id)
            if device_id
            else _derive_uid_from_ip_ua(identity_ip, request_user_agent)
        )

    ttl_hours = await asyncio.to_thread(
        r.get_effective_int, "GUEST_TOKEN_TTL_HOURS", 4, minimum=1, maximum=4
    )
    guest_token = r.sign_guest_token(guest_uid, ttl_hours)
    if not guest_token:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("GUEST_ISSUANCE_DISABLED", "游客身份签发未启用"),
        )
    guest_record = await asyncio.to_thread(r._get_or_create_guest_username_sync, guest_uid)
    username = str(guest_record.get("username") or "") if isinstance(guest_record, dict) else ""
    guest_no = int(guest_record.get("no") or 0) if isinstance(guest_record, dict) else 0

    from services.request_geo import resolve_ip_geo

    geo = await resolve_ip_geo(identity_ip)
    persisted = await asyncio.to_thread(
        r.register_guest_session,
        guest_token,
        guest_uid,
        identity_ip,
        request_user_agent,
        device_id,
        geo,
        username or guest_uid,
    )
    if not persisted:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
        )

    response = JSONResponse(content={
        "status": "success",
        "message": "游客身份已就绪",
        "token": guest_token,
        "expires_in_hours": ttl_hours,
        "user": {
            "username": username or guest_uid,
            "role": ROLE_GUEST,
            "guest_uid": guest_uid,
            "guest_no": max(0, guest_no),
            "avatar_index": 1,
        },
    })
    response.set_cookie(
        GUEST_TOKEN_COOKIE_NAME,
        guest_token,
        max_age=max(1, ttl_hours) * 3600,
        samesite="none",
        secure=True,
        httponly=True,
        path="/",
    )
    return response


async def login_user(payload: LoginRequest, request: Request) -> Dict[str, Any]:
    """功能：用户登录（游客 / 注册用户 / 管理员）。"""
    r = _routes()
    credential = _normalize_username(payload.email or payload.username)
    password = str(payload.password or "")

    if not password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请输入密码",
        )

    normalized_credential = credential.lower()
    request_ip = r._extract_identity_ip(request)
    allowed, retry_after, _throttle_reason = r.check_login_allowed(normalized_credential, request_ip)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=_auth_error_detail(
                "LOGIN_THROTTLED",
                f"登录尝试过于频繁，请在 {retry_after} 秒后重试",
            ),
            headers={"Retry-After": str(retry_after)},
        )

    if normalized_credential == GUEST_USERNAME and hmac.compare_digest(
        password.encode("utf-8"), r.GUEST_PASSWORD.encode("utf-8")
    ):
        request_user_agent = str(request.headers.get("User-Agent", "unknown"))
        guest_device_id = _normalize_guest_device_id(payload.guest_device_id)
        presented_token = r._extract_guest_token(request)
        try:
            guest_uid = (
                await asyncio.to_thread(verify_guest_token_active_strict, presented_token)
                if presented_token
                else None
            )
        except GuestTokenDbUnavailable:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=_auth_error_detail("AUTH_DB_UNAVAILABLE", "认证服务暂时不可用，请稍后重试"),
            )
        if not guest_uid and presented_token and peek_guest_token_uid(presented_token):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
            )
        if not guest_uid:
            guest_uid = _derive_uid_from_ip_ua(r._extract_identity_ip(request), request_user_agent)

        guest_record = await asyncio.to_thread(r._get_or_create_guest_username_sync, guest_uid)
        resolved_username = str(guest_record.get("username") or "") if isinstance(guest_record, dict) else str(guest_record)
        return await r._build_login_response(
            request=request,
            username=resolved_username,
            role=ROLE_GUEST,
            avatar_index=0,
            guest_uid=guest_uid,
            guest_device_id=guest_device_id,
            guest_no=int(guest_record.get("no") or 0) if isinstance(guest_record, dict) else 0,
        )

    if normalized_credential == ADMIN_USERNAME:
        super_user_secret = _get_admin_password()
        if not super_user_secret:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="管理员密码未配置，请联系运维设置 SUPER_USER 环境变量",
            )

        if not hmac.compare_digest(password.encode("utf-8"), super_user_secret.encode("utf-8")):
            record_login_failure(normalized_credential, request_ip)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="账号或密码错误",
            )

        clear_login_failures(normalized_credential)
        return await r._build_login_response(
            request=request,
            username=ADMIN_USERNAME,
            role=ROLE_ADMIN,
            avatar_index=await asyncio.to_thread(_get_admin_avatar_index_sync),
        )

    if not credential:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请输入邮箱账号",
        )

    email = _normalize_email(credential)
    if email:
        user = await asyncio.to_thread(r._get_user_by_email_sync, email)
        password_ok = (
            user is not None
            and r._is_verified_email_user(user)
            and await asyncio.to_thread(
                r._verify_password,
                password,
                str(user.get("password_hash", "")),
            )
        )
        if not password_ok:
            record_login_failure(normalized_credential, request_ip)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="账号或密码错误",
            )

        clear_login_failures(normalized_credential)
        user, _ = await r._ensure_email_avatar_async(user, allow_gravatar_probe=True)
        return await r._build_login_response(
            request=request,
            username=str(user.get("username") or ""),
            role=ROLE_REGISTERED,
            avatar_index=_normalize_avatar_index(user.get("avatar_index")),
            user=user,
        )

    legacy_user = await asyncio.to_thread(r._get_user_sync, credential)
    legacy_password_ok = (
        legacy_user is not None
        and await asyncio.to_thread(
            r._verify_password, password, str(legacy_user.get("password_hash", ""))
        )
    )
    if not legacy_password_ok:
        record_login_failure(normalized_credential, request_ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="账号或密码错误",
        )

    if r._is_verified_email_user(legacy_user):
        record_login_failure(normalized_credential, request_ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请使用邮箱账号登录",
        )

    clear_login_failures(normalized_credential)
    return await r._build_login_response(
        request=request,
        username=str(legacy_user.get("username") or credential),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(legacy_user.get("avatar_index")),
        user=legacy_user,
        requires_email_binding=True,
        message="请先绑定邮箱以完成账号迁移",
    )


async def get_current_user(session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly)) -> Dict[str, Any]:
    """功能：获取当前登录用户信息与配额快照。"""
    r = _routes()
    username = str(session.get("username") or "")
    role = str(session.get("role") or "")
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    quota = await asyncio.to_thread(r.get_user_quota_snapshot_sync, username, role, quota_subject)
    preferences = await asyncio.to_thread(r._get_user_preferences_sync, username)
    user = None
    fallback_avatar_url = ""
    if normalize_role(role, username) == ROLE_REGISTERED:
        user_id = int(session.get("user_id") or 0)
        if user_id:
            user = await asyncio.to_thread(_get_user_by_id_sync, user_id)
        if user is None and username:
            user = await asyncio.to_thread(r._get_user_sync, username)
        if user and r._is_verified_email_user(user):
            user, fallback_avatar_url = await r._ensure_email_avatar_async(user, allow_gravatar_probe=False)
            fallback_avatar_url = await asyncio.to_thread(
                r._resolve_user_avatar_fallback_sync,
                user,
                fallback_override=fallback_avatar_url,
            )

    return {
        "status": "success",
        "user": r._public_user_payload(
            username=username,
            role=role,
            avatar_index=_normalize_avatar_index(session.get("avatar_index")),
            session=session,
            user=user,
            requires_email_binding=bool(session.get("requires_email_binding")),
            fallback_avatar_url=fallback_avatar_url,
        ),
        "preferences": preferences,
        "quota": quota,
        "guest_allow": bool(session.get("guest_allow")),
    }


async def logout_user(
    request: Request,
    session: Dict[str, Any] = Depends(require_login_for_logout),
) -> Dict[str, Any]:
    """功能：注销当前登录会话，并即时撤销对应的实时在线信号。"""
    token = str(session.get("token", "") or "")
    if token:
        await asyncio.to_thread(_delete_session_sync, token)

    client_id = str(
        request.headers.get("X-Presence-Client-Id")
        or request.query_params.get("client_id")
        or ""
    ).strip()
    if client_id or not token:
        try:
            from api.realtime_stats import (
                get_broadcaster,
                get_online_tracker,
                normalize_client_id,
                presence_id_from_session,
                session_signature,
            )

            cid = normalize_client_id(client_id)
            raw_device_id = (
                request.headers.get("X-Guest-Device-Id")
                or request.query_params.get("guest_device_id")
                or session.get("guest_device_id")
            )
            pid = presence_id_from_session(session, guest_device_id=raw_device_id)
            evicted = get_online_tracker().drop_presence(
                pid,
                client_id=cid,
                session_sig=session_signature(token),
            )
            if evicted:
                await get_broadcaster().evict_conn_ids(evicted)
        except Exception:
            pass

    return {
        "status": "success",
        "message": "已退出登录",
    }


def register_session_routes(router: APIRouter) -> None:
    router.add_api_route("/guest/session", create_guest_session, methods=["POST"])
    router.add_api_route("/login", login_user, methods=["POST"])
    router.add_api_route("/me", get_current_user, methods=["GET"])
    router.add_api_route("/logout", logout_user, methods=["POST"])
