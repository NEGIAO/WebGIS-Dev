"""Account security, profile management, preferences, and download quota estimate endpoints."""

import asyncio
import sys
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Request, status

from .constants import (
    PASSWORD_PATTERN,
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _normalize_avatar_index,
    _normalize_display_name,
    _normalize_email,
    _validate_display_name,
    _validate_email,
    normalize_role,
    resolve_quota_subject,
)
from .dependencies import (
    _auth_error_detail,
    require_account,
    require_api_access_or_guest_noconsume,
)
from .email_avatar import derive_email_avatar_url
from .models import (
    BindEmailRequest,
    ChangeAvatarRequest,
    ChangeDisplayNameRequest,
    ChangePasswordRequest,
    ResetPasswordRequest,
    UpdatePreferencesRequest,
)
from .preferences import _upsert_user_preferences_sync
from .session import (
    _delete_sessions_by_email_sync,
    _delete_sessions_by_username_sync,
    _update_user_avatar_index_sync,
    _update_user_email_sync,
    _update_user_password_by_email_sync,
    _update_user_password_sync,
)
from .system_config import _set_admin_avatar_index_sync
from .user import (
    _get_guest_profile_sync,
    _update_guest_avatar_index_sync,
    _update_guest_display_name_sync,
    _update_user_avatar_url_sync,
    _update_user_display_name_sync,
)
from .verification import verify_code


def _routes():
    return sys.modules["api.auth.routes"]


async def change_password(
    payload: ChangePasswordRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：修改当前注册用户密码。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    r._reject_binding_required(session)

    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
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

    user = await asyncio.to_thread(r._get_user_sync, username)
    if user is None or not await asyncio.to_thread(
        r._verify_password, current_password, str(user.get("password_hash", ""))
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

    await asyncio.to_thread(_delete_sessions_by_username_sync, username)

    return {
        "status": "success",
        "message": "密码已更新，请重新登录",
    }


async def change_avatar(
    payload: ChangeAvatarRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：修改当前头像索引（游客 + 注册用户 + 管理员）。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    r._reject_binding_required(session)

    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    new_avatar_index = _normalize_avatar_index(payload.new_avatar_index)
    guest_uid = str(session.get("guest_uid") or "").strip()

    if role == ROLE_ADMIN:
        await asyncio.to_thread(_set_admin_avatar_index_sync, new_avatar_index)
        updated = True
    elif role == ROLE_GUEST:
        updated = await asyncio.to_thread(
            _update_guest_avatar_index_sync, guest_uid, username, new_avatar_index
        )
    else:
        updated = await asyncio.to_thread(_update_user_avatar_index_sync, username, new_avatar_index)

    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="头像更新失败，请稍后重试",
        )

    user = None
    if role == ROLE_REGISTERED:
        user = await asyncio.to_thread(r._get_user_sync, username)
    elif role == ROLE_GUEST:
        profile = await asyncio.to_thread(_get_guest_profile_sync, guest_uid, username) or {}
        user = {
            "display_name": str(profile.get("display_name") or "").strip(),
            "avatar_index": new_avatar_index,
            "guest_no": int(profile.get("id") or session.get("guest_no") or 0),
        }

    return {
        "status": "success",
        "message": "头像已更新",
        "avatar_index": new_avatar_index,
        "user": r._public_user_payload(
            username=username,
            role=role,
            avatar_index=new_avatar_index,
            session=session,
            user=user,
            requires_email_binding=bool(session.get("requires_email_binding")),
        ),
    }


async def sync_email_avatar(
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """显式从当前注册用户的已验证邮箱同步头像（支持纯数字 QQ 头像与 Gravatar 探测）。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    r._reject_binding_required(session)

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

    user = await asyncio.to_thread(r._get_user_sync, username)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    if not r._is_verified_email_user(user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请先绑定并验证邮箱后再同步邮箱头像",
        )

    user_email = str(user.get("email") or "")
    if not derive_email_avatar_url(user_email):
        wait_seconds = r._check_avatar_sync_cooldown(username)
        if wait_seconds > 0:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"头像同步操作过于频繁，请在 {wait_seconds} 秒后重试",
                headers={"Retry-After": str(max(1, int(wait_seconds + 0.99)))},
            )

    resolved_url = await r.resolve_email_avatar_url_async(
        user_email,
        use_cache=False,
    )
    if not resolved_url:
        fallback_avatar_url = await asyncio.to_thread(r._resolve_user_avatar_fallback_sync, user)
        return {
            "status": "not_found",
            "message": "当前邮箱暂无可自动获取的头像（支持 QQ 号码邮箱与已配置 Gravatar 的邮箱）",
            "avatar_url": "",
            "user": r._public_user_payload(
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

    refreshed_user = await asyncio.to_thread(r._get_user_sync, username) or {**user, "avatar_url": resolved_url}
    fallback_avatar_url = await asyncio.to_thread(r._resolve_user_avatar_fallback_sync, refreshed_user)
    return {
        "status": "success",
        "message": "已同步邮箱头像",
        "avatar_url": resolved_url,
        "user": r._public_user_payload(
            username=username,
            role=role,
            avatar_index=_normalize_avatar_index(refreshed_user.get("avatar_index")),
            session=session,
            user=refreshed_user,
            requires_email_binding=bool(session.get("requires_email_binding")),
            fallback_avatar_url=fallback_avatar_url,
        ),
    }


async def change_display_name(
    payload: ChangeDisplayNameRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """修改当前用户或游客昵称。昵称仅用于展示，允许重复。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    r._reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    if role == ROLE_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="管理员账号不支持在线修改昵称",
        )

    display_name = _normalize_display_name(payload.display_name)
    _validate_display_name(display_name)

    if role == ROLE_GUEST:
        guest_uid = str(session.get("guest_uid") or "").strip()
        profile = await asyncio.to_thread(
            _update_guest_display_name_sync, guest_uid, username, display_name
        )
        if profile is None:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="昵称更新失败，请稍后重试",
            )
        avatar_index = _normalize_avatar_index(profile.get("avatar_index", session.get("avatar_index")))
        return {
            "status": "success",
            "message": "昵称已更新",
            "user": r._public_user_payload(
                username=username,
                role=ROLE_GUEST,
                avatar_index=avatar_index,
                session=session,
                user={
                    "display_name": display_name,
                    "avatar_index": avatar_index,
                    "guest_no": int(profile.get("id") or session.get("guest_no") or 0),
                },
                requires_email_binding=False,
            ),
        }

    user = await asyncio.to_thread(_update_user_display_name_sync, username, display_name)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="昵称更新失败，请稍后重试",
        )

    fallback_avatar_url = await asyncio.to_thread(r._resolve_user_avatar_fallback_sync, user)
    return {
        "status": "success",
        "message": "昵称已更新",
        "user": r._public_user_payload(
            username=username,
            role=ROLE_REGISTERED,
            avatar_index=_normalize_avatar_index(user.get("avatar_index")),
            session=session,
            user=user,
            requires_email_binding=bool(session.get("requires_email_binding")),
            fallback_avatar_url=fallback_avatar_url,
        ),
    }


