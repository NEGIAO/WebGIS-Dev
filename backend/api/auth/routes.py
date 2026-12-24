"""
认证路由处理函数。
"""

import asyncio
import hmac
import threading
from typing import Any, Dict, Optional

from config import get_effective_int
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, RedirectResponse

from .constants import (
    ADMIN_USERNAME,
    GUEST_PASSWORD,
    GUEST_USERNAME,
    PASSWORD_PATTERN,
    RESERVED_USERNAMES,
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    USERNAME_PATTERN,
    _build_guest_uid,
    _derive_uid_from_ip_ua,
    _extract_client_ip,
    _extract_identity_ip,
    _get_admin_password,
    _normalize_avatar_index,
    _normalize_avatar_url,
    _normalize_display_name,
    _normalize_guest_device_id,
    _normalize_username,
    _validate_display_name,
    _validate_password,
    normalize_role,
    resolve_quota_subject,
)
from .dependencies import (
    _auth_error_detail,
    _extract_guest_token,
    require_account,
    require_api_access_or_guest_noconsume,
    require_api_access_or_guest_readonly,
    require_login_for_logout,
)
from .guest_token import (
    GUEST_ISSUE_LIMITER,
    GUEST_TOKEN_COOKIE_NAME,
    GuestTokenDbUnavailable,
    guest_token_issuance_enabled,
    issue_limit_key,
    peek_guest_token_uid,
    register_guest_session,
    sign_guest_token,
    verify_guest_token_active_strict,
)
from .models import (
    BindEmailRequest,
    ChangeAvatarRequest,
    ChangeDisplayNameRequest,
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    ResetPasswordRequest,
    SendCodeRequest,
    UpdatePreferencesRequest,
    VerifyCodeRequest,
)
from pydantic import BaseModel, Field
from .oauth import (
    bind_oauth_account_to_username_sync,
    build_authorization_url,
    build_frontend_redirect,
    consume_oauth_ticket,
    create_oauth_ticket,
    enrich_oauth_profile_avatar_async,
    fetch_oauth_profile,
    get_github_avatar_url_sync,
    list_user_oauth_accounts_sync,
    parse_oauth_state,
    resolve_oauth_login_user_sync,
    unlink_oauth_account_sync,
    verify_google_id_token,
)
from .preferences import _get_user_preferences_sync, _upsert_user_preferences_sync
from .quota import get_user_quota_snapshot_sync
from .session import (
    _check_email_taken_sync,
    _create_session_sync,
    _delete_session_sync,
    _delete_sessions_by_email_sync,
    _delete_sessions_by_username_sync,
    _get_user_by_email_sync,
    _update_user_avatar_index_sync,
    _update_user_email_sync,
    _update_user_password_by_email_sync,
    _update_user_password_sync,
)
from .system_config import _get_admin_avatar_index_sync, _set_admin_avatar_index_sync
from .throttle import check_login_allowed, clear_login_failures, record_login_failure, try_acquire_send_code
from .turnstile import verify_turnstile
from .password import _verify_password
from .user import (
    _adopt_email_avatar_if_unset_sync,
    _create_user_sync,
    _get_guest_no_sync,
    _get_or_create_guest_username_sync,
    _get_user_by_id_sync,
    _get_user_sync,
    _record_login_sync,
    _update_user_avatar_url_sync,
    _update_user_display_name_sync,
)
from .email_avatar import (
    derive_email_avatar_url,
    is_github_avatar_url,
    is_gravatar_avatar_url,
    probe_gravatar_avatar_url,
    resolve_email_avatar_url_async,
)
from .email_service import check_smtp_configured, send_verification_email
from .verification import generate_code, store_code, rate_limit_check, rate_limit_check_for_verify, verify_code, is_email_verified_for_purpose, consume_verified_code, delete_unused_codes

_AVATAR_SYNC_COOLDOWN_SECONDS = 15.0
_AVATAR_SYNC_COOLDOWN_MAX = 2048
_avatar_sync_cooldown_lock = threading.Lock()
_avatar_sync_last_at: Dict[str, float] = {}


def _check_avatar_sync_cooldown(username: str) -> float:
    """检查显式头像同步冷却；返回需等待秒数（0 表示允许）。"""
    import time as _t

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
from .constants import (
    _normalize_email,
    _validate_email,
    _validate_verification_purpose,
    VERIFICATION_CODE_EXPIRE_MINUTES,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class OAuthTicketRequest(BaseModel):
    """OAuth 一次性 ticket 兑换请求。"""
    ticket: str = Field(..., min_length=16, max_length=256)


class GoogleOneTapRequest(BaseModel):
    """Google One Tap / Sign In With Google 的 ID Token 请求。"""
    credential: str = Field(..., min_length=1, description="Google One Tap 返回的 ID Token (JWT)")


class GuestSessionRequest(BaseModel):
    """游客身份签发/续期请求（V3.7.6 游客身份治理）。"""
    device_id: str = Field(default="", max_length=128, description="浏览器稳定设备 ID（可选）")


def _oauth_public_profile(profile: Dict[str, Any]) -> Dict[str, Any]:
    """提取 ticket 中允许短期保存的最小 OAuth profile。"""
    return {
        "provider": str(profile.get("provider") or ""),
        "provider_user_id": str(profile.get("provider_user_id") or ""),
        "email": str(profile.get("email") or ""),
        "email_verified": bool(profile.get("email_verified")),
        "display_name": str(profile.get("display_name") or ""),
        "avatar_url": str(profile.get("avatar_url") or ""),
    }


def _is_verified_email_user(user: Dict[str, Any]) -> bool:
    email = str(user.get("email") or "").strip()
    return bool(email and int(user.get("email_verified") or 0) == 1)


def _reject_binding_required(session: Dict[str, Any]) -> None:
    """阻止旧账号受限 session 访问非绑定流程的账号功能。"""
    if bool(session.get("requires_email_binding")):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "EMAIL_BINDING_REQUIRED", "message": "请先绑定并验证邮箱后再继续操作"},
        )


def _resolve_user_avatar_fallback_sync(
    user: Optional[Dict[str, Any]],
    *,
    fallback_override: str = "",
) -> str:
    """当注册用户主头像为邮箱来源（QQ 或 Gravatar）时，查询已绑定 GitHub 头像作为二级运行时兜底。"""
    normalized_override = _normalize_avatar_url(fallback_override, provider="github")
    if normalized_override:
        return normalized_override
    if not user or not _is_verified_email_user(user):
        return ""
    user_id = int(user.get("id") or 0)
    if user_id <= 0:
        return ""
    current_avatar = str(user.get("avatar_url") or "").strip()
    qq_avatar = derive_email_avatar_url(str(user.get("email") or ""))
    is_email_sourced = bool(
        (qq_avatar and current_avatar == qq_avatar) or is_gravatar_avatar_url(current_avatar)
    )
    if not is_email_sourced:
        return ""
    github_avatar = get_github_avatar_url_sync(user_id)
    return github_avatar if github_avatar and github_avatar != current_avatar else ""


