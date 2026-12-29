"""邮箱头像自动解析工具。

支持两条免鉴权路径：
1. 纯数字 QQ 邮箱（5–11 位数字 + @qq.com）：确定性生成 qlogo 头像地址，零网络延迟；
2. 通用邮箱（Gravatar 生态）：以规范化小写邮箱的 SHA-256 构造 `d=404` 地址，
   仅当短超时 `HEAD` 探测确认返回 HTTP 200 且 `Content-Type: image/*` 时才采用，
   并配备有界 TTL 内存缓存（键为 SHA-256 摘要，不存明文邮箱）。
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict
import hashlib
import logging
import re
import threading
import time
from typing import Optional
from urllib.parse import urlsplit

import httpx

from core.log_sanitizer import sanitize_log_text
from .constants import _normalize_email

logger = logging.getLogger(__name__)

QQ_UIN_PATTERN = re.compile(r"^[1-9]\d{4,10}$")
QQ_AVATAR_URL_TEMPLATE = "https://q1.qlogo.cn/g?b=qq&nk={qq}&s=640"
GRAVATAR_AVATAR_URL_TEMPLATE = "https://www.gravatar.com/avatar/{digest}?s={size}&d=404"
GRAVATAR_PROBE_TIMEOUT_SECONDS = 2.0
GRAVATAR_CACHE_HIT_TTL_SECONDS = 24 * 3600.0
GRAVATAR_CACHE_MISS_TTL_SECONDS = 3600.0
GRAVATAR_CACHE_ERROR_TTL_SECONDS = 300.0
GRAVATAR_CACHE_MAX_ENTRIES = 512

_GITHUB_AVATAR_HOST_PATTERN = re.compile(r"^avatars\d*\.githubusercontent\.com$")
_GRAVATAR_AVATAR_HOSTS = frozenset({"www.gravatar.com", "gravatar.com", "secure.gravatar.com"})

_SKIP_PROBE_DOMAINS = frozenset({
    "example.com",
    "example.org",
    "example.net",
    "localhost",
    "invalid",
    "test",
})
_SKIP_PROBE_SUFFIXES = (".example", ".test", ".localhost", ".invalid")

_gravatar_cache_lock = threading.Lock()
_gravatar_probe_cache: OrderedDict[str, tuple[str, float]] = OrderedDict()


def clear_gravatar_probe_cache() -> None:
    """清空 Gravatar 探测结果缓存（供单测隔离使用）。"""
    with _gravatar_cache_lock:
        _gravatar_probe_cache.clear()


def _get_cached_gravatar_probe(cache_key: str) -> tuple[bool, str]:
    """读取缓存中的 Gravatar 探测结果；返回 `(hit, url)`。"""
    now = time.monotonic()
    with _gravatar_cache_lock:
        entry = _gravatar_probe_cache.get(cache_key)
        if entry is None:
            return False, ""
        url, expires_at = entry
        if expires_at <= now:
            _gravatar_probe_cache.pop(cache_key, None)
            return False, ""
        _gravatar_probe_cache.move_to_end(cache_key)
        return True, url


def _set_cached_gravatar_probe(cache_key: str, url: str, ttl_seconds: float) -> None:
    """写入有界 LRU TTL 缓存。"""
    expires_at = time.monotonic() + max(1.0, float(ttl_seconds))
    with _gravatar_cache_lock:
        _gravatar_probe_cache[cache_key] = (url, expires_at)
        _gravatar_probe_cache.move_to_end(cache_key)
        while len(_gravatar_probe_cache) > GRAVATAR_CACHE_MAX_ENTRIES:
            _gravatar_probe_cache.popitem(last=False)


def _should_skip_probe_domain(domain: str) -> bool:
    """判断是否为保留/测试域名；这类域名跳过外部网络探测，避免单测等待 DNS/超时。"""
    normalized_domain = str(domain or "").strip().lower()
    if not normalized_domain:
        return True
    if normalized_domain in _SKIP_PROBE_DOMAINS:
        return True
    return normalized_domain.endswith(_SKIP_PROBE_SUFFIXES)


def is_github_avatar_url(raw_url: Optional[str]) -> bool:
    """判断是否为 GitHub 头像 CDN 地址（精确匹配 avatars*.githubusercontent.com）。"""
    value = str(raw_url or "").strip()
    if not value:
        return False
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    hostname = str(parsed.hostname or "").strip().lower()
    return bool(_GITHUB_AVATAR_HOST_PATTERN.fullmatch(hostname))


def is_gravatar_avatar_url(raw_url: Optional[str]) -> bool:
    """判断是否为官方 Gravatar 头像地址。"""
    value = str(raw_url or "").strip()
    if not value:
        return False
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    hostname = str(parsed.hostname or "").strip().lower()
    return hostname in _GRAVATAR_AVATAR_HOSTS and parsed.path.startswith("/avatar/")


def derive_email_avatar_url(email: Optional[str]) -> str:
    """纯同步、零网络地从邮箱派生确定性头像 URL。

    目前仅纯数字 QQ 邮箱（5–11 位无前导零数字 @qq.com）具备免鉴权确定性直链。
    非数字别名、vip.qq.com、foxmail.com 及其他邮箱一律返回空串。
    """
    normalized = _normalize_email(email)
    if not normalized or "@" not in normalized:
        return ""
    local_part, domain = normalized.split("@", 1)
    if domain == "qq.com" and QQ_UIN_PATTERN.fullmatch(local_part):
        return QQ_AVATAR_URL_TEMPLATE.format(qq=local_part)
    return ""


def build_gravatar_avatar_url(email: Optional[str], size: int = 200) -> str:
    """按 Gravatar SHA-256 规范构造带 `d=404` 参数的头像 URL。"""
    normalized = _normalize_email(email)
    if not normalized:
        return ""
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()
    resolved_size = max(32, min(640, int(size)))
    return GRAVATAR_AVATAR_URL_TEMPLATE.format(digest=digest, size=resolved_size)


_REAL_ASYNC_CLIENT_CLS = httpx.AsyncClient
_gravatar_client: httpx.AsyncClient | None = None
_gravatar_client_loop: asyncio.AbstractEventLoop | None = None


def _get_gravatar_client() -> httpx.AsyncClient:
    """复用 Gravatar 探测连接池（绑定当前事件循环，跨循环或关闭时重建）。"""
    global _gravatar_client, _gravatar_client_loop
    loop = asyncio.get_running_loop()
    if (
        _gravatar_client is None
        or _gravatar_client.is_closed
        or _gravatar_client_loop is not loop
        or _gravatar_client_loop.is_closed()
    ):
        _gravatar_client = httpx.AsyncClient(
            timeout=GRAVATAR_PROBE_TIMEOUT_SECONDS,
            follow_redirects=True,
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
        )
        _gravatar_client_loop = loop
    return _gravatar_client


async def close_gravatar_client() -> None:
    """关闭 Gravatar 探测连接池（应用关闭时调用）。"""
    global _gravatar_client, _gravatar_client_loop
    client, loop = _gravatar_client, _gravatar_client_loop
    _gravatar_client = None
    _gravatar_client_loop = None
    if client is not None and not client.is_closed:
        current_loop = asyncio.get_running_loop()
        if loop is current_loop and not loop.is_closed():
            await client.aclose()


def peek_cached_gravatar_avatar_url(email: Optional[str], *, size: int = 200) -> tuple[bool, str]:
    """纯内存查询 Gravatar 探测缓存（零网络 IO）；跳过域名或命中返回 `(True, url)`，冷未命中返回 `(False, '')`。"""
    normalized = _normalize_email(email)
    if not normalized or "@" not in normalized:
        return True, ""
    _, domain = normalized.split("@", 1)
    if _should_skip_probe_domain(domain):
        return True, ""
    resolved_size = max(32, min(640, int(size)))
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()
    cache_key = f"{digest}:{resolved_size}"
    return _get_cached_gravatar_probe(cache_key)


async def probe_gravatar_avatar_url(
    email: Optional[str],
    *,
    size: int = 200,
    timeout: float = GRAVATAR_PROBE_TIMEOUT_SECONDS,
    use_cache: bool = True,
) -> str:
    """短超时 `HEAD` 探测 Gravatar 是否确实配置了头像。

    仅当响应为 HTTP 200 且 `Content-Type` 以 `image/` 开头时返回 URL；
    保留测试域名、404、非图片响应或任何网络异常均静默返回空串。
    结果按 SHA-256 摘要缓存在进程内有界 TTL 表中（命中 24h / 404 1h / 网络异常 5m）。
    """
    normalized = _normalize_email(email)
    if not normalized or "@" not in normalized:
        return ""
    _, domain = normalized.split("@", 1)
    if _should_skip_probe_domain(domain):
        return ""

    resolved_size = max(32, min(640, int(size)))
    # codeql[py/weak-sensitive-data-hashing] Gravatar 官方协议要求使用规范化邮箱的 SHA-256 摘要，非口令存储
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()
    cache_key = f"{digest}:{resolved_size}"
    if use_cache:
        cache_hit, cached_url = _get_cached_gravatar_probe(cache_key)
        if cache_hit:
            return cached_url

    url = GRAVATAR_AVATAR_URL_TEMPLATE.format(digest=digest, size=resolved_size)
    try:
        if httpx.AsyncClient is _REAL_ASYNC_CLIENT_CLS:
            client = _get_gravatar_client()
            response = await client.head(url, headers={"Accept": "image/*"}, timeout=timeout)
        else:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                response = await client.head(url, headers={"Accept": "image/*"})
        content_type = str(response.headers.get("content-type") or "").strip().lower()
        if response.status_code == 200 and content_type.startswith("image/"):
            _set_cached_gravatar_probe(cache_key, url, GRAVATAR_CACHE_HIT_TTL_SECONDS)
            return url
        _set_cached_gravatar_probe(cache_key, "", GRAVATAR_CACHE_MISS_TTL_SECONDS)
    except (httpx.HTTPError, OSError, ValueError) as exc:
        logger.debug(
            "Gravatar probe skipped/failed for domain=%s: %s",
            sanitize_log_text(domain),
            sanitize_log_text(exc),
        )
        _set_cached_gravatar_probe(cache_key, "", GRAVATAR_CACHE_ERROR_TTL_SECONDS)
    return ""


async def resolve_email_avatar_url_async(
    email: Optional[str],
    *,
    probe_gravatar: bool = True,
    timeout: float = GRAVATAR_PROBE_TIMEOUT_SECONDS,
    use_cache: bool = True,
) -> str:
    """综合解析邮箱头像 URL：优先纯数字 QQ 直链（零网络），否则可选探测 Gravatar。"""
    deterministic = derive_email_avatar_url(email)
    if deterministic:
        return deterministic
    if probe_gravatar:
        return await probe_gravatar_avatar_url(email, timeout=timeout, use_cache=use_cache)
    return ""
