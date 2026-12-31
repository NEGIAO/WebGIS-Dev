# -*- coding: utf-8 -*-
# ─────────────────────────────────────────────────────────────────────────────
# 通用 AI 生图 API 适配引擎（OpenAI edits / chat / generations、Gemini、自定义表单）
# 安全：强制 HTTPS（仅获准回环例外）、全链路 SSRF 防护、≤48MB 响应 / ≤32MB 图片、Token 脱敏。
# ─────────────────────────────────────────────────────────────────────────────

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import re
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

import httpx
from PIL import Image

from config import get_bool, get_int
from core.log_sanitizer import sanitize_log_text
from core.net_guard import (
    SSRFBlockedError,
    build_ssrf_safe_transport,
    is_disallowed_host,
    is_loopback_host,
    resolve_public_ips,
    validate_outbound_url,
)

from .ai_generate_config import normalize_protocol

logger = logging.getLogger(__name__)

ALLOWED_PIL_FORMATS = ("PNG", "JPEG", "WEBP")
MAX_IMAGE_EDGE = 8192
MAX_IMAGE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE
MAX_UPSTREAM_RESPONSE_BYTES = 48 * 1024 * 1024
MAX_GENERATED_IMAGE_BYTES = 32 * 1024 * 1024
MAX_IMAGE_DOWNLOAD_REDIRECTS = 3
PREVIEW_MAX_EDGE = 768

_CHAT_MODEL_RE = re.compile(r"gemini|nano[-_\s]?banana|gpt-4o|flash[-_]?image", re.IGNORECASE)
_GEN_MODEL_RE = re.compile(r"seedream|flux|kolors|wanx", re.IGNORECASE)
_DATA_URI_RE = re.compile(r"data:(image/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)", re.IGNORECASE)
_MARKDOWN_IMG_URL_RE = re.compile(r"!\[[^\]]*\]\((https?://[^)\s]+)\)")
_BARE_URL_RE = re.compile(r"(https?://[^\s)\"'<>]+)")
_HTTP_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
_SAFE_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$")
_SAFE_GEMINI_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")
_SAFE_SIZE_RE = re.compile(r"^([1-9]\d{2,3})x([1-9]\d{2,3})$")


def validate_model_name(model: str, *, allow_slash: bool = True) -> str:
    """校验模型名不含路径穿越/查询符；Gemini URL 拼接场景禁用 `/` 防止越权。"""
    clean = str(model or "").strip()
    if not clean:
        return ""
    pattern = _SAFE_MODEL_RE if allow_slash else _SAFE_GEMINI_MODEL_RE
    if ".." in clean or "//" in clean or clean.endswith("/") or not pattern.fullmatch(clean):
        raise ValueError("模型名包含非法字符")
    return clean


def sanitize_platform_size(raw_size: Optional[str]) -> str:
    """校验平台模式下允许覆盖的输出尺寸（仅限 WxH，单边 256..4096）。"""
    clean = str(raw_size or "").strip().lower()
    if not clean:
        return ""
    m = _SAFE_SIZE_RE.fullmatch(clean)
    if not m:
        raise ValueError("输出尺寸格式无效（示例：1024x1024）")
    w, h = int(m.group(1)), int(m.group(2))
    if not (256 <= w <= 4096 and 256 <= h <= 4096):
        raise ValueError("输出尺寸单边须在 256..4096 像素之间")
    return f"{w}x{h}"


class AiImageUpstreamError(RuntimeError):
    """上游生图 API 调用失败（携带安全化 HTTP 状态码与业务错误码）。"""

    def __init__(
        self,
        message: str,
        *,
        status_code: int = 502,
        code: str = "GEOREF_AI_UPSTREAM_ERROR",
        upstream_status: Optional[int] = None,
    ) -> None:
        super().__init__(message)
        self.status_code = int(status_code)
        self.code = str(code)
        self.upstream_status = upstream_status


def _redact_token(text: str, api_token: str) -> str:
    cleaned = str(text or "")
    token = str(api_token or "").strip()
    if token and token in cleaned:
        cleaned = cleaned.replace(token, "***")
    return sanitize_log_text(cleaned)


def _get_timeout_seconds() -> int:
    return get_int("GEOREF_AI_GENERATE_TIMEOUT_SECONDS", 360, minimum=15, maximum=900)


def _allow_insecure_loopback() -> bool:
    return get_bool("AGENT_ALLOW_INSECURE_BASE_URL")


