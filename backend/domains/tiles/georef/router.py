# -*- coding: utf-8 -*-
"""/api/georef/* 路由：底图 → PNG → 外部编辑 → GeoTIFF / GeoJSON / 3D Tiles 的坐标往返。

功能：提供 estimate（预览层级/尺寸）、export（导出带坐标元数据 PNG）、
      restore（编辑后的 PNG/JPEG/WebP 回注 GeoTIFF）、restore-vector（局部 GeoJSON → WGS84）、
      restore-3d（局部 GLB → 3D Tiles 1.1 ZIP）、vectorize/inspect（影像预检与主色提取）、
      vectorize（影像矢量化为 RFC 7946 WGS84 GeoJSON）七个端点。

约束：按用户 2026-12-11 决策，全部端点均**不扣下载配额**；仅复用登录态、限频与 SSRF 校验。
"""

from __future__ import annotations

import asyncio
import base64
from contextlib import asynccontextmanager
import io
import json
import logging
import math
import re
from datetime import datetime
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from PIL import Image
from pydantic import BaseModel, Field, ValidationError

from api.auth import require_login
from api.auth.constants import resolve_quota_subject
from core.log_sanitizer import sanitize_log_text
from core.time_utils import BEIJING_TZ
from ..download.download_helpers import _normalize_bbox, _validate_tile_template_async
from .georef_engine import (
    ALLOWED_PIL_FORMATS,
    DEFAULT_MAX_EDGE,
    MAX_IMAGE_EDGE,
    export_png,
    plan_export,
    restore_geotiff,
)
from .metadata import GeorefMetadata, parse_metadata
from .model3d_engine import (
    MAX_MODEL_BYTES as MAX_3D_UPLOAD_BYTES,
    SCALE_MODES as MODEL3D_SCALE_MODES,
    restore_model3d_tileset,
)
from .vector_engine import (
    COORD_SPACES as VECTOR_COORD_SPACES,
    MAX_GEOJSON_BYTES,
    restore_vector_geojson,
)
from .vectorize_engine import (
    MAX_CONFIG_BYTES,
    MAX_VECTORIZE_BYTES,
    VectorizeConfig,
    inspect_raster_for_vectorize,
    is_tiff_magic,
    vectorize_raster,
)
from .throttle import MAX_REQUESTS as RATE_LIMIT_MAX
from .throttle import WINDOW_SECONDS as RATE_LIMIT_WINDOW
from .throttle import try_acquire

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/georef", tags=["Georef"])

# 北京时间（与下载任务状态一致）
_BEIJING_TZ = BEIJING_TZ
# 限制并发重型影像/矢量/3D 回注任务数，避免同时占用 GB 级内存
_GEOREF_SEMAPHORE = asyncio.BoundedSemaphore(2)
# 并发槽位排队上限：超时快速返回 503，防止上游/反代无限期挂起
_GEOREF_QUEUE_TIMEOUT_SECONDS = 15.0
# 类别汇总响应头编码后最大字节数，避免触发 Nginx / HF Space 反代 502
_MAX_CLASSES_HEADER_BYTES = 3072
# 上传图片 32MB 上限：1024² PNG 通常 < 3MB，留出 AI 输出 2048² 的余量
_MAX_UPLOAD_BYTES = 32 * 1024 * 1024
# sidecar `.georef.json` 上限：与前端校验一致（纯文本坐标契约，正常 < 10KB）
_MAX_SIDECAR_BYTES = 1024 * 1024
_ALLOWED_IMAGE_TYPES = {"image/png", "image/jpeg", "image/jpg", "image/webp", "application/octet-stream"}


@asynccontextmanager
async def _acquire_georef_slot():
    """带超时的并发槽位守卫：排队超时抛 503，正常/异常退出均保证释放信号量。"""
    try:
        async with asyncio.timeout(_GEOREF_QUEUE_TIMEOUT_SECONDS):
            await _GEOREF_SEMAPHORE.acquire()
    except TimeoutError as exc:
        raise HTTPException(status_code=503, detail="影像处理队列繁忙，请稍后重试") from exc
    try:
        yield
    finally:
        _GEOREF_SEMAPHORE.release()


