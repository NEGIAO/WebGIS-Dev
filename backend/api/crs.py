# -*- coding: utf-8 -*-
"""
本地 CRS 解析与 GeoTIFF 重投影 API 路由。

纯本地计算（pyproj + rasterio），无外网请求、无代理中转。
- POST /api/geo/crs/resolve：解析任意 EPSG / WKT1 / WKT2 / ESRI PRJ / +proj= 定义
- POST /api/geo/raster/reproject：将任意投影 GeoTIFF 重投影为 EPSG:4326 或 EPSG:3857

安全约束：重投影只接受真正的 GeoTIFF（文件头嗅探 + 固定 GTiff 驱动，见 core.crs_service），
VRT / WMS 等能引用服务器本地文件或外部 URL 的格式一律 400，不得让该接口变成文件读取或请求中转。
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from api.auth import require_api_access_or_guest
from core.crs_service import (
    MAX_CRS_QUERY_LENGTH,
    reproject_geotiff_bytes,
    resolve_crs_definition,
)
from core.log_sanitizer import sanitize_log_text

logger = logging.getLogger(__name__)

MAX_RASTER_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB
UPLOAD_CHUNK_BYTES = 1024 * 1024
# 响应头里源坐标系名称等文本的截断长度（防超长 header）
MAX_HEADER_TEXT_LENGTH = 200
# 同时在途的重投影数量：CPU / 内存密集的同步计算，限制并发以免占满线程池与内存
MAX_CONCURRENT_RASTER_WARPS = 2
# 重投影队列等待上限：避免 HF 拥塞时请求长时间挂死，快速返回 503 让前端回退
RASTER_WARP_QUEUE_TIMEOUT_SECONDS = 15.0

router = APIRouter(prefix="/api/geo", tags=["crs"])
_raster_warp_semaphore = asyncio.BoundedSemaphore(MAX_CONCURRENT_RASTER_WARPS)


class CrsResolveRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=MAX_CRS_QUERY_LENGTH)


def _header_text(value: str) -> str:
    text = str(value or "")
    return quote(text[:MAX_HEADER_TEXT_LENGTH], safe="")


RASTER_REPROJECT_PATH = "/api/geo/raster/reproject"


def declared_upload_over_limit(content_length: Any) -> bool:
    """按请求声明的 Content-Length 判定是否超过上传上限（multipart 边界开销计入一个分块）。"""
    raw = str(content_length or "").strip()
    return raw.isascii() and raw.isdigit() and int(raw) > MAX_RASTER_UPLOAD_BYTES + UPLOAD_CHUNK_BYTES


class _UploadTooLargeError(BaseException):
    """内部控制异常：chunked 流式请求体超限，继承 BaseException 穿透 multipart 的 except Exception。"""


class RasterUploadSizeGuardMiddleware:
    """上传体积前置检查纯 ASGI 中间件（零 BaseHTTPMiddleware 任务/流开销）。"""

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            method = str(scope.get("method") or "").upper()
            path = scope.get("path") or ""
            if method == "POST" and path == RASTER_REPROJECT_PATH:
                content_length = None
                for key, val in scope.get("headers") or ():
                    if key.lower() == b"content-length":
                        content_length = val.decode("latin-1", errors="ignore")
                        break
                if declared_upload_over_limit(content_length):
                    resp = JSONResponse(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        content={"detail": "GeoTIFF 文件超过 100 MB 上限"},
                    )
                    await resp(scope, receive, send)
                    return
                if content_length is None:
                    limit = MAX_RASTER_UPLOAD_BYTES + UPLOAD_CHUNK_BYTES
                    seen_bytes = 0
                    response_started = False

                    async def _guarded_receive():
                        nonlocal seen_bytes
                        msg = await receive()
                        if msg.get("type") == "http.request":
                            seen_bytes += len(msg.get("body") or b"")
                            if seen_bytes > limit:
                                raise _UploadTooLargeError()
                        return msg

                    async def _tracked_send(message):
                        nonlocal response_started
                        if message.get("type") == "http.response.start":
                            response_started = True
                        await send(message)

                    try:
                        await self.app(scope, _guarded_receive, _tracked_send)
                    except _UploadTooLargeError:
                        if not response_started:
                            resp = JSONResponse(
                                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                                content={"detail": "GeoTIFF 文件超过 100 MB 上限"},
                            )
                            await resp(scope, receive, send)
                    return
        await self.app(scope, receive, send)


async def raster_upload_size_guard(request: Request, call_next):
    """上传体积前置检查（ASGI HTTP 中间件，由 app.py 注册）。

    multipart 表单在路由依赖解析阶段就会整体落盘，处理函数里的体积检查发生在其后；
    这里只看声明头，超限直接 413、不读请求体。必须在 CORS 中间件之前注册，
    这样 413 才会经过 CORS 层带上跨域头（见 app.py 的中间件顺序说明）。
    中间件层位于 ExceptionMiddleware 之外，不能抛 HTTPException，只能直接返回响应。
    """
    if (
        request.method == "POST"
        and request.url.path == RASTER_REPROJECT_PATH
        and declared_upload_over_limit(request.headers.get("content-length"))
    ):
        return JSONResponse(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            content={"detail": "GeoTIFF 文件超过 100 MB 上限"},
        )
    return await call_next(request)


def _resolve_crs_worker(query: str) -> dict:
    from pyproj.exceptions import CRSError

    try:
        return resolve_crs_definition(query)
    except (ValueError, CRSError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法解析坐标系定义：{exc}",
        ) from exc


def _reproject_raster_worker(
    data: bytes,
    target_crs: str,
    source_crs: Optional[str],
    max_pixels: Optional[int],
    include_overviews: bool,
):
    from pyproj.exceptions import CRSError
    from rasterio.errors import RasterioError

    try:
        return reproject_geotiff_bytes(
            data,
            target_crs=target_crs,
            source_crs=source_crs,
            max_pixels=max_pixels,
            include_overviews=include_overviews,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except CRSError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"无法解析坐标系定义：{exc}",
        ) from exc
    except RasterioError as exc:
        logger.info("GeoTIFF 重投影失败（输入文件问题）: %s", sanitize_log_text(exc))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="GeoTIFF 文件无法读取或重投影计算失败，请确认文件为有效的 GeoTIFF",
        ) from exc


@router.post("/crs/resolve")
async def resolve_crs_endpoint(
    payload: CrsResolveRequest,
    _current_user: dict = Depends(require_api_access_or_guest),
):
    """使用本地 pyproj 数据库解析任意 EPSG / WKT1 / WKT2 / ESRI PRJ / +proj= 字符串。"""
    # pyproj 首次导入及解析含同步 SQLite 查询，全部放入线程池避免阻塞事件循环
    return await run_in_threadpool(_resolve_crs_worker, payload.query)


@router.post("/raster/reproject")
async def reproject_raster_endpoint(
    file: UploadFile = File(...),
    target_crs: str = Form(default="EPSG:4326"),
    source_crs: str = Form(default=""),
    max_pixels: Optional[int] = Form(default=None),
    include_overviews: bool = Form(default=True),
    _current_user: dict = Depends(require_api_access_or_guest),
) -> Response:
    """将上传的 GeoTIFF 重投影为规范的 EPSG:4326 或 EPSG:3857 GeoTIFF。"""
    chunks: list[bytes] = []
    total = 0
    try:
        while True:
            chunk = await file.read(UPLOAD_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_RASTER_UPLOAD_BYTES:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail="GeoTIFF 文件超过 100 MB 上限",
                )
            chunks.append(chunk)

        data = b"".join(chunks)
        del chunks
    finally:
        await file.close()
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="上传的 GeoTIFF 文件为空",
        )

    try:
        # rasterio.warp 为 CPU 密集同步计算（最长数十秒），必须放入线程池，否则阻塞整个事件循环；
        # 信号量限制同时在途数量，且设置排队超时快速返回 503，防止拥塞时请求长期挂起。
        try:
            async with asyncio.timeout(RASTER_WARP_QUEUE_TIMEOUT_SECONDS):
                await _raster_warp_semaphore.acquire()
        except TimeoutError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="后端重投影队列繁忙，请稍后重试或改用前端在线解析",
            ) from exc
        try:
            t0 = time.perf_counter()
            out_bytes, meta = await run_in_threadpool(
                _reproject_raster_worker,
                data,
                target_crs,
                source_crs or None,
                max_pixels,
                include_overviews,
            )
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            logger.info(
                "GeoTIFF 重投影完成: %s -> %s size=%sx%s in=%.2fMB out=%.2fMB overviews=%s elapsed=%.0fms",
                sanitize_log_text(meta.get("sourceCrs", "")),
                sanitize_log_text(meta.get("targetCrs", target_crs)),
                sanitize_log_text(meta.get("width", "")),
                sanitize_log_text(meta.get("height", "")),
                len(data) / (1024 * 1024),
                len(out_bytes) / (1024 * 1024),
                sanitize_log_text(bool(include_overviews)),
                elapsed_ms,
            )
        finally:
            _raster_warp_semaphore.release()
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001 - 其余未预期异常保持 500，明细仅记录服务端日志
        logger.exception("GeoTIFF 重投影异常")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="GeoTIFF 重投影失败，请稍后重试",
        ) from exc

    source_code = str(meta.get("sourceCrs", ""))[:MAX_HEADER_TEXT_LENGTH]
    headers = {
        "X-Source-CRS": quote(source_code, safe=":"),
        "X-Source-CRS-Name": _header_text(meta.get("sourceName", "")),
        "X-Target-CRS": meta.get("targetCrs", target_crs),
        "X-Raster-Width": meta.get("width", ""),
        "X-Raster-Height": meta.get("height", ""),
        "Access-Control-Expose-Headers": "X-Source-CRS, X-Source-CRS-Name, X-Target-CRS, X-Datum-Warning, X-Raster-Width, X-Raster-Height",
    }
    if meta.get("datumWarning"):
        headers["X-Datum-Warning"] = quote(str(meta["datumWarning"])[:MAX_HEADER_TEXT_LENGTH * 2], safe="")

    return Response(content=out_bytes, media_type="image/tiff", headers=headers)