async def _ensure_email_avatar_async(
    user: Dict[str, Any],
    *,
    allow_gravatar_probe: bool,
) -> tuple[Dict[str, Any], str]:
    """按统一优先级补齐或升级已验证注册用户的邮箱头像（QQ > OAuth Provider > Gravatar > 预设）。

    返回 `(updated_user, fallback_github_url)`：
    - `''` 显式放弃态与 Google / Hugging Face / 自定义头像一律不触碰；
    - QQ 头像零网络，允许写入 `NULL` 或升级 `GitHub` / `Gravatar`；
    - Gravatar 仅在低频事件（`allow_gravatar_probe=True`）且当前 `avatar_url IS NULL` 时短超时探测（`/me` 禁探测）。
    """
    if not user or not _is_verified_email_user(user):
        return user, ""
    current_avatar = user.get("avatar_url")
    if current_avatar == "":
        return user, ""

    email = str(user.get("email") or "")
    user_id = int(user.get("id") or 0)
    current_text = str(current_avatar or "").strip()
    is_unset = current_avatar is None
    is_github = bool(current_text and is_github_avatar_url(current_text))
    is_gravatar = bool(current_text and is_gravatar_avatar_url(current_text))
    if not (is_unset or is_github or is_gravatar):
        return user, ""

    qq_avatar = derive_email_avatar_url(email)
    if qq_avatar:
        if current_text == qq_avatar:
            return user, ""
        replace_target = "" if is_unset else str(current_avatar)
        updated = await asyncio.to_thread(
            _adopt_email_avatar_if_unset_sync,
            user_id,
            qq_avatar,
            replace_if_url=replace_target,
        )
        if not updated:
            refreshed = await asyncio.to_thread(_get_user_by_id_sync, user_id)
            return refreshed or user, ""
        fallback = _normalize_avatar_url(current_text, provider="github") if is_github else ""
        return {**user, "avatar_url": qq_avatar}, fallback

    if allow_gravatar_probe and is_unset:
        gravatar_url = await probe_gravatar_avatar_url(email)
        if gravatar_url:
            updated = await asyncio.to_thread(
                _adopt_email_avatar_if_unset_sync,
                user_id,
                gravatar_url,
            )
            if updated:
                return {**user, "avatar_url": gravatar_url}, ""
            refreshed = await asyncio.to_thread(_get_user_by_id_sync, user_id)
            return refreshed or user, ""

    return user, ""


def _public_user_payload(
    *,
    username: str,
    role: str,
    avatar_index: int = 0,
    session: Optional[Dict[str, Any]] = None,
    user: Optional[Dict[str, Any]] = None,
    requires_email_binding: bool = False,
    fallback_avatar_url: str = "",
) -> Dict[str, Any]:
    """构造前端统一用户对象，保留 username 作为兼容键，新增邮箱账号字段。"""
    session = session or {}
    user = user or {}
    resolved_role = normalize_role(role, username)
    resolved_avatar_index = avatar_index
    if resolved_role == ROLE_ADMIN:
        resolved_avatar_index = _get_admin_avatar_index_sync()
    elif user:
        resolved_avatar_index = user.get("avatar_index")
    # 外部头像 URL 优先级：已验证纯数字 QQ 头像 > GitHub 头像 > 预设随机头像；
    # Google / Hugging Face 保留其 provider 头像；'' 表示用户显式放弃外部头像。
    resolved_avatar_url = ""
    resolved_fallback_avatar_url = ""
    if resolved_role == ROLE_REGISTERED:
        raw_field = user.get("avatar_url") if user else session.get("avatar_url")
        raw_avatar_url = str(raw_field or "").strip()
        if raw_avatar_url:
            detected_provider = "huggingface" if raw_avatar_url.lower().startswith("/avatars/") else ""
            normalized_raw = _normalize_avatar_url(raw_avatar_url, provider=detected_provider)
            if is_github_avatar_url(normalized_raw) and user and _is_verified_email_user(user):
                qq_avatar = derive_email_avatar_url(user.get("email"))
                if qq_avatar:
                    resolved_avatar_url = qq_avatar
                    resolved_fallback_avatar_url = normalized_raw
                else:
                    resolved_avatar_url = normalized_raw
            else:
                resolved_avatar_url = normalized_raw
        elif user and user.get("avatar_url") is None and _is_verified_email_user(user):
            # 三态契约：仅 NULL（从未设置）自动派生确定性 QQ 头像；'' 表示用户显式改选预设头像
            resolved_avatar_url = derive_email_avatar_url(user.get("email"))

        if resolved_avatar_url and not resolved_fallback_avatar_url and fallback_avatar_url:
            candidate_fallback = _normalize_avatar_url(fallback_avatar_url, provider="github")
            if candidate_fallback and candidate_fallback != resolved_avatar_url:
                resolved_fallback_avatar_url = candidate_fallback
    display_name = str(user.get("display_name") or session.get("display_name") or username or "").strip()
    email = str(user.get("email") or session.get("email") or "").strip()
    email_verified = bool(int(user.get("email_verified") or 0)) if user else bool(session.get("email_verified"))
    # 游客展示序号：guest_identity_records.id 自增真序号，前端展示 guest_<no>。
    # 优先取调用方显式传入的值（如登录分支已在建会话前拿到），否则按 guest_uid 现查。
    guest_no = 0
    if resolved_role == ROLE_GUEST:
        guest_no = int(user.get("guest_no") or session.get("guest_no") or 0)
        if not guest_no:
            guest_no = int(_get_guest_no_sync(str(session.get("guest_uid") or "")) or 0)

    return {
        "user_id": int(user.get("id") or session.get("user_id") or 0),
        "username": username,
        "display_name": display_name or username,
        "guest_no": max(0, guest_no),
        "email": email,
        "email_verified": bool(email_verified),
        "requires_email_binding": bool(requires_email_binding),
        "role": resolved_role,
        "guest_uid": str(session.get("guest_uid") or ""),
        "avatar_index": _normalize_avatar_index(resolved_avatar_index),
        "avatar_url": resolved_avatar_url,
        "avatar_fallback_url": resolved_fallback_avatar_url,
        "created_at": session.get("created_at") or user.get("created_at"),
        "session_created_at": session.get("created_at"),
        "expires_at": session.get("expires_at"),
        "is_temporary": bool(session.get("is_temporary")),
        "temporary_credential": str(session.get("temporary_credential") or ""),
    }