def validate_ai_generate_url(
    raw_url: str,
    *,
    allow_insecure_loopback: Optional[bool] = None,
) -> Tuple[str, bool]:
    """校验生图 API URL 并返回 `(规范化URL, 是否为获准回环HTTP)`。"""
    allow_loopback = _allow_insecure_loopback() if allow_insecure_loopback is None else allow_insecure_loopback
    candidate = str(raw_url or "").strip()
    if not candidate:
        raise ValueError("生图 API URL 不能为空")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in candidate):
        raise ValueError("生图 API URL 含非法控制字符")

    try:
        parts = urlsplit(candidate)
    except ValueError as exc:
        raise ValueError("生图 API URL 格式无效") from exc

    scheme = (parts.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise ValueError("生图 API URL 仅支持 https:// 协议（本机调试除外）")
    if "\\" in (parts.netloc or ""):
        raise ValueError("生图 API URL 主机部分非法")
    hostname = parts.hostname or ""
    if not hostname:
        raise ValueError("生图 API URL 缺少主机名")
    try:
        _ = parts.port
    except ValueError as exc:
        raise ValueError("生图 API URL 端口无效") from exc

    loopback_ok = scheme == "http" and allow_loopback and is_loopback_host(hostname)
    if scheme == "http" and not loopback_ok:
        raise ValueError("生图 API URL 必须使用 https://（明文 http 会在链路上暴露 Token）")

    normalized = urlunsplit((scheme, parts.netloc, parts.path, parts.query, ""))
    if loopback_ok:
        return normalized, True

    if is_disallowed_host(hostname):
        raise ValueError("生图 API URL 指向内网、回环或保留地址，已拒绝")
    try:
        resolve_public_ips(hostname)
    except SSRFBlockedError as exc:
        raise ValueError(f"生图 API URL 未通过安全校验：{exc}") from exc
    return normalized, False


async def validate_ai_generate_url_async(
    raw_url: str,
    *,
    allow_insecure_loopback: Optional[bool] = None,
) -> Tuple[str, bool]:
    return await asyncio.to_thread(
        validate_ai_generate_url,
        raw_url,
        allow_insecure_loopback=allow_insecure_loopback,
    )


def _append_path(base_url: str, suffix: str) -> str:
    parts = urlsplit(base_url)
    path = parts.path.rstrip("/") + suffix
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, ""))


def detect_protocol_and_endpoint(
    raw_url: str,
    protocol: str = "auto",
    model: str = "",
) -> Tuple[str, str]:
    """根据用户填写的 URL、协议选项和模型名推断实际协议与目标端点。"""
    norm_protocol = normalize_protocol(protocol)
    url = str(raw_url or "").strip()
    clean_model = validate_model_name(model)
    parts = urlsplit(url)
    path_lower = parts.path.rstrip("/").lower()
    host_lower = (parts.hostname or "").lower()

    if norm_protocol != "auto":
        if norm_protocol == "openai_edits":
            return "openai_edits", _append_path(url, "/images/edits") if path_lower.endswith("/v1") else url
        if norm_protocol == "openai_chat":
            return "openai_chat", _append_path(url, "/chat/completions") if path_lower.endswith("/v1") else url
        if norm_protocol == "openai_generations":
            return "openai_generations", _append_path(url, "/images/generations") if path_lower.endswith(("/v1", "/v3")) else url
        if norm_protocol == "gemini":
            if ":generatecontent" in path_lower:
                return "gemini", url
            if not clean_model:
                raise ValueError("Gemini 协议在未填写完整 :generateContent URL 时必须提供模型名")
            gemini_model = validate_model_name(clean_model, allow_slash=False)
            return "gemini", _append_path(url, f"/models/{quote(gemini_model, safe='-._')}:generateContent")
        return "generic_multipart", url

    # auto 自动识别
    if ":generatecontent" in path_lower or host_lower == "generativelanguage.googleapis.com":
        if ":generatecontent" in path_lower:
            return "gemini", url
        if not clean_model:
            raise ValueError("使用 Gemini API 基址时请填写模型名（或提供完整 :generateContent URL）")
        gemini_model = validate_model_name(clean_model, allow_slash=False)
        return "gemini", _append_path(url, f"/models/{quote(gemini_model, safe='-._')}:generateContent")

    if path_lower.endswith(("/images/edits", "/image/edits")):
        return "openai_edits", url
    if path_lower.endswith(("/images/generations", "/image/generations")):
        return "openai_generations", url
    if path_lower.endswith("/chat/completions"):
        return "openai_chat", url
    if path_lower.endswith("/v1"):
        if clean_model and _CHAT_MODEL_RE.search(clean_model):
            return "openai_chat", _append_path(url, "/chat/completions")
        if clean_model and _GEN_MODEL_RE.search(clean_model):
            return "openai_generations", _append_path(url, "/images/generations")
        return "openai_edits", _append_path(url, "/images/edits")

    return "openai_edits", url


