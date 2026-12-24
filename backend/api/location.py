"""
地理定位服务模块

功能：
- IP 定位：通过 services/ip_geo 统一服务（支持多服务降级 + 缓存）
- 反向地理编码：后端代理多服务选择
- 访问追踪：记录用户访问时的位置和设备信息
"""

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

# 北京时间（UTC+8）
_BEIJING_TZ = timezone(timedelta(hours=8))

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from config import get_str

from api.auth import require_api_access_or_guest, resolve_optional_session
from services import ip_geo_service
from core.coord_transform import wgs2gcj

logger = logging.getLogger(__name__)

# V3.7.14：旧 visit_tracking 表（只写不读）已停止写入，动态建表标志随之移除。

# ==================== 配置 ====================

NOMINATIM_ENDPOINT = get_str("NOMINATIM_BASE_URL")
AMAP_REVERSE_GEOCODE_ENDPOINT = f"{get_str('AMAP_REST_ROOT')}/v3/geocode/regeo"

# ==================== 请求/响应模型 ====================


class IpLocateRequest(BaseModel):
    """IP 定位请求"""
    ip: str = Field(default="", description="IP 地址，留空则使用客户端 IP")
    prefer_free_service: bool = Field(default=False, description="优先使用免费服务")
    silent: bool = Field(default=False, description="错误是否静默处理")


class ReverseGeocodeRequest(BaseModel):
    """反向地理编码请求"""
    lng: float = Field(..., ge=-180, le=180, description="经度 [-180, 180]")
    lat: float = Field(..., ge=-90, le=90, description="纬度 [-90, 90]")
    prefer_service: str = Field(default="auto", description="优先服务: auto/amap/tianditu/nominatim")
    silent: bool = Field(default=False, description="错误是否静默处理")


class TrackVisitRequest(BaseModel):
    """访问追踪请求"""
    user_agent: str = Field(default="", description="用户代理字符串")
    referrer: str = Field(default="", description="页面来源")


class IpLocateResponse(BaseModel):
    """IP 定位响应"""
    ok: bool
    status: str
    city: Optional[str] = None
    province: Optional[str] = None
    country: Optional[str] = None
    adcode: Optional[str] = None
    extent: Optional[list] = None  # [minLon, minLat, maxLon, maxLat]
    source: str  # "amap" or "free"


class ReverseGeocodeResponse(BaseModel):
    """反向地理编码响应"""
    formattedAddress: Optional[str] = None
    province: Optional[str] = None
    city: Optional[str] = None
    district: Optional[str] = None
    township: Optional[str] = None
    adcode: Optional[str] = None
    source: str  # "amap", "tianditu", "nominatim", etc.


class TrackVisitResponse(BaseModel):
    """访问追踪响应"""
    ip: str
    city: Optional[str] = None
    province: Optional[str] = None
    country: Optional[str] = None
    timestamp: str
    tracked: bool


def _resolve_amap_key() -> str:
    """读取 L2 高德 key；旧部署若仍写 env，则作为兜底兼容。"""
    try:
        from api.api_keys_management import _get_api_key_candidates_sync

        candidates = _get_api_key_candidates_sync("amap_key")
        if candidates:
            return str(candidates[0] or "").strip()
    except Exception:
        logger.debug("读取 L2 高德 key 失败，回退到 env 兜底", exc_info=True)
    return (
        get_str("AMAP_WEB_SERVICE_KEY", "")
        or get_str("AMAP_KEY", "")
        or get_str("GAODE_KEY", "")
    )


# ==================== 辅助函数 ====================


def get_client_ip(request: Request) -> str:
    """获取客户端 IP 地址"""
    # 检查代理头
    if "x-forwarded-for" in request.headers:
        return request.headers["x-forwarded-for"].split(",")[0].strip()
    if "x-real-ip" in request.headers:
        return request.headers["x-real-ip"]
    return request.client.host if request.client else "127.0.0.1"


