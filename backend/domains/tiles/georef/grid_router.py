# -*- coding: utf-8 -*-
"""/api/georef/* 分幅切割导出与多子图融合合并路由。

端点（复用 require_api_access_or_guest_noconsume，不扣下载配额，受主限频桶保护）：
- POST /api/georef/export-grid       在线底图按标准图幅切分并导出 ZIP 包
- POST /api/georef/from-geotiff-grid 自有 GeoTIFF 按标准图幅切分并导出 ZIP 包
- POST /api/georef/restore-grid      上传多张编辑图（或整包 ZIP）+ 可选清单融合合并为 GeoTIFF
"""

from __future__ import annotations

import logging
import re
from datetime import datetime
from typing import List, Optional, Tuple
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field

from api.auth import require_api_access_or_guest_noconsume
from core.time_utils import BEIJING_TZ
from ..download.download_helpers import _normalize_bbox, _validate_tile_template_async
from .grid_engine import (
    DEFAULT_OVERLAP_RATIO,
    MAX_GRID_DIM,
    MAX_GRID_MANIFEST_BYTES,
    MAX_GRID_TILES,
    MAX_GRID_UPLOAD_TOTAL_BYTES,
    MAX_OVERLAP_RATIO,
    build_grid_export_zip,
    export_tiled_pngs,
    plan_tiled_export,
    slice_geotiff_to_grid,
)
from .grid_mosaic import match_uploaded_grid_tiles, stitch_grid_to_geotiff
from .raster_cache import STAGED_TTL_SECONDS, put_staged_raster
from .router import (
    DEFAULT_MAX_EDGE,
    MAX_GEOTIFF_IMPORT_BYTES,
    _acquire_georef_slot,
    _build_geotiff_response,
    _enforce_rate_limit,
    _resolve_subject,
    _safe_name,
    is_tiff_magic,
)
from .upstream_errors import GeorefTileUpstreamError

logger = logging.getLogger(__name__)

grid_router = APIRouter(prefix="/api/georef", tags=["Georef Grid"])


class GeorefGridExportRequest(BaseModel):
    """在线底图分幅 ZIP 导出请求。"""

    tile_url_template: str = Field(..., min_length=1, max_length=500)
    bbox: List[float] = Field(..., min_length=4, max_length=4)
    bbox_crs: str = Field(default="EPSG:4326", max_length=32)
    max_edge: int = Field(default=DEFAULT_MAX_EDGE, ge=512, le=2048)
    max_zoom: Optional[int] = Field(default=None, ge=1, le=22)
    aspect_ratio: Optional[str] = Field(default=None, max_length=16)
    basemap_name: Optional[str] = Field(default="", max_length=100)
    grid_cols: int = Field(default=2, ge=1, le=MAX_GRID_DIM)
    grid_rows: int = Field(default=2, ge=1, le=MAX_GRID_DIM)
    overlap_ratio: float = Field(default=DEFAULT_OVERLAP_RATIO, ge=0.0, le=MAX_OVERLAP_RATIO)
    output_name: Optional[str] = Field(default="", max_length=80)


def _zip_response(zip_bytes: bytes, filename: str, info: dict) -> Response:
    encoded_name = quote(filename.encode("utf-8"), safe="")
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "X-Georef-Grid-Cols": str(info["grid_cols"]),
        "X-Georef-Grid-Rows": str(info["grid_rows"]),
        "X-Georef-Tile-Count": str(info["sub_count"]),
        "X-Georef-Mosaic-Size": f"{info['mosaic_w']}x{info['mosaic_h']}",
    }
    return Response(content=zip_bytes, media_type="application/zip", headers=headers)


def _raise_upstream_http(exc: GeorefTileUpstreamError) -> None:
    if exc.code == "GEOREF_NO_IMAGERY":
        http_status = 422
    elif exc.code == "GEOREF_UPSTREAM_UNREACHABLE":
        http_status = 504
    elif exc.code == "GEOREF_UPSTREAM_BLOCKED" and exc.upstream_status == 429:
        http_status = 429
    else:
        http_status = 502
    detail = {"code": exc.code, "message": str(exc), "retryable": exc.retryable}
    if exc.upstream_status is not None:
        detail["upstream_status"] = exc.upstream_status
    raise HTTPException(status_code=http_status, detail=detail) from exc


