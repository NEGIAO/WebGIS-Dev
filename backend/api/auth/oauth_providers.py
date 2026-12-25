"""OAuth 提供商 HTTP 客户端连接池、换码与资料归一化（从 oauth.py 拆分）。"""

from __future__ import annotations

import asyncio
import base64
import logging
from typing import Any, Callable, Dict, Optional

import httpx
from fastapi import HTTPException, status

from config import get_int, get_str

from .constants import _normalize_avatar_url, _normalize_display_name
from .db import _utc_now

logger = logging.getLogger(__name__)
OAuthProfile = Dict[str, Any]

_REAL_ASYNC_CLIENT_CLS = httpx.AsyncClient
_oauth_http_client: Optional[httpx.AsyncClient] = None
_oauth_http_client_loop: Optional[asyncio.AbstractEventLoop] = None


def _oauth_http_timeout() -> float:
    return float(get_int("OAUTH_HTTP_TIMEOUT_SECONDS", 15, minimum=5, maximum=120))


def _get_oauth_http_client(timeout: float) -> httpx.AsyncClient:
    global _oauth_http_client, _oauth_http_client_loop
    loop = asyncio.get_running_loop()
    if (
        _oauth_http_client is None
        or _oauth_http_client.is_closed
        or _oauth_http_client_loop is not loop
        or _oauth_http_client_loop.is_closed()
    ):
        _oauth_http_client = httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=False,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
        _oauth_http_client_loop = loop
    return _oauth_http_client


async def close_oauth_http_client() -> None:
    """关闭 OAuth 模块级复用 HTTP 客户端（应用关闭时调用）。"""
    global _oauth_http_client, _oauth_http_client_loop
    client, loop = _oauth_http_client, _oauth_http_client_loop
    _oauth_http_client = None
    _oauth_http_client_loop = None
    if client is not None and not client.is_closed:
        current_loop = asyncio.get_running_loop()
        if loop is current_loop and not loop.is_closed():
            await client.aclose()


async def _oauth_request(method: str, url: str, **kwargs: Any) -> httpx.Response:
    timeout = kwargs.pop("timeout", _oauth_http_timeout())
    method_lower = method.lower()
    if httpx.AsyncClient is _REAL_ASYNC_CLIENT_CLS:
        client = _get_oauth_http_client(timeout)
        return await getattr(client, method_lower)(url, timeout=timeout, **kwargs)
    async with httpx.AsyncClient(timeout=timeout) as client:
        return await getattr(client, method_lower)(url, **kwargs)


def _parse_strict_bool(value: Any) -> bool:
    """严格布尔解析：防止字符串 'false' 被 bool() 误判为 True。"""
    if value is True:
        return True
    if isinstance(value, str):
        return value.strip().lower() == "true"
    return False


def _normalize_google_profile(data: Dict[str, Any]) -> OAuthProfile:
    provider_user_id = str(data.get("sub") or "").strip()
    if not provider_user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google 用户资料缺少 sub")
    return {
        "provider": "google",
        "provider_user_id": provider_user_id,
        "email": str(data.get("email") or "").strip().lower(),
        "email_verified": _parse_strict_bool(data.get("email_verified")),
        "display_name": _normalize_display_name(data.get("name") or data.get("email") or "Google User"),
        "avatar_url": _normalize_avatar_url(data.get("picture")),
    }


def _normalize_huggingface_profile(data: Dict[str, Any]) -> OAuthProfile:
    provider_user_id = str(data.get("id") or "").strip()
    if not provider_user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Hugging Face 用户资料缺少 id")
    name = str(data.get("fullname") or data.get("name") or "").strip()
    email = str(data.get("email") or "").strip().lower()
    return {
        "provider": "huggingface",
        "provider_user_id": provider_user_id,
        "email": email,
        "email_verified": bool(email),
        "display_name": _normalize_display_name(name or "Hugging Face User"),
        "avatar_url": _normalize_avatar_url(data.get("avatarUrl"), provider="huggingface"),
    }


async def _exchange_code_for_token(
    provider: str,
    code: str,
    config: Dict[str, str],
) -> str:
    form_data = {
        "client_id": config["client_id"],
        "code": code,
        "redirect_uri": config["redirect_uri"],
        "grant_type": "authorization_code",
    }
    headers = {"Accept": "application/json"}
    if provider == "huggingface":
        client_auth = base64.b64encode(
            f"{config['client_id']}:{config['client_secret']}".encode("utf-8")
        ).decode("ascii")
        headers["Authorization"] = f"Basic {client_auth}"
    else:
        form_data["client_secret"] = config["client_secret"]

    try:
        response = await _oauth_request("POST", config["token_url"], data=form_data, headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("OAuth token exchange request failed: provider=%s error=%s", provider, exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="第三方授权服务暂时不可用，请稍后重试",
        ) from exc
    if response.status_code >= 400:
        logger.warning("OAuth token exchange failed: provider=%s status=%s", provider, response.status_code)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="第三方授权码换取失败")
    try:
        payload = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="第三方授权响应格式无效") from exc
    token = str(payload.get("access_token") or "").strip()
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="第三方授权响应缺少 access_token")
    return token