async def amap_reverse_geocode(lng: float, lat: float, client: httpx.AsyncClient) -> Optional[Dict[str, Any]]:
    """
    调用高德反向地理编码 API

    Args:
        lng, lat: WGS-84 坐标（函数内部自动转换为 GCJ-02）
        client: 共享 httpx 客户端

    Returns:
        成功时返回 {formattedAddress, province, city, district, adcode}，失败时返回 None
    """
    amap_key = _resolve_amap_key()
    if not amap_key:
        logger.warning("高德 Web 服务 Key 未配置（L2 api_keys.amap_key）")
        return None

    # 高德 API 要求 GCJ-02 坐标，将输入的 WGS-84 转换为 GCJ-02
    gcj_lng, gcj_lat = wgs2gcj(lng, lat)

    try:
        response = await client.get(
            AMAP_REVERSE_GEOCODE_ENDPOINT,
            params={"location": f"{gcj_lng},{gcj_lat}", "key": amap_key, "extensions": "all"},
        )
        data = response.json()

        if data.get("status") == "1" and data.get("regeocode"):
            regeo = data["regeocode"]
            ac = regeo.get("address_component", {})
            def _as_str(val: Any) -> str:
                return val.strip() if isinstance(val, str) else ""

            return {
                "formattedAddress": _as_str(regeo.get("formatted_address")),
                "province": _as_str(ac.get("province")),
                "city": _as_str(ac.get("city")),
                "district": _as_str(ac.get("district")),
                "township": _as_str(ac.get("township")),
                "adcode": _as_str(ac.get("adcode")),
            }
        return None
    except Exception as e:
        logger.error(f"高德反向地理编码异常: {str(e)}")
        return None


async def nominatim_reverse_geocode(lng: float, lat: float, client: httpx.AsyncClient) -> Optional[Dict[str, Any]]:
    """
    调用 Nominatim 反向地理编码 API（免费）

    Args:
        lng, lat: 坐标
        client: 共享 httpx 客户端

    Returns:
        成功时返回 {formattedAddress, city, province}，失败时返回 None
    """
    try:
        response = await client.get(
            f"{NOMINATIM_ENDPOINT}/reverse",
            params={"lon": lng, "lat": lat, "format": "json", "zoom": 10, "addressdetails": 1},
            headers={"User-Agent": "WebGIS"},
        )
        data = response.json()
        address = data.get("address", {})
        return {
            "formattedAddress": data.get("display_name"),
            "province": address.get("state"),
            "city": address.get("city"),
            "district": address.get("county"),
            "township": None,
            "adcode": None,
        }
    except Exception as e:
        logger.error(f"Nominatim 反向地理编码异常: {str(e)}")
        return None


# ==================== 路由 ====================

router = APIRouter(prefix="/api/v1", tags=["location"])


@router.post("/location/ip-locate", response_model=Dict[str, Any])
async def ip_locate(
    request_data: IpLocateRequest,
    request: Request,
    current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
):
    """
    统一 IP 定位接口

    使用统一的 IP 定位服务，支持：
    - 多服务降级：高德 → ip-api.com → ipapi.co
    - 内存缓存（TTL 1小时）
    - 自动选择最优服务

    V3.7.27 计费口径：本端点会调用高德 IP 定位（上游计费接口），故与
    /api/proxy/* 保持一致，**消耗 1 次配额**。此前挂 resolve_optional_session
    完全不扣费，属「该扣未扣」；额度不足时返回 402。
    调用方若只是进站自动定位，可传 prefer_free_service=true 走免费服务。
    """
    import ipaddress

    ip = request_data.ip.strip() or get_client_ip(request)

    # 输入校验：验证 IP 格式合法（防止注入/绕过）
    if request_data.ip.strip():
        try:
            ipaddress.ip_address(request_data.ip.strip())
        except ValueError:
            return {
                "code": 400,
                "data": {"ok": False},
                "message": "IP 地址格式不合法",
            }

    # V3.7.14：统一走 IP 地理中枢——显式 ip 用 resolve_ip_geo（保留 prefer_free_service 口径），
    # 无显式 ip 用 get_request_geo（复用入口中间件已解析的结果，同一请求不重复解析）。
    from services.request_geo import get_request_geo, resolve_ip_geo

    prefer_amap = not request_data.prefer_free_service
    geo = (
        await resolve_ip_geo(ip, prefer_amap=prefer_amap)
        if request_data.ip.strip()
        else await get_request_geo(request, prefer_amap=prefer_amap)
    )

    if geo.resolved:
        return {
            "code": 200,
            "data": {
                "ok": True,
                "status": "1",
                "source": geo.source,
                "ip": geo.ip,
                "city": geo.city,
                "province": geo.region,
                "country": geo.country,
                "country_code": geo.country_code,
                "adcode": "",  # 高德特有字段，其他服务为空
                "extent": None,
                "latitude": geo.latitude,
                "longitude": geo.longitude,
            },
            "message": "success"
        }

    return {
        "code": 400,
        "data": {"ok": False},
        "message": "IP 定位失败"
    }