def _encode_vectorize_classes_header(
    classes: List[dict], max_encoded_bytes: int = _MAX_CLASSES_HEADER_BYTES
) -> str:
    """将矢量化类别汇总裁剪并 URL 编码至有界响应头长度内。"""
    kept: List[dict] = []
    encoded = "[]"
    for item in classes[:16]:
        trimmed = {
            **item,
            "class": str(item.get("class") or "")[:32],
            "class_cn": str(item.get("class_cn") or "")[:32],
        }
        candidate_list = [*kept, trimmed]
        candidate_json = json.dumps(candidate_list, ensure_ascii=False, separators=(",", ":"))
        candidate_encoded = quote(candidate_json, safe="")
        if len(candidate_encoded.encode("ascii")) > max_encoded_bytes:
            break
        kept = candidate_list
        encoded = candidate_encoded
    return encoded


def _has_valid_image_magic(data: bytes) -> bool:
    return (
        data.startswith(b"\x89PNG\r\n\x1a\n")
        or data.startswith(b"\xff\xd8\xff")
        or (len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    )


class GeorefExportRequest(BaseModel):
    """PNG 导出请求。"""

    tile_url_template: str = Field(..., min_length=1, max_length=500)
    bbox: List[float] = Field(..., min_length=4, max_length=4)
    bbox_crs: str = Field(default="EPSG:4326", max_length=32)
    max_edge: int = Field(default=DEFAULT_MAX_EDGE, ge=512, le=2048)
    max_zoom: Optional[int] = Field(default=None, ge=1, le=22)
    basemap_name: Optional[str] = Field(default="", max_length=100)


def _enforce_rate_limit(current_user: dict, *, scope: str = "default") -> None:
    """对 georef 重型端点做按主体的频率限制（不扣配额，只拦频率）。

    Args:
        current_user: `require_login` 注入的用户上下文。
        scope: `"default"` 使用主桶（export/restore/vectorize）；
            `"inspect"` 使用独立预检桶（上限至少为 24 次/窗口），防止 64MB 预检洪泛且不消耗主桶。

    Raises:
        HTTPException: 429，`detail` 含 `code` / `retry_after`，并带 `Retry-After` 头。
    """

    subject = resolve_quota_subject(
        current_user.get("username"),
        current_user.get("role") or "",
        current_user.get("guest_uid"),
    )
    if scope == "inspect":
        limit = max(RATE_LIMIT_MAX * 2, 24)
        allowed, retry_after = try_acquire(f"{subject}:inspect", max_requests=limit)
        action_label = "影像预检"
    else:
        limit = RATE_LIMIT_MAX
        allowed, retry_after = try_acquire(subject)
        action_label = "导出/回注"
    if allowed:
        return
    raise HTTPException(
        status_code=429,
        detail={
            "code": "GEOREF_RATE_LIMITED",
            "message": (
                f"操作过于频繁：每 {RATE_LIMIT_WINDOW} 秒最多 {limit} 次{action_label}，"
                f"请 {retry_after} 秒后重试。"
            ),
            "retry_after": retry_after,
        },
        headers={"Retry-After": str(retry_after)},
    )


def _parse_bbox_query(bbox: str) -> List[float]:
    """把 `minLon,minLat,maxLon,maxLat` 查询串解析为数值列表。"""

    parts = [part.strip() for part in str(bbox or "").split(",") if part.strip()]
    if len(parts) != 4:
        raise HTTPException(status_code=400, detail="bbox 格式错误，需要 4 个数值：minLon,minLat,maxLon,maxLat")
    try:
        values = [float(part) for part in parts]
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="bbox 含非数值项") from exc
    if not all(math.isfinite(value) for value in values):
        raise HTTPException(status_code=400, detail="bbox 含非有限数值")
    return values


def _safe_name(value: str) -> str:
    """把底图显示名清成安全的文件名片段。"""

    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", str(value or "").strip()).strip("-")
    return (cleaned[:40] or "basemap")


