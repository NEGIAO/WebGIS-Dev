"""
高德路径规划后端代理模块（V3.7.54）。

目标：
1) 驾车 / 公交 / 步行 / 骑行四类路径规划统一走后端代理，前端不直连高德。
2) 复用 `api.external_proxy` 的高德 key 池、配额与错误映射，不另起一套计费逻辑。
3) 在代理层收敛上游差异：坐标校验、驾车固定 extensions=all、公交必填 city 由后端补齐、骑行走 v4。

说明：本模块与 `api.external_proxy` 互相引用（本模块路由在 `app.py` 与对方路由**并列**挂载、
本模块调用对方的 `_request_amap_json`），因此该调用走函数内延迟导入，避免模块级循环依赖。
"""

import asyncio
import math
import re
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from api.auth import require_api_access_or_guest

# 本 router 由 app.py 与 `api.external_proxy.router` **并列**挂载（不再 include 进对方）：
# 曾因「子 router 自带 /api/proxy + 被 include 进同样带 /api/proxy 的父 router」拼成
# `/api/proxy/api/proxy/...` 双前缀，前端请求单前缀恒 404（V3.7.58 修复）。
router = APIRouter(prefix="/api/proxy", tags=["external-proxy"])

AMAP_LOCATION_PATTERN = re.compile(r"^-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?$")
MAX_WAYPOINTS = 16
MAX_AVOID_POLYGONS = 32
MIN_AVOID_VERTICES = 3
MAX_AVOID_VERTICES = 16
MAX_AVOID_AREA_KM2 = 81.0

AmapPayloadTransform = Callable[[Dict[str, Any]], Dict[str, Any]]


def _normalize_amap_v4_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    """把高德 v4 信封归一化为 v3 形状（v4 用 errcode/errmsg/errdetail，没有 status/infocode）。

    v4 骑行 `/v4/direction/bicycling` 成功时 `errcode = 0`；统一通道只认 v3 的 `status == "1"`，
    不归一化会把成功响应判成失败（502，status=unknown / infocode=unknown）。
    失败时把 `errcode` 映射为 `infocode`，沿用既有错误码→HTTP 状态映射与密钥池重试。
    已含 `status` 或没有 `errcode` 的载荷原样返回。
    """
    if not isinstance(payload, dict) or "status" in payload or "errcode" not in payload:
        return payload

    raw_errcode = payload.get("errcode")
    errcode = str("" if raw_errcode is None else raw_errcode).strip()
    succeeded = errcode in {"0", "0.0"}
    reason = str(payload.get("errmsg") or payload.get("errdetail") or "").strip()

    normalized = dict(payload)
    normalized["status"] = "1" if succeeded else "0"
    normalized["info"] = reason or ("OK" if succeeded else "高德接口返回失败")
    if not succeeded:
        normalized["infocode"] = errcode
    return normalized


async def _request_amap_json(
    request: Request,
    upstream_path: str,
    endpoint_name: str,
    *,
    params: Dict[str, Any],
    payload_transform: Optional[AmapPayloadTransform] = None,
) -> Dict[str, Any]:
    """延迟导入调用统一高德请求通道（key 池轮换 + 状态映射）。"""
    from api import external_proxy  # noqa: PLC0415  函数内导入，打破模块级循环依赖

    if payload_transform is None:
        return await external_proxy._request_amap_json(
            request,
            upstream_path,
            endpoint_name,
            params=params,
        )

    return await external_proxy._request_amap_json(
        request,
        upstream_path,
        endpoint_name,
        params=params,
        payload_transform=payload_transform,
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


def _optional_upstream_int(
    value: Any,
    field_name: str,
    min_value: int,
    max_value: int,
) -> Optional[int]:
    """提取可选整型扩展参数：仅在显式传入合法 int 时透传给上游。

    - HTTP 请求越界由 FastAPI `Query(ge/le)` 提前拦截为 422；
    - 未传（None）或单测直接调用协程时省略参数（默认值是 `Query` 描述符对象）→ 返回 None，不写入上游参数，
      保持上游默认值与旧请求形态不变；
    - 直接协程调用显式传入越界值 → 抛 400（不静默夹取掩盖调用方错误）。
    """
    if value is None or isinstance(value, bool) or not isinstance(value, int):
        return None
    if not (min_value <= value <= max_value):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 {field_name} 取值必须在 {min_value}..{max_value} 之间",
        )
    return int(value)