async def bind_email(
    payload: BindEmailRequest,
    request: Request,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """为旧账号绑定邮箱。成功后注销旧 session 并签发完整 session。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    role = normalize_role(session.get("role"), username)
    if role != ROLE_REGISTERED or not username:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="当前账号不支持绑定邮箱",
        )

    user = await asyncio.to_thread(r._get_user_sync, username)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    if r._is_verified_email_user(user):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="当前账号已绑定邮箱",
        )
    if not await asyncio.to_thread(
        r._verify_password, str(payload.current_password or ""), str(user.get("password_hash", ""))
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="当前密码错误",
        )

    email = _normalize_email(payload.email)
    _validate_email(email)
    email_taken = await asyncio.to_thread(r._check_email_taken_sync, email)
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

    await asyncio.to_thread(_delete_sessions_by_username_sync, username)
    next_user = await asyncio.to_thread(r._get_user_sync, username)
    if next_user:
        next_user, _ = await r._ensure_email_avatar_async(next_user, allow_gravatar_probe=True)
    return await r._build_login_response(
        request=request,
        username=username,
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index((next_user or user).get("avatar_index")),
        user=next_user or user,
        requires_email_binding=False,
        message="邮箱绑定成功",
    )


async def reset_password(payload: ResetPasswordRequest) -> Dict[str, Any]:
    """功能：通过邮箱验证码重置密码（无需登录）。"""
    r = _routes()
    email = _normalize_email(payload.email)
    _validate_email(email)

    new_password = str(payload.new_password or "")
    if not PASSWORD_PATTERN.fullmatch(new_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="新密码需包含字母和数字，长度 6-64 位",
        )

    code = str(payload.code or "").strip()
    verify_result = await asyncio.to_thread(
        verify_code, email, code, "reset_password"
    )
    if not verify_result.get("valid"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=verify_result.get("message", "验证码校验失败"),
        )

    user = await asyncio.to_thread(r._get_user_by_email_sync, email)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="该邮箱未绑定任何账号",
        )

    updated = await asyncio.to_thread(
        _update_user_password_by_email_sync, email, new_password
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="密码重置失败，请稍后重试",
        )

    await asyncio.to_thread(_delete_sessions_by_email_sync, email)

    return {
        "status": "success",
        "message": "密码已重置，请使用新密码登录",
    }


async def get_user_preferences(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：读取当前用户偏好设置。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    r._reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )

    preferences = await asyncio.to_thread(r._get_user_preferences_sync, username)
    return {
        "status": "success",
        "preferences": preferences,
    }


async def update_user_preferences(
    payload: UpdatePreferencesRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：更新当前用户偏好设置并持久化。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    r._reject_binding_required(session)
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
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


async def estimate_download_quota_cost(
    tile_count: int,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """估算给定瓦片数所需的 API 配额消耗（基于统一配额池，不消耗）。"""
    r = _routes()
    username = str(session.get("username") or "").strip()
    if not username:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_error_detail("SESSION_EXPIRED", "登录状态异常，请重新登录"),
        )
    role = str(session.get("role") or "").strip()
    from .quota import estimate_download_cost
    cost = await asyncio.to_thread(estimate_download_cost, tile_count) if tile_count > 0 else 0
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    snapshot = await asyncio.to_thread(r.get_user_quota_snapshot_sync, username, role, quota_subject)
    return {
        "status": "success",
        "cost": cost,
        "remaining": snapshot["remaining"],
        "limit": snapshot["limit"],
        "used": snapshot["used"],
        "sufficient": snapshot["remaining"] is None or snapshot["remaining"] >= cost,
    }


def register_account_routes(router: APIRouter) -> None:
    router.add_api_route("/change-password", change_password, methods=["POST"])
    router.add_api_route("/change-avatar", change_avatar, methods=["POST"])
    router.add_api_route("/sync-email-avatar", sync_email_avatar, methods=["POST"])
    router.add_api_route("/change-display-name", change_display_name, methods=["POST"])
    router.add_api_route("/bind-email", bind_email, methods=["POST"])
    router.add_api_route("/reset-password", reset_password, methods=["POST"])
    router.add_api_route("/preferences", get_user_preferences, methods=["GET"])
    router.add_api_route("/preferences", update_user_preferences, methods=["POST"])
    router.add_api_route("/download-quota/estimate", estimate_download_quota_cost, methods=["GET"])