def _detect_image_mime(data: bytes) -> Optional[str]:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _deep_merge_dict(target: Dict[str, Any], override: Dict[str, Any]) -> Dict[str, Any]:
    merged = dict(target)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge_dict(merged[key], value)
        else:
            merged[key] = value
    return merged


def build_upstream_request(
    *,
    protocol: str,
    endpoint: str,
    api_token: str,
    ref_bytes: bytes,
    ref_filename: str,
    ref_mime: str,
    prompt: str,
    model: str = "",
    size: str = "",
    extra_body: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """构建 httpx.stream('POST', ...) 所需的请求参数字典。"""
    extras = dict(extra_body or {})
    clean_token = str(api_token or "").strip()
    clean_model = validate_model_name(model)
    clean_size = str(size or "").strip()
    clean_prompt = str(prompt or "").strip()
    b64_ref = base64.b64encode(ref_bytes).decode("ascii")
    data_uri = f"data:{ref_mime};base64,{b64_ref}"

    if protocol in {"openai_edits", "generic_multipart"}:
        headers = {"Authorization": f"Bearer {clean_token}"}
        form_data: Dict[str, str] = {}
        for key, value in extras.items():
            if isinstance(value, (dict, list)):
                form_data[str(key)] = json.dumps(value, ensure_ascii=False)
            elif value is not None:
                form_data[str(key)] = str(value)
        if protocol == "openai_edits":
            form_data.setdefault("n", "1")
        form_data["prompt"] = clean_prompt
        if clean_model:
            form_data["model"] = clean_model
        if clean_size:
            form_data["size"] = clean_size
        safe_name = re.sub(r'["\'\\\r\n]', "_", str(ref_filename or "").replace("\\", "/").rsplit("/", 1)[-1]).strip() or "reference.png"
        return {
            "url": endpoint,
            "headers": headers,
            "files": {"image": (safe_name[:120], ref_bytes, ref_mime)},
            "data": form_data,
        }

    if protocol == "openai_chat":
        if not clean_model:
            raise ValueError("OpenAI 兼容 chat/completions 协议必须填写模型名")
        headers = {"Authorization": f"Bearer {clean_token}", "Content-Type": "application/json"}
        body: Dict[str, Any] = {
            "model": clean_model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": clean_prompt},
                        {"type": "image_url", "image_url": {"url": data_uri}},
                    ],
                }
            ],
            "stream": False,
        }
        return {
            "url": endpoint,
            "headers": headers,
            "json": _deep_merge_dict(body, extras),
        }

    if protocol == "openai_generations":
        headers = {"Authorization": f"Bearer {clean_token}", "Content-Type": "application/json"}
        body = {
            "prompt": clean_prompt,
            "image": data_uri,
            "response_format": "b64_json",
        }
        if clean_model:
            body["model"] = clean_model
        if clean_size:
            body["size"] = clean_size
        return {
            "url": endpoint,
            "headers": headers,
            "json": _deep_merge_dict(body, extras),
        }

    if protocol == "gemini":
        host_lower = (urlsplit(endpoint).hostname or "").lower()
        if host_lower == "generativelanguage.googleapis.com" or clean_token.startswith("AIza"):
            headers = {"x-goog-api-key": clean_token, "Content-Type": "application/json"}
        else:
            headers = {
                "x-goog-api-key": clean_token,
                "Authorization": f"Bearer {clean_token}",
                "Content-Type": "application/json",
            }
        body = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"text": clean_prompt},
                        {"inline_data": {"mime_type": ref_mime, "data": b64_ref}},
                    ],
                }
            ],
            "generationConfig": {"responseModalities": ["IMAGE", "TEXT"]},
        }
        return {
            "url": endpoint,
            "headers": headers,
            "json": _deep_merge_dict(body, extras),
        }

    raise ValueError(f"不支持的生图协议：{protocol}")


