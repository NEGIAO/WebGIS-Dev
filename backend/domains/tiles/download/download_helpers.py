"""下载任务纯校验、坐标转换、估算、TTL 与文件名辅助函数（从 download.py 拆分）。"""

from __future__ import annotations

import asyncio
import logging
import math
import re
from datetime import datetime, timedelta, timezone
from typing import List, Optional
from urllib.parse import urlparse

from fastapi import HTTPException

from api.auth.system_config import _get_system_config_value_sync
from config import get_bool, get_int
from ..infra.net_guard import is_disallowed_host, resolve_host_has_private_ip
from .download_task import DownloadTask
from .tile_engine import (
    MAX_CONCURRENCY,
    MAX_LATITUDE,
    MAX_ZOOM,
    WEB_MERCATOR_EXTENT,
    bbox4326_to_tile_range,
    resolution_to_zoom,
)

logger = logging.getLogger(__name__)
_BEIJING_TZ = timezone(timedelta(hours=8))

DEFAULT_TASK_TTL_MINUTES = get_int("DOWNLOAD_TASK_TTL_MINUTES", 30, minimum=1, maximum=24 * 60)
_DOWNLOAD_ALLOW_PRIVATE_HOSTS = get_bool("DOWNLOAD_ALLOW_PRIVATE_HOSTS", False)


def _format_file_size(size_bytes: int) -> str:
    """将字节数转换为可读的文件大小格式（B/KB/MB/GB/TB）。"""
    size = float(size_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024:
            return f"{size:.2f} {unit}" if unit != "B" else f"{int(size)} {unit}"
        size /= 1024
    return f"{size:.2f} TB"


async def _validate_tile_template_async(template: str) -> None:
    """异步入口：DNS 复判 getaddrinfo 为阻塞调用，卸载到线程池。"""
    return await asyncio.to_thread(_validate_tile_template, template)


def _validate_tile_template(template: str) -> None:
    """校验瓦片 URL 模板是否有效（占位符、协议与 SSRF 内网/DNS 护栏）。"""
    if not template or not isinstance(template, str):
        raise HTTPException(status_code=400, detail="tile_url_template must be a non-empty string")

    required_tokens = ("{z}", "{x}", "{y}")
    missing_tokens = [token for token in required_tokens if token not in template]
    if missing_tokens:
        raise HTTPException(
            status_code=400,
            detail=f"tile_url_template must include {', '.join(required_tokens)}, but missing: {', '.join(missing_tokens)}",
        )

    if "{-y}" in template:
        logger.warning("模板使用了 {-y} 占位符，但当前版本不支持：%s", template[:50])
        raise HTTPException(
            status_code=400,
            detail="The {-y} placeholder style is not supported. Use {y} instead.",
        )

    if "{s}" in template:
        raise HTTPException(
            status_code=400,
            detail="The {s} placeholder is not supported. Provide a concrete subdomain.",
        )

    raw_normalized = template.strip()
    if "//" not in raw_normalized.split("?", 1)[0]:
        raw_normalized = f"https://{raw_normalized.lstrip('/')}"
    elif raw_normalized.startswith("//"):
        raw_normalized = f"https:{raw_normalized}"
    parsed_template = urlparse(raw_normalized)
    if (parsed_template.scheme or "").lower() not in {"http", "https"}:
        raise HTTPException(
            status_code=400,
            detail="tile_url_template must use http:// or https:// (other schemes are not allowed)",
        )
    if "{" in (parsed_template.scheme or "") or "}" in (parsed_template.scheme or ""):
        raise HTTPException(status_code=400, detail="tile_url_template scheme must not contain placeholders")
    if "{" in (parsed_template.netloc or "") or "}" in (parsed_template.netloc or ""):
        raise HTTPException(status_code=400, detail="tile_url_template host/port must not contain placeholders")

    if not _DOWNLOAD_ALLOW_PRIVATE_HOSTS and is_disallowed_host(parsed_template.hostname or ""):
        logger.warning("底图下载模板指向内网/本机（未开启 DOWNLOAD_ALLOW_PRIVATE_HOSTS），已拒绝：%s", template[:80])
        raise HTTPException(status_code=400, detail="tile_url_template 指向内网或本机地址，已拒绝。")
    if not _DOWNLOAD_ALLOW_PRIVATE_HOSTS:
        unsafe_dns, _dns_reason = resolve_host_has_private_ip(parsed_template.hostname or "")
        if unsafe_dns:
            logger.warning("底图下载模板域名解析到内网/失败（未开启 DOWNLOAD_ALLOW_PRIVATE_HOSTS），已拒绝：%s", template[:80])
            raise HTTPException(status_code=400, detail="tile_url_template 指向内网或本机地址，已拒绝。")


def _clamp(value: float, min_value: float, max_value: float) -> float:
    return max(min_value, min(value, max_value))


def _bbox_3857_to_4326(
    min_x: float,
    min_y: float,
    max_x: float,
    max_y: float,
) -> tuple[float, float, float, float]:
    def to_lonlat(x: float, y: float) -> tuple[float, float]:
        clamped_x = _clamp(x, -WEB_MERCATOR_EXTENT, WEB_MERCATOR_EXTENT)
        clamped_y = _clamp(y, -WEB_MERCATOR_EXTENT, WEB_MERCATOR_EXTENT)
        lon = (clamped_x / WEB_MERCATOR_EXTENT) * 180.0
        lat = (180.0 / math.pi) * (
            2 * math.atan(math.exp(clamped_y / WEB_MERCATOR_EXTENT * math.pi)) - math.pi / 2
        )
        return lon, _clamp(lat, -MAX_LATITUDE, MAX_LATITUDE)

    lon1, lat1 = to_lonlat(min_x, min_y)
    lon2, lat2 = to_lonlat(max_x, max_y)
    min_lon, max_lon = (lon1, lon2) if lon1 <= lon2 else (lon2, lon1)
    min_lat, max_lat = (lat1, lat2) if lat1 <= lat2 else (lat2, lat1)
    return min_lon, min_lat, max_lon, max_lat


def _normalize_bbox(bbox: List[float], bbox_crs: str) -> tuple[float, float, float, float]:
    if len(bbox) != 4:
        raise HTTPException(status_code=400, detail="bbox must have 4 numbers")
    min_x, min_y, max_x, max_y = bbox
    if min_x > max_x:
        min_x, max_x = max_x, min_x
    if min_y > max_y:
        min_y, max_y = max_y, min_y

    crs = str(bbox_crs or "").strip().upper()
    if crs in {"EPSG:3857", "EPSG3857", "3857"}:
        return _bbox_3857_to_4326(min_x, min_y, max_x, max_y)

    return (
        _clamp(min_x, -180.0, 180.0),
        _clamp(min_y, -MAX_LATITUDE, MAX_LATITUDE),
        _clamp(max_x, -180.0, 180.0),
        _clamp(max_y, -MAX_LATITUDE, MAX_LATITUDE),
    )


def _estimate_tile_count(
    bbox: List[float],
    resolution_m: Optional[float],
    zoom: Optional[int] = None,
) -> int:
    if any(abs(float(value)) > 180.0 for value in (bbox[0], bbox[2])):
        raise ValueError("_estimate_tile_count 只接受 EPSG:4326 经纬度，请先调用 _normalize_bbox 转换坐标系")
    if zoom is not None:
        effective_zoom = max(0, min(MAX_ZOOM, int(zoom)))
    elif resolution_m and resolution_m > 0:
        effective_zoom = resolution_to_zoom(resolution_m, lat_deg=(bbox[1] + bbox[3]) / 2)
    else:
        return 0
    min_x, max_x, min_y, max_y = bbox4326_to_tile_range(tuple(bbox), effective_zoom)
    return (max_x - min_x + 1) * (max_y - min_y + 1)


def _estimate_duration(tile_count: int) -> int:
    download_time = (tile_count / MAX_CONCURRENCY) * 0.1 * 1.5
    return int(download_time + 30)


def _get_task_ttl_minutes() -> int:
    raw = _get_system_config_value_sync("download_task_ttl_minutes", "")
    if raw:
        try:
            return max(1, min(1440, int(raw)))
        except (ValueError, TypeError):
            pass
    return DEFAULT_TASK_TTL_MINUTES


def _get_expiration(task: DownloadTask) -> tuple[datetime, int, bool]:
    last_active = task.updated_at if task.updated_at else task.created_at
    ttl_minutes = _get_task_ttl_minutes()
    expires_at = last_active + timedelta(minutes=ttl_minutes)
    now = datetime.now(_BEIJING_TZ)
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=_BEIJING_TZ)
    expires_in = max(0, int((expires_at - now).total_seconds()))
    return expires_at, expires_in, now >= expires_at


