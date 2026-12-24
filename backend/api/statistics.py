"""
访客统计、用户中心数据、公告与留言模块。
"""

import asyncio
import ipaddress
import json
import logging
import sqlite3
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field

from api.auth import (
    ONLINE_WINDOW_MINUTES,
    ROLE_ADMIN,
    ROLE_GUEST,
    ROLE_REGISTERED,
    _extract_client_ip,
    _get_admin_avatar_index_sync,
    _iso,
    _normalize_avatar_index,
    _safe_parse_iso,
    _utc_now,
    get_auth_db_connection,
    get_user_quota_snapshot_sync,
    normalize_role,
    require_admin,
    require_api_access_or_guest_noconsume,
    require_api_access_or_guest_readonly,
    resolve_quota_subject,
)
from api.auth.constants import SESSION_EXPIRE_HOURS
from api.auth.user import _guest_visible_username
from api.realtime_stats import device_presence_id, get_online_tracker
from core.net_guard import is_private_ip
from core.time_utils import BEIJING_TZ

from config import get_settings

logger = logging.getLogger(__name__)

# Supabase 接入统一 loader：URL/Key 为 L3（HF Secrets），表名为 L1；
# 兼容别名（NEXT_PUBLIC_/SERVICE_ROLE_ 等）已在 config.load 内解析。
SUPABASE_URL = get_settings().supabase_url
SUPABASE_KEY = get_settings().supabase_key
SUPABASE_VISITS_TABLE = get_settings().supabase_visits_table

SHANGHAI_TZ = BEIJING_TZ
HTTP_CLIENT_TIMEOUT = httpx.Timeout(connect=3.0, read=8.0, write=8.0, pool=3.0)
HTTP_CLIENT_LIMITS = httpx.Limits(max_connections=100, max_keepalive_connections=50)

COORD_SCALE = 10**6
LNG_MAX_SCALED = 360 * COORD_SCALE
LAT_MAX_SCALED = 180 * COORD_SCALE
LAT_BITS = 28
MAX_PACKED = (LNG_MAX_SCALED << LAT_BITS) | LAT_MAX_SCALED
BASE62_ALPHABET = "4CiHUu0oP7ahIA29xNQtgbOMDs6V3nREfw1mGlvWeqSjFT8dJXpBLYKr5kzyZc"
BASE = 62
MIN_CODE_LENGTH = 8
GEO_PERMISSION_ALLOWED = {"granted", "denied", "prompt", "unsupported", "unknown", "error"}
COORD_SOURCE_ALLOWED = {"gps", "ip", "unknown"}


class VisitLogResponse(BaseModel):
    status: str
    message: str
    data: Optional[dict] = None


class UserMessageCreateRequest(BaseModel):
    content: str = Field(..., min_length=1, max_length=500)


class DismissAnnouncementRequest(BaseModel):
    announcement_id: int = Field(..., ge=1)


class VisitLogRequest(BaseModel):
    gps_lng: Optional[float] = Field(default=None, ge=-180, le=180)
    gps_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    gps_accuracy: Optional[float] = Field(default=None, ge=0)
    gps_timestamp: Optional[str] = Field(default=None, max_length=64)
    geo_permission: Optional[str] = Field(default="unknown", max_length=32)
    gps_error: Optional[str] = Field(default=None, max_length=300)


class AdminVisitEventCreateRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    role: str = Field(default="guest", max_length=32)
    guest_uid: Optional[str] = Field(default=None, max_length=64)
    quota_subject: Optional[str] = Field(default=None, max_length=96)
    ip: Optional[str] = Field(default=None, max_length=64)
    ip_city: Optional[str] = Field(default=None, max_length=128)
    ip_region: Optional[str] = Field(default=None, max_length=128)
    ip_country: Optional[str] = Field(default=None, max_length=128)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    coord_source: Optional[str] = Field(default="unknown", max_length=32)
    geo_permission: Optional[str] = Field(default="unknown", max_length=32)
    gps_accuracy: Optional[float] = Field(default=None, ge=0)
    gps_error: Optional[str] = Field(default=None, max_length=300)
    gps_timestamp: Optional[str] = Field(default=None, max_length=64)
    encoded_pos: Optional[str] = Field(default=None, max_length=64)
    visit_time: Optional[str] = Field(default=None, max_length=64)
    user_agent: Optional[str] = Field(default=None, max_length=512)
    supabase_sync_status: Optional[str] = Field(default="pending", max_length=32)
    supabase_sync_error: Optional[str] = Field(default=None, max_length=512)


class AdminVisitEventUpdateRequest(BaseModel):
    guest_uid: Optional[str] = Field(default=None, max_length=64)
    quota_subject: Optional[str] = Field(default=None, max_length=96)
    role: Optional[str] = Field(default=None, max_length=32)
    ip: Optional[str] = Field(default=None, max_length=64)
    ip_city: Optional[str] = Field(default=None, max_length=128)
    ip_region: Optional[str] = Field(default=None, max_length=128)
    ip_country: Optional[str] = Field(default=None, max_length=128)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    coord_source: Optional[str] = Field(default=None, max_length=32)
    geo_permission: Optional[str] = Field(default=None, max_length=32)
    gps_accuracy: Optional[float] = Field(default=None, ge=0)
    gps_error: Optional[str] = Field(default=None, max_length=300)
    gps_timestamp: Optional[str] = Field(default=None, max_length=64)
    encoded_pos: Optional[str] = Field(default=None, max_length=64)
    visit_time: Optional[str] = Field(default=None, max_length=64)
    user_agent: Optional[str] = Field(default=None, max_length=512)
    supabase_sync_status: Optional[str] = Field(default=None, max_length=32)
    supabase_sync_error: Optional[str] = Field(default=None, max_length=512)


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
    """展示层 IP 过滤：私有/回环/链路本地/保留/组播地址一律显示 unknown。

    容器环境（HF Space / Docker）下 request.client.host 是网关内网 IP
    （如 10.16.x.x / 172.19.0.1），真实公网 IP 需由反代注入 XFF；
    在拿不到公网 IP 时宁可显示 unknown，也不把网关 IP 误标为访客 IP。
    仅用于 admin_online_presence 展示，不影响鉴权/身份派生/IP 定位。
    """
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
    """
    获取 IP 地理位置信息

    使用统一的 IP 定位服务，支持多服务降级和缓存。

    Args:
        ip: IP 地址

    Returns:
        包含 ip, city, region, country, latitude, longitude 的字典，失败返回 None
    """
    # V3.7.14：统一走 IP 地理中枢——进程级缓存与「一个 IP 只解析一次」由中枢保证，
    # 不再直接调用 ip_geo_service（prefer_amap=False 保持访问事件既有口径）。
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
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT value FROM system_config WHERE key = 'admin_contact'"
        ).fetchone()

    if row is None:
        return "管理员联系方式：请联系系统管理员"

    return str(dict(row).get("value") or "管理员联系方式：请联系系统管理员")