def _decode_b64_image(raw_b64: str) -> Optional[bytes]:
    text = str(raw_b64 or "").strip()
    if not text:
        return None
    if text.startswith("data:"):
        match = _DATA_URI_RE.search(text)
        if not match:
            return None
        text = match.group(2)
    compact = re.sub(r"\s+", "", text)
    if len(compact) < 32:
        return None
    try:
        decoded = base64.b64decode(compact, validate=False)
    except Exception:
        return None
    return decoded if _detect_image_mime(decoded) else None


def _extract_from_string(text: str) -> Tuple[Optional[bytes], Optional[str]]:
    raw = str(text or "").strip()
    if not raw:
        return None, None
    data_match = _DATA_URI_RE.search(raw)
    if data_match:
        decoded = _decode_b64_image(data_match.group(2))
        if decoded:
            return decoded, None
    md_match = _MARKDOWN_IMG_URL_RE.search(raw)
    if md_match:
        return None, md_match.group(1)
    if raw.startswith(("http://", "https://")) and " " not in raw:
        return None, raw
    url_match = _BARE_URL_RE.search(raw)
    if url_match:
        candidate = url_match.group(1).rstrip(".,;:")
        return None, candidate
    return None, None


def _inspect_image_value(value: Any) -> Tuple[Optional[bytes], Optional[str]]:
    if isinstance(value, str):
        stripped = value.strip()
        decoded = _decode_b64_image(stripped)
        if decoded:
            return decoded, None
        return _extract_from_string(stripped)
    if isinstance(value, dict):
        for key in ("b64_json", "image_base64", "data"):
            val = value.get(key)
            if isinstance(val, str):
                decoded = _decode_b64_image(val)
                if decoded:
                    return decoded, None
        for key in ("image_url", "url"):
            val = value.get(key)
            if isinstance(val, dict):
                nested = val.get("url")
                if isinstance(nested, str):
                    res = _extract_from_string(nested)
                    if res[0] or res[1]:
                        return res
            elif isinstance(val, str):
                res = _extract_from_string(val)
                if res[0] or res[1]:
                    return res
    return None, None


def extract_image_candidate_from_json(payload: Any) -> Tuple[Optional[bytes], Optional[str], str]:
    """从各类生图 API JSON 响应中提取 `(图片字节, 图片URL, 文本说明)`。"""
    notes: List[str] = []

    if not isinstance(payload, dict):
        return None, None, ""

    def _add_note(text: Any) -> None:
        if isinstance(text, str):
            clean = text.strip()
            if clean and len(" ".join(notes)) < 300:
                notes.append(clean[:300])

    # 1. Gemini candidates[*].content.parts[*]
    candidates = payload.get("candidates")
    if isinstance(candidates, list):
        for cand in candidates:
            if not isinstance(cand, dict):
                continue
            parts = (cand.get("content") or {}).get("parts") if isinstance(cand.get("content"), dict) else None
            if not isinstance(parts, list):
                continue
            for part in parts:
                if not isinstance(part, dict):
                    continue
                if isinstance(part.get("text"), str):
                    _add_note(part["text"])
                inline = part.get("inlineData") or part.get("inline_data")
                if isinstance(inline, dict) and isinstance(inline.get("data"), str):
                    decoded = _decode_b64_image(inline["data"])
                    if decoded:
                        return decoded, None, " ".join(notes)[:300]

    # 2. OpenAI images data[0]
    data_list = payload.get("data")
    if isinstance(data_list, list):
        for item in data_list:
            if isinstance(item, dict) and isinstance(item.get("revised_prompt"), str):
                _add_note(item["revised_prompt"])
            img_bytes, img_url = _inspect_image_value(item)
            if img_bytes or img_url:
                return img_bytes, img_url, " ".join(notes)[:300]

    # 3. OpenAI chat choices[0].message
    choices = payload.get("choices")
    if isinstance(choices, list):
        for choice in choices:
            if not isinstance(choice, dict):
                continue
            message = choice.get("message")
            if not isinstance(message, dict):
                continue
            images_field = message.get("images")
            if isinstance(images_field, list):
                for item in images_field:
                    img_bytes, img_url = _inspect_image_value(item)
                    if img_bytes or img_url:
                        content = message.get("content")
                        if isinstance(content, str):
                            _add_note(content)
                        return img_bytes, img_url, " ".join(notes)[:300]
            content = message.get("content")
            if isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and isinstance(part.get("text"), str):
                        _add_note(part["text"])
                        img_bytes, img_url = _extract_from_string(part["text"])
                        if img_bytes or img_url:
                            return img_bytes, img_url, " ".join(notes)[:300]
                    img_bytes, img_url = _inspect_image_value(part)
                    if img_bytes or img_url:
                        return img_bytes, img_url, " ".join(notes)[:300]
            elif isinstance(content, str):
                _add_note(content)
                img_bytes, img_url = _extract_from_string(content)
                if img_bytes or img_url:
                    return img_bytes, img_url, " ".join(notes)[:300]

    # 4. 通用顶层 / output / result 字段
    for key in ("image_base64", "b64_json", "image"):
        if key in payload:
            img_bytes, img_url = _inspect_image_value(payload[key])
            if img_bytes or img_url:
                return img_bytes, img_url, " ".join(notes)[:300]

    images_top = payload.get("images")
    if isinstance(images_top, list) and images_top:
        img_bytes, img_url = _inspect_image_value(images_top[0])
        if img_bytes or img_url:
            return img_bytes, img_url, " ".join(notes)[:300]

    for container_key in ("output", "result"):
        container = payload.get(container_key)
        if isinstance(container, dict):
            for key in ("image_base64", "b64_json", "image_url", "url", "image"):
                if key in container:
                    img_bytes, img_url = _inspect_image_value(container[key])
                    if img_bytes or img_url:
                        return img_bytes, img_url, " ".join(notes)[:300]

    if isinstance(payload.get("url"), str):
        img_bytes, img_url = _extract_from_string(payload["url"])
        if img_bytes or img_url:
            return img_bytes, img_url, " ".join(notes)[:300]

    return None, None, " ".join(notes)[:300]