async def _fetch_google_profile(access_token: str, config: Dict[str, str]) -> OAuthProfile:
    try:
        response = await _oauth_request(
            "GET",
            config["profile_url"],
            headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        logger.warning("Google profile request failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google 认证服务暂时不可用，请稍后重试",
        ) from exc
    if response.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google 用户资料获取失败")
    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google 用户资料响应格式无效") from exc
    return _normalize_google_profile(data)


async def verify_google_id_token(
    id_token: str,
    *,
    config_loader: Optional[Callable[[str], Dict[str, str]]] = None,
) -> OAuthProfile:
    """验证 Google One Tap 返回的 ID Token，校验 iss/aud/exp。"""
    if not id_token or not str(id_token).strip():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="缺少 Google ID Token")

    if config_loader is None:
        from .oauth import _oauth_config
        config = _oauth_config("google")
    else:
        config = config_loader("google")
    client_id = config["client_id"]
    verify_url = get_str("GOOGLE_OAUTH_TOKENINFO_URL", "https://oauth2.googleapis.com/tokeninfo")
    try:
        response = await _oauth_request("GET", verify_url, params={"id_token": id_token})
    except httpx.HTTPError as exc:
        logger.warning("Google ID token verification request failed: %s", exc)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Google 验证服务暂时不可用") from exc
    if response.status_code >= 400:
        logger.warning("Google ID token verification failed: status=%s", response.status_code)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token 验证失败")
    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token 响应格式无效") from exc

    iss = str(data.get("iss") or "").strip()
    if iss not in {"accounts.google.com", "https://accounts.google.com"}:
        logger.warning("Google ID token issuer invalid")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token issuer 无效")
    aud = str(data.get("aud") or "").strip()
    if aud != client_id:
        logger.warning("Google ID token audience mismatch: expected_len=%d got_len=%d", len(client_id), len(aud))
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token audience 不匹配")
    try:
        exp = int(data.get("exp") or 0)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token 过期时间无效") from exc
    if exp > 0 and int(_utc_now().timestamp()) > exp:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google ID Token 已过期")
    return _normalize_google_profile(data)


async def _fetch_github_profile(access_token: str, config: Dict[str, str]) -> OAuthProfile:
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    try:
        timeout = _oauth_http_timeout()
        if httpx.AsyncClient is _REAL_ASYNC_CLIENT_CLS:
            client = _get_oauth_http_client(timeout)
            profile_response, emails_response = await asyncio.gather(
                client.get(config["profile_url"], headers=headers, timeout=timeout),
                client.get(get_str("GITHUB_OAUTH_EMAILS_URL"), headers=headers, timeout=timeout),
            )
        else:
            async with httpx.AsyncClient(timeout=timeout) as client:
                profile_response, emails_response = await asyncio.gather(
                    client.get(config["profile_url"], headers=headers),
                    client.get(get_str("GITHUB_OAUTH_EMAILS_URL"), headers=headers),
                )
    except httpx.HTTPError as exc:
        logger.warning("GitHub profile request failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GitHub 认证服务暂时不可用，请稍后重试",
        ) from exc
    if profile_response.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="GitHub 用户资料获取失败")
    try:
        profile = profile_response.json()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="GitHub 用户资料响应格式无效") from exc
    try:
        emails = emails_response.json() if emails_response.status_code < 400 else []
    except ValueError:
        emails = []
    verified_email = ""
    if isinstance(emails, list):
        primary = [item for item in emails if item.get("primary") and item.get("verified")]
        verified = primary or [item for item in emails if item.get("verified")]
        if verified:
            verified_email = str(verified[0].get("email") or "").strip().lower()

    provider_user_id = str(profile.get("id") or "").strip()
    if not provider_user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="GitHub 用户资料缺少 id")
    display_name = profile.get("name") or profile.get("login") or verified_email or "GitHub User"
    return {
        "provider": "github",
        "provider_user_id": provider_user_id,
        "email": verified_email,
        "email_verified": bool(verified_email),
        "display_name": _normalize_display_name(display_name),
        "avatar_url": _normalize_avatar_url(profile.get("avatar_url")),
    }


async def _fetch_huggingface_profile(access_token: str, config: Dict[str, str]) -> OAuthProfile:
    try:
        response = await _oauth_request(
            "GET",
            config["profile_url"],
            headers={"Authorization": f"Bearer {access_token}", "Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        logger.warning("Hugging Face profile request failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Hugging Face 认证服务暂时不可用，请稍后重试",
        ) from exc
    if response.status_code >= 400:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Hugging Face 用户资料获取失败")
    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Hugging Face 用户资料响应格式无效") from exc
    return _normalize_huggingface_profile(data)


async def fetch_oauth_profile(
    provider: str,
    code: str,
    *,
    config_loader: Optional[Callable[[str], Dict[str, str]]] = None,
) -> OAuthProfile:
    """完成 code 换 token 并获取规范化 profile。"""
    if config_loader is None:
        from .oauth import _ensure_supported_provider, _oauth_config
        normalized = _ensure_supported_provider(provider)
        config = _oauth_config(normalized)
    else:
        normalized = str(provider or "").strip().lower()
        config = config_loader(normalized)
    access_token = await _exchange_code_for_token(normalized, str(code or "").strip(), config)
    if normalized == "google":
        return await _fetch_google_profile(access_token, config)
    if normalized == "huggingface":
        return await _fetch_huggingface_profile(access_token, config)
    return await _fetch_github_profile(access_token, config)
