"""Email verification code, registration, and username availability endpoints."""

import asyncio
import sys
from typing import Any, Dict

from fastapi import APIRouter, HTTPException, Request, status

from .constants import (
    RESERVED_USERNAMES,
    ROLE_REGISTERED,
    USERNAME_PATTERN,
    VERIFICATION_CODE_EXPIRE_MINUTES,
    _normalize_avatar_index,
    _normalize_display_name,
    _normalize_email,
    _normalize_username,
    _validate_display_name,
    _validate_email,
    _validate_password,
    _validate_verification_purpose,
)
from .email_service import send_verification_email
from .models import RegisterRequest, SendCodeRequest, VerifyCodeRequest
from .throttle import try_acquire_send_code
from .user import _create_user_sync
from .verification import (
    consume_verified_code,
    delete_unused_codes,
    is_email_verified_for_purpose,
    rate_limit_check_for_verify,
    store_code,
    verify_code,
)


def _routes():
    return sys.modules["api.auth.routes"]


async def send_verification_code(
    payload: SendCodeRequest,
    request: Request,
) -> Dict[str, Any]:
    """功能：发送邮箱验证码。"""
    r = _routes()
    email = _normalize_email(payload.email)
    _validate_email(email)
    _validate_verification_purpose(payload.purpose)
    allowed, retry_after = try_acquire_send_code(r._extract_identity_ip(request))
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="验证码请求过于频繁，请稍后再试",
            headers={"Retry-After": str(retry_after)},
        )
    await r.verify_turnstile(payload.turnstile_token, action="send_code")

    if not r.check_smtp_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="邮件服务未配置，请联系管理员",
        )

    if payload.purpose in {"register", "bind_email"}:
        email_taken = await asyncio.to_thread(r._check_email_taken_sync, email)
        if email_taken:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="该邮箱已被其他账号绑定",
            )

    if payload.purpose == "reset_password":
        user = await asyncio.to_thread(r._get_user_by_email_sync, email)
        if user is None:
            return {
                "status": "success",
                "message": "如果该邮箱已注册，验证码将发送至该邮箱",
            }

    rate_result = await asyncio.to_thread(r.rate_limit_check, email)
    if not rate_result.get("allowed", True):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=rate_result.get("message", "发送过于频繁，请稍后再试"),
        )

    code = r.generate_code()
    stored = await asyncio.to_thread(
        store_code, email, code, payload.purpose, payload.username
    )
    if not stored:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="验证码生成失败，请稍后重试",
        )

    sent = await send_verification_email(
        to_email=email,
        code=code,
        purpose=payload.purpose,
        expire_minutes=VERIFICATION_CODE_EXPIRE_MINUTES,
    )
    if not sent:
        await asyncio.to_thread(delete_unused_codes, email, payload.purpose)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="验证码邮件发送失败，请稍后重试",
        )

    return {
        "status": "success",
        "message": f"验证码已发送至 {email}，有效期 {VERIFICATION_CODE_EXPIRE_MINUTES} 分钟",
    }


async def verify_verification_code(payload: VerifyCodeRequest) -> Dict[str, Any]:
    """功能：校验邮箱验证码。"""
    email = _normalize_email(payload.email)
    _validate_email(email)
    _validate_verification_purpose(payload.purpose)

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


async def register_user(payload: RegisterRequest) -> Dict[str, Any]:
    """功能：注册邮箱账号。邮箱是唯一登录账号，display_name/username 仅作为昵称来源。"""
    r = _routes()
    display_name = _normalize_display_name(payload.display_name or payload.username)
    password = str(payload.password or "")
    avatar_index = _normalize_avatar_index(payload.avatar_index)
    email = _normalize_email(payload.email)
    email_code = str(payload.email_code or "").strip()

    _validate_display_name(display_name)
    _validate_password(password)
    _validate_email(email)

    if not email_code:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="请提供邮箱验证码",
        )

    email_taken = await asyncio.to_thread(r._check_email_taken_sync, email)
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

    email_avatar_url = await r.resolve_email_avatar_url_async(email)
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

    user = await asyncio.to_thread(r._get_user_by_email_sync, email)
    username = str((user or {}).get("username") or "")
    preferences = await asyncio.to_thread(r._get_user_preferences_sync, username)

    return {
        "status": "success",
        "message": "注册成功，请使用邮箱登录",
        "user": r._public_user_payload(
            username=username,
            role=ROLE_REGISTERED,
            avatar_index=avatar_index,
            user=user,
            requires_email_binding=False,
        ),
        "preferences": preferences,
    }


async def check_username_availability(username: str = "") -> Dict[str, Any]:
    """功能：检查用户名是否可注册。"""
    r = _routes()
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

    existing = await asyncio.to_thread(r._get_user_sync, normalized)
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


def register_verification_routes(router: APIRouter) -> None:
    router.add_api_route("/send-code", send_verification_code, methods=["POST"])
    router.add_api_route("/verify-code", verify_verification_code, methods=["POST"])
    router.add_api_route("/register", register_user, methods=["POST"])
    router.add_api_route("/check-username", check_username_availability, methods=["GET"])
