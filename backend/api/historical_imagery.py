"""历史影像公开目录与元数据探测接口。"""

from __future__ import annotations

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager
from typing import AsyncIterator

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response

from services.historical_imagery import (
    get_wayback_catalog,
    get_wayback_catalog_cached_fast,
    get_wayback_catalog_with_etag,
    get_wayback_release_list,
    get_wayback_release_map,
)
_DEFAULT_GET_WAYBACK_CATALOG = get_wayback_catalog


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    if not if_none_match or not etag:
        return False
    norm_target = etag.strip()
    if norm_target.startswith("W/"):
        norm_target = norm_target[2:].strip()
    for part in if_none_match.split(","):
        token = part.strip()
        if not token:
            continue
        if token == "*":
            return True
        if token.startswith("W/"):
            token = token[2:].strip()
        if token == norm_target:
            return True
    return False
from services.wayback_probe import (
    WAYBACK_MAX_ZOOM,
    lon_lat_to_xyz,
    query_tile_changes,
    query_viewport_changes,
    resolve_tile_info,
)

router = APIRouter(prefix="/api/historical-imagery", tags=["历史影像"])


@asynccontextmanager
async def _http_client_ctx(request: Request) -> AsyncIterator[httpx.AsyncClient]:
    shared = getattr(request.app.state, "http_client", None)
    if shared is not None:
        yield shared
        return
    # 启动钩子未执行时的安全兜底：禁用重定向防 SSRF-via-redirect
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(10.0, connect=4.0),
        follow_redirects=False,
    ) as client:
        yield client


def _validate_tile_xy(z: int, x: int, y: int) -> None:
    limit = 1 << z
    if x < 0 or x >= limit or y < 0 or y >= limit:
        raise HTTPException(
            status_code=400,
            detail=f"瓦片坐标超出层级 z={z} 范围（0..{limit - 1}）",
        )


def _parse_bbox(raw: str) -> tuple[float, float, float, float]:
    parts = [p.strip() for p in str(raw or "").split(",")]
    if len(parts) != 4:
        raise HTTPException(status_code=400, detail="bbox 格式应为 west,south,east,north")
    try:
        west, south, east, north = (float(p) for p in parts)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="bbox 必须是有效数字") from exc
    if abs(west) > 180 or abs(east) > 180 or abs(south) > 90 or abs(north) > 90:
        raise HTTPException(status_code=400, detail="bbox 超出 WGS84 经纬度范围")
    if west >= east or south >= north:
        raise HTTPException(status_code=400, detail="bbox 必须满足 west < east 且 south < north")
    return west, south, east, north


@router.get(
    "/esri-wayback/layers",
    summary="ESRI Wayback 历史影像目录（SQLite 缓存）",
    description=(
        "返回后端缓存的 ESRI Wayback 快照目录，供本系统前端动态底图列表使用。"
        "本接口只缓存并适配 ESRI waybackconfig.json / MapServer?f=json 元数据，不中转瓦片、不实现 WMTS；"
        "对外共享或 ArcGIS Pro / QGIS 加载请直接使用响应中的 wmts_capabilities_url（官方 WMTS 1.0.0 Capabilities）。"
        "每个图层同时返回 tile_url_template（占位符顺序 {z}/{y}/{x}，行/列顺序）与 tile_scheme='zyx'，"
        "xyz_url 为兼容旧消费方的同值别名。"
    ),
)
async def list_esri_wayback_layers(request: Request, response: Response = None):
    """返回 SQLite/内存缓存的 Wayback 目录（命中内存零线程池切换，支持 ETag/304）。"""
    cache_control = "public, max-age=3600, stale-while-revalidate=86400"
    if get_wayback_catalog is _DEFAULT_GET_WAYBACK_CATALOG:
        cached = get_wayback_catalog_cached_fast()
        if cached is not None:
            catalog, etag = cached
        else:
            catalog, etag = await asyncio.to_thread(get_wayback_catalog_with_etag)
    else:
        catalog = await asyncio.to_thread(get_wayback_catalog)
        raw = json.dumps(catalog, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha256(raw).hexdigest()[:16]}"'

    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": cache_control},
        )
    if response is not None:
        response.headers["ETag"] = etag
        response.headers["Cache-Control"] = cache_control
    return {"code": 200, "message": "success", "data": catalog}


