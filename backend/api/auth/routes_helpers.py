"""Shared helper functions for auth routes (avatar resolution, user payload, login response)."""

import asyncio
import sys
from typing import Any, Dict, Optional

from fastapi import HTTPException, Request, status

from .constants import (
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _extract_client_ip,
    _normalize_avatar_index,
    _normalize_avatar_url,
    normalize_role,
    resolve_quota_subject,
)
from .email_avatar import (
    derive_email_avatar_url,
    is_github_avatar_url,
    is_gravatar_avatar_url,
)
from .oauth import get_github_avatar_url_sync
from .session import _create_session_sync
from .system_config import _get_admin_avatar_index_sync
from .user import (
    _adopt_email_avatar_if_unset_sync,
    _get_guest_no_sync,
    _get_user_by_id_sync,
    _record_login_sync,
)


def _routes():
    return sys.modules["api.auth.routes"]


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
    r = _routes()
    normalized_override = _normalize_avatar_url(fallback_override, provider="github")
    if normalized_override:
        return normalized_override
    if not user or not r._is_verified_email_user(user):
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
    """按统一优先级补齐或升级已验证注册用户的邮箱头像（QQ > OAuth Provider > Gravatar > 预设）。"""
    r = _routes()
    if not user or not r._is_verified_email_user(user):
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
        gravatar_url = await r.probe_gravatar_avatar_url(email)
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
    r = _routes()
    session = session or {}
    user = user or {}
    resolved_role = normalize_role(role, username)
    resolved_avatar_index = avatar_index
    if resolved_role == ROLE_ADMIN:
        resolved_avatar_index = _get_admin_avatar_index_sync()
    elif user:
        resolved_avatar_index = user.get("avatar_index")
    resolved_avatar_url = ""
    resolved_fallback_avatar_url = ""
    if resolved_role == ROLE_REGISTERED:
        raw_field = user.get("avatar_url") if user else session.get("avatar_url")
        raw_avatar_url = str(raw_field or "").strip()
        if raw_avatar_url:
            detected_provider = "huggingface" if raw_avatar_url.lower().startswith("/avatars/") else ""
            normalized_raw = _normalize_avatar_url(raw_avatar_url, provider=detected_provider)
            if is_github_avatar_url(normalized_raw) and user and r._is_verified_email_user(user):
                qq_avatar = derive_email_avatar_url(user.get("email"))
                if qq_avatar:
                    resolved_avatar_url = qq_avatar
                    resolved_fallback_avatar_url = normalized_raw
                else:
                    resolved_avatar_url = normalized_raw
            else:
                resolved_avatar_url = normalized_raw
        elif user and user.get("avatar_url") is None and r._is_verified_email_user(user):
            resolved_avatar_url = derive_email_avatar_url(user.get("email"))

        if resolved_avatar_url and not resolved_fallback_avatar_url and fallback_avatar_url:
            candidate_fallback = _normalize_avatar_url(fallback_avatar_url, provider="github")
            if candidate_fallback and candidate_fallback != resolved_avatar_url:
                resolved_fallback_avatar_url = candidate_fallback
    display_name = str(user.get("display_name") or session.get("display_name") or username or "").strip()
    email = str(user.get("email") or session.get("email") or "").strip()
    email_verified = bool(int(user.get("email_verified") or 0)) if user else bool(session.get("email_verified"))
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
    r = _routes()
    request_ip = _extract_client_ip(request)
    request_user_agent = str(request.headers.get("User-Agent", "unknown"))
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
    if guest_no:
        session["guest_no"] = int(guest_no)

    await asyncio.to_thread(_record_login_sync, username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    quota = await asyncio.to_thread(r.get_user_quota_snapshot_sync, username, role, quota_subject)
    preferences = await asyncio.to_thread(r._get_user_preferences_sync, username)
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