async def _read_stream_capped(response: httpx.Response, limit: int, err_msg: str) -> bytes:
    declared = response.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise AiImageUpstreamError(err_msg, status_code=502, code="GEOREF_AI_RESPONSE_TOO_LARGE")
    chunks: List[bytes] = []
    total = 0
    async for chunk in response.aiter_bytes():
        total += len(chunk)
        if total > limit:
            raise AiImageUpstreamError(err_msg, status_code=502, code="GEOREF_AI_RESPONSE_TOO_LARGE")
        chunks.append(chunk)
    return b"".join(chunks)


async def _download_image_url_safe(
    url: str,
    *,
    allow_loopback: bool,
    timeout_seconds: int,
    api_token: str,
) -> bytes:
    current_url = str(url or "").strip()
    _ = allow_loopback  # 上游返回的图片 URL 始终强制公网 SSRF 校验，绝不继承回环放行开关
    transport = build_ssrf_safe_transport(allow_private_hosts=False)
    timeout = httpx.Timeout(min(timeout_seconds, 240), connect=30.0)
    try:
        async with httpx.AsyncClient(
            transport=transport,
            follow_redirects=False,
            timeout=timeout,
        ) as client:
            for _hop in range(MAX_IMAGE_DOWNLOAD_REDIRECTS + 1):
                try:
                    safe_url, _ips = await asyncio.to_thread(
                        validate_outbound_url,
                        current_url,
                        allow_private_hosts=False,
                    )
                except SSRFBlockedError as exc:
                    raise AiImageUpstreamError(
                        f"上游返回的图片地址未通过安全校验：{_redact_token(str(exc), api_token)}",
                        status_code=502,
                        code="GEOREF_AI_IMAGE_URL_BLOCKED",
                    ) from exc

                async with client.stream("GET", safe_url) as resp:
                    if resp.status_code in _HTTP_REDIRECT_CODES:
                        location = resp.headers.get("location") or ""
                        if not location:
                            raise AiImageUpstreamError(
                                "上游图片地址重定向缺少 Location 头",
                                status_code=502,
                                code="GEOREF_AI_IMAGE_DOWNLOAD_FAILED",
                            )
                        current_url = urljoin(safe_url, location)
                        continue
                    if resp.status_code >= 400:
                        raise AiImageUpstreamError(
                            f"下载上游生成图片失败（HTTP {resp.status_code}）",
                            status_code=502,
                            code="GEOREF_AI_IMAGE_DOWNLOAD_FAILED",
                            upstream_status=resp.status_code,
                        )
                    return await _read_stream_capped(
                        resp,
                        MAX_GENERATED_IMAGE_BYTES,
                        "上游生成图片超过 32 MB 上限",
                    )
    except AiImageUpstreamError:
        raise
    except httpx.TimeoutException as exc:
        raise AiImageUpstreamError(
            "下载上游生成图片超时，请稍后重试",
            status_code=504,
            code="GEOREF_AI_TIMEOUT",
        ) from exc
    except Exception as exc:
        logger.warning("下载上游生成图片异常：%s", _redact_token(str(exc), api_token))
        raise AiImageUpstreamError(
            "下载上游生成图片失败，请确认 API 返回的地址公网可达",
            status_code=502,
            code="GEOREF_AI_IMAGE_DOWNLOAD_FAILED",
        ) from exc

    raise AiImageUpstreamError(
        "上游图片地址重定向次数超过上限",
        status_code=502,
        code="GEOREF_AI_IMAGE_DOWNLOAD_FAILED",
    )