async def _build_login_response(
    *,
    request: Request,
    username: str,
    role: str,
    avatar_index: int,
    user: Optional[Dict[str, Any]] = None,
    guest_uid: str = "",
    guest_device_id: str = "",
    requires_email_binding: bool = False,
    guest_no: int = 0,
    message: str = "登录成功",
) -> Dict[str, Any]:
    request_ip = _extract_client_ip(request)
    request_user_agent = str(request.headers.get("User-Agent", "unknown"))
    # V3.7.14：统一 IP 地理中枢——入口中间件已解析并挂 request.state，
    # 这里直接取用；无中间件上下文时按需解析。一个 IP 全局只解析一次。
    from services.request_geo import get_request_geo

    geo = await get_request_geo(request)
    session = await asyncio.to_thread(
        _create_session_sync,
        username,
        role,
        request_ip,
        request_user_agent,
        guest_uid,
        guest_device_id,
        requires_email_binding,
        geo,
    )
    # guest_no 仅随会话对象内存传递（sessions 表无此列，不做迁移）：
    # _public_user_payload 优先读它，游客分支不再回查 guest_identity_records
    if guest_no:
        session["guest_no"] = int(guest_no)

    await asyncio.to_thread(_record_login_sync, username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    quota = await asyncio.to_thread(get_user_quota_snapshot_sync, username, role, quota_subject)
    preferences = await asyncio.to_thread(_get_user_preferences_sync, username)
    fallback_avatar_url = ""
    if normalize_role(role, username) == ROLE_REGISTERED and user:
        fallback_avatar_url = await asyncio.to_thread(_resolve_user_avatar_fallback_sync, user)

    return {
        "status": "success",
        "message": message,
        "token": session["token"],
        "user": _public_user_payload(
            username=username,
            role=role,
            avatar_index=avatar_index,
            session=session,
            user=user,
            requires_email_binding=requires_email_binding,
            fallback_avatar_url=fallback_avatar_url,
        ),
        "preferences": preferences,
        "quota": quota,
    }


@router.get("/oauth/accounts")
async def list_oauth_accounts(session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume)) -> Dict[str, Any]:
    """
    功能：列出当前注册用户已绑定的第三方账号。
    （V3.7.6：游客可达——账户面板安全页签挂载即调，游客返回空列表，不扣配额。）

    返回：
    - accounts: Google/GitHub 绑定列表，不包含任何 access token。
    """
    _reject_binding_required(session)
    accounts = await asyncio.to_thread(
        list_user_oauth_accounts_sync,
        str(session.get("username") or ""),
    )
    return {"status": "success", "accounts": accounts}


@router.get("/oauth/{provider}/start")
async def start_oauth_login(provider: str) -> RedirectResponse:
    """功能：发起 Google/GitHub/Hugging Face OAuth 登录或自动注册流程。"""
    auth_url = build_authorization_url(provider, mode="login")
    return RedirectResponse(auth_url, status_code=status.HTTP_302_FOUND)


@router.get("/oauth/{provider}/bind/start")
async def start_oauth_bind(
    provider: str,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：为已登录邮箱注册用户生成 Google/GitHub/Hugging Face 账号绑定授权 URL。"""
    _reject_binding_required(session)
    auth_url = build_authorization_url(
        provider,
        mode="bind",
        username=str(session.get("username") or ""),
    )
    return {"status": "success", "auth_url": auth_url}


@router.get("/oauth/{provider}/callback")
async def handle_oauth_callback(provider: str, request: Request, code: str = "", state: str = "") -> RedirectResponse:
    """
    功能：处理 Google/GitHub/Hugging Face OAuth 回调。

    登录模式：自动创建/绑定本地用户并签发 WebGIS session。
    绑定模式：将第三方账号绑定到 state 中记录的当前本地用户。
    """
    try:
        state_payload = parse_oauth_state(state, provider)
        profile = await fetch_oauth_profile(provider, code)
        mode = str(state_payload.get("mode") or "login").strip().lower()

        if mode == "bind":
            # 安全：绑定 ticket 必须携带发起 bind 的本地用户名（来自签名 state），
            # complete_oauth_bind 会校验 ticket.username == 当前 session.username。
            # 此前只存 profile：攻击者可用自己的第三方账号回调拿票，再诱导受害者
            # 携带该 ticket 访问回调页完成绑定，从而用第三方登录接管受害者账号。
            bind_username = str(state_payload.get("username") or "").strip()
            if not bind_username:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="OAuth 绑定 state 缺少用户信息，请重新发起绑定",
                )
            ticket = await asyncio.to_thread(
                create_oauth_ticket,
                "bind",
                provider,
                {"profile": _oauth_public_profile(profile), "username": bind_username},
            )
            redirect_url = build_frontend_redirect(
                True,
                {
                    "status": "bind_pending",
                    "provider": provider,
                    "ticket": ticket,
                    "message": f"{provider} 授权成功，请返回账号中心完成绑定",
                },
            )
            return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)

        profile = await enrich_oauth_profile_avatar_async(profile)
        user = await asyncio.to_thread(resolve_oauth_login_user_sync, profile)
        ticket = await asyncio.to_thread(create_oauth_ticket, "login", provider, {"user_id": int(user.get("id") or 0)})
        redirect_url = build_frontend_redirect(
            True,
            {
                "status": "success",
                "provider": provider,
                "ticket": ticket,
            },
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)
    except HTTPException as exc:
        redirect_url = build_frontend_redirect(
            False,
            {
                "status": "error",
                "provider": provider,
                "message": str(exc.detail or "第三方登录失败"),
            },
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)
    except Exception:
        redirect_url = build_frontend_redirect(
            False,
            {"status": "error", "provider": provider, "message": "第三方登录处理失败"},
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)


@router.get("/oauth/google/client-id")
async def get_google_client_id() -> Dict[str, Any]:
    """返回 Google OAuth Client ID（公开信息，供前端 Google One Tap / Sign In With Google 使用）。"""
    from .oauth import _oauth_config
    try:
        config = _oauth_config("google")
        return {"status": "success", "client_id": config["client_id"]}
    except HTTPException as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.post("/oauth/google/onetap")
async def google_one_tap_login(payload: GoogleOneTapRequest, request: Request) -> Dict[str, Any]:
    """
    功能：Google One Tap / Sign In With Google 登录。

    接收前端 Google One Tap 弹出窗口返回的 credential（JWT ID Token），
    后端验证 token 有效性后，走与标准 OAuth 相同的 resolve_oauth_login_user_sync 逻辑：
    已有绑定 → 直接登录；同邮箱 → 自动绑定；新用户 → 自动注册。

    返回：
    - token: WebGIS session 令牌
    - user: 用户信息
    - quota: 配额快照
    """
    profile = await verify_google_id_token(payload.credential)
    profile = await enrich_oauth_profile_avatar_async(profile)
    user = await asyncio.to_thread(resolve_oauth_login_user_sync, profile)
    return await _build_login_response(
        request=request,
        username=str(user.get("username") or ""),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(user.get("avatar_index")),
        user=user,
        requires_email_binding=False,
        message="Google 登录成功",
    )


@router.post("/oauth/login/exchange")
async def exchange_oauth_login_ticket(payload: OAuthTicketRequest, request: Request) -> Dict[str, Any]:
    """功能：用一次性 OAuth 登录 ticket 换取正式 WebGIS session。"""
    ticket_payload = None
    provider = ""
    last_error = None
    for candidate in ("google", "github", "huggingface"):
        try:
            ticket_payload = await asyncio.to_thread(consume_oauth_ticket, "login", candidate, payload.ticket)
            provider = candidate
            break
        except HTTPException as exc:
            last_error = exc
            continue
    if ticket_payload is None:
        raise last_error or HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth 登录 ticket 无效或已过期")

    user = await asyncio.to_thread(_get_user_by_id_sync, int(ticket_payload.get("user_id") or 0))
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="OAuth 登录用户不存在")
    return await _build_login_response(
        request=request,
        username=str(user.get("username") or ""),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(user.get("avatar_index")),
        user=user,
        requires_email_binding=False,
        message=f"{provider or '第三方'} 登录成功",
    )


@router.post("/oauth/{provider}/bind/complete")
async def complete_oauth_bind(
    provider: str,
    payload: OAuthTicketRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：当前登录用户使用一次性 ticket 完成 Google/GitHub 绑定。"""
    _reject_binding_required(session)
    ticket_payload = await asyncio.to_thread(consume_oauth_ticket, "bind", provider, payload.ticket)
    session_username = str(session.get("username") or "").strip()
    ticket_username = str(ticket_payload.get("username") or "").strip()
    if not ticket_username or not session_username or ticket_username != session_username:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="OAuth 绑定 ticket 与当前登录用户不匹配，请重新发起绑定",
        )
    profile = dict(ticket_payload.get("profile") or {})
    await asyncio.to_thread(
        bind_oauth_account_to_username_sync,
        str(session.get("username") or ""),
        profile,
    )
    accounts = await asyncio.to_thread(list_user_oauth_accounts_sync, str(session.get("username") or ""))
    return {"status": "success", "message": "第三方账号绑定成功", "accounts": accounts}


