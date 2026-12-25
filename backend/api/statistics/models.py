"""Constants and Pydantic models for statistics, messages, announcements, and visit events."""

from typing import Optional

import httpx
from pydantic import BaseModel, Field

from config import get_settings
from core.time_utils import BEIJING_TZ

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