@router.post("/location/reverse", response_model=Dict[str, Any])
async def reverse_geocode(
    request_data: ReverseGeocodeRequest,
    request: Request,
    current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
):
    """
    反向地理编码接口，支持多个服务

    prefer_service 优先级：
    - "auto": 自动选择（高德 > Nominatim）
    - "amap": 仅使用高德
    - "nominatim": 仅使用 Nominatim

    V3.7.27 计费口径：与 /api/proxy/amap/geocode/regeo 同源（同一高德上游），
    此前本端点挂 resolve_optional_session 完全不扣费，形成「同一能力两条路径、
    一条计费一条免计费」的漏洞；现统一消耗 1 次配额，不足返回 402。
    """
    client = getattr(request.app.state, "http_client", None)
    if client is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="HTTP 客户端尚未初始化，请稍后重试",
        )

    if request_data.prefer_service == "auto":
        # 自动选择：尝试高德 → Nominatim
        result = await amap_reverse_geocode(request_data.lng, request_data.lat, client)
        if result:
            return {
                "code": 200,
                "data": {**result, "source": "amap"},
                "message": "success",
            }

    elif request_data.prefer_service == "amap":
        result = await amap_reverse_geocode(request_data.lng, request_data.lat, client)
        if result:
            return {
                "code": 200,
                "data": {**result, "source": "amap"},
                "message": "success",
            }
        else:
            return {"code": 400, "data": {"ok": False}, "message": "高德反向地理编码失败"}

    # 使用 Nominatim（总是可用）
    result = await nominatim_reverse_geocode(request_data.lng, request_data.lat, client)
    if result:
        return {
            "code": 200,
            "data": {
                **result,
                "source": "nominatim"
            },
            "message": "success"
        }
    
    return {
        "code": 400,
        "data": {"ok": False},
        "message": "反向地理编码失败"
    }


@router.post("/location/track-visit", response_model=Dict[str, Any])
async def track_visit(
    request_data: TrackVisitRequest,
    request: Request,
    current_user: Optional[Dict[str, Any]] = Depends(resolve_optional_session),
):
    """
    记录用户访问时的位置信息

    - 使用统一的 IP 定位服务（带缓存）
    - 记录到数据库
    - 与用户关联（如已登陆）
    """

    # V3.7.14：时间戳统一服务端 UTC+8（不使用前端上报的 gps_timestamp，避免时钟漂移）
    timestamp = datetime.now(_BEIJING_TZ).isoformat()

    # V3.7.14：统一走 IP 地理中枢（惰性解析，同一请求内复用 request.state）
    from services.request_geo import get_request_geo

    geo = await get_request_geo(request)
    # V3.7.14：落库 IP 与地理信息同源，统一用中枢校验后的 IP，避免「A 的 IP + B 的城市」。
    ip = geo.ip or get_client_ip(request)
    city = geo.city or None
    province = geo.region or None
    country = geo.country or None

    # V3.7.14：口径统一——写入 visit_tracking_events（统计源），不再写只写不读的 visit_tracking。
    # 旧表保留不删（历史数据），但停止写入；写入函数自带默认值兜底。
    from api.statistics import _insert_visit_tracking_event_sync

    username = str(current_user.get("username") or "") if current_user else ""
    role = str(current_user.get("role") or "") if current_user else ""
    try:
        event_record = {
            "username": username or "unknown",
            "role": role or "guest",
            "guest_uid": str(current_user.get("guest_uid") or "") if current_user else "",
            "quota_subject": username or "unknown",
            "ip": ip,
            "ip_city": city or "Unknown",
            "ip_region": province or "Unknown",
            "ip_country": country or "Unknown",
            "latitude": geo.latitude,
            "longitude": geo.longitude,
            # 本端点只有 IP 定位，坐标来源固定 ip
            "coord_source": "ip" if geo.latitude is not None else "unknown",
            "geo_permission": "unknown",
            "gps_timestamp": "",  # 服务端时间已写入 visit_time
            "visit_time": timestamp,
            "user_agent": request_data.user_agent[:500] or "Unknown",
        }
        await asyncio.to_thread(_insert_visit_tracking_event_sync, event_record)

        return {
            "code": 200,
            "data": {
                "ip": ip,
                "city": city,
                "province": province,
                "country": country,
                "timestamp": timestamp,
                "tracked": True
            },
            "message": "success"
        }
    except Exception as e:
        logger.error(f"访问追踪保存失败: {str(e)}")
        # 即使保存失败，也返回成功（避免影响前端）
        return {
            "code": 200,
            "data": {
                "ip": ip,
                "city": city,
                "province": province,
                "country": country,
                "timestamp": timestamp,
                "tracked": False
            },
            "message": "location detected but not persisted"
        }