def _read_embedded_metadata(image_bytes: bytes) -> GeorefMetadata:
    """从 PNG tEXt 块读取 `georef` 元数据。

    Args:
        image_bytes: 上传图片原始字节。

    Returns:
        校验通过的元数据模型。

    Raises:
        ValueError: 图片无内嵌元数据或内容非法。
    """

    try:
        with Image.open(io.BytesIO(image_bytes), formats=ALLOWED_PIL_FORMATS) as image:
            if (
                image.width <= 0
                or image.height <= 0
                or image.width > MAX_IMAGE_EDGE
                or image.height > MAX_IMAGE_EDGE
            ):
                raise ValueError(
                    f"上传图片超过 {MAX_IMAGE_EDGE}px 上限（像素量过大），请先缩小后再回注"
                )
            raw = image.info.get("georef")
    except ValueError:
        raise
    except Image.DecompressionBombError as exc:
        raise ValueError(
            f"上传图片超过 {MAX_IMAGE_EDGE}px 上限（像素量过大），请先缩小后再回注"
        ) from exc
    except Exception as exc:
        # 不回显 exc：PIL 异常含文件路径/解码器内部细节，会沿 ValueError 透传到前端
        logger.exception("读取 PNG 内嵌坐标元数据失败")
        raise ValueError("图片元数据读取失败，请确认文件未损坏或补传 .georef.json") from exc
    if not raw:
        raise ValueError("图片内未找到坐标元数据，请同时上传 .georef.json")
    return parse_metadata(raw)


async def _read_upload_metadata(upload: Optional[UploadFile], image_bytes: bytes) -> GeorefMetadata:
    """优先使用 sidecar 文件，缺失时回落到 PNG 内嵌 tEXt。

    Args:
        upload: 用户可选上传的 `.georef.json`。
        image_bytes: 图片原始字节。

    Returns:
        通过校验的元数据模型。

    核心逻辑：sidecar 是权威通道；外部平台重编码图片常清掉 tEXt，故按此优先级读取。
    """

    if upload is not None:
        # 只读上限 +1 字节即可判定超限：sidecar 是纯文本契约，正常 < 10KB。
        # 不限量会让任意大文件先落内存再校验（本端点不扣配额，仅靠频率闸兜底）。
        raw_meta = await upload.read(_MAX_SIDECAR_BYTES + 1)
        if len(raw_meta) > _MAX_SIDECAR_BYTES:
            raise ValueError(f"坐标元数据超过 {_MAX_SIDECAR_BYTES // 1024}KB 上限")
        return parse_metadata(raw_meta)
    return _read_embedded_metadata(image_bytes)


@router.get("/estimate")
async def estimate(
    bbox: str = Query(..., description="minLon,minLat,maxLon,maxLat"),
    max_edge: int = Query(DEFAULT_MAX_EDGE, ge=512, le=2048),
    max_zoom: Optional[int] = Query(None, ge=1, le=22),
    _current_user: dict = Depends(require_login),
):
    """预览自动选择的瓦片层级、输出尺寸与地面分辨率（不请求瓦片、不扣配额）。"""

    try:
        if max_edge not in (512, 1024, 1536, 2048):
            raise ValueError("max_edge 只能是 512 / 1024 / 1536 / 2048")
        plan = plan_export(_parse_bbox_query(bbox), max_edge, max_zoom=max_zoom)
        return {
            "status": "success",
            "zoom": plan["zoom"],
            "tile_count": plan["tile_count"],
            "out_w": plan["out_w"],
            "out_h": plan["out_h"],
            "resolution_m": plan["resolution_m"],
            "ground_width_m": plan["width_m"],
            "ground_height_m": plan["height_m"],
            "clipped": True,
        }
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("坐标导出预览失败")
        # 不回显 exc：plan_export 的内部异常含实现细节，详情只留服务端日志
        raise HTTPException(status_code=400, detail="预览失败，请检查 bbox 与档位参数") from exc


@router.post("/export")
async def export(
    payload: GeorefExportRequest,
    _current_user: dict = Depends(require_login),
):
    """按框选范围与底图导出带内嵌坐标元数据的 RGB PNG（不扣配额）。

    Returns:
        `{image_base64, image_filename, metadata_filename, metadata, info}`。
        响应用 JSON 而非文件流，便于前端同时落 PNG 与 sidecar 两个文件。
    """

    _enforce_rate_limit(_current_user)
    try:
        if payload.max_edge not in (512, 1024, 1536, 2048):
            raise ValueError("max_edge 只能是 512 / 1024 / 1536 / 2048")
        # 与下载域共用 SSRF 校验：模板必须含 {z}/{x}/{y} 且目标非内网
        await _validate_tile_template_async(payload.tile_url_template)
        bbox4326 = _normalize_bbox(payload.bbox, payload.bbox_crs)
        plan = plan_export(bbox4326, payload.max_edge, max_zoom=payload.max_zoom)
        exported_at = datetime.now(_BEIJING_TZ).isoformat(timespec="seconds")
        async with _acquire_georef_slot():
            result = await export_png(
                payload.tile_url_template,
                plan,
                basemap_name=payload.basemap_name or "",
                exported_at=exported_at,
            )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("坐标 PNG 导出失败")
        # 同上：不回显原始异常文本
        raise HTTPException(status_code=500, detail="导出失败，请稍后重试") from exc

    stem = f"georef_{_safe_name(payload.basemap_name)}_{result['info']['out_w']}"
    encoded = base64.b64encode(result["png_bytes"]).decode("ascii")
    return {
        "image_base64": encoded,
        "image_filename": f"{stem}.png",
        "metadata_filename": f"{stem}.georef.json",
        "metadata": result["metadata"].model_dump(),
        "info": result["info"],
    }


