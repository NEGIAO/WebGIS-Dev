# -*- coding: utf-8 -*-
"""
本地 CRS 解析与 GeoTIFF 重投影 API 路由。

纯本地计算（pyproj + rasterio），无外网请求、无代理中转。
- POST /api/geo/crs/resolve：解析任意 EPSG / WKT1 / WKT2 / ESRI PRJ / +proj= 定义
- POST /api/geo/raster/reproject：将任意投影 GeoTIFF 重投影为 EPSG:4326 或 EPSG:3857
"""

from __future__ import annotations

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from pyproj.exceptions import CRSError

from api.auth import require_api_access_or_guest
from core.crs_service import (
    MAX_CRS_QUERY_LENGTH,
    reproject_geotiff_bytes,
    resolve_crs_definition,
)

MAX_RASTER_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
UPLOAD_CHUNK_BYTES = 1024 * 1024

router = APIRouter(prefix="/api/geo", tags=["crs"])


class CrsResolveRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=MAX_CRS_QUERY_LENGTH)


@router.post("/crs/resolve")
async def resolve_crs_endpoint(
    payload: CrsResolveRequest,
    _current_user: dict = Depends(require_api_access_or_guest),
):
    """使用本地 pyproj 数据库解析任意 EPSG / WKT1 / WKT2 / ESRI PRJ / +proj= 字符串。"""
    try:
        # pyproj 解析含同步 SQLite 查询，放入线程池避免阻塞事件循环
        return await run_in_threadpool(resolve_crs_definition, payload.query)
    except (ValueError, CRSError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法解析坐标系定义：{exc}",
        ) from exc


@router.post("/raster/reproject")
async def reproject_raster_endpoint(
    file: UploadFile = File(...),
    target_crs: str = Form(default="EPSG:4326"),
    source_crs: str = Form(default=""),
    _current_user: dict = Depends(require_api_access_or_guest),
) -> Response:
    """将上传的 GeoTIFF 重投影为规范的 EPSG:4326 或 EPSG:3857 GeoTIFF。"""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(UPLOAD_CHUNK_BYTES)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_RASTER_UPLOAD_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="GeoTIFF 文件超过 100 MB 上限",
            )
        chunks.append(chunk)

    data = b"".join(chunks)
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="上传的 GeoTIFF 文件为空",
        )

    try:
        # rasterio.warp 为 CPU 密集同步计算（最长数十秒），必须放入线程池，否则阻塞整个事件循环
        out_bytes, meta = await run_in_threadpool(
            reproject_geotiff_bytes,
            data,
            target_crs=target_crs,
            source_crs=source_crs or None,
        )
    except (ValueError, CRSError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"GeoTIFF 重投影失败：{exc}",
        ) from exc

    headers = {
        "X-Source-CRS": quote(meta.get("sourceCrs", ""), safe=":"),
        "X-Source-CRS-Name": quote(meta.get("sourceName", ""), safe=""),
        "X-Target-CRS": meta.get("targetCrs", target_crs),
        "X-Raster-Width": meta.get("width", ""),
        "X-Raster-Height": meta.get("height", ""),
        "Access-Control-Expose-Headers": "X-Source-CRS, X-Source-CRS-Name, X-Target-CRS, X-Datum-Warning, X-Raster-Width, X-Raster-Height",
    }
    if meta.get("datumWarning"):
        headers["X-Datum-Warning"] = quote(meta["datumWarning"], safe="")

    return Response(content=out_bytes, media_type="image/tiff", headers=headers)