@router.get(
    "/esri-wayback/tile-info",
    summary="ESRI Wayback 单瓦片上线版本与真实拍摄日期",
    description=(
        "调用官方 tilemap 探测指定瓦片实际生效的 canonical release，"
        "并 best-effort 查询对应 metadataLayerUrl 获取真实卫星拍摄日期、来源、分辨率与定位精度。"
        "仅返回元数据 JSON，不中转瓦片。"
    ),
)
async def get_esri_wayback_tile_info(
    request: Request,
    release: int = Query(..., gt=0, description="Wayback release 编号（layer_id）"),
    z: int = Query(..., ge=0, le=WAYBACK_MAX_ZOOM, description="Web Mercator 层级（0..23）"),
    x: int = Query(..., ge=0, description="标准 XYZ 列号"),
    y: int = Query(..., ge=0, description="标准 XYZ 行号（自北向南）"),
    response: Response = None,
):
    _validate_tile_xy(z, x, y)
    release_map = await asyncio.to_thread(get_wayback_release_map)
    if not release_map:
        raise HTTPException(status_code=503, detail="Wayback 目录尚未就绪，请稍后重试")
    if release not in release_map:
        raise HTTPException(status_code=400, detail=f"未知的 Wayback release: {release}")
    try:
        async with _http_client_ctx(request) as client:
            data = await resolve_tile_info(client, release_map, release, z, x, y)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="ESRI 元数据探测暂不可用") from exc
    if response is not None:
        response.headers["Cache-Control"] = "public, max-age=3600"
    return {"code": 200, "message": "success", "data": data}


@router.get(
    "/esri-wayback/changes",
    summary="ESRI Wayback 单点/单瓦片真实更新期数",
    description=(
        "基于官方 tilemap 并行推测分段跳链，仅返回该瓦片真正发生影像更新的 Wayback 期数。"
        "支持传入 (x, y, z) 或 (lon, lat, z)。"
    ),
)
async def get_esri_wayback_tile_changes(
    request: Request,
    z: int = Query(..., ge=0, le=WAYBACK_MAX_ZOOM, description="Web Mercator 层级（0..23）"),
    x: int | None = Query(default=None, ge=0, description="标准 XYZ 列号"),
    y: int | None = Query(default=None, ge=0, description="标准 XYZ 行号"),
    lon: float | None = Query(default=None, ge=-180.0, le=180.0, description="WGS84 经度"),
    lat: float | None = Query(default=None, ge=-90.0, le=90.0, description="WGS84 纬度"),
    response: Response = None,
):
    if x is not None and y is not None:
        _validate_tile_xy(z, x, y)
        tx, ty = x, y
    elif lon is not None and lat is not None:
        tx, ty = lon_lat_to_xyz(lon, lat, z)
    else:
        raise HTTPException(status_code=400, detail="请提供 (x, y) 或 (lon, lat) 坐标")

    releases = await asyncio.to_thread(get_wayback_release_list)
    if not releases:
        raise HTTPException(status_code=503, detail="Wayback 目录尚未就绪，请稍后重试")
    try:
        async with _http_client_ctx(request) as client:
            data = await query_tile_changes(client, releases, z, tx, ty)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="ESRI 变更探测暂不可用") from exc
    if response is not None:
        response.headers["Cache-Control"] = "public, max-age=3600"
    return {"code": 200, "message": "success", "data": data}


@router.get(
    "/esri-wayback/viewport-changes",
    summary="ESRI Wayback 视口范围变更期数与覆盖率",
    description=(
        "优先采用 ArcGIS 128×128 bundle 对齐的 2D tilemap 块探测（最多 4 块），"
        "计算当前视口内各变更版本的瓦片覆盖率；超界时自动回退至最多 9 个代表瓦片采样。"
    ),
)
async def get_esri_wayback_viewport_changes(
    request: Request,
    bbox: str = Query(..., description="WGS84 范围 west,south,east,north"),
    z: int = Query(..., ge=0, le=WAYBACK_MAX_ZOOM, description="Web Mercator 层级（0..23）"),
    response: Response = None,
):
    west, south, east, north = _parse_bbox(bbox)
    releases = await asyncio.to_thread(get_wayback_release_list)
    if not releases:
        raise HTTPException(status_code=503, detail="Wayback 目录尚未就绪，请稍后重试")
    try:
        async with _http_client_ctx(request) as client:
            data = await query_viewport_changes(client, releases, west, south, east, north, z)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="ESRI 视口变更探测暂不可用") from exc
    if response is not None:
        response.headers["Cache-Control"] = "public, max-age=3600"
    return {"code": 200, "message": "success", "data": data}