def _clean_query_str(value: Any) -> str:
    """提取可选字符串参数；省略参数的直接协程调用会得到 `Query` 对象，统一归为空串。"""
    return value.strip() if isinstance(value, str) else ""


def _normalize_waypoints(raw: str) -> str:
    """校验并归一化高德驾车途经点串（1..16 个 `lng,lat`，分号分隔）。"""
    parts = [part.strip() for part in raw.split(";") if part.strip()]
    if not (1 <= len(parts) <= MAX_WAYPOINTS):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 waypoints 途经点数量须在 1..{MAX_WAYPOINTS} 之间（当前 {len(parts)} 个）",
        )
    return ";".join(_normalize_amap_location(part, "waypoints") for part in parts)


def _polygon_area_km2(points: List[Tuple[float, float]]) -> float:
    """局部等距圆柱投影 Shoelace 面积（km²），用于 `avoidpolygons` 81 km² 上限预检。"""
    if len(points) < 3:
        return 0.0
    lat0_rad = math.radians(sum(lat for _lng, lat in points) / len(points))
    m_per_deg_lng = 111320.0 * math.cos(lat0_rad)
    m_per_deg_lat = 111320.0
    ref_lng, ref_lat = points[0]
    xy = [
        ((lng - ref_lng) * m_per_deg_lng, (lat - ref_lat) * m_per_deg_lat)
        for lng, lat in points
    ]
    area_m2 = 0.0
    for i in range(len(xy)):
        x1, y1 = xy[i]
        x2, y2 = xy[(i + 1) % len(xy)]
        area_m2 += x1 * y2 - x2 * y1
    return abs(area_m2) / 2.0 / 1e6


def _normalize_avoid_polygons(raw: str) -> str:
    """校验并归一化 `avoidpolygons`：1~32 区，每区 3~16 顶点，单区面积 ≤81 km²。

    上游对超过 81 km² 的避让多边形会**静默失效**（不报错但不避让），在代理层提前拦截明确报错。
    """
    chunks = [chunk.strip() for chunk in raw.split("|") if chunk.strip()]
    if not (1 <= len(chunks) <= MAX_AVOID_POLYGONS):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"参数 avoidpolygons 区域数量须在 1..{MAX_AVOID_POLYGONS} 之间（当前 {len(chunks)} 个）",
        )
    normalized_polys: List[str] = []
    for chunk in chunks:
        pt_texts = [part.strip() for part in chunk.split(";") if part.strip()]
        if not (MIN_AVOID_VERTICES <= len(pt_texts) <= MAX_AVOID_VERTICES):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"每个避让区域的顶点数须在 {MIN_AVOID_VERTICES}..{MAX_AVOID_VERTICES} 之间"
                    f"（当前 {len(pt_texts)} 个）"
                ),
            )
        norm_pts = [_normalize_amap_location(pt, "avoidpolygons") for pt in pt_texts]
        pairs = [(float(p.split(",")[0]), float(p.split(",")[1])) for p in norm_pts]
        area_km2 = _polygon_area_km2(pairs)
        if area_km2 > MAX_AVOID_AREA_KM2 + 1e-6:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"单个避让区域面积不能超过 81 平方公里（当前约 {area_km2:.1f} 平方公里）",
            )
        normalized_polys.append(";".join(norm_pts))
    return "|".join(normalized_polys)


def _normalize_plate_number(province: str, number: str) -> Tuple[str, str]:
    """校验并清洗限行号牌（`province` 汉字简称 + `number` 去省份与标点的大写字母数字）。"""
    p_text = province.strip()
    if not re.fullmatch(r"[\u4e00-\u9fa5]{1,2}", p_text):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="参数 province 须为 1~2 个汉字省份简称（如「京」「豫」）",
        )
    n_text = re.sub(r"[\s·.\-—]", "", number).upper()
    if n_text.startswith(p_text):
        n_text = n_text[len(p_text) :]
    if not re.fullmatch(r"[A-Z0-9]{5,8}", n_text):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="参数 number 须为 5~8 位字母或数字（不含省份简称与标点，如 A12345 / NH1N11）",
        )
    return p_text, n_text