@router.post("/restore")
async def restore(
    image: UploadFile = File(..., description="编辑后的 PNG/JPEG"),
    metadata: Optional[UploadFile] = File(None, description="可选 .georef.json"),
    _current_user: dict = Depends(require_login),
):
    """把编辑后的图片按同一地理范围无损写回 GeoTIFF（不扣配额）。"""

    _enforce_rate_limit(_current_user)
    # 限量读：`await image.read()` 会把整个请求体先读进内存再判大小，
    # 无配额端点可被一个超大文件直接顶到内存上限。多读 1 字节即可判定超限。
    image_bytes = await image.read(_MAX_UPLOAD_BYTES + 1)
    if not image_bytes:
        raise HTTPException(status_code=400, detail="上传图片为空")
    if len(image_bytes) > _MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="上传图片超过 32MB 上限")
    content_type = str(image.content_type or "").split(";", 1)[0].strip().lower()
    if content_type and content_type not in _ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="仅支持 PNG / JPEG / WebP 图片")
    if not _has_valid_image_magic(image_bytes):
        raise HTTPException(status_code=400, detail="仅支持 PNG / JPEG / WebP 图片")

    try:
        async with _acquire_georef_slot():
            meta = await _read_upload_metadata(metadata, image_bytes)
            result = await run_in_threadpool(restore_geotiff, image_bytes, meta)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("坐标回注失败")
        # 不回显 str(exc)：内部路径/实现细节不得随 500 泄露给前端，详情只留服务端日志
        raise HTTPException(status_code=500, detail="回注失败，请稍后重试") from exc

    base_name = re.sub(r"\.[^.]+$", "", str(image.filename or "edited"))
    filename = f"{_safe_name(base_name)}_restored.tif"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "no-cache, no-store, must-revalidate",
    }
    if result["aspect_warning"]:
        headers["X-Georef-Aspect-Warning"] = "1"
    # AI 输出低于导出像素数时范围仍然守恒，但细节已被降采样；必须明确告知用户。
    if result["downscaled"]:
        headers["X-Georef-Downscaled-Warning"] = "1"
    # 透明底 PNG 已按 4 波段 RGBA 写回，第 4 波段登记为 GDAL alpha（不写 1-bit 内部 mask，
    # 否则半透明边缘会被二值化）。前端据此提示「透明背景已保留」，也便于排查
    # 「导进来还是一块白底」是回注丢了 alpha 还是渲染没接住。
    if result.get("alpha_preserved"):
        headers["X-Georef-Alpha-Preserved"] = "1"
    return Response(content=result["tif_bytes"], media_type="image/tiff", headers=headers)


# --------------------------------------------------------------------------- #
# 2D 矢量 / 3D 模型坐标回注（V3.7.38）
# --------------------------------------------------------------------------- #
async def _require_metadata_upload(upload: Optional[UploadFile]) -> GeorefMetadata:
    """矢量/3D 回注必须由用户显式提供 .georef.json（模型/矢量不含 tEXt 通道）。"""
    if upload is None:
        raise ValueError("必须上传 .georef.json 坐标元数据（矢量/模型文件无法内嵌 tEXt）")
    raw = await upload.read(_MAX_SIDECAR_BYTES + 1)
    if len(raw) > _MAX_SIDECAR_BYTES:
        raise ValueError(f"坐标元数据超过 {_MAX_SIDECAR_BYTES // 1024}KB 上限")
    return parse_metadata(raw)


