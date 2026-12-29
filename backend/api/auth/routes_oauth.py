"""OAuth login, bind, unlink, and Google One Tap auth endpoints."""

import asyncio
import sys
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from .constants import ROLE_REGISTERED, _normalize_avatar_index
from .dependencies import require_account, require_api_access_or_guest_noconsume
from .oauth import (
    build_authorization_url,
    enrich_oauth_profile_avatar_async,
    resolve_oauth_login_user_sync,
    unlink_oauth_account_sync,
)
from .oauth_providers import verify_google_id_token
from .user import _get_user_by_id_sync


class OAuthTicketRequest(BaseModel):
    """OAuth 一次性 ticket 兑换请求。"""
    ticket: str = Field(..., min_length=16, max_length=256)


class GoogleOneTapRequest(BaseModel):
    """Google One Tap / Sign In With Google 的 ID Token 请求。"""
    credential: str = Field(..., min_length=1, description="Google One Tap 返回的 ID Token (JWT)")


def _routes():
    return sys.modules["api.auth.routes"]


async def list_oauth_accounts(session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume)) -> Dict[str, Any]:
    """功能：列出当前注册用户已绑定的第三方账号。"""
    r = _routes()
    r._reject_binding_required(session)
    accounts = await asyncio.to_thread(
        r.list_user_oauth_accounts_sync,
        str(session.get("username") or ""),
    )
    return {"status": "success", "accounts": accounts}


async def start_oauth_login(provider: str) -> RedirectResponse:
    """功能：发起 Google/GitHub/Hugging Face OAuth 登录或自动注册流程。"""
    auth_url = build_authorization_url(provider, mode="login")
    return RedirectResponse(auth_url, status_code=status.HTTP_302_FOUND)