def _normalize_transit_date(raw: str) -> str:
    text = raw.strip()
    try:
        parsed = datetime.strptime(text, "%Y-%m-%d")
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="参数 date 须为合法的 YYYY-MM-DD 日期",
        ) from exc
    if text != parsed.strftime("%Y-%m-%d"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="参数 date 须为 YYYY-MM-DD 格式（月日两位补零）",
        )
    return parsed.strftime("%Y-%m-%d")


def _normalize_transit_time(raw: str) -> str:
    match = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", raw.strip())
    if not match:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="参数 time 须为 HH:MM 格式（00:00~23:59，如 22:30）",
        )
    return f"{int(match.group(1)):02d}:{match.group(2)}"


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
    strategy: int = Query(default=0, ge=0, le=20),
    cartype: Optional[int] = Query(default=None, ge=0, le=2),
    ferry: Optional[int] = Query(default=None, ge=0, le=1),
    waypoints: Optional[str] = Query(default=None, max_length=1500),
    avoidpolygons: Optional[str] = Query(default=None, max_length=15000),
    province: Optional[str] = Query(default=None, max_length=10),
    number: Optional[str] = Query(default=None, max_length=20),
    roadaggregation: Optional[bool] = Query(default=None),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德驾车路径规划代理。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。
    - strategy: 高德驾车策略分两族（官方 developer.amap.com 路径规划文档）：
      - 0~9 仅返回**一条**路径：0 速度优先、1 费用优先（不走收费路段且耗时最少）、
        **2 常规最快（综合距离/耗时，非「距离最短」）**、3 不走快速路、4 躲避拥堵、
        5 多策略（固定不保证，1~3 条）、6 速度优先不走高速（可收费）、7 费用优先不走高速且避免收费、
        8 躲避拥堵和收费（可走高速）、9 躲避拥堵和收费且不走高速。
      - 10~20 **返回多条**路径（官方推荐，含高德 App 策略）：10 App 默认多方案、11 三条（建议用 10 代替）、
        12 躲避拥堵、13 不走高速、14 避免收费、15 躲避拥堵&不走高速、16 避免收费&不走高速、
        17 躲避拥堵&避免收费、18 避免拥堵&避免收费&不走高速、19 高速优先、20 躲避拥堵&高速优先。
    - cartype: 车辆类型（可选）：0 普通汽车、1 纯电动车、2 插电混动车；不传用上游默认 0。
    - ferry: 是否使用轮渡（可选）：0 使用、1 不使用；不传用上游默认 0。
    - waypoints: 途经点（可选），`lng,lat` 分号分隔，最多 16 个（GCJ-02）。
    - avoidpolygons: 避让区域（可选），多边形内顶点 `;` 分隔、多区域 `|` 分隔，
      1~32 个区域、每区 3~16 顶点、单区面积 ≤81 平方公里。
    - province / number: 限行号牌省份汉字简称（如「京」）与车牌字母数字（如 `A12345`），需成对填写。
    - roadaggregation: 可选，是否返回 `roads` 道路聚合信息（true/false，不影响 steps 返回）。

    返回：
    - 原样转发高德 `/v3/direction/driving` JSON 响应（extensions=all，含 steps 与 tmcs 路况）。

    处理过程：
    1. 校验坐标、策略、车辆参数、途经点数量、避让多边形顶点数与面积、号牌合法性；
    2. 固定 extensions=all 以拿到分段 polyline 与路况，按需透传可选参数（不填不携带）；
    3. 走统一高德 key 池与错误映射。
    """
    upstream_params: Dict[str, Any] = {
        "origin": _normalize_amap_location(origin, "origin"),
        "destination": _normalize_amap_location(destination, "destination"),
        "strategy": int(strategy),
        "extensions": "all",
    }
    cartype_value = _optional_upstream_int(cartype, "cartype", 0, 2)
    if cartype_value is not None:
        upstream_params["cartype"] = cartype_value
    ferry_value = _optional_upstream_int(ferry, "ferry", 0, 1)
    if ferry_value is not None:
        upstream_params["ferry"] = ferry_value

    waypoints_text = _clean_query_str(waypoints)
    if waypoints_text:
        upstream_params["waypoints"] = _normalize_waypoints(waypoints_text)
    avoid_text = _clean_query_str(avoidpolygons)
    if avoid_text:
        upstream_params["avoidpolygons"] = _normalize_avoid_polygons(avoid_text)
    province_text = _clean_query_str(province)
    number_text = _clean_query_str(number)
    if province_text or number_text:
        if not province_text or not number_text:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="限行参数 province 与 number 需同时填写（或同时留空）",
            )
        p_val, n_val = _normalize_plate_number(province_text, number_text)
        upstream_params["province"] = p_val
        upstream_params["number"] = n_val
    if isinstance(roadaggregation, bool):
        upstream_params["roadaggregation"] = "true" if roadaggregation else "false"

    return await _request_amap_json(
        request,
        "/v3/direction/driving",
        "direction_driving",
        params=upstream_params,
    )


@router.get("/amap/direction/transit")
async def proxy_amap_direction_transit(
    request: Request,
    origin: str = Query(..., min_length=3, max_length=80),
    destination: str = Query(..., min_length=3, max_length=80),
    city: str = Query(default="", max_length=40),
    cityd: str = Query(default="", max_length=40),
    strategy: int = Query(default=0, ge=0, le=5),
    nightflag: Optional[int] = Query(default=None, ge=0, le=1),
    date: Optional[str] = Query(default=None, max_length=10),
    time: Optional[str] = Query(default=None, max_length=5),
    _current_user: Dict[str, Any] = Depends(require_api_access_or_guest),
) -> Dict[str, Any]:
    """
    功能：高德公交路径规划代理（跨城综合换乘）。

    参数：
    - origin / destination: `lng,lat`（GCJ-02）。
    - city: 起点城市（城市名 / citycode / adcode）。高德要求必填；留空时由后端用逆地理编码解析。
    - cityd: 终点城市，仅跨城时需要；留空且与起点不同城时由后端解析补齐。
    - strategy: 公交换乘策略，官方现行可选值：0 最快捷、1 最经济、2 最少换乘、3 最少步行、5 不乘地铁
      （保留 0..5 入参范围兼容旧调用，4 非官方现行推荐值）。
    - nightflag: 是否计算夜班车（可选）：0 不计算、1 计算；不传用上游默认 0。
    - date: 出发日期（可选，`YYYY-MM-DD`），按日期筛选可乘坐公交；留空不携带该参数。
    - time: 出发时间（可选，`HH:MM`，如 `22:34`），按时间筛选可乘坐公交；留空不携带该参数。

    返回：
    - 原样转发高德 `/v3/direction/transit/integrated` JSON 响应（extensions=all）。

    处理过程：
    1. 校验坐标与可选 date/time 格式；
    2. 补齐 city / cityd（缺省时额外调用一次逆地理编码，失败即报错，不静默猜城市）；
    3. 按需透传 nightflag / date / time，走统一高德 key 池与错误映射。
    """
    normalized_origin = _normalize_amap_location(origin, "origin")
    normalized_destination = _normalize_amap_location(destination, "destination")

    origin_city = str(city or "").strip()
    destination_city = str(cityd or "").strip()
    if not origin_city and not destination_city:
        origin_city, resolved_destination_city = await asyncio.gather(
            _resolve_amap_city_code(request, normalized_origin),
            _resolve_amap_city_code(request, normalized_destination),
        )
        if resolved_destination_city != origin_city:
            destination_city = resolved_destination_city
    else:
        if not origin_city:
            origin_city = await _resolve_amap_city_code(request, normalized_origin)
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
    nightflag_value = _optional_upstream_int(nightflag, "nightflag", 0, 1)
    if nightflag_value is not None:
        upstream_params["nightflag"] = nightflag_value
    date_text = _clean_query_str(date)
    if date_text:
        upstream_params["date"] = _normalize_transit_date(date_text)
    time_text = _clean_query_str(time)
    if time_text:
        upstream_params["time"] = _normalize_transit_time(time_text)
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

    说明：骑行接口是 v4，成功/失败判定走 `errcode`/`errmsg` 而非 v3 的 `status`/`infocode`，
    因此先用 `_normalize_amap_v4_payload` 归一化信封再交给统一通道（否则成功响应会被判成 502）。
    """
    return await _request_amap_json(
        request,
        "/v4/direction/bicycling",
        "direction_riding",
        params={
            "origin": _normalize_amap_location(origin, "origin"),
            "destination": _normalize_amap_location(destination, "destination"),
        },
        payload_transform=_normalize_amap_v4_payload,
    )