@router.delete("/oauth/{provider}/bind")
async def unlink_oauth_account(provider: str, session: Dict[str, Any] = Depends(require_account)) -> Dict[str, Any]:
    """功能：解绑当前用户的 Google/GitHub/Hugging Face 第三方账号。"""
    _reject_binding_required(session)
    await asyncio.to_thread(unlink_oauth_account_sync, str(session.get("username") or ""), provider)
    return {"status": "success", "message": "第三方账号已解绑"}


@router.post("/send-code")
async def send_verification_code(
    payload: SendCodeRequest,
    request: Request,
) -> Dict[str, Any]:
    """
    功能：发送邮箱验证码。

    参数：
    - payload.email: 目标邮箱地址。
    - payload.purpose: 用途（register/reset_password/bind_email）。
    - payload.username: 关联用户名（注册时可选传入）。
    - request: 供受控代理链提取身份 IP，执行独立发码请求限频。

    返回：
    - 发送结果。

    处理过程：
    1. 校验邮箱格式和用途合法性；
    2. 按身份 IP 获取独立滑动窗口名额，超限先于外部校验与邮箱查询返回；
    3. 按模式校验 Turnstile，再检查 SMTP 配置；
    4. 对注册/绑定用途检查邮箱占用，重置用途保持泛化响应；
    5. 保留邮箱级发送频率限制（30秒/次，每天10次）；
    6. 生成验证码并存入数据库，再同步发送邮件；
    7. 根据发送结果返回，失败时清理未使用验证码记录。
    """

    email = _normalize_email(payload.email)
    _validate_email(email)
    _validate_verification_purpose(payload.purpose)
    # 使用身份 IP 而非客户端展示头；生产受控代理负责向 XFF 追加真实链路。
    # 无可用公网跳时进入共享保守桶，禁止跳过限制。
    allowed, retry_after = try_acquire_send_code(_extract_identity_ip(request))
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="验证码请求过于频繁，请稍后再试",
            headers={"Retry-After": str(retry_after)},
        )
    await verify_turnstile(payload.turnstile_token, action="send_code")

    # 检查 SMTP 配置
    if not check_smtp_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="邮件服务未配置，请联系管理员",
        )

    # 注册/绑定用途：检查邮箱是否已被绑定
    if payload.purpose in {"register", "bind_email"}:
        email_taken = await asyncio.to_thread(_check_email_taken_sync, email)
        if email_taken:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="该邮箱已被其他账号绑定",
            )

    # 密码重置用途：用泛化响应降低账号枚举风险。
    if payload.purpose == "reset_password":
        user = await asyncio.to_thread(_get_user_by_email_sync, email)
        if user is None:
            return {
                "status": "success",
                "message": "如果该邮箱已注册，验证码将发送至该邮箱",
            }

    # 频率限制检查
    rate_result = await asyncio.to_thread(rate_limit_check, email)
    if not rate_result.get("allowed", True):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=rate_result.get("message", "发送过于频繁，请稍后再试"),
        )

    # 生成并存储验证码
    code = generate_code()
    stored = await asyncio.to_thread(
        store_code, email, code, payload.purpose, payload.username
    )
    if not stored:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="验证码生成失败，请稍后重试",
        )

    # 同步等待邮件发送结果（用户正在等待验证码，1-2秒延迟可接受）
    sent = await send_verification_email(
        to_email=email,
        code=code,
        purpose=payload.purpose,
        expire_minutes=VERIFICATION_CODE_EXPIRE_MINUTES,
    )
    if not sent:
        # 邮件发送失败：清理已存储的验证码记录，避免频率限制误拦截
        # （数据库中有记录但用户未收到邮件，会导致下次请求被 30 秒频率限制拦截）
        await asyncio.to_thread(delete_unused_codes, email, payload.purpose)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="验证码邮件发送失败，请稍后重试",
        )

    return {
        "status": "success",
        "message": f"验证码已发送至 {email}，有效期 {VERIFICATION_CODE_EXPIRE_MINUTES} 分钟",
    }


