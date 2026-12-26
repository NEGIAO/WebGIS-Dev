"""
高德路径规划后端代理模块（V3.7.54）。

目标：
1) 驾车 / 公交 / 步行 / 骑行四类路径规划统一走后端代理，前端不直连高德。
2) 复用 `api.external_proxy` 的高德 key 池、配额与错误映射，不另起一套计费逻辑。
3) 在代理层收敛上游差异：坐标校验、驾车固定 extensions=all、公交必填 city 由后端补齐、骑行走 v4。

说明：本模块与 `api.external_proxy` 互相引用（对方 include 本模块路由，本模块调用对方的
`_request_amap_json`），因此该调用走函数内延迟导入，避免模块级循环依赖。
"""

import re
from typing import Any, Dict

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from api.auth import require_api_access_or_guest

router = APIRouter(prefix="/api/proxy", tags=["external-proxy"])

AMAP_LOCATION_PATTERN = re.compile(r"^-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?$")


async def _request_amap_json(
    request: Request,
    upstream_path: str,
    endpoint_name: str,
    *,
    params: Dict[str, Any],
) -> Dict[str, Any]:
    """延迟导入调用统一高德请求通道（key 池轮换 + 状态映射）。"""
    from api import external_proxy  # noqa: PLC0415  函数内导入，打破模块级循环依赖

    return await external_proxy._request_amap_json(
        request,
        upstream_path,
        endpoint_name,
        params=params,
    )


def _normalize_amap_location(raw: str, field_name: str) -> str:
    """校验并规范化 `lng,lat`（GCJ-02）坐标串。"""
    compact = str(raw or "").strip()
    if not AMAP_LOCATION_PATTERN.fullmatch(compact):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 {field_name} 必须为 lng,lat 形式的坐标",
        )

    lng_text, lat_text = compact.split(",", 1)
    try:
        lng = float(lng_text)
        lat = float(lat_text)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 {field_name} 坐标无法解析为数字",
        ) from exc

    if not (-180.0 <= lng <= 180.0 and -90.0 <= lat <= 90.0):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 {field_name} 坐标超出有效经纬度范围",
        )

    return f"{lng:.6f},{lat:.6f}"


async def _resolve_amap_city_code(request: Request, location: str) -> str:
    """用逆地理编码解析坐标所在城市（citycode），供公交规划填充必填的 city。"""
    payload = await _request_amap_json(
        request,
        "/v3/geocode/regeo",
        "direction_city_resolve",
        params={"location": location, "extensions": "base"},
    )
    component = (payload.get("regeocode") or {}).get("addressComponent") or {}
    citycode = str(component.get("citycode") or "").strip()
    if citycode:
        return citycode

    city = str(component.get("city") or "").strip()
    if city and isinstance(component.get("city"), str):
        return city

    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="无法解析起点所在城市，公交规划缺少必填参数 city",
    )


@router.get("/amap/direction/driving")
async def proxy_amap_direction_driving(
    request: Request,
    origin: str = Query(..., min_length=3, max_length=80),
    destination: str = Query(..., min_length=3, max_length=80),
    strategy: int = Query(default=0, ge=0, le=9),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德驾车路径规划代理。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。
    - strategy: 0 速度优先、1 费用优先、2 距离优先、3 不走快速路、4 躲避拥堵、
      5 多策略、6 不走高速、7 不走高速且避免收费、8 躲避收费和拥堵、9 不走高速且躲避收费和拥堵。

    返回：
    - 原样转发高德 `/v3/direction/driving` JSON 响应（extensions=all，含 steps 与 tmcs 路况）。

    处理过程：
    1. 校验坐标格式与范围；
    2. 固定 extensions=all 以拿到分段 polyline 与路况；
    3. 走统一高德 key 池与错误映射。
    """
    return await _request_amap_json(
        request,
        "/v3/direction/driving",
        "direction_driving",
        params={
            "origin": _normalize_amap_location(origin, "origin"),
            "destination": _normalize_amap_location(destination, "destination"),
            "strategy": int(strategy),
            "extensions": "all",
        },
    )


@router.get("/amap/direction/transit")
async def proxy_amap_direction_transit(
    request: Request,
    origin: str = Query(..., min_length=3, max_length=80),
    destination: str = Query(..., min_length=3, max_length=80),
    city: str = Query(default="", max_length=40),
    cityd: str = Query(default="", max_length=40),
    strategy: int = Query(default=0, ge=0, le=5),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德公交路径规划代理（跨城综合换乘）。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。
    - city: 起点城市（城市名 / citycode / adcode）。高德要求必填；留空时由后端用逆地理编码解析。
    - cityd: 终点城市，仅跨城时需要；留空且与起点不同城时由后端解析补齐。
    - strategy: 0 最快捷、1 最经济、2 最少换乘、3 最少步行、4 最舒适、5 不乘地铁。

    返回：
    - 原样转发高德 `/v3/direction/transit/integrated` JSON 响应（extensions=all）。

    处理过程：
    1. 校验坐标；
    2. 补齐 city / cityd（缺省时额外调用一次逆地理编码，失败即报错，不静默猜城市）；
    3. 走统一高德 key 池与错误映射。
    """
    normalized_origin = _normalize_amap_location(origin, "origin")
    normalized_destination = _normalize_amap_location(destination, "destination")

    origin_city = str(city or "").strip()
    if not origin_city:
        origin_city = await _resolve_amap_city_code(request, normalized_origin)

    destination_city = str(cityd or "").strip()
    if not destination_city:
        resolved_destination_city = await _resolve_amap_city_code(request, normalized_destination)
        if resolved_destination_city != origin_city:
            destination_city = resolved_destination_city

    upstream_params: Dict[str, Any] = {
        "origin": normalized_origin,
        "destination": normalized_destination,
        "city": origin_city,
        "strategy": int(strategy),
        "extensions": "all",
    }
    if destination_city:
        upstream_params["cityd"] = destination_city

    return await _request_amap_json(
        request,
        "/v3/direction/transit/integrated",
        "direction_transit",
        params=upstream_params,
    )


@router.get("/amap/direction/walking")
async def proxy_amap_direction_walking(
    request: Request,
    origin: str = Query(..., min_length=3, max_length=80),
    destination: str = Query(..., min_length=3, max_length=80),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德步行路径规划代理。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。

    返回：
    - 原样转发高德 `/v3/direction/walking` JSON 响应。
    """
    return await _request_amap_json(
        request,
        "/v3/direction/walking",
        "direction_walking",
        params={
            "origin": _normalize_amap_location(origin, "origin"),
            "destination": _normalize_amap_location(destination, "destination"),
        },
    )


@router.get("/amap/direction/riding")
async def proxy_amap_direction_riding(
    request: Request,
    origin: str = Query(..., min_length=3, max_length=80),
    destination: str = Query(..., min_length=3, max_length=80),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德骑行路径规划代理。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。

    返回：
    - 原样转发高德 `/v4/direction/bicycling` JSON 响应（v4 顶层字段为 `data`）。

    说明：骑行接口是 v4，与 v3 的差异仅在顶层结构，状态与错误映射沿用统一逻辑。
    """
    return await _request_amap_json(
        request,
        "/v4/direction/bicycling",
        "direction_riding",
        params={
            "origin": _normalize_amap_location(origin, "origin"),
            "destination": _normalize_amap_location(destination, "destination"),
        },
    )
