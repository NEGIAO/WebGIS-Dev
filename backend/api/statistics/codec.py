"""Coordinate Base62 encoding, IP geolocation, DB connection helper, and Supabase client."""

import ipaddress
import logging
import sqlite3
import sys
from datetime import datetime
from typing import Any, List, Optional, Tuple

import httpx
from fastapi import Request

from api.auth import _extract_client_ip, get_auth_db_connection
from core.net_guard import is_private_ip

from .models import (
    BASE,
    BASE62_ALPHABET,
    COORD_SCALE,
    COORD_SOURCE_ALLOWED,
    GEO_PERMISSION_ALLOWED,
    HTTP_CLIENT_LIMITS,
    HTTP_CLIENT_TIMEOUT,
    LAT_BITS,
    LAT_MAX_SCALED,
    LNG_MAX_SCALED,
    MAX_PACKED,
    MIN_CODE_LENGTH,
    SHANGHAI_TZ,
)

logger = logging.getLogger("api.statistics")


def _pkg():
    return sys.modules["api.statistics"]


class SupabaseClient:
    """可选的 Supabase 异步写入客户端（失败不影响主流程）。"""

    def __init__(self, url: str, key: str, table_name: str):
        self.url = str(url or "").strip()
        self.key = str(key or "").strip()
        self.table_name = str(table_name or "visit_tracking_events").strip()

    async def insert(self, data: dict) -> Tuple[bool, str]:
        if not self.url or not self.key:
            return False, "missing SUPABASE_URL or SUPABASE_KEY"

        headers = {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
            "Prefer": "return=minimal",
        }
        endpoint = f"{self.url}/rest/v1/{self.table_name}"

        try:
            async with httpx.AsyncClient(
                timeout=HTTP_CLIENT_TIMEOUT,
                limits=HTTP_CLIENT_LIMITS,
            ) as client:
                response = await client.post(endpoint, json=data, headers=headers)
            if response.status_code in (200, 201):
                return True, ""

            text = str(response.text or "").strip()
            error_text = text[:500] if text else "empty response body"
            return False, f"supabase status={response.status_code}, detail={error_text}"
        except Exception as exc:
            logger.warning("Supabase 写入失败: %s", str(exc))
            return False, str(exc)


def _db_connection() -> sqlite3.Connection:
    return get_auth_db_connection()


def _normalize_geo_permission(raw_value: Any) -> str:
    value = str(raw_value or "unknown").strip().lower()
    if value in GEO_PERMISSION_ALLOWED:
        return value
    return "unknown"


def _normalize_coord_source(raw_value: Any) -> str:
    value = str(raw_value or "unknown").strip().lower()
    if value in COORD_SOURCE_ALLOWED:
        return value
    return "unknown"


def _coerce_float(value: Any) -> Optional[float]:
    try:
        num = float(value)
    except Exception:
        return None
    if not (num == num):
        return None
    return num


def _is_valid_lng_lat(lng: Any, lat: Any) -> bool:
    lng_num = _coerce_float(lng)
    lat_num = _coerce_float(lat)
    if lng_num is None or lat_num is None:
        return False
    return -180 <= lng_num <= 180 and -90 <= lat_num <= 90


def _encode_base62(value: int) -> str:
    current = int(value)
    if current < 0:
        return ""
    if current == 0:
        return BASE62_ALPHABET[0]

    chars: List[str] = []
    while current > 0:
        current, remainder = divmod(current, BASE)
        chars.append(BASE62_ALPHABET[remainder])

    chars.reverse()
    return "".join(chars)


def encode_pos(lng: Any, lat: Any) -> str:
    """按前端 urlCrypto 规则编码经纬度，保持互通。"""
    lng_num = _coerce_float(lng)
    lat_num = _coerce_float(lat)

    if lng_num is None or lat_num is None:
        return "0"

    if lng_num < -180 or lng_num > 180 or lat_num < -90 or lat_num > 90:
        return "0"

    lng_scaled = round((lng_num + 180) * COORD_SCALE)
    lat_scaled = round((lat_num + 90) * COORD_SCALE)

    if (
        lng_scaled < 0
        or lng_scaled > LNG_MAX_SCALED
        or lat_scaled < 0
        or lat_scaled > LAT_MAX_SCALED
    ):
        return "0"

    packed = (int(lng_scaled) << LAT_BITS) | int(lat_scaled)
    if packed < 0 or packed > MAX_PACKED:
        return "0"

    encoded = _encode_base62(packed)
    if not encoded:
        return "0"

    if len(encoded) >= MIN_CODE_LENGTH:
        return encoded

    return encoded.rjust(MIN_CODE_LENGTH, BASE62_ALPHABET[0])


def extract_client_ip(request: Request) -> str:
    return _extract_client_ip(request)


def _public_ip_for_display(ip: Any) -> str:
    """展示层 IP 过滤：私有/回环/链路本地/保留/组播地址一律显示 unknown。"""
    text = str(ip or "").strip()
    if not text or "%" in text:
        return "unknown"
    try:
        parsed = ipaddress.ip_address(text)
    except ValueError:
        return "unknown"
    if getattr(parsed, "scope_id", None) is not None or is_private_ip(parsed):
        return "unknown"
    return str(parsed)


async def fetch_geolocation(ip: str) -> Optional[dict]:
    """获取 IP 地理位置信息。"""
    from services.request_geo import resolve_ip_geo

    geo = await resolve_ip_geo(ip, prefer_amap=False)
    if not geo.resolved:
        return None
    return {
        "ip": geo.ip,
        "city": geo.city or "Unknown",
        "region": geo.region or "Unknown",
        "country": geo.country or "Unknown",
        "latitude": geo.latitude,
        "longitude": geo.longitude,
    }


def get_current_shanghai_time() -> str:
    now_shanghai = datetime.now(SHANGHAI_TZ)
    return now_shanghai.strftime("%Y-%m-%d %H:%M:%S")


def _get_admin_contact_sync() -> str:
    with _pkg()._db_connection() as conn:
        row = conn.execute(
            "SELECT value FROM system_config WHERE key = 'admin_contact'"
        ).fetchone()

    if row is None:
        return "管理员联系方式：请联系系统管理员"

    return str(dict(row).get("value") or "管理员联系方式：请联系系统管理员")