@router.post("/verify-code")
async def verify_verification_code(payload: VerifyCodeRequest) -> Dict[str, Any]:
    """
    功能：校验邮箱验证码。

    参数：
    - payload.email: 邮箱地址。
    - payload.code: 6 位验证码。
    - payload.purpose: 用途标识。

    返回：
    - 校验结果。
    """

    email = _normalize_email(payload.email)
    _validate_email(email)
    _validate_verification_purpose(payload.purpose)

    # 频率限制：防止暴力破解验证码
    verify_rate = await asyncio.to_thread(rate_limit_check_for_verify, email, payload.purpose)
    if not verify_rate.get("allowed", True):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=verify_rate.get("message", "验证码校验过于频繁，请稍后再试"),
        )

    result = await asyncio.to_thread(
        verify_code, email, payload.code.strip(), payload.purpose
    )

    if not result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=result.get("message", "验证码校验失败"),
        )

    return {
        "status": "success",
        "message": result.get("message", "验证成功"),
    }


@router.post("/register")
async def register_user(payload: RegisterRequest) -> Dict[str, Any]:
    """
    功能：注册邮箱账号。邮箱是唯一登录账号，display_name/username 仅作为昵称来源。
    """

    display_name = _normalize_display_name(payload.display_name or payload.username)
    password = str(payload.password or "")
    avatar_index = _normalize_avatar_index(payload.avatar_index)
    email = _normalize_email(payload.email)
    email_code = str(payload.email_code or "").strip()
    # 注册前置人机校验收敛到发码入口（send_code）：邮箱验证码只能在通过 Turnstile 后签发，
    # 注册提交不再二次弹出/校验 register 令牌（用户明确要求仅在发送验证码时弹出 Turnstile）。
    _validate_display_name(display_name)
    _validate_password(password)
    _validate_email(email)

    if not email_code:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请提供邮箱验证码",
        )

    # 先检查邮箱是否已被绑定（避免消耗验证码后才发现邮箱不可用）
    email_taken = await asyncio.to_thread(_check_email_taken_sync, email)
    if email_taken:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该邮箱已被其他账号绑定",
        )

    already_verified = await asyncio.to_thread(
        is_email_verified_for_purpose, email, "register", email_code
    )
    if not already_verified:
        verify_result = await asyncio.to_thread(
            verify_code, email, email_code, "register"
        )
        if not verify_result.get("valid"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=verify_result.get("message", "邮箱验证码无效"),
            )

    email_avatar_url = await resolve_email_avatar_url_async(email)
    created = await asyncio.to_thread(
        _create_user_sync,
        "",
        password,
        avatar_index,
        email,
        1,
        display_name,
        email_avatar_url or None,
    )
    if created == "email_taken":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该邮箱已被其他账号绑定",
        )
    if created == "username_taken":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="账号创建冲突，请稍后重试",
        )
    await asyncio.to_thread(consume_verified_code, email, "register", email_code)

    user = await asyncio.to_thread(_get_user_by_email_sync, email)
    username = str((user or {}).get("username") or "")
    preferences = await asyncio.to_thread(_get_user_preferences_sync, username)

    return {
        "status": "success",
        "message": "注册成功，请使用邮箱登录",
        "user": _public_user_payload(
            username=username,
            role=ROLE_REGISTERED,
            avatar_index=avatar_index,
            user=user,
            requires_email_binding=False,
        ),
        "preferences": preferences,
    }


@router.get("/check-username")
async def check_username_availability(username: str = "") -> Dict[str, Any]:
    """
    功能：检查用户名是否可注册。

    参数：
    - username: 待检测用户名。

    返回：
    - available: 是否可用。
    - message: 可读原因（保留名/格式错误/已存在等）。
    """

    normalized = _normalize_username(username)
    if not normalized:
        return {
            "status": "success",
            "available": False,
            "message": "请输入用户名",
        }

    lowered = normalized.lower()
    if lowered in RESERVED_USERNAMES:
        return {
            "status": "success",
            "available": False,
            "message": "该用户名为系统保留用户名",
        }

    if not USERNAME_PATTERN.fullmatch(normalized):
        return {
            "status": "success",
            "available": False,
            "message": "用户名仅支持字母、数字、下划线，长度 3-24 位",
        }

    existing = await asyncio.to_thread(_get_user_sync, normalized)
    if existing is not None:
        return {
            "status": "success",
            "available": False,
            "message": "用户名已被注册",
        }

    return {
        "status": "success",
        "available": True,
        "message": "用户名可用",
    }


@router.post("/guest/session")
async def create_guest_session(request: Request, payload: Optional[GuestSessionRequest] = None) -> JSONResponse:
    """
    功能：签发 / 续期游客身份（V3.7.6 游客身份治理，方案 §3.2）。

    核心逻辑：
    - 携带有效 guest token（X-Guest-Token 头 / webgis_guest Cookie）→ 原身份续期，不计限频；
    - 否则按 (身份IP, UA哈希) 限频后新签发：有 device_id → H(guest|device_id)
      （与历史游客 uid 同构，统计口径连续）；无 device_id → H(身份IP|UA) 确定性桶；
    - 响应体镜像登录响应结构（token + user），便于前端统一解析；
      同时尽力写入 SameSite=None Cookie（同源部署后自动成为服务端信任锚）。
    - GUEST_TOKEN_SECRET 未配置 → 503（签发通道关闭，依赖解析回落确定性派生桶）。
    """
    if not guest_token_issuance_enabled():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail(
                "GUEST_ISSUANCE_DISABLED",
                "游客身份签发未启用（服务端未配置 GUEST_TOKEN_SECRET）",
            ),
        )

    request_user_agent = str(request.headers.get("User-Agent", "unknown"))
    identity_ip = _extract_identity_ip(request)
    raw_device_id = str(
        (payload.device_id if payload else "")
        or request.headers.get("X-Guest-Device-Id")
        or request.query_params.get("guest_device_id")
        or ""
    )
    device_id = _normalize_guest_device_id(raw_device_id)

    presented_token = _extract_guest_token(request)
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
        # 签名有效但过期/被撤销：不再静默续签同一身份（撤销必须生效），
        # 返回结构化 401 让前端走统一“会话过期”流程。
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "会话过期，请重新登陆"),
        )

    if existing_uid:
        # 续期：同一身份原样重签，不消耗签发限频额度
        guest_uid = existing_uid
    else:
        rate_limit = await asyncio.to_thread(
            get_effective_int, "GUEST_ISSUE_RATE_PER_HOUR", 6, minimum=1, maximum=1000
        )
        if not GUEST_ISSUE_LIMITER.allow(issue_limit_key(identity_ip, request_user_agent), rate_limit):
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=_auth_error_detail(
                    "GUEST_ISSUE_LIMITED",
                    "游客身份签发过于频繁，请稍后重试或登录后使用完整功能",
                ),
            )
        # 有稳定设备 ID → 沿用历史 device 派生命名空间（uid 与旧数据连续）；
        # 无 → IP+UA 确定性桶。两条路都不使用随机回退（废除每请求新身份）。
        guest_uid = (
            _build_guest_uid("", "", device_id)
            if device_id
            else _derive_uid_from_ip_ua(identity_ip, request_user_agent)
        )

    ttl_hours = await asyncio.to_thread(
        get_effective_int, "GUEST_TOKEN_TTL_HOURS", 4, minimum=1, maximum=4
    )
    guest_token = sign_guest_token(guest_uid, ttl_hours)
    if not guest_token:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_auth_error_detail("GUEST_ISSUANCE_DISABLED", "游客身份签发未启用"),
        )
    # 先解析规范游客用户名（guest_<id>），再写入 sessions 行，确保 sessions.username 与返回体一致
    guest_record = await asyncio.to_thread(_get_or_create_guest_username_sync, guest_uid)
    username = str(guest_record.get("username") or "") if isinstance(guest_record, dict) else ""
    guest_no = int(guest_record.get("no") or 0) if isinstance(guest_record, dict) else 0

    # 三类身份统一：游客 token 也登记进 sessions 表，管理员一张表即可维护/删除。
    # V3.7.14：按身份 IP（XFF 最右侧公网跳）单独解析，不复用展示 IP 的 request.state 缓存；
    # 进程级 TTL 缓存仍保证同一 IP 只解析一次。
    from services.request_geo import resolve_ip_geo

    geo = await resolve_ip_geo(identity_ip)
    persisted = await asyncio.to_thread(
        register_guest_session,
        guest_token,
        guest_uid,
        identity_ip,
        request_user_agent,
        device_id,
        geo,
        username or guest_uid,
    )
    if not persisted:
        # sessions 行是游客 token 的唯一真值：未落库的 token 一使用即 401，
        # 因此不签发 token / Cookie，直接按认证存储不可用返回 503。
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
    # Cookie 为尽力而为信任锚：生产跨站（Pages → HF）下 SameSite=None 需要 Secure，
    # 部分浏览器会丢弃；主通道始终是响应体 token + X-Guest-Token 头。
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