def _extract_basemap_id(tile_url_template: str) -> str:
    raw = str(tile_url_template or "").strip()
    if not raw:
        return "basemap"
    parsed = urlparse(raw)
    host = (parsed.hostname or parsed.netloc or "").strip()
    if not host and raw.startswith("//"):
        parsed = urlparse(f"https:{raw}")
        host = (parsed.hostname or parsed.netloc or "").strip()
    if not host:
        match = re.match(r"^(?:https?://)?([^/?:]+)", raw, flags=re.IGNORECASE)
        if match:
            host = match.group(1).strip()
    host = re.sub(r"[^a-z0-9.\-]+", "_", host.lower()).strip("._-")
    return host or "basemap"


def _format_quality_for_filename(
    resolution_m: Optional[float],
    zoom: Optional[int] = None,
) -> str:
    if zoom is not None:
        return f"z{zoom}"
    if resolution_m is not None:
        return f"{resolution_m:g}m".replace(" ", "")
    return "basemap"


def _sanitize_filename_component(value: str) -> str:
    text = str(value or "").strip()
    text = re.sub(r"[\\/:*?\"<>|]+", "_", text)
    text = re.sub(r"\s+", "_", text)
    text = re.sub(r"_+", "_", text)
    return text.strip("._-") or "basemap"


def _build_readable_filename(
    basemap_id: str,
    created_at: datetime,
    resolution_m: Optional[float] = None,
    zoom: Optional[int] = None,
    basemap_name: Optional[str] = None,
) -> str:
    timestamp = created_at.strftime("%m_%d_%H")
    safe_basemap = _sanitize_filename_component(basemap_name or basemap_id)
    safe_quality = _sanitize_filename_component(_format_quality_for_filename(resolution_m, zoom))
    return f"{safe_basemap}_{safe_quality}_{timestamp}.tif"