async def start_oauth_bind(
    provider: str,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：为已登录邮箱注册用户生成 Google/GitHub/Hugging Face 账号绑定授权 URL。"""
    r = _routes()
    r._reject_binding_required(session)
    auth_url = build_authorization_url(
        provider,
        mode="bind",
        username=str(session.get("username") or ""),
    )
    return {"status": "success", "auth_url": auth_url}


async def handle_oauth_callback(provider: str, request: Request, code: str = "", state: str = "") -> RedirectResponse:
    """功能：处理 Google/GitHub/Hugging Face OAuth 回调。"""
    r = _routes()
    try:
        state_payload = r.parse_oauth_state(state, provider)
        profile = await r.fetch_oauth_profile(provider, code)
        mode = str(state_payload.get("mode") or "login").strip().lower()

        if mode == "bind":
            bind_username = str(state_payload.get("username") or "").strip()
            if not bind_username:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="OAuth 绑定 state 缺少用户信息，请重新发起绑定",
                )
            ticket = await asyncio.to_thread(
                r.create_oauth_ticket,
                "bind",
                provider,
                {"profile": r._oauth_public_profile(profile), "username": bind_username},
            )
            redirect_url = r.build_frontend_redirect(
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
        ticket = await asyncio.to_thread(r.create_oauth_ticket, "login", provider, {"user_id": int(user.get("id") or 0)})
        redirect_url = r.build_frontend_redirect(
            True,
            {
                "status": "success",
                "provider": provider,
                "ticket": ticket,
            },
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)
    except HTTPException as exc:
        redirect_url = r.build_frontend_redirect(
            False,
            {
                "status": "error",
                "provider": provider,
                "message": str(exc.detail or "第三方登录失败"),
            },
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)
    except Exception:
        redirect_url = r.build_frontend_redirect(
            False,
            {"status": "error", "provider": provider, "message": "第三方登录处理失败"},
        )
        return RedirectResponse(redirect_url, status_code=status.HTTP_302_FOUND)


async def get_google_client_id() -> Dict[str, Any]:
    """返回 Google OAuth Client ID（公开信息，供前端 Google One Tap / Sign In With Google 使用）。"""
    from .oauth import _oauth_config
    try:
        config = _oauth_config("google")
        return {"status": "success", "client_id": config["client_id"]}
    except HTTPException as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail)


async def google_one_tap_login(payload: GoogleOneTapRequest, request: Request) -> Dict[str, Any]:
    """功能：Google One Tap / Sign In With Google 登录。"""
    r = _routes()
    profile = await verify_google_id_token(payload.credential)
    profile = await enrich_oauth_profile_avatar_async(profile)
    user = await asyncio.to_thread(resolve_oauth_login_user_sync, profile)
    return await r._build_login_response(
        request=request,
        username=str(user.get("username") or ""),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(user.get("avatar_index")),
        user=user,
        requires_email_binding=False,
        message="Google 登录成功",
    )


from .oauth import consume_oauth_ticket as _DEFAULT_CONSUME_OAUTH_TICKET


async def exchange_oauth_login_ticket(payload: OAuthTicketRequest, request: Request) -> Dict[str, Any]:
    """功能：用一次性 OAuth 登录 ticket 换取正式 WebGIS session。"""
    r = _routes()
    ticket_payload = None
    provider = ""
    if r.consume_oauth_ticket is _DEFAULT_CONSUME_OAUTH_TICKET:
        provider, ticket_payload = await asyncio.to_thread(
            r.consume_oauth_login_ticket, payload.ticket
        )
    else:
        last_error = None
        for candidate in ("google", "github", "huggingface"):
            try:
                ticket_payload = await asyncio.to_thread(r.consume_oauth_ticket, "login", candidate, payload.ticket)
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
    return await r._build_login_response(
        request=request,
        username=str(user.get("username") or ""),
        role=ROLE_REGISTERED,
        avatar_index=_normalize_avatar_index(user.get("avatar_index")),
        user=user,
        requires_email_binding=False,
        message=f"{provider or '第三方'} 登录成功",
    )


async def complete_oauth_bind(
    provider: str,
    payload: OAuthTicketRequest,
    session: Dict[str, Any] = Depends(require_account),
) -> Dict[str, Any]:
    """功能：当前登录用户使用一次性 ticket 完成 Google/GitHub 绑定。"""
    r = _routes()
    r._reject_binding_required(session)
    ticket_payload = await asyncio.to_thread(r.consume_oauth_ticket, "bind", provider, payload.ticket)
    session_username = str(session.get("username") or "").strip()
    ticket_username = str(ticket_payload.get("username") or "").strip()
    if not ticket_username or not session_username or ticket_username != session_username:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="OAuth 绑定 ticket 与当前登录用户不匹配，请重新发起绑定",
        )
    profile = dict(ticket_payload.get("profile") or {})
    await asyncio.to_thread(
        r.bind_oauth_account_to_username_sync,
        str(session.get("username") or ""),
        profile,
    )
    accounts = await asyncio.to_thread(r.list_user_oauth_accounts_sync, str(session.get("username") or ""))
    return {"status": "success", "message": "第三方账号绑定成功", "accounts": accounts}


async def unlink_oauth_account(provider: str, session: Dict[str, Any] = Depends(require_account)) -> Dict[str, Any]:
    """功能：解绑当前用户的 Google/GitHub/Hugging Face 第三方账号。"""
    r = _routes()
    r._reject_binding_required(session)
    await asyncio.to_thread(unlink_oauth_account_sync, str(session.get("username") or ""), provider)
    return {"status": "success", "message": "第三方账号已解绑"}


def register_oauth_routes(router: APIRouter) -> None:
    router.add_api_route("/oauth/accounts", list_oauth_accounts, methods=["GET"])
    router.add_api_route("/oauth/{provider}/start", start_oauth_login, methods=["GET"])
    router.add_api_route("/oauth/{provider}/bind/start", start_oauth_bind, methods=["GET"])
    router.add_api_route("/oauth/{provider}/callback", handle_oauth_callback, methods=["GET"])
    router.add_api_route("/oauth/google/client-id", get_google_client_id, methods=["GET"])
    router.add_api_route("/oauth/google/onetap", google_one_tap_login, methods=["POST"])
    router.add_api_route("/oauth/login/exchange", exchange_oauth_login_ticket, methods=["POST"])
    router.add_api_route("/oauth/{provider}/bind/complete", complete_oauth_bind, methods=["POST"])
    router.add_api_route("/oauth/{provider}/bind", unlink_oauth_account, methods=["DELETE"])