@router.post("/login")
async def login_user(payload: LoginRequest, request: Request) -> Dict[str, Any]:
    """
    功能：用户登录（游客 / 注册用户 / 管理员）。

    参数：
    - payload.username/password: 登录凭证。
    - payload.guest_device_id: 游客设备标识（游客模式可选）。

    返回：
    - token: 会话令牌。
    - user: 登录后用户信息。
    - quota: 当前角色配额快照。

    处理过程：
    1. 根据用户名分支鉴权（guest/admin/registered）；
    2. 创建会话并记录登录；
    3. 返回 token 与配额信息。
    说明：登录不做 Turnstile 校验（V3.7.39）；人机校验仅用于发送验证码与僵尸标签页验证。
    """

    credential = _normalize_username(payload.email or payload.username)
    password = str(payload.password or "")

    if not password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请输入密码",
        )

    normalized_credential = credential.lower()

    # 登录失败节流：账号维度为主、身份 IP（XFF 末跳/socket peer）为辅，避免伪造 X-Client-IP 绕过限流。
    request_ip = _extract_identity_ip(request)
    allowed, retry_after, _throttle_reason = check_login_allowed(normalized_credential, request_ip)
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
        password.encode("utf-8"), GUEST_PASSWORD.encode("utf-8")
    ):
        request_user_agent = str(request.headers.get("User-Agent", "unknown"))
        guest_device_id = _normalize_guest_device_id(payload.guest_device_id)
        # V3.7.6 游客身份治理：游客登录的配额桶同样收敛为「验签 token 优先，
        # 否则确定性 H(身份IP|UA)」——轮换 device_id 不再铸造新桶；
        # device_id 仅随会话保留用于在线去重。
        presented_token = _extract_guest_token(request)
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
            guest_uid = _derive_uid_from_ip_ua(_extract_identity_ip(request), request_user_agent)

        # 获取或创建游客记录，获得实际的用户名（如 "user_1", "user_2" 等）
        guest_record = await asyncio.to_thread(_get_or_create_guest_username_sync, guest_uid)
        resolved_username = str(guest_record.get("username") or "") if isinstance(guest_record, dict) else str(guest_record)
        return await _build_login_response(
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

        # 编码为 bytes 再比较：password 含非 ASCII 字符时 hmac.compare_digest(str, str)
        # 会抛 TypeError → 500（且能借此区分保留账号），bytes 比较等长时间且不受字符集影响。
        if not hmac.compare_digest(password.encode("utf-8"), super_user_secret.encode("utf-8")):
            record_login_failure(normalized_credential, request_ip)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="账号或密码错误",
            )

        clear_login_failures(normalized_credential)
        return await _build_login_response(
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
        user = await asyncio.to_thread(_get_user_by_email_sync, email)
        password_ok = (
            user is not None
            and _is_verified_email_user(user)
            and await asyncio.to_thread(
                _verify_password,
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
        user, _ = await _ensure_email_avatar_async(user, allow_gravatar_probe=True)
        return await _build_login_response(
            request=request,
            username=str(user.get("username") or ""),
            role=ROLE_REGISTERED,
            avatar_index=_normalize_avatar_index(user.get("avatar_index")),
            user=user,
        )

    # 旧账号迁移入口：仅未绑定/未验证邮箱的历史用户可用旧 username 登录。
    # 失败/成功必须与 admin/email 分支同口径接入登录节流，否则该分支可无限尝试密码。
    legacy_user = await asyncio.to_thread(_get_user_sync, credential)
    legacy_password_ok = (
        legacy_user is not None
        and await asyncio.to_thread(
            _verify_password, password, str(legacy_user.get("password_hash", ""))
        )
    )
    if not legacy_password_ok:
        record_login_failure(normalized_credential, request_ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="账号或密码错误",
        )

    if _is_verified_email_user(legacy_user):
        record_login_failure(normalized_credential, request_ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="请使用邮箱账号登录",
        )

    clear_login_failures(normalized_credential)
    return await _build_login_response(
        request=request,
        username=str(legacy_user.get("username") or credential),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(legacy_user.get("avatar_index")),
        user=legacy_user,
        requires_email_binding=True,
        message="请先绑定邮箱以完成账号迁移",
    )


@router.get("/me")
async def get_current_user(session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly)) -> Dict[str, Any]:
    """
    功能：获取当前登录用户信息与配额快照。
    （V3.7.6：游客可达——未登录访客面板挂载即调，返回游客身份，不扣配额。）

    参数：
    - session: 当前会话（由 `require_api_access_or_guest_readonly` 注入，游客可达；
      周期性会话体检属只读请求，不写入在线 tracker 活跃）。

    返回：
    - user: 用户名、角色、头像、会话时间信息。
    - quota: 当日配额使用情况。
    """
    username = str(session.get("username") or "")
    role = str(session.get("role") or "")
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))

    quota = await asyncio.to_thread(get_user_quota_snapshot_sync, username, role, quota_subject)
    preferences = await asyncio.to_thread(_get_user_preferences_sync, username)
    user = None
    fallback_avatar_url = ""
    if normalize_role(role, username) == ROLE_REGISTERED:
        user_id = int(session.get("user_id") or 0)
        if user_id:
            user = await asyncio.to_thread(_get_user_by_id_sync, user_id)
        if user is None and username:
            user = await asyncio.to_thread(_get_user_sync, username)
        if user and _is_verified_email_user(user):
            # /me 为高频只读接口：仅允许零网络的 QQ 派生与升级，禁止发起 Gravatar 外部探测
            user, fallback_avatar_url = await _ensure_email_avatar_async(user, allow_gravatar_probe=False)
            fallback_avatar_url = await asyncio.to_thread(
                _resolve_user_avatar_fallback_sync,
                user,
                fallback_override=fallback_avatar_url,
            )

    return {
        "status": "success",
        "user": _public_user_payload(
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


@router.post("/logout")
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


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """
    功能：修改当前注册用户密码。

    参数：
    - payload.current_password: 当前密码。
    - payload.new_password: 新密码。

    返回：
    - 修改成功消息。

    处理过程：
    1. 校验身份与角色（游客/管理员禁止）；
    2. 校验旧密码和新密码规则；
    3. 更新密码并注销该账号全部会话。
    """
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    _reject_binding_required(session)

    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    if role == ROLE_GUEST:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="游客账号不支持修改密码",
        )

    if role == ROLE_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="管理员密码由 SUPER_USER 环境变量控制，不支持在线修改",
        )

    current_password = str(payload.current_password or "")
    new_password = str(payload.new_password or "")

    if not current_password or not new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请完整填写当前密码和新密码",
        )

    if current_password == new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="新密码不能与当前密码相同",
        )

    if not PASSWORD_PATTERN.fullmatch(new_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="新密码需包含字母和数字，长度 6-64 位",
        )

    user = await asyncio.to_thread(_get_user_sync, username)
    if user is None or not await asyncio.to_thread(
        _verify_password, current_password, str(user.get("password_hash", ""))
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="当前密码错误",
        )

    updated = await asyncio.to_thread(_update_user_password_sync, username, new_password)
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="密码更新失败，请稍后重试",
        )

    # 修改密码后注销该账号全部会话，要求重新登录。
    await asyncio.to_thread(_delete_sessions_by_username_sync, username)

    return {
        "status": "success",
        "message": "密码已更新，请重新登录",
    }


