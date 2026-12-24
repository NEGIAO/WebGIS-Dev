"""可选人机校验：只调用官方验证端点，不记录令牌或密钥。"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx
from fastapi import HTTPException

from config import get_bool, get_int, get_str

logger = logging.getLogger(__name__)
SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


_REAL_ASYNC_CLIENT_CLS = httpx.AsyncClient
_turnstile_client: httpx.AsyncClient | None = None
_turnstile_client_loop: asyncio.AbstractEventLoop | None = None


def _get_turnstile_client(timeout: float) -> httpx.AsyncClient:
    """复用模块级连接池（按调用传 timeout，绑定当前事件循环）。"""
    global _turnstile_client, _turnstile_client_loop
    loop = asyncio.get_running_loop()
    if (
        _turnstile_client is None
        or _turnstile_client.is_closed
        or _turnstile_client_loop is not loop
        or _turnstile_client_loop.is_closed()
    ):
        _turnstile_client = httpx.AsyncClient(
            timeout=timeout,
            follow_redirects=False,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
        _turnstile_client_loop = loop
    return _turnstile_client


async def close_turnstile_client() -> None:
    """关闭 Turnstile 校验连接池（应用关闭时调用）。"""
    global _turnstile_client, _turnstile_client_loop
    client, loop = _turnstile_client, _turnstile_client_loop
    _turnstile_client = None
    _turnstile_client_loop = None
    if client is not None and not client.is_closed:
        current_loop = asyncio.get_running_loop()
        if loop is current_loop and not loop.is_closed():
            await client.aclose()


async def _siteverify(secret: str, token: str) -> dict[str, Any]:
    """向固定官方端点验证单次令牌；禁止重定向与可配置任意目标。"""
    timeout = get_int("TURNSTILE_TIMEOUT_SECONDS", 8, minimum=1, maximum=30)
    if httpx.AsyncClient is _REAL_ASYNC_CLIENT_CLS:
        client = _get_turnstile_client(timeout)
        response = await client.post(SITEVERIFY_URL, json={"secret": secret, "response": token}, timeout=timeout)
    else:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            response = await client.post(SITEVERIFY_URL, json={"secret": secret, "response": token})
    response.raise_for_status()
    result = response.json()
    if not isinstance(result, dict):
        raise ValueError("invalid verification response")
    return result


async def verify_turnstile(token: str, *, action: str) -> None:
    """按 off/log/enforce 校验 action 与可选 hostname，异常策略仅影响服务不可达。"""
    mode = get_str("TURNSTILE_MODE", "off").strip().lower()
    if mode == "off":
        return
    if mode not in {"log", "enforce"}:
        logger.error("Turnstile configuration has an invalid mode")
        raise HTTPException(status_code=503, detail="人机校验配置异常，请联系管理员")

    def reject(reason: str) -> None:
        logger.warning("Turnstile rejected action=%s reason=%s mode=%s", action, reason, mode)
        if mode == "enforce":
            raise HTTPException(status_code=400, detail="请完成人机校验后重试")

    normalized = str(token or "").strip()
    if not normalized:
        reject("missing-token")
        return
    secret = get_str("TURNSTILE_SECRET_KEY", "").strip()
    if not secret:
        logger.error("Turnstile secret is not configured")
        if mode == "enforce":
            raise HTTPException(status_code=503, detail="人机校验尚未配置，请联系管理员")
        return
    try:
        result = await _siteverify(secret, normalized)
    except (httpx.HTTPError, ValueError) as error:
        # 只记录异常类型，避免第三方异常携带请求内容或密钥。
        logger.warning("Turnstile verification unavailable action=%s error_type=%s mode=%s", action, type(error).__name__, mode)
        if mode == "enforce" and get_bool("TURNSTILE_FAIL_CLOSED", False):
            raise HTTPException(status_code=503, detail="人机校验暂不可用，请稍后重试") from None
        return

    if result.get("success") is not True:
        reject("invalid-token")
        return
    if str(result.get("action") or "") != action:
        reject("action-mismatch")
        return
    allowed = {item.strip().lower().rstrip(".") for item in get_str("TURNSTILE_ALLOWED_HOSTNAMES", "").split(",") if item.strip()}
    hostname = str(result.get("hostname") or "").lower().rstrip(".")
    if allowed and hostname not in allowed:
        reject("hostname-mismatch")