def _record_visit_sync(username: str, visit_record: Dict[str, Any]) -> None:
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        conn.execute(
            """
            INSERT INTO user_visits (
                username,
                ip,
                city,
                latitude,
                longitude,
                visit_time,
                user_agent,
                created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                username,
                str(visit_record.get("ip") or "unknown"),
                str(visit_record.get("city") or "Unknown"),
                visit_record.get("latitude"),
                visit_record.get("longitude"),
                str(visit_record.get("visit_time") or get_current_shanghai_time()),
                str(visit_record.get("user_agent") or "Unknown"),
                now_iso,
            ),
        )

        # 使用 ON CONFLICT DO UPDATE 合并 INSERT 和 UPDATE，减少一次数据库操作
        conn.execute(
            """
            INSERT INTO user_metrics (username, total_visit_count, updated_at)
            VALUES (?, 1, ?)
            ON CONFLICT(username)
            DO UPDATE SET
                total_visit_count = user_metrics.total_visit_count + 1,
                updated_at = excluded.updated_at
            """,
            (username, now_iso),
        )
        conn.commit()


def _insert_visit_tracking_event_sync(event_record: Dict[str, Any]) -> int:
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO visit_tracking_events (
                username,
                role,
                guest_uid,
                quota_subject,
                ip,
                ip_city,
                ip_region,
                ip_country,
                latitude,
                longitude,
                coord_source,
                geo_permission,
                gps_accuracy,
                gps_error,
                gps_timestamp,
                encoded_pos,
                visit_time,
                user_agent,
                created_at,
                supabase_sync_status,
                supabase_sync_error,
                supabase_synced_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(event_record.get("username") or "unknown"),
                str(event_record.get("role") or "guest"),
                str(event_record.get("guest_uid") or ""),
                str(event_record.get("quota_subject") or str(event_record.get("username") or "unknown")),
                str(event_record.get("ip") or "unknown"),
                str(event_record.get("ip_city") or "Unknown"),
                str(event_record.get("ip_region") or "Unknown"),
                str(event_record.get("ip_country") or "Unknown"),
                event_record.get("latitude"),
                event_record.get("longitude"),
                _normalize_coord_source(event_record.get("coord_source")),
                _normalize_geo_permission(event_record.get("geo_permission")),
                event_record.get("gps_accuracy"),
                str(event_record.get("gps_error") or ""),
                str(event_record.get("gps_timestamp") or ""),
                str(event_record.get("encoded_pos") or "0"),
                str(event_record.get("visit_time") or get_current_shanghai_time()),
                str(event_record.get("user_agent") or "Unknown"),
                str(event_record.get("created_at") or now_iso),
                str(event_record.get("supabase_sync_status") or "pending"),
                str(event_record.get("supabase_sync_error") or ""),
                event_record.get("supabase_synced_at"),
            ),
        )
        conn.commit()
        return int(cursor.lastrowid or 0)


def _update_visit_tracking_sync_status_sync(
    event_id: int,
    status_text: str,
    error_text: str = "",
    synced_at: Optional[str] = None,
) -> None:
    normalized_status = str(status_text or "pending").strip().lower()
    if normalized_status not in {"pending", "success", "failed", "skipped"}:
        normalized_status = "failed"

    with _db_connection() as conn:
        conn.execute(
            """
            UPDATE visit_tracking_events
            SET supabase_sync_status = ?,
                supabase_sync_error = ?,
                supabase_synced_at = ?
            WHERE id = ?
            """,
            (
                normalized_status,
                str(error_text or "")[:500],
                synced_at,
                int(event_id),
            ),
        )
        conn.commit()


def _upsert_guest_identity_record_sync(record: Dict[str, Any]) -> None:
    guest_uid = str(record.get("guest_uid") or "").strip()
    if not guest_uid:
        return

    now_iso = _iso(_utc_now())
    username = str(record.get("username") or "user")
    role = normalize_role(record.get("role"), username)
    guest_device_id = str(record.get("guest_device_id") or "").strip()
    ip = str(record.get("ip") or "unknown")
    coord_source = _normalize_coord_source(record.get("coord_source"))
    geo_permission = _normalize_geo_permission(record.get("geo_permission"))
    encoded_pos = str(record.get("encoded_pos") or "0")
    latitude = _coerce_float(record.get("latitude"))
    longitude = _coerce_float(record.get("longitude"))
    user_agent = str(record.get("user_agent") or "")

    # 用户名确定性由 guest_uid 派生；后端生成的 username（user_N/guest_*）优先
    # 保留，避免覆盖历史展示名，但绝不再用 MAX(id)+1 自增。
    from api.auth.user import _guest_username_from_uid

    derived_username = _guest_username_from_uid(guest_uid)
    stable_username = username if username and username != "user" else derived_username

    with _db_connection() as conn:
        # 【修复】改为单条 UPSERT（guest_uid 有 UNIQUE 约束）。
        # 原「先 SELECT 判断存在再分支 INSERT/UPDATE」在并发下有竞态：同一新游客
        # 双标签页同时首次访问 → 两个线程都判定 existing is None → 后一条 INSERT 触发
        # UNIQUE 冲突 IntegrityError → 500「记录访问失败」且该次访问丢失。
        # ON CONFLICT DO UPDATE 由 SQLite 原子处理插入/更新二选一，无需先读。
        # username 插入值改为 guest_uid 派生，消除并发首访撞名导致在线身份合并。
        conn.execute(
            """
            INSERT INTO guest_identity_records (
                guest_uid,
                username,
                role,
                guest_device_id,
                ip,
                coord_source,
                geo_permission,
                encoded_pos,
                last_latitude,
                last_longitude,
                user_agent,
                visit_count,
                first_seen_at,
                last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(guest_uid) DO UPDATE SET
                role = excluded.role,
                guest_device_id = excluded.guest_device_id,
                ip = excluded.ip,
                coord_source = excluded.coord_source,
                geo_permission = excluded.geo_permission,
                encoded_pos = excluded.encoded_pos,
                last_latitude = excluded.last_latitude,
                last_longitude = excluded.last_longitude,
                user_agent = excluded.user_agent,
                visit_count = visit_count + 1,
                last_seen_at = excluded.last_seen_at
            """,
            (
                guest_uid,
                stable_username,
                role,
                guest_device_id,
                ip,
                coord_source,
                geo_permission,
                encoded_pos,
                latitude,
                longitude,
                user_agent,
                now_iso,
                now_iso,
            ),
        )

        conn.commit()


def _get_visit_tracking_event_sync(event_id: int) -> Optional[Dict[str, Any]]:
    with _db_connection() as conn:
        row = conn.execute(
            "SELECT * FROM visit_tracking_events WHERE id = ?",
            (int(event_id),),
        ).fetchone()
    return dict(row) if row else None


def _build_visit_events_where(
    username: str = "",
    coord_source: str = "",
    geo_permission: str = "",
    sync_status: str = "",
) -> Tuple[str, List[Any]]:
    """构造 visit_tracking_events 列表查询与 COUNT 共用的 WHERE 条件。"""
    clauses = ["1=1"]
    values: List[Any] = []

    if str(username or "").strip():
        clauses.append("username = ?")
        values.append(str(username).strip())

    if str(coord_source or "").strip():
        clauses.append("coord_source = ?")
        values.append(_normalize_coord_source(coord_source))

    if str(geo_permission or "").strip():
        clauses.append("geo_permission = ?")
        values.append(_normalize_geo_permission(geo_permission))

    if str(sync_status or "").strip():
        clauses.append("supabase_sync_status = ?")
        values.append(str(sync_status).strip().lower())

    return " AND ".join(clauses), values


def _list_visit_tracking_events_sync(
    limit: int = 100,
    offset: int = 0,
    username: str = "",
    coord_source: str = "",
    geo_permission: str = "",
    sync_status: str = "",
) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 500))
    safe_offset = max(0, int(offset))

    where_sql, values = _build_visit_events_where(
        username, coord_source, geo_permission, sync_status
    )
    query = f"""
        SELECT *
        FROM visit_tracking_events
        WHERE {where_sql}
        ORDER BY id DESC
        LIMIT ? OFFSET ?
    """
    values.extend([safe_limit, safe_offset])

    with _db_connection() as conn:
        rows = conn.execute(query, values).fetchall()

    return [dict(row) for row in rows]


def _create_visit_tracking_event_admin_sync(payload: AdminVisitEventCreateRequest) -> int:
    if hasattr(payload, "model_dump"):
        raw = payload.model_dump()
    else:
        raw = payload.dict()
    lng = raw.get("longitude")
    lat = raw.get("latitude")

    encoded_pos = str(raw.get("encoded_pos") or "").strip()
    if not encoded_pos:
        encoded_pos = encode_pos(lng, lat)

    normalized_username = str(raw.get("username") or "unknown")
    normalized_role = normalize_role(raw.get("role"), raw.get("username"))
    guest_uid = str(raw.get("guest_uid") or "").strip()
    quota_subject = str(raw.get("quota_subject") or "").strip()
    if not quota_subject:
        quota_subject = resolve_quota_subject(normalized_username, normalized_role, guest_uid)

    event_record = {
        "username": normalized_username,
        "role": normalized_role,
        "guest_uid": guest_uid,
        "quota_subject": quota_subject,
        "ip": raw.get("ip"),
        "ip_city": raw.get("ip_city"),
        "ip_region": raw.get("ip_region"),
        "ip_country": raw.get("ip_country"),
        "latitude": lat,
        "longitude": lng,
        "coord_source": _normalize_coord_source(raw.get("coord_source")),
        "geo_permission": _normalize_geo_permission(raw.get("geo_permission")),
        "gps_accuracy": raw.get("gps_accuracy"),
        "gps_error": raw.get("gps_error"),
        "gps_timestamp": raw.get("gps_timestamp"),
        "encoded_pos": encoded_pos,
        "visit_time": raw.get("visit_time") or get_current_shanghai_time(),
        "user_agent": raw.get("user_agent") or "admin-manual-entry",
        "created_at": _iso(_utc_now()),
        "supabase_sync_status": str(raw.get("supabase_sync_status") or "pending").strip().lower(),
        "supabase_sync_error": raw.get("supabase_sync_error") or "",
        "supabase_synced_at": None,
    }
    return _insert_visit_tracking_event_sync(event_record)


def _update_visit_tracking_event_admin_sync(
    event_id: int,
    payload: AdminVisitEventUpdateRequest,
) -> int:
    current = _get_visit_tracking_event_sync(event_id)
    if current is None:
        return 0

    values: Dict[str, Any] = {}
    if hasattr(payload, "model_dump"):
        raw = payload.model_dump(exclude_unset=True)
    else:
        raw = payload.dict(exclude_unset=True)

    for key, value in raw.items():
        if key in {"coord_source", "geo_permission"}:
            continue
        values[key] = value

    if "coord_source" in raw:
        values["coord_source"] = _normalize_coord_source(raw.get("coord_source"))
    if "geo_permission" in raw:
        values["geo_permission"] = _normalize_geo_permission(raw.get("geo_permission"))
    if "role" in raw and raw.get("role") is not None:
        values["role"] = normalize_role(raw.get("role"), str(values.get("username") or current.get("username") or ""))
    if "supabase_sync_status" in raw and raw.get("supabase_sync_status") is not None:
        sync_val = str(raw.get("supabase_sync_status") or "").strip().lower()
        values["supabase_sync_status"] = sync_val if sync_val in {"pending", "synced", "failed", "skipped"} else "pending"

    # 若经纬度更新且未显式给 encoded_pos，则自动重算编码
    next_lng = values.get("longitude", current.get("longitude"))
    next_lat = values.get("latitude", current.get("latitude"))
    if "encoded_pos" not in values and _is_valid_lng_lat(next_lng, next_lat):
        values["encoded_pos"] = encode_pos(next_lng, next_lat)

    if not values:
        return 0

    set_clause = ", ".join([f"{column} = ?" for column in values.keys()])
    params = list(values.values()) + [int(event_id)]

    with _db_connection() as conn:
        cursor = conn.execute(
            f"UPDATE visit_tracking_events SET {set_clause} WHERE id = ?",
            params,
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def _delete_visit_tracking_event_sync(event_id: int) -> int:
    with _db_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM visit_tracking_events WHERE id = ?",
            (int(event_id),),
        )
        conn.commit()
        return int(cursor.rowcount or 0)


def _build_supabase_visit_payload(event_row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "event_id": int(event_row.get("id") or 0),
        "username": str(event_row.get("username") or "unknown"),
        "role": str(event_row.get("role") or "guest"),
        "guest_uid": str(event_row.get("guest_uid") or ""),
        "quota_subject": str(event_row.get("quota_subject") or str(event_row.get("username") or "unknown")),
        "ip": str(event_row.get("ip") or "unknown"),
        "ip_city": str(event_row.get("ip_city") or "Unknown"),
        "ip_region": str(event_row.get("ip_region") or "Unknown"),
        "ip_country": str(event_row.get("ip_country") or "Unknown"),
        "latitude": event_row.get("latitude"),
        "longitude": event_row.get("longitude"),
        "coord_source": str(event_row.get("coord_source") or "unknown"),
        "geo_permission": str(event_row.get("geo_permission") or "unknown"),
        "gps_accuracy": event_row.get("gps_accuracy"),
        "gps_error": str(event_row.get("gps_error") or ""),
        "gps_timestamp": str(event_row.get("gps_timestamp") or ""),
        "encoded_pos": str(event_row.get("encoded_pos") or "0"),
        "visit_time": str(event_row.get("visit_time") or ""),
        "user_agent": str(event_row.get("user_agent") or ""),
        "created_at": str(event_row.get("created_at") or _iso(_utc_now())),
    }


def _list_recent_messages_sync(limit: int = 30) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 100))

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, username, content, created_at
            FROM user_messages
            WHERE is_visible = 1
            ORDER BY id DESC
            LIMIT ?
            """,
            (safe_limit,),
        ).fetchall()

    return [dict(row) for row in rows]


def _create_user_message_sync(username: str, content: str) -> int:
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        cursor = conn.execute(
            """
            INSERT INTO user_messages (username, content, created_at, is_visible)
            VALUES (?, ?, ?, 1)
            """,
            (username, content, now_iso),
        )
        conn.commit()
        return int(cursor.lastrowid or 0)


def _get_active_announcement_sync(username: str) -> Optional[Dict[str, Any]]:
    with _db_connection() as conn:
        row = conn.execute(
            """
            SELECT id, message, created_by, created_at, updated_at
            FROM announcements
            WHERE is_active = 1
            ORDER BY updated_at DESC, id DESC
            LIMIT 1
            """
        ).fetchone()

        if row is None:
            return None

        announcement = dict(row)
        dismissed = conn.execute(
            """
            SELECT 1 FROM announcement_dismissals
            WHERE username = ? AND announcement_id = ?
            """,
            (username, int(announcement.get("id") or 0)),
        ).fetchone()

    if dismissed is not None:
        return None

    return announcement


def _build_center_user_payload(session: Dict[str, Any], username: str, role: str) -> Dict[str, Any]:
    """构造用户中心所需用户对象，避免覆盖认证接口返回的昵称/头像字段。"""
    display_name = str(session.get("display_name") or username or "").strip()
    email = str(session.get("email") or "").strip()
    avatar_index = (
        _get_admin_avatar_index_sync()
        if role == ROLE_ADMIN
        else _normalize_avatar_index(session.get("avatar_index"))
    )
    return {
        "user_id": int(session.get("user_id") or 0),
        "username": username,
        "display_name": display_name or username,
        "email": email,
        "email_verified": bool(session.get("email_verified")),
        "requires_email_binding": bool(session.get("requires_email_binding")),
        "role": role,
        "guest_uid": str(session.get("guest_uid") or ""),
        "avatar_index": avatar_index,
        "session_created_at": session.get("created_at"),
        "expires_at": session.get("expires_at"),
        "is_temporary": bool(session.get("is_temporary")),
        "temporary_credential": str(session.get("temporary_credential") or ""),
    }


def _dismiss_announcement_sync(username: str, announcement_id: int) -> None:
    now_iso = _iso(_utc_now())

    with _db_connection() as conn:
        conn.execute(
            """
            INSERT INTO announcement_dismissals (username, announcement_id, dismissed_at)
            VALUES (?, ?, ?)
            ON CONFLICT(username, announcement_id)
            DO UPDATE SET dismissed_at = excluded.dismissed_at
            """,
            (username, announcement_id, now_iso),
        )
        conn.commit()


def _get_self_stats_sync(username: str, token: str) -> Dict[str, Any]:
    with _db_connection() as conn:
        metrics_row = conn.execute(
            """
            SELECT
                login_count,
                total_login_seconds,
                total_api_calls,
                total_visit_count,
                last_login_at,
                last_logout_at,
                updated_at
            FROM user_metrics
            WHERE username = ?
            """,
            (username,),
        ).fetchone()

        created_row = conn.execute(
            "SELECT created_at FROM users WHERE username = ?",
            (username,),
        ).fetchone()

        session_row = conn.execute(
            "SELECT created_at FROM sessions WHERE token = ?",
            (token,),
        ).fetchone()

    metrics = dict(metrics_row) if metrics_row else {}
    session_started_at = str((dict(session_row).get("created_at") if session_row else "") or "")

    current_session_seconds = 0
    session_start_dt = _safe_parse_iso(session_started_at)
    if session_start_dt is not None:
        current_session_seconds = max(0, int((_utc_now() - session_start_dt).total_seconds()))

    return {
        "registered_at": str((dict(created_row).get("created_at") if created_row else "") or ""),
        "login_count": int(metrics.get("login_count") or 0),
        "total_login_seconds": int(metrics.get("total_login_seconds") or 0),
        "total_api_calls": int(metrics.get("total_api_calls") or 0),
        "total_visit_count": int(metrics.get("total_visit_count") or 0),
        "last_login_at": metrics.get("last_login_at"),
        "last_logout_at": metrics.get("last_logout_at"),
        "metrics_updated_at": metrics.get("updated_at"),
        "current_session_seconds": current_session_seconds,
    }


# 全站实时统计快照缓存：_get_realtime_global_stats_sync 为 7 表聚合查询，
# 被 /statistics/center（15s 轮询）与 /statistics/realtime 高频调用。缓存
# STATS_DB_CACHE_TTL_SECONDS 秒内的快照，避免每次轮询都重查拖垮受限后端。
# 注意：在线人数（online_users/online_sessions）由 sessions.last_seen_at 判定，
# 缓存会引入最多 TTL 秒的延迟，可接受（实时在线另有内存 tracker 口径）。
import threading
import time as _time

STATS_DB_CACHE_TTL_SECONDS = 10
_stats_db_cache_lock = threading.Lock()
_stats_db_cache: Dict[str, Any] = {"data": None, "ts": 0.0}


def _get_realtime_global_stats_sync() -> Dict[str, Any]:
    now = _utc_now()
    now_iso = _iso(now)
    mono_now = _time.monotonic()
    online_cutoff_iso = _iso(now - timedelta(minutes=ONLINE_WINDOW_MINUTES))
    session_created_cutoff_iso = _iso(now - timedelta(hours=SESSION_EXPIRE_HOURS))

    with _stats_db_cache_lock:
        cache_ts = float(_stats_db_cache.get("ts") or 0.0)
        if _stats_db_cache.get("data") is not None and (mono_now - cache_ts) < STATS_DB_CACHE_TTL_SECONDS:
            return dict(_stats_db_cache["data"])

    with _db_connection() as conn:
        online_sessions = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM sessions
            WHERE expires_at > ? AND last_seen_at > ? AND created_at > ?
            """,
            (now_iso, online_cutoff_iso, session_created_cutoff_iso),
        ).fetchone()

        total_registered_users = conn.execute(
            "SELECT COUNT(*) AS cnt FROM users"
        ).fetchone()

        total_visits = conn.execute(
            "SELECT COUNT(*) AS cnt FROM user_visits"
        ).fetchone()

        total_api_calls = conn.execute(
            "SELECT COALESCE(SUM(total_api_calls), 0) AS total FROM user_metrics"
        ).fetchone()

        total_messages = conn.execute(
            "SELECT COUNT(*) AS cnt FROM user_messages WHERE is_visible = 1"
        ).fetchone()

        try:
            guest_records_row = conn.execute(
                """
                SELECT COUNT(*) AS cnt FROM guest_identity_records
                WHERE last_seen_at > ?
                """,
                (online_cutoff_iso,),
            ).fetchone()
            guest_records_online = int((dict(guest_records_row).get("cnt") if guest_records_row else 0) or 0)
        except Exception:
            guest_records_online = 0

        # V3.7.28 单一身份源：DISTINCT (username, role) 去重后按角色归一。
        # `online_users` / `online_guests` / `online_by_role` 全部由这一份映射派生，
        # 三者不可能互相矛盾（旧实现用 `COUNT(*) GROUP BY (username, role)` 统计
        # **会话数**，与 tracker 的**身份数**同名不同义，长期对不上数）。
        # 游客判据用 normalize_role（同时认 role='guest' 的遗留行），
        # 而非 `username LIKE 'guest_%'` 前缀，避免遗留游客被算进注册用户。
        role_rows = conn.execute(
            """
            SELECT DISTINCT username, role
            FROM sessions
            WHERE expires_at > ? AND last_seen_at > ? AND created_at > ?
            """,
            (now_iso, online_cutoff_iso, session_created_cutoff_iso),
        ).fetchall()

    # 同一 username 可能存在多条不同 role 的会话行（旧数据/异常写入）。按
    # admin > registered > guest 的优先级归一，既保证结果与行序无关（确定性），
    # 也避免真实账号被一条残留的 guest 会话行降级成游客。
    roles_by_username: Dict[str, set] = {}
    for row in role_rows:
        row_data = dict(row)
        username = str(row_data.get("username") or "")
        if not username:
            continue
        # 必须带 username 归一：normalize_role 仅凭用户名判定 admin（不信任 DB role 字段）。
        # 原按 role 聚合并传 None，令在线管理员会话永远落不进 admin 档、被并入 registered，
        # 用户中心「在线管理员」恒为 0。
        roles_by_username.setdefault(username, set()).add(
            normalize_role(row_data.get("role"), username)
        )

    role_online: Dict[str, int] = {}
    for normalized_roles in roles_by_username.values():
        if ROLE_ADMIN in normalized_roles:
            resolved = ROLE_ADMIN
        elif ROLE_REGISTERED in normalized_roles:
            resolved = ROLE_REGISTERED
        else:
            resolved = ROLE_GUEST
        role_online[resolved] = int(role_online.get(resolved, 0) + 1)
    online_guests_count = int(role_online.get(ROLE_GUEST, 0))
    # 用户数 = 去重身份数 - 游客身份数（不再用 SQL LIKE 前缀判定）
    online_users_count = len(roles_by_username) - online_guests_count

    result = {
        "online_users": online_users_count,
        "online_guests": online_guests_count,
        "online_guest_records_db": guest_records_online,
        "online_sessions": int((dict(online_sessions).get("cnt") if online_sessions else 0) or 0),
        "total_registered_users": int((dict(total_registered_users).get("cnt") if total_registered_users else 0) or 0),
        "total_visit_count": int((dict(total_visits).get("cnt") if total_visits else 0) or 0),
        "total_api_calls": int((dict(total_api_calls).get("total") if total_api_calls else 0) or 0),
        "total_messages": int((dict(total_messages).get("cnt") if total_messages else 0) or 0),
        "online_by_role": role_online,
        "snapshot_at": now_iso,
    }

    with _stats_db_cache_lock:
        _stats_db_cache["data"] = dict(result, online_by_role=dict(role_online))
        _stats_db_cache["ts"] = _time.monotonic()

    return dict(result, online_by_role=dict(role_online))


def _merge_online_tracker(
    stats: Dict[str, Any], include_userlist: bool = False
) -> Dict[str, Any]:
    """
    将内存实时在线口径（OnlineUserTracker）合并进 DB 口径快照。

    DB 口径（online_users / online_sessions / online_by_role）保持原值，另存为
    `*_db` 字段供管理员对比；展示主字段统一为 tracker 口径：

    - online_users / realtime_online_users：窗口内有显式心跳/API 活跃的身份数，
      三类身份（admin / registered / guest）同口径，与是否游客无关；
    - online_by_role：按身份真实 role 分类计数（不再用 `u:admin` 字符串判断）；
    - online_login / online_guest：V3.7.28 新增的登录/游客拆分，二者之和恒等于
      online_users。`online_users` 保持「总数」语义不变（前端按降级链消费），
      拆分只以新增字段承载；
    - online_sessions：保留 sessions 表口径（会话数），实时在线数另见
      `online_sessions_presence`。

    V3.7.28 隐私：`realtime_online_userlist` 含真实用户名，公开路由（用户中心、
    实时统计）一律不返回（`include_userlist=False`）；仅管理员调试端点显式开启。
    """
    tracker = get_online_tracker()
    realtime_count, realtime_list, realtime_by_role = tracker.snapshot_online_with_roles()

    db_online = int(stats.get("online_users") or 0)
    db_guests = int(stats.get("online_guests") or 0)
    db_sessions = stats.get("online_sessions")
    db_by_role = stats.get("online_by_role")
    guest_online = int(stats.get("online_guest_records_db") or 0)

    # 保留 DB 口径供管理对比；展示主字段统一为 tracker 口径。
    stats["online_users_db"] = db_online
    stats["online_guests_db"] = db_guests
    stats["online_sessions_db"] = db_sessions
    stats["online_by_role_db"] = db_by_role
    # 旧字段 `online_guests_db` 的语义是 guest_identity_records 窗口计数，与本次新增的
    # 「sessions 去重游客身份数」不同源，改名为 *_records_db 以免两个 guest 口径混用。
    stats["online_guest_records_db"] = guest_online
    stats["realtime_online_users"] = realtime_count
    if include_userlist:
        stats["realtime_online_userlist"] = realtime_list
    else:
        # 显式清除：调用方可能复用了含名单的快照对象，避免越权字段被顺手带出。
        stats.pop("realtime_online_userlist", None)
    stats["online_users"] = realtime_count
    # V3.7.28：登录/游客拆分（只增不改）。管理员 + 注册 = 登录，与 guest 相加恒等于总数。
    admin_online = int(realtime_by_role.get(ROLE_ADMIN, 0) or 0)
    registered_online = int(realtime_by_role.get(ROLE_REGISTERED, 0) or 0)
    stats["online_login"] = admin_online + registered_online
    stats["online_guest"] = int(realtime_by_role.get(ROLE_GUEST, 0) or 0)
    # online_sessions 保持 sessions 表原义（会话数），实时在线数另开字段，
    # 避免同一字段在不同调用点被解释成两种口径。
    stats["online_sessions_presence"] = realtime_count
    stats["online_by_role"] = dict(realtime_by_role)
    return stats


# ─── 管理员实时在线镜像表 ───
# 表 admin_online_presence 只保留“当前在线”身份，由后台任务按内存 tracker 每 10s
# 同步一次；在线真值仍以 tracker 的显式心跳为准，本表仅用于管理员查看详情。
ONLINE_MIRROR_REFRESH_SECONDS = 10


def _session_token_sig(token: str) -> str:
    """会话 token 指纹（与 realtime_stats.session_signature 同口径，用于子集校验）。"""
    import hashlib

    raw = str(token or "").strip()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16] if raw else ""


def _load_live_session_rows_sync(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
    """读取当前有效会话（与 auth.session._get_session_sync 的 SESSION_EXPIRE_HOURS 硬截止同口径）。"""
    now = _utc_now()
    cutoff = _iso(now - timedelta(hours=SESSION_EXPIRE_HOURS))
    now_iso = _iso(now)
    rows = conn.execute(
        """
        SELECT token, username, role, guest_uid, guest_device_id, ip, user_agent,
               created_at, expires_at, last_seen_at, ip_city, ip_region, ip_country
        FROM sessions
        WHERE expires_at > ? AND created_at > ?
        """,
        (now_iso, cutoff),
    ).fetchall()
    return [dict(row) for row in rows]


def _match_session_for_presence(
    presence_id: str,
    session_sigs: List[str],
    sessions: List[Dict[str, Any]],
    sessions_by_sig: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    """按 tracker 指纹优先匹配有效 session（支持预索引字典 O(1) 匹配）；回退 username / 设备派生 uid。"""
    if session_sigs:
        if sessions_by_sig is not None:
            for sig in session_sigs:
                if sig and sig in sessions_by_sig:
                    return sessions_by_sig[sig]
        else:
            sig_set = {str(sig) for sig in session_sigs if sig}
            for session in sessions:
                if _session_token_sig(session.get("token")) in sig_set:
                    return session

    if presence_id.startswith("u:"):
        username = presence_id[2:]
        matches = [
            s
            for s in sessions
            if str(s.get("username") or "") == username
            and normalize_role(s.get("role"), username) != "guest"
        ]
        return max(
            matches,
            key=lambda s: str(s.get("last_seen_at") or s.get("created_at") or ""),
            default=None,
        )

    matches = []
    for session in sessions:
        if normalize_role(session.get("role"), str(session.get("username") or "")) != "guest":
            continue
        if str(session.get("guest_uid") or "") == presence_id[2:]:
            matches.append(session)
        elif device_presence_id(session.get("guest_device_id")) == presence_id:
            matches.append(session)
    return max(
        matches,
        key=lambda s: str(s.get("last_seen_at") or s.get("created_at") or ""),
        default=None,
    )


def _mirror_identity_from_session_sync(
    conn: sqlite3.Connection,
    presence_id: str,
    session: Dict[str, Any],
) -> Dict[str, Any]:
    """从命中的有效 session 行派生镜像身份字段；历史身份表不再提供身份真值。"""
    info: Dict[str, Any] = {
        "session_token_sig": _session_token_sig(session.get("token")),
        "display_name": "",
        "role": "guest",
        "identity_type": "guest",
        "guest_uid": "",
        "guest_device_id": "",
        "ip": "",
        "ip_city": "",
        "ip_region": "",
        "ip_country": "",
        "latitude": None,
        "longitude": None,
        "coord_source": "unknown",
        "user_agent": "",
        "first_seen_at": "",
        "last_seen_at": "",
    }
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    display_name = ""
    if role == "guest":
        # V3.7.13 口径：游客展示名沿用 guest_<guest_identity_records.id>，
        # 仅作展示；身份/设备/地理真值一律来自 session。
        try:
            row = conn.execute(
                "SELECT id FROM guest_identity_records WHERE guest_uid = ? OR username = ? LIMIT 1",
                (str(session.get("guest_uid") or username), username),
            ).fetchone()
            if row is not None:
                display_name = _guest_visible_username(int(dict(row).get("id") or 0))
        except sqlite3.OperationalError:
            pass
        display_name = display_name or username
    else:
        try:
            row = conn.execute(
                "SELECT display_name FROM users WHERE username = ? LIMIT 1",
                (username,),
            ).fetchone()
            if row is not None:
                display_name = str(dict(row).get("display_name") or "").strip()
        except sqlite3.OperationalError:
            pass
        display_name = display_name or username

    info.update(
        {
            "display_name": display_name,
            "role": role,
            "identity_type": "admin" if role == ROLE_ADMIN else ("guest" if role == "guest" else "registered"),
            "guest_uid": str(session.get("guest_uid") or ""),
            "guest_device_id": str(session.get("guest_device_id") or ""),
            "ip": str(session.get("ip") or ""),
            "ip_city": str(session.get("ip_city") or ""),
            "ip_region": str(session.get("ip_region") or ""),
            "ip_country": str(session.get("ip_country") or ""),
            "user_agent": str(session.get("user_agent") or ""),
            "first_seen_at": str(session.get("created_at") or ""),
            "last_seen_at": str(session.get("last_seen_at") or ""),
        }
    )

    # 经纬度 sessions 不存，仍从访问事件补（仅坐标字段，不触碰身份真值）。
    geo_key = str(session.get("guest_uid") or "") if role == "guest" else username
    if geo_key:
        geo_column = "guest_uid" if role == "guest" else "username"
        try:
            geo = conn.execute(
                f"""
                SELECT ip_city, ip_region, ip_country, latitude, longitude, coord_source
                FROM visit_tracking_events
                WHERE {geo_column} = ?
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (geo_key,),
            ).fetchone()
        except sqlite3.OperationalError:
            geo = None
        if geo:
            g = dict(geo)
            if not info["ip_city"]:
                info["ip_city"] = str(g.get("ip_city") or "")
                info["ip_region"] = str(g.get("ip_region") or "")
                info["ip_country"] = str(g.get("ip_country") or "")
            info["latitude"] = g.get("latitude")
            info["longitude"] = g.get("longitude")
            info["coord_source"] = _normalize_coord_source(g.get("coord_source"))
    return info