def _validate_and_build_preview(image_bytes: bytes) -> Dict[str, Any]:
    mime = _detect_image_mime(image_bytes)
    if not mime:
        raise AiImageUpstreamError(
            "上游返回的数据不是有效的 PNG / JPEG / WebP 图片",
            status_code=502,
            code="GEOREF_AI_INVALID_IMAGE",
        )

    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    try:
        with Image.open(io.BytesIO(image_bytes), formats=ALLOWED_PIL_FORMATS) as img:
            width, height = img.size
            if width <= 0 or height <= 0 or width > MAX_IMAGE_EDGE or height > MAX_IMAGE_EDGE:
                raise AiImageUpstreamError(
                    f"上游生成图片尺寸超出 {MAX_IMAGE_EDGE}px 上限",
                    status_code=502,
                    code="GEOREF_AI_INVALID_IMAGE",
                )
            has_alpha = img.mode in {"RGBA", "LA"} or (img.mode == "P" and "transparency" in img.info)
            img.load()
            if max(width, height) > PREVIEW_MAX_EDGE:
                img.thumbnail((PREVIEW_MAX_EDGE, PREVIEW_MAX_EDGE), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            if has_alpha:
                img.convert("RGBA").save(buf, format="PNG", optimize=True)
                preview_mime = "image/png"
            else:
                img.convert("RGB").save(buf, format="JPEG", quality=88, optimize=True)
                preview_mime = "image/jpeg"
            preview_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            return {
                "width": int(width),
                "height": int(height),
                "mime_type": mime,
                "size_bytes": len(image_bytes),
                "preview_data_url": f"data:{preview_mime};base64,{preview_b64}",
            }
    except AiImageUpstreamError:
        raise
    except Image.DecompressionBombError as exc:
        raise AiImageUpstreamError(
            "上游生成图片像素量超出安全上限",
            status_code=502,
            code="GEOREF_AI_INVALID_IMAGE",
        ) from exc
    except Exception as exc:
        logger.warning("校验上游生成图片失败：%s", sanitize_log_text(exc))
        raise AiImageUpstreamError(
            "无法解码上游返回的生成图片",
            status_code=502,
            code="GEOREF_AI_INVALID_IMAGE",
        ) from exc


def _extract_error_message(body_bytes: bytes, status_code: int, api_token: str) -> str:
    snippet = ""
    try:
        parsed = json.loads(body_bytes.decode("utf-8", errors="replace"))
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                snippet = str(err.get("message") or err.get("code") or "")
            elif isinstance(err, str):
                snippet = err
            elif isinstance(parsed.get("message"), str):
                snippet = parsed["message"]
            elif isinstance(parsed.get("detail"), str):
                snippet = parsed["detail"]
    except Exception:
        snippet = body_bytes[:300].decode("utf-8", errors="replace")
    safe_snippet = _redact_token(snippet, api_token).strip()[:240]
    if safe_snippet:
        return f"生图 API 返回错误（HTTP {status_code}）：{safe_snippet}"
    return f"生图 API 返回错误（HTTP {status_code}）"


async def generate_image_via_api(
    *,
    api_url: str,
    api_token: str,
    ref_bytes: bytes,
    ref_filename: str,
    prompt: str,
    model: str = "",
    protocol: str = "auto",
    size: str = "",
    extra_body: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """调用外部通用生图 API 并返回校验后的生成图字节、协议与预览数据。"""
    clean_token = str(api_token or "").strip()
    if not clean_token:
        raise ValueError("API Token 不能为空")
    ref_mime = _detect_image_mime(ref_bytes)
    if not ref_mime:
        raise ValueError("参照图仅支持 PNG / JPEG / WebP 格式")

    normalized_url, allow_loopback = await validate_ai_generate_url_async(api_url)
    resolved_protocol, endpoint = detect_protocol_and_endpoint(normalized_url, protocol, model)
    req_kwargs = build_upstream_request(
        protocol=resolved_protocol,
        endpoint=endpoint,
        api_token=clean_token,
        ref_bytes=ref_bytes,
        ref_filename=ref_filename,
        ref_mime=ref_mime,
        prompt=prompt,
        model=model,
        size=size,
        extra_body=extra_body,
    )

    timeout_seconds = _get_timeout_seconds()
    transport = build_ssrf_safe_transport(allow_private_hosts=allow_loopback)
    timeout = httpx.Timeout(timeout_seconds, connect=30.0)
    try:
        async with httpx.AsyncClient(
            transport=transport,
            follow_redirects=False,
            timeout=timeout,
        ) as client:
            async with client.stream("POST", **req_kwargs) as resp:
                raw_body = await _read_stream_capped(
                    resp,
                    MAX_UPSTREAM_RESPONSE_BYTES,
                    "生图 API 响应体超过 48 MB 上限",
                )
                status_code = resp.status_code
                content_type = str(resp.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    except AiImageUpstreamError:
        raise
    except httpx.TimeoutException as exc:
        raise AiImageUpstreamError(
            f"生图 API 请求超时（{timeout_seconds}s），请稍后重试或切换模型",
            status_code=504,
            code="GEOREF_AI_TIMEOUT",
        ) from exc
    except Exception as exc:
        logger.warning("调用生图 API 失败：%s", _redact_token(str(exc), clean_token))
        raise AiImageUpstreamError(
            "无法连接生图 API，请检查 API URL 与网络可达性",
            status_code=502,
            code="GEOREF_AI_UNREACHABLE",
        ) from exc

    if status_code in _HTTP_REDIRECT_CODES:
        raise AiImageUpstreamError(
            "生图 API 返回重定向响应，请填写最终接口地址",
            status_code=502,
            code="GEOREF_AI_REDIRECT_REJECTED",
            upstream_status=status_code,
        )

    if status_code >= 400:
        mapped = 429 if status_code == 429 else 502
        raise AiImageUpstreamError(
            _extract_error_message(raw_body, status_code, clean_token),
            status_code=mapped,
            code="GEOREF_AI_UPSTREAM_ERROR",
            upstream_status=status_code,
        )

    text_note = ""
    img_bytes: Optional[bytes] = None
    img_url: Optional[str] = None

    if content_type.startswith("image/") or _detect_image_mime(raw_body):
        img_bytes = raw_body
    else:
        def _parse_and_extract(data: bytes) -> Tuple[Optional[bytes], Optional[str], str]:
            payload = json.loads(data.decode("utf-8"))
            return extract_image_candidate_from_json(payload)

        try:
            img_bytes, img_url, text_note = await asyncio.to_thread(_parse_and_extract, raw_body)
        except Exception as exc:
            raise AiImageUpstreamError(
                "生图 API 返回了非 JSON 且非图片的内容，请检查 API URL 与协议选择",
                status_code=502,
                code="GEOREF_AI_UNEXPECTED_RESPONSE",
            ) from exc

    if img_bytes is None and img_url:
        img_bytes = await _download_image_url_safe(
            img_url,
            allow_loopback=False,
            timeout_seconds=timeout_seconds,
            api_token=clean_token,
        )

    if img_bytes is None:
        hint = f"（上游返回文本：{_redact_token(text_note, clean_token)[:120]}）" if text_note else ""
        raise AiImageUpstreamError(
            f"生图 API 未返回有效图片，请确认该模型支持图生图并检查协议设置{hint}",
            status_code=502,
            code="GEOREF_AI_NO_IMAGE",
        )

    if len(img_bytes) > MAX_GENERATED_IMAGE_BYTES:
        raise AiImageUpstreamError(
            "上游生成图片超过 32 MB 上限",
            status_code=502,
            code="GEOREF_AI_RESPONSE_TOO_LARGE",
        )

    info = await asyncio.to_thread(_validate_and_build_preview, img_bytes)
    return {
        "image_bytes": img_bytes,
        "protocol_used": resolved_protocol,
        "text_note": _redact_token(text_note, clean_token)[:300],
        **info,
    }