@router.post("/change-avatar")
async def change_avatar(
    payload: ChangeAvatarRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """
    功能：修改当前账号头像索引（注册用户 + 管理员）。

    参数：
    - payload.new_avatar_index: 头像索引（0~MAX_AVATAR_INDEX）。

    返回：
    - 更新结果与 avatar_index。

    处理过程：
    1. 校验登录态与角色；
    2. 校验头像索引范围；
    3. 写库并返回结果。
    """
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    _reject_binding_required(session)

    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    if role == ROLE_GUEST:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="游客账号不支持修改头像",
        )

    new_avatar_index = _normalize_avatar_index(payload.new_avatar_index)

    if role == ROLE_ADMIN:
        await asyncio.to_thread(_set_admin_avatar_index_sync, new_avatar_index)
        updated = True
    else:
        updated = await asyncio.to_thread(_update_user_avatar_index_sync, username, new_avatar_index)

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="头像更新失败，请稍后重试",
        )

    user = None
    if role == ROLE_REGISTERED:
        user = await asyncio.to_thread(_get_user_sync, username)

    return {
        "status": "success",
        "message": "头像已更新",
        "avatar_index": new_avatar_index,
        "user": _public_user_payload(
            username=username,
            role=role,
            avatar_index=new_avatar_index,
            session=session,
            user=user,
            requires_email_binding=bool(session.get("requires_email_binding")),
        ),
    }


@router.post("/sync-email-avatar")
async def sync_email_avatar(
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """显式从当前注册用户的已验证邮箱同步头像（支持纯数字 QQ 头像与 Gravatar 探测）。"""
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    _reject_binding_required(session)

    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    if role != ROLE_REGISTERED:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="仅注册用户支持同步邮箱头像",
        )

    user = await asyncio.to_thread(_get_user_sync, username)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    if not _is_verified_email_user(user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请先绑定并验证邮箱后再同步邮箱头像",
        )

    user_email = str(user.get("email") or "")
    if not derive_email_avatar_url(user_email):
        wait_seconds = _check_avatar_sync_cooldown(username)
        if wait_seconds > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"头像同步操作过于频繁，请在 {wait_seconds} 秒后重试",
                headers={"Retry-After": str(max(1, int(wait_seconds + 0.99)))},
            )

    resolved_url = await resolve_email_avatar_url_async(
        user_email,
        use_cache=False,
    )
    if not resolved_url:
        fallback_avatar_url = await asyncio.to_thread(_resolve_user_avatar_fallback_sync, user)
        return {
            "status": "not_found",
            "message": "当前邮箱暂无可自动获取的头像（支持 QQ 号码邮箱与已配置 Gravatar 的邮箱）",
            "avatar_url": "",
            "user": _public_user_payload(
                username=username,
                role=role,
                avatar_index=_normalize_avatar_index(user.get("avatar_index")),
                session=session,
                user=user,
                requires_email_binding=bool(session.get("requires_email_binding")),
                fallback_avatar_url=fallback_avatar_url,
            ),
        }

    updated = await asyncio.to_thread(_update_user_avatar_url_sync, username, resolved_url)
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="邮箱头像同步失败，请稍后重试",
        )

    refreshed_user = await asyncio.to_thread(_get_user_sync, username) or {**user, "avatar_url": resolved_url}
    fallback_avatar_url = await asyncio.to_thread(_resolve_user_avatar_fallback_sync, refreshed_user)
    return {
        "status": "success",
        "message": "已同步邮箱头像",
        "avatar_url": resolved_url,
        "user": _public_user_payload(
            username=username,
            role=role,
            avatar_index=_normalize_avatar_index(refreshed_user.get("avatar_index")),
            session=session,
            user=refreshed_user,
            requires_email_binding=bool(session.get("requires_email_binding")),
            fallback_avatar_url=fallback_avatar_url,
        ),
    }