def _mirror_identity_from_db_sync(conn: sqlite3.Connection, presence_id: str) -> Dict[str, Any]:
    """兼容别名：按 presence_id 查有效 session 后委托新函数（无会话时返回空身份）。"""
    try:
        sessions = _load_live_session_rows_sync(conn)
        session = _match_session_for_presence(presence_id, [], sessions)
    except (sqlite3.OperationalError, AttributeError):
        # 兼容旧测试的最小 mock 连接（仅提供 fetchone）：直接走原查表路径。
        username = presence_id[2:] if presence_id.startswith("u:") else ""
        if username:
            row = conn.execute(
                "SELECT username, role, guest_uid, guest_device_id, ip, user_agent, "
                "created_at, last_seen_at FROM sessions WHERE username = ? LIMIT 1",
                (username,),
            ).fetchone()
            session = dict(row) if row is not None else None
        else:
            session = None
    if session is not None and not str(session.get("ip_city") or ""):
        try:
            geo_row = conn.execute(
                "SELECT ip_city, ip_region, ip_country FROM sessions "
                "WHERE username = ? ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 1",
                (str(session.get("username") or ""),),
            ).fetchone()
            if geo_row is not None:
                g = dict(geo_row)
                session = dict(session)
                session["ip_city"] = str(g.get("ip_city") or "")
                session["ip_region"] = str(g.get("ip_region") or "")
                session["ip_country"] = str(g.get("ip_country") or "")
        except (sqlite3.OperationalError, AttributeError):
            pass
    if session is None:
        return {
            "session_token_sig": "",
            "display_name": presence_id[2:] if ":" in presence_id else presence_id,
            "role": "guest" if presence_id.startswith("g:") else "registered",
            "identity_type": "guest" if presence_id.startswith("g:") else "registered",
            "guest_uid": presence_id[2:] if presence_id.startswith("g:") else "",
            "guest_device_id": "",
            "ip": "", "ip_city": "", "ip_region": "", "ip_country": "",
            "latitude": None, "longitude": None, "coord_source": "unknown",
            "user_agent": "", "first_seen_at": "", "last_seen_at": "",
        }
    return _mirror_identity_from_session_sync(conn, presence_id, session)