@router.post("/restore-vector")
async def restore_vector(
    geojson: UploadFile = File(..., description="局部坐标 GeoJSON（≤16MB）"),
    metadata: UploadFile = File(..., description="必需：.georef.json 坐标元数据"),
    coord_space: str = Query("pixel", description="pixel / normalized_1 / normalized_1000"),
    source_w: Optional[int] = Query(None, ge=1, le=100000, description="pixel 模式源宽，缺省取 meta.out_w"),
    source_h: Optional[int] = Query(None, ge=1, le=100000, description="pixel 模式源高，缺省取 meta.out_h"),
    _current_user: dict = Depends(require_login),
):
    """把局部坐标 GeoJSON 还原为 RFC 7946（EPSG:4326）GeoJSON（不扣配额）。"""
    _enforce_rate_limit(_current_user)
    raw = await geojson.read(MAX_GEOJSON_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="GeoJSON 文件为空")
    if len(raw) > MAX_GEOJSON_BYTES:
        raise HTTPException(status_code=413, detail="GeoJSON 文件超过 16MB 上限")
    try:
        meta = await _require_metadata_upload(metadata)
        if coord_space not in VECTOR_COORD_SPACES:
            raise ValueError(f"coord_space 必须是 {', '.join(VECTOR_COORD_SPACES)} 之一")
        async with _acquire_georef_slot():
            result_bytes, stats = await run_in_threadpool(
                restore_vector_geojson, raw, meta, coord_space, source_w, source_h
            )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("矢量坐标回注失败")
        raise HTTPException(status_code=500, detail="矢量回注失败，请稍后重试") from exc

    stem = _safe_name(re.sub(r"\.[^.]+$", "", str(geojson.filename or "restored")))
    filename = f"{stem}_restored.geojson"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "X-Georef-Feature-Count": str(stats["feature_count"]),
    }
    if stats["repaired_count"]:
        headers["X-Georef-Repaired-Features"] = str(stats["repaired_count"])
    if stats["out_of_bounds_count"]:
        headers["X-Georef-Out-Of-Bounds"] = str(stats["out_of_bounds_count"])
    return Response(content=result_bytes, media_type="application/geo+json", headers=headers)


@router.post("/restore-3d")
async def restore_3d(
    model: UploadFile = File(..., description="局部 GLB 模型（glTF 2.0，≤64MB）"),
    metadata: UploadFile = File(..., description="必需：.georef.json 坐标元数据"),
    scale_mode: str = Query("metric_enu", description="metric_enu / canvas_fit"),
    altitude_m: float = Query(0.0, description="相对椭球面高度偏移"),
    heading_deg: float = Query(0.0, description="绕 Z 轴水平偏航角（度）"),
    _current_user: dict = Depends(require_login),
):
    """把局部 GLB 锚定为 3D Tiles 1.1 zip（tileset.json + model.glb，不扣配额）。"""
    _enforce_rate_limit(_current_user)
    raw = await model.read(MAX_3D_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(status_code=400, detail="GLB 文件为空")
    if len(raw) > MAX_3D_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="GLB 文件超过 64MB 上限")
    try:
        meta = await _require_metadata_upload(metadata)
        if scale_mode not in MODEL3D_SCALE_MODES:
            raise ValueError(f"scale_mode 必须是 {', '.join(MODEL3D_SCALE_MODES)} 之一")
        async with _acquire_georef_slot():
            result = await run_in_threadpool(
                restore_model3d_tileset, raw, meta, scale_mode, altitude_m, heading_deg
            )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("3D 坐标回注失败")
        raise HTTPException(status_code=500, detail="3D 回注失败，请稍后重试") from exc

    stem = _safe_name(re.sub(r"\.[^.]+$", "", str(model.filename or "model")))
    filename = f"{stem}_3dtiles.zip"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "X-Georef-3D-Scale-Mode": result["scale_mode"],
        "X-Georef-3D-Ground-Size": f"{result['true_width_m']:.2f}x{result['true_height_m']:.2f}",
        "X-Georef-3D-Auto-Scale": f"{result['scale']:.4f}",
    }
    return Response(content=result["zip_bytes"], media_type="application/zip", headers=headers)