@grid_router.post("/export-grid")
async def export_grid(
    payload: GeorefGridExportRequest,
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """按标准图幅切分在线底图并导出包含 manifest、PNG 与 sidecar 的 ZIP 包。"""
    _enforce_rate_limit(_current_user)
    try:
        if payload.max_edge not in (512, 1024, 1536, 2048):
            raise ValueError("max_edge 只能是 512 / 1024 / 1536 / 2048")
        if payload.grid_cols * payload.grid_rows <= 1:
            raise ValueError("分幅导出要求 grid_cols * grid_rows >= 2")
        await _validate_tile_template_async(payload.tile_url_template)
        bbox4326 = _normalize_bbox(payload.bbox, payload.bbox_crs)
        tiled_plan = await run_in_threadpool(
            plan_tiled_export, bbox4326, payload.max_edge,
            payload.grid_cols, payload.grid_rows, payload.overlap_ratio,
            max_zoom=payload.max_zoom, aspect_ratio=payload.aspect_ratio,
        )
        exported_at = datetime.now(BEIJING_TZ).isoformat(timespec="seconds")
        async with _acquire_georef_slot():
            res = await export_tiled_pngs(
                payload.tile_url_template, tiled_plan,
                basemap_name=payload.basemap_name or "", exported_at=exported_at,
                stem_seed=payload.output_name or "",
            )
            zip_bytes = await run_in_threadpool(
                build_grid_export_zip, res["tiles"], res["manifest"], res["stem"]
            )
    except HTTPException:
        raise
    except GeorefTileUpstreamError as exc:
        _raise_upstream_http(exc)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("分幅 ZIP 导出失败")
        raise HTTPException(status_code=500, detail="分幅导出失败，请稍后重试") from exc

    filename = f"{_safe_name(payload.output_name or res['stem'])}_grid_{payload.grid_cols}x{payload.grid_rows}.zip"
    return _zip_response(zip_bytes, filename, res["info"])


@grid_router.post("/from-geotiff-grid")
async def from_geotiff_grid(
    image: UploadFile = File(..., description="自有 GeoTIFF 文件（≤64MB）"),
    grid_cols: int = Form(2, description="分幅列数（1..4）"),
    grid_rows: int = Form(2, description="分幅行数（1..4）"),
    max_edge: int = Form(2048, description="单幅长边像素上限"),
    overlap_ratio: float = Form(DEFAULT_OVERLAP_RATIO, description="内边对称重叠比例"),
    aspect_ratio: Optional[str] = Form(None, description="可选画幅比例约束（如 1:1 / 4:3 / free）"),
    output_name: str = Form("", description="可选输出前缀"),
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """将自有 GeoTIFF 按标准图幅切分并导出 ZIP 包。"""
    _enforce_rate_limit(_current_user)
    if grid_cols * grid_rows <= 1:
        raise HTTPException(status_code=400, detail="分幅切图要求 grid_cols * grid_rows >= 2")
    tif_bytes = await image.read(MAX_GEOTIFF_IMPORT_BYTES + 1)
    if not tif_bytes:
        raise HTTPException(status_code=400, detail="GeoTIFF 文件为空")
    if len(tif_bytes) > MAX_GEOTIFF_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="GeoTIFF 超过 64MB 上限")
    if not is_tiff_magic(tif_bytes):
        raise HTTPException(status_code=400, detail="仅支持标准 GeoTIFF（.tif/.tiff）文件")

    try:
        exported_at = datetime.now(BEIJING_TZ).isoformat(timespec="seconds")
        async with _acquire_georef_slot():
            res = await run_in_threadpool(
                slice_geotiff_to_grid, tif_bytes,
                filename=str(output_name or image.filename or "geotiff.tif"),
                grid_cols=grid_cols, grid_rows=grid_rows,
                max_edge=max_edge, overlap_ratio=overlap_ratio,
                exported_at=exported_at, aspect_ratio=aspect_ratio,
            )
            zip_bytes = await run_in_threadpool(
                build_grid_export_zip, res["tiles"], res["manifest"], res["stem"]
            )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("GeoTIFF 分幅切图失败")
        raise HTTPException(status_code=500, detail="GeoTIFF 分幅切图失败，请稍后重试") from exc

    filename = f"{_safe_name(output_name or res['stem'])}_grid_{grid_cols}x{grid_rows}.zip"
    return _zip_response(zip_bytes, filename, res["info"])


@grid_router.post("/restore-grid")
async def restore_grid(
    images: List[UploadFile] = File(..., description="编辑后的多张子图或单个 ZIP 包"),
    manifest: Optional[UploadFile] = File(None, description="可选 manifest.georef-grid.json 或原导出 ZIP"),
    metadatas: Optional[List[UploadFile]] = File(None, description="可选同名 .georef.json 文件列表"),
    blend_mode: str = Form("auto", description="auto | feather | center_crop"),
    task_preset: str = Form("", description="可选任务预设 ID（用于 auto 选择融合模式）"),
    output_name: str = Form("", description="可选输出文件名前缀"),
    defer_download: bool = Query(True, description="为 True 时暂存并返回轻量元信息与 raster_id"),
    _current_user: dict = Depends(require_api_access_or_guest_noconsume),
):
    """批量匹配多幅子图并无损融合拼接为一张 GeoTIFF（支持部分合并透明填充）。"""
    _enforce_rate_limit(_current_user)
    if not images:
        raise HTTPException(status_code=400, detail="请至少上传 1 个子图文件或 ZIP 包")
    if len(images) > MAX_GRID_TILES * 2:
        raise HTTPException(status_code=400, detail=f"单次上传文件数超过上限（{MAX_GRID_TILES * 2}）")

    image_tuples: List[Tuple[str, bytes]] = []
    total_bytes = 0
    for up in images:
        raw = await up.read(MAX_GRID_UPLOAD_TOTAL_BYTES + 1)
        if not raw:
            continue
        total_bytes += len(raw)
        if total_bytes > MAX_GRID_UPLOAD_TOTAL_BYTES:
            raise HTTPException(status_code=413, detail="上传文件总大小超过 128MB 上限")
        image_tuples.append((str(up.filename or "tile.png"), raw))

    manifest_bytes: Optional[bytes] = None
    manifest_name = ""
    if manifest is not None:
        manifest_name = str(manifest.filename or "")
        limit = MAX_GRID_UPLOAD_TOTAL_BYTES if manifest_name.lower().endswith(".zip") else MAX_GRID_MANIFEST_BYTES
        mb = await manifest.read(limit + 1)
        if len(mb) > limit:
            raise HTTPException(status_code=413, detail="分幅清单文件超出大小上限")
        if mb:
            manifest_bytes = mb

    sidecar_tuples: List[Tuple[str, bytes]] = []
    for meta_up in metadatas or ():
        sb = await meta_up.read(MAX_GRID_MANIFEST_BYTES + 1)
        if len(sb) <= MAX_GRID_MANIFEST_BYTES and sb:
            sidecar_tuples.append((str(meta_up.filename or "tile.georef.json"), sb))

    try:
        async with _acquire_georef_slot():
            parsed_manifest, matched = await run_in_threadpool(
                match_uploaded_grid_tiles, image_tuples, manifest_bytes, manifest_name, sidecar_tuples
            )
            res = await run_in_threadpool(
                stitch_grid_to_geotiff, matched, parsed_manifest, blend_mode, task_preset
            )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("分幅融合合并失败")
        raise HTTPException(status_code=500, detail="分幅融合合并失败，请稍后重试") from exc

    stem = _safe_name(output_name or parsed_manifest.parent_metadata.basemap_name or "grid_mosaic")
    filename = f"{stem}_mosaic_{parsed_manifest.grid_cols}x{parsed_manifest.grid_rows}.tif"
    warning = (
        f"缺失 {len(res['missing_tiles'])} 幅子图（{', '.join(res['missing_tiles'])}），已自动以透明通道填充"
        if res["missing_tiles"] else ""
    )
    if defer_download:
        owner_subject = _resolve_subject(_current_user)
        rec = await run_in_threadpool(
            put_staged_raster,
            owner_subject=owner_subject,
            tif_bytes=res["tif_bytes"],
            filename=filename,
            width=res["width"],
            height=res["height"],
            band_count=res["band_count"],
            alpha_preserved=bool(res["alpha_preserved"]),
            aspect_warning=False,
            downscaled=False,
            source_image_bytes=res["preview_png_bytes"],
            source_image_mime="image/png",
        )
        return {
            "status": "success",
            "raster_id": rec.raster_id,
            "filename": rec.filename,
            "size_bytes": rec.size_bytes,
            "width": rec.width,
            "height": rec.height,
            "band_count": rec.band_count,
            "alpha_preserved": rec.alpha_preserved,
            "aspect_warning": False,
            "downscaled": False,
            "expires_in_sec": STAGED_TTL_SECONDS,
            "matched_tiles": res["matched_tiles"],
            "total_tiles": res["total_tiles"],
            "missing_tiles": res["missing_tiles"],
            "blend_mode_used": res["blend_mode_used"],
            "preview_data_url": res["preview_data_url"],
            "warning": warning,
        }

    return _build_geotiff_response(
        res["tif_bytes"], filename,
        aspect_warning=False, downscaled=False, alpha_preserved=bool(res["alpha_preserved"]),
    )