@router.post("/change-display-name")
async def change_display_name(
    payload: ChangeDisplayNameRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """修改当前注册用户昵称。昵称仅用于展示，允许重复。"""
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    _reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    if role != ROLE_REGISTERED:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="仅注册用户支持修改昵称",
        )

    display_name = _normalize_display_name(payload.display_name)
    _validate_display_name(display_name)

    user = await asyncio.to_thread(_update_user_display_name_sync, username, display_name)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="昵称更新失败，请稍后重试",
        )

    fallback_avatar_url = await asyncio.to_thread(_resolve_user_avatar_fallback_sync, user)
    return {
        "status": "success",
        "message": "昵称已更新",
        "user": _public_user_payload(
            username=username,
            role=ROLE_REGISTERED,
            avatar_index=_normalize_avatar_index(user.get("avatar_index")),
            session=session,
            user=user,
            requires_email_binding=bool(session.get("requires_email_binding")),
            fallback_avatar_url=fallback_avatar_url,
        ),
    }


@router.post("/bind-email")
async def bind_email(
    payload: BindEmailRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """为旧账号绑定邮箱。成功后注销旧 session 并签发完整 session。"""
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    if role != ROLE_REGISTERED or not username:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前账号不支持绑定邮箱",
        )

    user = await asyncio.to_thread(_get_user_sync, username)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    if _is_verified_email_user(user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="当前账号已绑定邮箱",
        )
    if not await asyncio.to_thread(
        _verify_password, str(payload.current_password or ""), str(user.get("password_hash", ""))
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="当前密码错误",
        )

    email = _normalize_email(payload.email)
    _validate_email(email)
    email_taken = await asyncio.to_thread(_check_email_taken_sync, email)
    if email_taken:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该邮箱已被其他账号绑定",
        )

    verify_result = await asyncio.to_thread(
        verify_code,
        email,
        str(payload.code or "").strip(),
        "bind_email",
    )
    if not verify_result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=verify_result.get("message", "邮箱验证码无效"),
        )

    updated = await asyncio.to_thread(_update_user_email_sync, username, email, 1)
    if updated == "email_taken":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该邮箱已被其他账号绑定",
        )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="邮箱绑定失败，请稍后重试",
        )

    # 绑定邮箱是身份迁移动作，注销该账号旧 session，避免其它受限 token 自动升级成完整会话。
    await asyncio.to_thread(_delete_sessions_by_username_sync, username)
    next_user = await asyncio.to_thread(_get_user_sync, username)
    if next_user:
        next_user, _ = await _ensure_email_avatar_async(next_user, allow_gravatar_probe=True)
    return await _build_login_response(
        request=request,
        username=username,
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index((next_user or user).get("avatar_index")),
        user=next_user or user,
        requires_email_binding=False,
        message="邮箱绑定成功",
    )


@router.post("/reset-password")
async def reset_password(payload: ResetPasswordRequest) -> Dict[str, Any]:
    """
    功能：通过邮箱验证码重置密码（无需登录）。

    参数：
    - payload.email: 绑定的邮箱地址。
    - payload.code: 6 位验证码。
    - payload.new_password: 新密码（6-64 位，需含字母和数字）。

    返回：
    - 重置结果。

    处理过程：
    1. 校验邮箱格式和密码规则；
    2. 校验验证码（reset_password 用途）；
    3. 通过邮箱更新用户密码；
    4. 注销该账号全部会话。
    """

    email = _normalize_email(payload.email)
    _validate_email(email)

    new_password = str(payload.new_password or "")
    if not PASSWORD_PATTERN.fullmatch(new_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="新密码需包含字母和数字，长度 6-64 位",
        )

    # 校验验证码
    code = str(payload.code or "").strip()
    verify_result = await asyncio.to_thread(
        verify_code, email, code, "reset_password"
    )
    if not verify_result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=verify_result.get("message", "验证码校验失败"),
        )

    # 检查用户是否存在
    user = await asyncio.to_thread(_get_user_by_email_sync, email)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="该邮箱未绑定任何账号",
        )

    # 更新密码
    updated = await asyncio.to_thread(
        _update_user_password_by_email_sync, email, new_password
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="密码重置失败，请稍后重试",
        )

    # 注销该账号全部会话
    await asyncio.to_thread(_delete_sessions_by_email_sync, email)

    return {
        "status": "success",
        "message": "密码已重置，请使用新密码登录",
    }


@router.get("/preferences")
async def get_user_preferences(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：读取当前用户偏好设置。（V3.7.6：游客可达，返回默认偏好，不扣配额。）"""
    username = str(session.get("username") or "").strip()
    _reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    preferences = await asyncio.to_thread(_get_user_preferences_sync, username)
    return {
        "status": "success",
        "preferences": preferences,
    }


@router.post("/preferences")
async def update_user_preferences(
    payload: UpdatePreferencesRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：更新当前用户偏好设置并持久化。"""
    username = str(session.get("username") or "").strip()
    _reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            # 结构化会话失效码：全局 401 拦截器据此触发 markSessionExpired，
            # 避免纯字符串 detail 被新语义误判为「凭证校验失败」而残留失效登录态。
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    updates: Dict[str, Any] = {}
    if payload.default_basemap is not None:
        updates["default_basemap"] = payload.default_basemap
    if payload.language is not None:
        updates["language"] = payload.language
    if payload.unit_system is not None:
        updates["unit_system"] = payload.unit_system
    if payload.preferred_agent_model is not None:
        updates["preferred_agent_model"] = payload.preferred_agent_model

    if not updates:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="未提供可更新的偏好字段",
        )

    preferences = await asyncio.to_thread(_upsert_user_preferences_sync, username, updates)
    return {
        "status": "success",
        "message": "偏好设置已保存",
        "preferences": preferences,
    }


# ─── 下载配额估算（统一 API 配额池）─────────────────────────────


@router.get("/download-quota/estimate")
async def estimate_download_quota_cost(
    tile_count: int,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """估算给定瓦片数所需的 API 配额消耗（基于统一配额池，不消耗）。

    tile_count=0 时仅返回当前配额快照（不计算消耗）。
    """
    username = str(session.get("username") or "").strip()
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    role = str(session.get("role") or "").strip()
    from .quota import estimate_download_cost, get_user_quota_snapshot_sync
    cost = await asyncio.to_thread(estimate_download_cost, tile_count) if tile_count > 0 else 0
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    snapshot = await asyncio.to_thread(get_user_quota_snapshot_sync, username, role, quota_subject)
    return {
        "status": "success",
        "cost": cost,
        "remaining": snapshot["remaining"],
        "limit": snapshot["limit"],
        "used": snapshot["used"],
        "sufficient": snapshot["remaining"] is None or snapshot["remaining"] >= cost,
    }