# --------------------------------------------------------------------------- #
# 影像矢量化（GeoTIFF / AI PNG+sidecar → RFC 7946 WGS84 GeoJSON）
# --------------------------------------------------------------------------- #
async def _read_optional_sidecar(upload: Optional[UploadFile]) -> Optional[GeorefMetadata]:
    """可选读取 .georef.json；超限报 413，格式非法抛 ValueError。"""
    if upload is None:
        return None
    raw = await upload.read(_MAX_SIDECAR_BYTES + 1)
    if not raw:
        return None
    if len(raw) > _MAX_SIDECAR_BYTES:
        raise HTTPException(status_code=413, detail=f"坐标元数据超过 {_MAX_SIDECAR_BYTES // 1024}KB 上限")
    return parse_metadata(raw)


async def _read_vectorize_image(upload: UploadFile) -> bytes:
    """限量读取待矢量化影像，接受 GeoTIFF 或 PNG/JPEG/WebP 魔数。"""
    image_bytes = await upload.read(MAX_VECTORIZE_BYTES + 1)
    if not image_bytes:
        raise HTTPException(status_code=400, detail="上传影像为空")
    if len(image_bytes) > MAX_VECTORIZE_BYTES:
        raise HTTPException(status_code=413, detail="上传影像超过 64MB 上限")
    if not (is_tiff_magic(image_bytes) or _has_valid_image_magic(image_bytes)):
        raise HTTPException(status_code=400, detail="仅支持 GeoTIFF / PNG / JPEG / WebP 影像")
    return image_bytes


@router.post("/vectorize/inspect")
async def vectorize_inspect(
    image: UploadFile = File(..., description="GeoTIFF 或 AI 分类/透明底图片（≤64MB）"),
    metadata: Optional[UploadFile] = File(None, description="可选 .georef.json"),
    max_colors: int = Query(12, ge=2, le=24),
    _current_user: dict = Depends(require_login),
):
    """预检影像空间参考、透明通道并提取去噪主色色卡（使用独立预检限频桶、不扣配额）。"""
    _enforce_rate_limit(_current_user, scope="inspect")
    image_bytes = await _read_vectorize_image(image)
    try:
        meta = await _read_optional_sidecar(metadata)
        async with _acquire_georef_slot():
            result = await run_in_threadpool(inspect_raster_for_vectorize, image_bytes, meta, max_colors)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("影像矢量化预检失败")
        raise HTTPException(status_code=500, detail="预检失败，请稍后重试") from exc
    return {"status": "success", **result}


@router.post("/vectorize")
async def vectorize(
    image: UploadFile = File(..., description="GeoTIFF 或 AI 分类/透明底图片（≤64MB）"),
    metadata: Optional[UploadFile] = File(None, description="可选 .georef.json"),
    config: str = Form(..., description="矢量化配置 JSON"),
    _current_user: dict = Depends(require_login),
):
    """将带坐标影像矢量化为 RFC 7946（WGS84）GeoJSON 并附测地线面积/周长（不扣配额）。"""
    _enforce_rate_limit(_current_user)
    if len(config.encode("utf-8")) > MAX_CONFIG_BYTES:
        raise HTTPException(status_code=413, detail="矢量化配置超过 64KB 上限")
    try:
        parsed_config = VectorizeConfig.model_validate_json(config)
    except ValidationError as exc:
        logger.warning("矢量化配置校验失败：%s", sanitize_log_text(exc))
        raise HTTPException(status_code=400, detail="矢量化配置格式或取值无效") from exc

    image_bytes = await _read_vectorize_image(image)
    try:
        meta = await _read_optional_sidecar(metadata)
        async with _acquire_georef_slot():
            result_bytes, stats = await run_in_threadpool(vectorize_raster, image_bytes, parsed_config, meta)
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("影像矢量化失败")
        raise HTTPException(status_code=500, detail="矢量化失败，请稍后重试") from exc

    stem = _safe_name(re.sub(r"\.[^.]+$", "", str(image.filename or "vectorized")))
    filename = f"{stem}_vectorized.geojson"
    encoded_name = quote(filename.encode("utf-8"), safe="")
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "X-Georef-Feature-Count": str(stats["feature_count"]),
        "X-Georef-Vectorize-Mode": str(stats["mode"]),
        "X-Georef-Vectorize-Total-Area": f"{stats['total_area_m2']:.2f}",
        "X-Georef-Vectorize-Classes": _encode_vectorize_classes_header(stats["classes"]),
    }
    if stats["repaired_count"]:
        headers["X-Georef-Repaired-Features"] = str(stats["repaired_count"])
    return Response(content=result_bytes, media_type="application/geo+json", headers=headers)