def _refresh_admin_online_mirror_sync() -> int:
    """以 tracker 候选 + sessions 有效行为准重建镜像表（V3.7.16 子集约束）。"""
    details = get_online_tracker().snapshot_details()
    refreshed_at = _iso(_utc_now())
    now_dt = _utc_now()
    active_ids: List[str] = []
    with _db_connection() as conn:
        sessions = _load_live_session_rows_sync(conn)
        sessions_by_sig = {
            _session_token_sig(s.get("token")): s
            for s in sessions
            if s.get("token")
        }
        for item in details:
            presence_id = str(item["presence_id"])
            # 幽灵行：tracker 有心跳但 sessions 无有效会话 → 不写入镜像表。
            session = _match_session_for_presence(
                presence_id,
                list(item.get("session_sigs") or []),
                sessions,
                sessions_by_sig=sessions_by_sig,
            )
            if session is None:
                continue
            info = _mirror_identity_from_session_sync(conn, presence_id, session)
            age = float(item.get("last_seen_age_seconds") or 0.0)
            heartbeat_at = _iso(now_dt - timedelta(seconds=age))
            active_ids.append(presence_id)
            conn.execute(
                """
                INSERT OR REPLACE INTO admin_online_presence (
                    presence_id, display_name, role, identity_type, guest_uid,
                    guest_device_id, device_presence_id, client_ids, session_count,
                    sse_connections, ip, ip_city, ip_region, ip_country,
                    latitude, longitude, coord_source, user_agent,
                    first_seen_at, last_seen_at, last_heartbeat_at, refreshed_at,
                    session_token_sig
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    presence_id,
                    info["display_name"],
                    info["role"],
                    info["identity_type"],
                    info["guest_uid"],
                    info["guest_device_id"],
                    ",".join(item.get("device_presence_ids") or []),
                    json.dumps(item.get("client_ids") or []),
                    int(item.get("session_count") or 0),
                    int(item.get("sse_connections") or 0),
                    _public_ip_for_display(info["ip"]),
                    info["ip_city"],
                    info["ip_region"],
                    info["ip_country"],
                    info["latitude"],
                    info["longitude"],
                    info["coord_source"],
                    info["user_agent"],
                    info["first_seen_at"],
                    info["last_seen_at"],
                    heartbeat_at,
                    refreshed_at,
                    info["session_token_sig"],
                ),
            )
        if active_ids:
            placeholders = ",".join("?" for _ in active_ids)
            conn.execute(
                f"DELETE FROM admin_online_presence WHERE presence_id NOT IN ({placeholders})",
                active_ids,
            )
        else:
            conn.execute("DELETE FROM admin_online_presence")
    return len(active_ids)


def _load_admin_online_mirror_sync() -> List[Dict[str, Any]]:
    with _db_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM admin_online_presence ORDER BY last_heartbeat_at DESC, presence_id"
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        try:
            item["client_ids"] = json.loads(item.get("client_ids") or "[]")
        except Exception:
            item["client_ids"] = []
        result.append(item)
    return result


async def online_presence_mirror_task(
    interval_seconds: int = ONLINE_MIRROR_REFRESH_SECONDS,
) -> None:
    """后台动态维护管理员在线镜像表；退出时由 lifespan 取消。"""
    while True:
        try:
            await asyncio.to_thread(_refresh_admin_online_mirror_sync)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("管理员在线镜像刷新失败: %s", exc)
        await asyncio.sleep(interval_seconds)


def _list_all_user_stats_sync(limit: int = 500) -> List[Dict[str, Any]]:
    safe_limit = max(1, min(int(limit), 1000))

    with _db_connection() as conn:
        rows = conn.execute(
            """
            SELECT
                username,
                login_count,
                total_login_seconds,
                total_api_calls,
                total_visit_count,
                last_login_at,
                last_logout_at,
                updated_at
            FROM user_metrics
            ORDER BY total_api_calls DESC, login_count DESC, username ASC
            LIMIT ?
            """,
            (safe_limit,),
        ).fetchall()

    return [dict(row) for row in rows]


router = APIRouter(prefix="/api", tags=["statistics"])


@router.post("/log-visit")
async def log_visit(
    request: Request,
    visit_payload: Optional[VisitLogRequest] = None,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> VisitLogResponse:
    """
    功能：记录访问日志（IP/GPS）并写入本地统计表，可选同步 Supabase。

    V3.7.27：本端点由前端进站自动触发，不调用任何上游计费接口，**不消耗配额**。
    此前挂 require_api_access_or_guest，导致每次进入站点都白扣 1 次额度——
    用户「什么都没干，额度就少了」的根因之一。

    参数：
    - visit_payload: 前端上报的 GPS 与权限信息（可选）。
    - session: 当前登录会话（包含角色、游客标识等）。

    返回：
    - success/partial_success/failed 以及事件明细数据。

    处理过程：
    1. 聚合 IP 与 GPS，选择优先坐标源；
    2. 写入 visit_tracking_events 与用户访问统计；
    3. 根据配置尝试同步 Supabase 并返回同步状态。
    """
    username = str(session.get("username") or "unknown")
    role = normalize_role(session.get("role"), username)
    guest_uid = str(session.get("guest_uid") or "").strip()
    guest_device_id = str(session.get("guest_device_id") or "").strip()
    quota_subject = resolve_quota_subject(username, role, guest_uid)

    try:
        client_ip = extract_client_ip(request)
        user_agent = request.headers.get("User-Agent", "Unknown")
        visit_time = get_current_shanghai_time()

        geo_data = await fetch_geolocation(client_ip)

        gps_lng = visit_payload.gps_lng if visit_payload else None
        gps_lat = visit_payload.gps_lat if visit_payload else None
        gps_accuracy = visit_payload.gps_accuracy if visit_payload else None
        gps_error = (visit_payload.gps_error if visit_payload else "") or ""
        # V3.7.14：时间戳统一服务端 UTC+8——忽略前端上报的 gps_timestamp，
        # 避免客户端时钟漂移污染统计口径（前端契约保留该字段以兼容旧客户端）。
        gps_timestamp = datetime.now(SHANGHAI_TZ).isoformat()
        geo_permission = _normalize_geo_permission(
            (visit_payload.geo_permission if visit_payload else "unknown")
        )

        has_valid_gps = _is_valid_lng_lat(gps_lng, gps_lat)
        ip_lng = (geo_data or {}).get("longitude")
        ip_lat = (geo_data or {}).get("latitude")
        has_valid_ip_lng_lat = _is_valid_lng_lat(ip_lng, ip_lat)

        selected_lng: Optional[float]
        selected_lat: Optional[float]

        if has_valid_gps:
            selected_lng = _coerce_float(gps_lng)
            selected_lat = _coerce_float(gps_lat)
            coord_source = "gps"
            if geo_permission in {"unknown", "prompt", "unsupported", "error"}:
                geo_permission = "granted"
        elif has_valid_ip_lng_lat:
            selected_lng = _coerce_float(ip_lng)
            selected_lat = _coerce_float(ip_lat)
            coord_source = "ip"
        else:
            selected_lng = None
            selected_lat = None
            coord_source = "unknown"

        encoded_pos = (
            encode_pos(selected_lng, selected_lat)
            if selected_lng is not None and selected_lat is not None
            else "0"
        )

        visit_record = {
            "username": username,
            "ip": (geo_data or {}).get("ip", client_ip),
            "city": (geo_data or {}).get("city", "Unknown"),
            "latitude": selected_lat,
            "longitude": selected_lng,
            "visit_time": visit_time,
            "user_agent": user_agent,
        }

        event_record = {
            "username": username,
            "role": role,
            "guest_uid": guest_uid,
            "quota_subject": quota_subject,
            "ip": (geo_data or {}).get("ip", client_ip),
            "ip_city": (geo_data or {}).get("city", "Unknown"),
            "ip_region": (geo_data or {}).get("region", "Unknown"),
            "ip_country": (geo_data or {}).get("country", "Unknown"),
            "latitude": selected_lat,
            "longitude": selected_lng,
            "coord_source": coord_source,
            "geo_permission": geo_permission,
            "gps_accuracy": gps_accuracy,
            "gps_error": gps_error,
            "gps_timestamp": gps_timestamp,
            "encoded_pos": encoded_pos,
            "visit_time": visit_time,
            "user_agent": user_agent,
            "created_at": _iso(_utc_now()),
            "supabase_sync_status": "pending",
            "supabase_sync_error": "",
            "supabase_synced_at": None,
        }

        await asyncio.to_thread(_record_visit_sync, username, visit_record)
        event_id = await asyncio.to_thread(_insert_visit_tracking_event_sync, event_record)

        if role == "guest" and guest_uid:
            await asyncio.to_thread(
                _upsert_guest_identity_record_sync,
                {
                    "guest_uid": guest_uid,
                    "username": username,
                    "role": role,
                    "guest_device_id": guest_device_id,
                    "ip": (geo_data or {}).get("ip", client_ip),
                    "coord_source": coord_source,
                    "geo_permission": geo_permission,
                    "encoded_pos": encoded_pos,
                    "latitude": selected_lat,
                    "longitude": selected_lng,
                    "user_agent": user_agent,
                },
            )

        supabase_status = "skipped"
        supabase_error = ""

        supabase = SupabaseClient(SUPABASE_URL, SUPABASE_KEY, SUPABASE_VISITS_TABLE)
        if not SUPABASE_URL or not SUPABASE_KEY:
            supabase_status = "skipped"
            supabase_error = "Supabase 未配置，已仅写入本地 visit_tracking_events 表"
            await asyncio.to_thread(
                _update_visit_tracking_sync_status_sync,
                event_id,
                supabase_status,
                supabase_error,
                None,
            )
        else:
            supabase_payload = _build_supabase_visit_payload({
                **event_record,
                "id": event_id,
            })

            synced, sync_error = await supabase.insert(supabase_payload)
            if synced:
                supabase_status = "success"
                await asyncio.to_thread(
                    _update_visit_tracking_sync_status_sync,
                    event_id,
                    supabase_status,
                    "",
                    _iso(_utc_now()),
                )
            else:
                supabase_status = "failed"
                supabase_error = str(sync_error or "Supabase 写入失败")
                await asyncio.to_thread(
                    _update_visit_tracking_sync_status_sync,
                    event_id,
                    supabase_status,
                    supabase_error,
                    None,
                )

        response_data = {
            **visit_record,
            "event_id": event_id,
            "role": role,
            "guest_uid": guest_uid,
            "quota_subject": quota_subject,
            "coord_source": coord_source,
            "geo_permission": geo_permission,
            "gps_accuracy": gps_accuracy,
            "encoded_pos": encoded_pos,
            "supabase_sync_status": supabase_status,
            "supabase_sync_error": supabase_error,
            "storage_table": "visit_tracking_events",
        }

        if coord_source == "unknown":
            return VisitLogResponse(
                status="partial_success",
                message="访问已记录，但未获取到可用经纬度",
                data=response_data,
            )

        return VisitLogResponse(
            status="success",
            message="访问记录成功保存",
            data=response_data,
        )

    except Exception as exc:
        logger.error("log_visit 异常: %s", str(exc))
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="记录访问失败，请稍后重试",
        )


@router.get("/statistics/center")
async def get_center_statistics(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """
    功能：获取用户中心聚合数据。

    返回：
    - 当前用户信息、配额、个人统计、全站实时统计、公告、留言等。
    """
    username = str(session.get("username") or "")
    role = normalize_role(session.get("role"), username)
    quota_subject = resolve_quota_subject(username, role, session.get("guest_uid"))
    token = str(session.get("token") or "")

    def _load_center_bundle_sync():
        return (
            get_user_quota_snapshot_sync(username, role, quota_subject),
            _get_self_stats_sync(username, token),
            _get_realtime_global_stats_sync(),
            _get_admin_contact_sync(),
            _list_recent_messages_sync(30),
            _get_active_announcement_sync(username),
        )

    quota, self_stats, realtime, admin_contact, messages, announcement = await asyncio.to_thread(
        _load_center_bundle_sync
    )
    merged_realtime = _merge_online_tracker(realtime, include_userlist=False)

    return {
        "status": "success",
        "user": _build_center_user_payload(session, username, role),
        "quota": quota,
        "self_stats": self_stats,
        # V3.7.28 隐私：用户中心是任意访客可达路由，不返回在线用户名名单。
        "realtime": merged_realtime,
        "admin_contact": admin_contact,
        "messages": messages,
        "announcement": announcement,
    }


@router.get("/statistics/realtime")
async def get_realtime_statistics(
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """功能：获取全站实时统计快照。

    V3.7.28 隐私：本端点仅需只读访问权（游客可调），因此不返回
    `realtime_online_userlist`；在线名单只保留在管理员调试端点。
    """
    realtime = await asyncio.to_thread(_get_realtime_global_stats_sync)
    merged_realtime = await asyncio.to_thread(_merge_online_tracker, realtime, include_userlist=False)
    return {
        "status": "success",
        "data": merged_realtime,
    }


@router.post("/statistics/messages")
async def create_user_message(
    payload: UserMessageCreateRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """
    功能：发布用户留言。

    V3.7.27：留言是站内写库操作，不触发上游计费调用，故不消耗配额
    （此前挂计费依赖，用户发一条留言即扣 1 次额度）。

    参数：
    - payload.content: 留言内容（1~500 字）。

    返回：
    - 新留言 ID 与基础字段。
    """
    username = str(session.get("username") or "")
    content = str(payload.content or "").strip()

    if not content:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="留言内容不能为空",
        )

    if len(content) > 500:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="留言内容不能超过 500 字",
        )

    message_id = await asyncio.to_thread(_create_user_message_sync, username, content)

    return {
        "status": "success",
        "message": "留言已发布",
        "data": {
            "id": message_id,
            "username": username,
            "content": content,
        },
    }


@router.get("/statistics/messages")
async def list_user_messages(
    _session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：查询最近留言列表。"""
    messages = await asyncio.to_thread(_list_recent_messages_sync, 50)
    return {
        "status": "success",
        "data": messages,
    }


@router.get("/announcement/current")
async def get_current_announcement(
    session: Dict[str, Any] = Depends(require_api_access_or_guest_readonly),
) -> Dict[str, Any]:
    """功能：读取当前用户可见的有效公告。

    前端 PersistentAnnouncementBar 每 20s 自动轮询，属只读自动请求，不刷新在线活跃时间。
    """
    username = str(session.get("username") or "")
    announcement = await asyncio.to_thread(_get_active_announcement_sync, username)
    return {
        "status": "success",
        "data": announcement,
    }


@router.post("/announcement/dismiss")
async def dismiss_announcement(
    payload: DismissAnnouncementRequest,
    session: Dict[str, Any] = Depends(require_api_access_or_guest_noconsume),
) -> Dict[str, Any]:
    """功能：将指定公告标记为“当前用户已忽略”。"""
    username = str(session.get("username") or "")
    announcement_id = int(payload.announcement_id)

    await asyncio.to_thread(_dismiss_announcement_sync, username, announcement_id)

    return {
        "status": "success",
        "message": "公告已隐藏",
    }


@router.get("/statistics/users")
async def list_all_user_statistics(
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员查看全体用户统计指标列表。"""
    rows = await asyncio.to_thread(_list_all_user_stats_sync, 800)
    return {
        "status": "success",
        "data": rows,
    }


@router.get("/statistics/admin/online-users")
async def admin_list_online_users(
    refresh: int = Query(default=0, ge=0, le=1),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """管理员查看“当前在线”用户明细（身份、IP、设备、心跳时间等）。

    数据来自 admin_online_presence 镜像表，由后台任务每 10s 以内存 tracker 真值
    动态维护；传 ?refresh=1 可强制立即同步一次（仅管理员可用）。
    """
    if refresh:
        await asyncio.to_thread(_refresh_admin_online_mirror_sync)
    rows = await asyncio.to_thread(_load_admin_online_mirror_sync)
    return {
        "status": "success",
        "count": len(rows),
        "data": rows,
    }


@router.get("/statistics/admin/visit-events")
async def admin_list_visit_events(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    username: str = Query(default=""),
    coord_source: str = Query(default=""),
    geo_permission: str = Query(default=""),
    sync_status: str = Query(default=""),
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """
    功能：管理员分页查询访问事件。

    参数：
    - limit/offset: 分页。
    - username/coord_source/geo_permission/sync_status: 可选过滤条件。
    """
    def _list_events_with_total_sync():
        rows_data = _list_visit_tracking_events_sync(
            limit, offset, username, coord_source, geo_permission, sync_status
        )
        where_sql, params = _build_visit_events_where(
            username, coord_source, geo_permission, sync_status
        )
        with _db_connection() as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) FROM visit_tracking_events WHERE {where_sql}",
                params,
            ).fetchone()
        return rows_data, int(total_row[0]) if total_row else 0

    rows, total = await asyncio.to_thread(_list_events_with_total_sync)
    return {
        "status": "success",
        "data": rows,
        "total": total,
    }


@router.get("/statistics/admin/visit-events/{event_id}")
async def admin_get_visit_event(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员按 ID 查询单条访问事件。"""
    row = await asyncio.to_thread(_get_visit_tracking_event_sync, event_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )
    return {
        "status": "success",
        "data": row,
    }


@router.post("/statistics/admin/visit-events")
async def admin_create_visit_event(
    payload: AdminVisitEventCreateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员手工创建访问事件。"""
    row_id = await asyncio.to_thread(_create_visit_tracking_event_admin_sync, payload)
    return {
        "status": "success",
        "message": "访问记录创建成功",
        "data": {"id": row_id},
    }


@router.put("/statistics/admin/visit-events/{event_id}")
async def admin_update_visit_event(
    event_id: int,
    payload: AdminVisitEventUpdateRequest,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员更新指定访问事件。"""
    affected = await asyncio.to_thread(_update_visit_tracking_event_admin_sync, event_id, payload)
    if affected <= 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录或没有可更新字段",
        )
    return {
        "status": "success",
        "message": "访问记录更新成功",
        "data": {"affected": affected},
    }


@router.delete("/statistics/admin/visit-events/{event_id}")
async def admin_delete_visit_event(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """功能：管理员删除指定访问事件。"""
    affected = await asyncio.to_thread(_delete_visit_tracking_event_sync, event_id)
    if affected <= 0:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )
    return {
        "status": "success",
        "message": "访问记录删除成功",
        "data": {"affected": affected},
    }


@router.post("/statistics/admin/visit-events/{event_id}/sync-supabase")
async def admin_sync_visit_event_to_supabase(
    event_id: int,
    _session: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    """
    功能：管理员手工触发单条访问事件同步到 Supabase。

    返回：
    - success/partial_success 以及同步结果明细。
    """
    row = await asyncio.to_thread(_get_visit_tracking_event_sync, event_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="未找到访问记录",
        )

    if not SUPABASE_URL or not SUPABASE_KEY:
        await asyncio.to_thread(
            _update_visit_tracking_sync_status_sync,
            event_id,
            "skipped",
            "Supabase 未配置，无法同步",
            None,
        )
        return {
            "status": "partial_success",
            "message": "Supabase 未配置，已保留本地记录",
            "data": {
                "event_id": event_id,
                "synced": False,
                "reason": "missing supabase config",
            },
        }

    supabase = SupabaseClient(SUPABASE_URL, SUPABASE_KEY, SUPABASE_VISITS_TABLE)
    payload = _build_supabase_visit_payload(row)
    synced, sync_error = await supabase.insert(payload)

    if synced:
        await asyncio.to_thread(
            _update_visit_tracking_sync_status_sync,
            event_id,
            "success",
            "",
            _iso(_utc_now()),
        )
        return {
            "status": "success",
            "message": "已同步到 Supabase",
            "data": {
                "event_id": event_id,
                "synced": True,
            },
        }

    await asyncio.to_thread(
        _update_visit_tracking_sync_status_sync,
        event_id,
        "failed",
        str(sync_error or "Supabase 同步失败"),
        None,
    )
    return {
        "status": "partial_success",
        "message": "Supabase 同步失败，已保留本地记录",
        "data": {
            "event_id": event_id,
            "synced": False,
            "error": str(sync_error or "Supabase sync failed"),
        },
    }
