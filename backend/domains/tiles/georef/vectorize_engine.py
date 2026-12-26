# -*- coding: utf-8 -*-
"""影像矢量化核心引擎（GeoTIFF / AI PNG+sidecar → RFC 7946 WGS84 GeoJSON）。

设计要点：
- 零新增第三方依赖：仅复用 `rasterio`（含 `features.shapes`/`sieve`）、`numpy`、`PIL`、`shapely 2`、`pyproj`。
- 安全防线：GeoTIFF 严格按魔数分流并用 `MemoryFile().open(driver="GTiff")` 打开（禁止交由 Pillow 解码或探测 VRT/WMS）；
  PNG/JPEG/WebP 复用 `georef_engine.py` 的截断、尺寸先验与像素流校验；500 级异常仅留服务端日志。
- 浅色底图防吞没调优（高德校园 #dce9ef / 建筑 #eff1ec / 外背景 #fcf9f2）：
  1. 预检主色聚类使用 6-bit 粗量化 + RGB 欧氏距离 <= 11.0 贪心归并。
  2. `color_classes` 支持未勾选主色 `background_colors` 作为 `class_id = 0` 竞争原型，默认 `color_tolerance = 22.0`。
- `rgb_direct` 按指定固定 RGB/Hex 类别直接提取，跳过破坏细窄地物的 5×5 开运算，仅保留可选轻量 `sieve`。
- `parcel_instances` 基于 4 邻域梯度 + HSV 饱和度 + 深色轮廓排除切分独立纯色闭合地块，
  互斥外扩吸收轮廓边（零重叠、零双线），保留弯曲狭长梯田并输出每块独立 `source_color` 与 simplestyle 属性。
"""

from __future__ import annotations

import io
import json
import logging
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional, Tuple

import numpy as np
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, field_validator
from pyproj import CRS, Geod
from rasterio.enums import ColorInterp
from rasterio.errors import RasterioError
from rasterio.features import shapes
from rasterio.io import MemoryFile
from rasterio.transform import Affine, array_bounds
from rasterio.warp import transform_bounds
from shapely import make_valid, transform as shapely_transform
from shapely.geometry import mapping, shape

from core.log_sanitizer import sanitize_log_text
from .georef_engine import (
    ALLOWED_PIL_FORMATS, MAX_IMAGE_EDGE, _inspect_png_truncation,
    _transparency_state, _validate_png_pixel_stream,
)
from .metadata import GeorefMetadata, parse_metadata
from .vectorize_geometry import (
    DEFAULT_PARCEL_FLAT_TOL, DEFAULT_PARCEL_MIN_SATURATION, DEFAULT_SIMPLIFY_PX,
    _cached_transformer, _orient_rfc7946, _roundtrip_tolerance,
    apply_exclusive_morph_clean, apply_light_sieve_clean, build_parcel_instances,
    compute_parcel_candidate_ratio, darken_hex as _darken_hex, extract_polygonal,
    filter_small_holes, filter_thin_ribbons, is_linear_class,
    normalize_hex_color as _normalize_hex, parse_hex_rgb, rgb_to_hex,
    smooth_and_simplify_pixel_geometry, strip_holes,
)
from .vectorize_seamless import assign_class_labels_chunked, extract_seamless_geometries, is_seamless_partition_active as _is_seamless_partition_active, sieve_seamless_label_map

logger = logging.getLogger(__name__)

MAX_VECTORIZE_BYTES = 64 * 1024 * 1024
MAX_VECTORIZE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE
MAX_VECTORIZE_BANDS = 16
MAX_VECTORIZE_FEATURES = 20_000
MAX_CONFIG_BYTES = 64 * 1024
DEFAULT_COLOR_TOLERANCE = 22.0
_PALETTE_SAMPLE_TARGET = 120_000
_PALETTE_TOP_BUCKETS = 128
# 实测高德浅色底图 #dce9ef 与 #eff1ec 距离 20.8、#fcf9f2 与 #eff1ec 距离 16.4，收紧至 11.0
_PALETTE_MERGE_DIST = 11.0
_PALETTE_REFINE_MAX_DIST = 16.0
_PALETTE_MIN_RATIO = 0.002
_PALETTE_FLAT_MAX_DIFF = 6
_PALETTE_FLAT_MIN_RATIO = 0.15
_PALETTE_FLAT_MIN_SAMPLES = 32
_CHUNK_ROWS = 256
_DEFAULT_ALPHA_FALLBACK_HEX = "#2e7d32"
_TIFF_MAGIC_PREFIXES = (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")
_UNSUPPORTED_SOURCE_MSG = "仅支持 GeoTIFF / PNG / JPEG / WebP 影像"
_CORRUPT_GEOTIFF_MSG = "无法解析 GeoTIFF 文件，请确认文件未损坏且为标准 GeoTIFF"
_CORRUPT_IMAGE_MSG = "无法解析上传图片（仅支持 PNG / JPEG / WebP）"
_TRUNCATED_IMAGE_MSG = "上传的图片不完整，请检查后重新上传"


def is_tiff_magic(data: bytes) -> bool:
    """判定字节流是否以经典 TIFF 或 BigTIFF 文件头开头。"""
    return len(data) >= 4 and data[:4] in _TIFF_MAGIC_PREFIXES


def _is_standard_image_magic(data: bytes) -> bool:
    return (
        data.startswith(b"\x89PNG\r\n\x1a\n")
        or data.startswith(b"\xff\xd8\xff")
        or (len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    )


class VectorizeClassGroup(BaseModel):
    """一个语义矢量化类别（支持多色合并）。"""

    class_id: str = Field(..., min_length=1, max_length=64)
    class_cn: str = Field(default="", max_length=64)
    colors: List[str] = Field(..., min_length=1, max_length=16)
    display_color: Optional[str] = Field(default=None, max_length=16)

    @field_validator("class_id")
    @classmethod
    def _strip_class_id(cls, value: str) -> str:
        text = value.strip()
        if not text:
            raise ValueError("类别键不能为空")
        return text

    @field_validator("colors")
    @classmethod
    def _validate_colors(cls, values: List[str]) -> List[str]:
        return [_normalize_hex(item) for item in values]

    @field_validator("display_color")
    @classmethod
    def _validate_display_color(cls, value: Optional[str]) -> Optional[str]:
        return _normalize_hex(value) if value and value.strip() else None


class VectorizeConfig(BaseModel):
    """矢量化执行参数（由前端 JSON 字符串传入并经 Pydantic 严格校验）。"""

    mode: Literal["alpha", "color_classes", "rgb_direct", "parcel_instances"] = "alpha"
    alpha_threshold: int = Field(default=128, ge=1, le=255)
    alpha_class_id: str = Field(default="foreground", min_length=1, max_length=64)
    alpha_class_cn: str = Field(default="前景要素", max_length=64)
    alpha_color: Optional[str] = Field(default=None, max_length=16)
    classes: List[VectorizeClassGroup] = Field(default_factory=list, max_length=32)
    background_colors: List[str] = Field(default_factory=list, max_length=64)
    color_tolerance: float = Field(default=DEFAULT_COLOR_TOLERANCE, ge=1.0, le=200.0)
    parcel_class_id: str = Field(default="cropland", min_length=1, max_length=64)
    parcel_class_cn: str = Field(default="耕地地块", max_length=64)
    parcel_min_saturation: int = Field(default=DEFAULT_PARCEL_MIN_SATURATION, ge=0, le=240)
    parcel_flat_tol: int = Field(default=DEFAULT_PARCEL_FLAT_TOL, ge=4, le=80)
    parcel_border_max_v: int = Field(default=55, ge=0, le=120)
    parcel_border_expand_px: int = Field(default=1, ge=0, le=4)
    morph_clean: bool = True
    smooth_contour: bool = True
    keep_holes: bool = True
    seamless: bool = False
    min_area_m2: float = Field(default=5.0, ge=0.0, le=1e8)
    simplify_px: float = Field(default=DEFAULT_SIMPLIFY_PX, ge=0.0, le=20.0)
    connectivity: Literal[4, 8] = 8

    @field_validator("parcel_class_id")
    @classmethod
    def _strip_parcel_class_id(cls, value: str) -> str:
        text = value.strip()
        if not text:
            raise ValueError("地块类别键不能为空")
        return text

    @field_validator("alpha_color")
    @classmethod
    def _validate_alpha_color(cls, value: Optional[str]) -> Optional[str]:
        return _normalize_hex(value) if value and value.strip() else None

    @field_validator("background_colors")
    @classmethod
    def _validate_bg_colors(cls, values: List[str]) -> List[str]:
        return [_normalize_hex(item) for item in values]


@dataclass
class _LoadedRaster:
    rgb: np.ndarray
    alpha: Optional[np.ndarray]
    has_alpha: bool
    transparent_ratio: float
    width: int
    height: int
    source_format: str
    has_georef: bool
    georef_source: str
    crs_wkt: str
    crs_label: str
    transform: Optional[Affine]
    bbox_4326: List[float]
    pixel_size_m: List[float]


def _band_to_uint8(
    band: np.ndarray,
    valid_mask: Optional[np.ndarray] = None,
    is_alpha: bool = False,
) -> np.ndarray:
    if band.dtype == np.uint8:
        return band
    if not band.size:
        return np.zeros(band.shape, dtype=np.uint8)

    if is_alpha:
        if band.dtype == np.uint16:
            return np.clip(np.rint(band.astype(np.float32) * (255.0 / 65535.0)), 0, 255).astype(np.uint8)
        if np.issubdtype(band.dtype, np.integer):
            has_valid = valid_mask is not None and bool(valid_mask.any())
            vals = band[valid_mask] if has_valid else band
            lo_i, hi_i = int(vals.min()), int(vals.max())
            out = np.zeros(band.shape, dtype=np.uint8)
            if 0 <= lo_i and hi_i <= 255:
                if has_valid:
                    out[valid_mask] = vals.astype(np.uint8)
                    return out
                return band.astype(np.uint8)
            if hi_i <= lo_i:
                if lo_i > 0:
                    if has_valid:
                        out[valid_mask] = np.uint8(255)
                    else:
                        out.fill(255)
                return out
            scaled_u8 = np.clip(
                np.rint((vals.astype(np.float32) - float(lo_i)) / float(hi_i - lo_i) * 255.0), 0, 255
            ).astype(np.uint8)
            if has_valid:
                out[valid_mask] = scaled_u8
                return out
            return scaled_u8
        arr = band.astype(np.float32, copy=False)
        finite = np.isfinite(arr)
        sample_mask = (finite & valid_mask) if (valid_mask is not None and bool(valid_mask.any())) else finite
        if not bool(sample_mask.any()):
            return np.zeros(band.shape, dtype=np.uint8)
        lo, hi = float(arr[sample_mask].min()), float(arr[sample_mask].max())
        out = np.zeros(band.shape, dtype=np.uint8)
        if lo >= 0.0 and hi <= 1.0:
            out[sample_mask] = np.clip(np.rint(arr[sample_mask] * 255.0), 0, 255).astype(np.uint8)
            return out
        if hi <= lo:
            return np.where(sample_mask & (arr > 0.0), np.uint8(255), np.uint8(0))
        out[sample_mask] = np.clip(np.rint((arr[sample_mask] - lo) / (hi - lo) * 255.0), 0, 255).astype(np.uint8)
        return out

    arr = band.astype(np.float32, copy=False)
    finite = np.isfinite(arr)
    sample_mask = (finite & valid_mask) if (valid_mask is not None and bool(valid_mask.any())) else finite
    if not bool(sample_mask.any()):
        return np.zeros(band.shape, dtype=np.uint8)
    lo, hi = float(arr[sample_mask].min()), float(arr[sample_mask].max())
    out = np.zeros(band.shape, dtype=np.uint8)
    if np.issubdtype(band.dtype, np.integer) and lo >= 0.0 and hi <= 255.0:
        out[sample_mask] = np.clip(band[sample_mask], 0, 255).astype(np.uint8)
        return out
    if hi <= lo:
        fill = 0
        if band.dtype == np.uint16:
            fill = max(0, min(255, int(round(lo / 65535.0 * 255.0))))
        elif np.issubdtype(band.dtype, np.floating):
            if 0.0 <= lo <= 1.0:
                fill = max(0, min(255, int(round(lo * 255.0))))
            elif 0.0 < lo <= 255.0:
                fill = max(0, min(255, int(round(lo))))
        elif 0.0 < lo <= 255.0:
            fill = max(0, min(255, int(round(lo))))
        if fill > 0:
            out[sample_mask] = np.uint8(fill)
        return out
    out[sample_mask] = np.clip(np.rint((arr[sample_mask] - lo) / (hi - lo) * 255.0), 0, 255).astype(np.uint8)
    return out


def _compute_bbox_and_pixel_size(
    crs_wkt: str, transform: Affine, width: int, height: int
) -> Tuple[List[float], List[float]]:
    left, bottom, right, top = array_bounds(height, width, transform)
    try:
        bbox = transform_bounds(
            crs_wkt, "EPSG:4326", left, bottom, right, top, densify_pts=21,
        )
        bbox_4326 = [round(float(v), 7) for v in bbox]
    except Exception as exc:
        logger.warning("矢量化计算 bbox_4326 失败：%s", sanitize_log_text(exc))
        raise ValueError("影像坐标系无法转换为 WGS84") from exc
    if not all(math.isfinite(v) for v in bbox_4326):
        raise ValueError("影像边界转换为 WGS84 后含非有限数值")

    pixel_size_m = [0.0, 0.0]
    try:
        transformer = _cached_transformer(crs_wkt, "EPSG:4326")
        cx, cy = width / 2.0, height / 2.0
        px0, py0 = transform * (cx, cy)
        px1, py1 = transform * (cx + 1.0, cy)
        px2, py2 = transform * (cx, cy + 1.0)
        lons, lats = transformer.transform([px0, px1, px2], [py0, py1, py2])
        if all(math.isfinite(float(v)) for v in (*lons, *lats)):
            geod = Geod(ellps="WGS84")
            dx = geod.inv(float(lons[0]), float(lats[0]), float(lons[1]), float(lats[1]))[2]
            dy = geod.inv(float(lons[0]), float(lats[0]), float(lons[2]), float(lats[2]))[2]
            pixel_size_m = [round(abs(float(dx)), 4), round(abs(float(dy)), 4)]
    except Exception:
        pixel_size_m = [0.0, 0.0]
    return bbox_4326, pixel_size_m


def _apply_metadata_georef(
    meta: GeorefMetadata, width: int, height: int
) -> Tuple[str, str, Affine, List[float], List[float]]:
    crs_wkt = meta.crs_wkt or meta.crs or "EPSG:3857"
    crs_label = meta.crs or "EPSG:3857"
    transform = Affine(meta.width_m / float(width), 0.0, meta.x0, 0.0, -meta.height_m / float(height), meta.y0)
    bbox_4326, pixel_size_m = _compute_bbox_and_pixel_size(crs_wkt, transform, width, height)
    return crs_wkt, crs_label, transform, bbox_4326, pixel_size_m


def _load_geotiff_source(image_bytes: bytes, metadata: Optional[GeorefMetadata]) -> _LoadedRaster:
    """固定 GTiff 驱动读取 GeoTIFF，避免 VRT/WMS 驱动注入与 Pillow TIFF 解码风险。"""
    try:
        with MemoryFile(image_bytes) as mem, mem.open(driver="GTiff") as ds:
            width, height, count = int(ds.width), int(ds.height), int(ds.count)
            if width <= 0 or height <= 0:
                raise ValueError("GeoTIFF 尺寸无效")
            if width > MAX_IMAGE_EDGE or height > MAX_IMAGE_EDGE or width * height > MAX_VECTORIZE_PIXELS:
                raise ValueError(f"GeoTIFF {width}x{height} 超过 {MAX_IMAGE_EDGE}px 上限，请先缩小后再矢量化")
            if count <= 0 or count > MAX_VECTORIZE_BANDS:
                raise ValueError(f"GeoTIFF 波段数 {count} 超出支持范围（1~{MAX_VECTORIZE_BANDS}）")
            if any(
                "complex" in str(dt).lower() or np.issubdtype(np.dtype(dt), np.complexfloating)
                for dt in ds.dtypes
            ):
                raise ValueError("不支持复数波段 GeoTIFF")

            mask_u8: Optional[np.ndarray] = None
            valid_mask: Optional[np.ndarray] = None
            if ds.nodata is not None or any(v is not None for v in ds.nodatavals):
                mask_u8 = ds.dataset_mask()
                valid_mask = mask_u8 > 0

            interps = list(ds.colorinterp)
            alpha_idx = next((i for i, ci in enumerate(interps, 1) if ci == ColorInterp.alpha), None)
            if (
                alpha_idx is None
                and count in (2, 4)
                and len(interps) >= count
                and interps[count - 1] == ColorInterp.undefined
            ):
                alpha_idx = count

            cmap: Optional[Dict[int, Tuple[int, ...]]] = None
            if count == 1:
                try:
                    cmap = ds.colormap(1) or None
                except ValueError:
                    cmap = None

            alpha: Optional[np.ndarray] = None
            if count == 1 and (interps[0] == ColorInterp.palette or cmap):
                if cmap:
                    lut = np.zeros((256, 4), dtype=np.uint8)
                    lut[:, 3] = 255
                    for k, rgba in cmap.items():
                        ki = int(k)
                        if 0 <= ki < 256:
                            lut[ki] = (
                                max(0, min(255, int(rgba[0]))),
                                max(0, min(255, int(rgba[1]))),
                                max(0, min(255, int(rgba[2]))),
                                max(0, min(255, int(rgba[3]))) if len(rgba) >= 4 else 255,
                            )
                    raw_idx = ds.read(1)
                    if not np.issubdtype(raw_idx.dtype, np.integer):
                        raise ValueError("调色板 GeoTIFF 波段必须为整数索引类型")
                    idx_u8 = raw_idx if raw_idx.dtype == np.uint8 else np.clip(raw_idx, 0, 255).astype(np.uint8)
                    rgb = lut[idx_u8, :3]
                    if bool((lut[:, 3] < 255).any()):
                        alpha_cand = lut[idx_u8, 3]
                        alpha = alpha_cand if bool((alpha_cand < 255).any()) else None
                else:
                    gray = _band_to_uint8(ds.read(1), valid_mask=valid_mask)
                    rgb = np.stack((gray, gray, gray), axis=-1)
            elif count >= 3:
                rgb_idx = [
                    next((i for i, ci in enumerate(interps, 1) if ci == t), None)
                    for t in (ColorInterp.red, ColorInterp.green, ColorInterp.blue)
                ]
                if all(v is not None for v in rgb_idx):
                    indexes = tuple(int(v) for v in rgb_idx if v is not None)
                else:
                    indexes = tuple(i for i in range(1, count + 1) if i != alpha_idx)[:3]
                rgb = np.empty((height, width, 3), dtype=np.uint8)
                for ch, b_idx in enumerate(indexes):
                    rgb[..., ch] = _band_to_uint8(ds.read(b_idx), valid_mask=valid_mask)
            else:
                gray = _band_to_uint8(ds.read(1), valid_mask=valid_mask)
                rgb = np.stack((gray, gray, gray), axis=-1)

            if alpha_idx is not None:
                alpha = _band_to_uint8(ds.read(alpha_idx), valid_mask=valid_mask, is_alpha=True)
            if mask_u8 is not None:
                if alpha is None and bool((mask_u8 == 0).any()):
                    alpha = mask_u8.astype(np.uint8)
                elif alpha is not None:
                    alpha = np.where(mask_u8 == 0, np.uint8(0), alpha)

            has_alpha = alpha is not None and bool((alpha < 255).any())
            transparent_ratio = float((alpha < 128).mean()) if has_alpha and alpha is not None else 0.0
            if not has_alpha:
                alpha = None

            has_builtin = (
                ds.crs is not None
                and ds.transform != Affine.identity()
                and abs(float(ds.transform.determinant)) > 0.0
            )
            if has_builtin:
                crs_wkt, crs_label, transform = ds.crs.to_wkt(), ds.crs.to_string() or "Custom CRS", ds.transform
                bbox_4326, pixel_size_m = _compute_bbox_and_pixel_size(crs_wkt, transform, width, height)
                has_georef, georef_source = True, "geotiff"
            elif metadata is not None:
                crs_wkt, crs_label, transform, bbox_4326, pixel_size_m = _apply_metadata_georef(metadata, width, height)
                has_georef, georef_source = True, "sidecar"
            else:
                crs_wkt, crs_label, transform, bbox_4326, pixel_size_m = "", "", None, [], [0.0, 0.0]
                has_georef, georef_source = False, "none"
    except (ValueError, RasterioError, MemoryError):
        raise
    except Exception as exc:
        logger.exception("读取 GeoTIFF 矢量化源文件失败")
        raise ValueError(_CORRUPT_GEOTIFF_MSG) from exc

    return _LoadedRaster(
        rgb=rgb, alpha=alpha, has_alpha=has_alpha, transparent_ratio=round(transparent_ratio, 4),
        width=width, height=height, source_format="geotiff", has_georef=has_georef,
        georef_source=georef_source, crs_wkt=crs_wkt, crs_label=crs_label, transform=transform,
        bbox_4326=bbox_4326, pixel_size_m=pixel_size_m,
    )


def _load_pil_source(image_bytes: bytes, metadata: Optional[GeorefMetadata]) -> _LoadedRaster:
    """读取 PNG / JPEG / WebP，并按 sidecar > PNG 内嵌 tEXt 顺序解析空间参考。"""
    if not _is_standard_image_magic(image_bytes):
        raise ValueError(_UNSUPPORTED_SOURCE_MSG)
    truncated, repaired_bytes, detail = _inspect_png_truncation(image_bytes)
    if truncated and repaired_bytes is None:
        logger.warning("矢量化上传图片被截断（%d 字节）：%s", len(image_bytes), sanitize_log_text(detail))
        raise ValueError(_TRUNCATED_IMAGE_MSG)
    if repaired_bytes is not None:
        logger.warning("矢量化上传 PNG 缺少 IEND（%d 字节），已补齐后解码", len(image_bytes))
        image_bytes = repaired_bytes

    try:
        opened = Image.open(io.BytesIO(image_bytes), formats=ALLOWED_PIL_FORMATS)
    except (MemoryError, KeyboardInterrupt):
        raise
    except Image.DecompressionBombError as exc:
        raise ValueError(f"上传图片超过 {MAX_IMAGE_EDGE}px 上限，请先缩小后再矢量化") from exc
    except Exception as exc:
        logger.exception("矢量化图片解析失败")
        raise ValueError(_CORRUPT_IMAGE_MSG) from exc

    with opened:
        src_w, src_h = opened.size
        if src_w <= 0 or src_h <= 0:
            raise ValueError("上传图片尺寸无效")
        if src_w > MAX_IMAGE_EDGE or src_h > MAX_IMAGE_EDGE:
            raise ValueError(f"上传图片 {src_w}x{src_h} 超过 {MAX_IMAGE_EDGE}px 上限，请先缩小后再矢量化")
        _validate_png_pixel_stream(image_bytes)
        source_format = str(opened.format or "PNG").lower()
        source_format = "jpeg" if source_format == "jpg" else source_format
        embedded_raw = opened.info.get("georef")
        try:
            transposed = ImageOps.exif_transpose(opened)
            has_alpha_flag, unverified = _transparency_state(opened, transposed)
            if has_alpha_flag:
                rgba = np.asarray(transposed.convert("RGBA"), dtype=np.uint8)
                rgb, alpha_ch = rgba[..., :3].copy(), rgba[..., 3]
                has_alpha = unverified or bool((alpha_ch < 255).any())
                alpha = alpha_ch.copy() if has_alpha else None
            else:
                rgb, has_alpha, alpha = np.asarray(transposed.convert("RGB"), dtype=np.uint8).copy(), False, None
        except (MemoryError, KeyboardInterrupt):
            raise
        except Exception as exc:
            if "truncated" in str(exc).lower():
                raise ValueError(_TRUNCATED_IMAGE_MSG) from exc
            logger.exception("矢量化图片像素解码失败")
            raise ValueError(_CORRUPT_IMAGE_MSG) from exc

    height, width = int(rgb.shape[0]), int(rgb.shape[1])
    transparent_ratio = float((alpha < 128).mean()) if has_alpha and alpha is not None else 0.0
    resolved_meta, georef_source = metadata, ("sidecar" if metadata is not None else "none")
    if resolved_meta is None and embedded_raw:
        try:
            resolved_meta, georef_source = parse_metadata(embedded_raw), "embedded_png"
        except Exception:
            logger.warning("PNG 内嵌 georef 元数据解析失败，视为无内嵌坐标")
            resolved_meta, georef_source = None, "none"

    if resolved_meta is not None:
        crs_wkt, crs_label, transform, bbox_4326, pixel_size_m = _apply_metadata_georef(resolved_meta, width, height)
        has_georef = True
    else:
        crs_wkt, crs_label, transform, bbox_4326, pixel_size_m, has_georef = "", "", None, [], [0.0, 0.0], False

    return _LoadedRaster(
        rgb=rgb, alpha=alpha, has_alpha=has_alpha, transparent_ratio=round(transparent_ratio, 4),
        width=width, height=height, source_format=source_format, has_georef=has_georef,
        georef_source=georef_source, crs_wkt=crs_wkt, crs_label=crs_label, transform=transform,
        bbox_4326=bbox_4326, pixel_size_m=pixel_size_m,
    )


def _load_raster_source(image_bytes: bytes, metadata: Optional[GeorefMetadata]) -> _LoadedRaster:
    if not image_bytes:
        raise ValueError("上传影像为空")
    if is_tiff_magic(image_bytes):
        try:
            return _load_geotiff_source(image_bytes, metadata)
        except RasterioError as exc:
            logger.exception("rasterio 打开 GeoTIFF 失败")
            raise ValueError(_CORRUPT_GEOTIFF_MSG) from exc
    return _load_pil_source(image_bytes, metadata)


def _extract_palette(rgb: np.ndarray, alpha: Optional[np.ndarray], max_colors: int) -> List[Dict[str, Any]]:
    """6-bit 粗量化 + RGB 欧氏距离 <= 11.0 贪心归并 + 2 轮有界质心精炼。"""
    h, w = int(rgb.shape[0]), int(rgb.shape[1])
    step = max(1, int(math.sqrt(float(h * w) / float(_PALETTE_SAMPLE_TARGET))))
    if h >= 3 and w >= 3:
        ys = np.arange(1, h - 1, step)
        xs = np.arange(1, w - 1, step)
        yy, xx = np.meshgrid(ys, xs, indexing="ij")
        sampled_rgb = rgb[yy, xx]
        opaque_mask = (alpha[yy, xx] >= 128) if alpha is not None else np.ones(sampled_rgb.shape[:2], dtype=bool)
        opaque_count = int(opaque_mask.sum())
        if opaque_count == 0:
            return []
        # 8 邻域局部平坦度门禁：剔除 1–2 px 抗锯齿过渡色，仅对内部填色聚类主色
        center = sampled_rgb.astype(np.int16)
        max_diff = np.zeros(center.shape[:2], dtype=np.int16)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            np.maximum(max_diff, np.max(np.abs(center - rgb[yy + dy, xx + dx].astype(np.int16)), axis=-1), out=max_diff)
        flat_valid = opaque_mask & (max_diff <= _PALETTE_FLAT_MAX_DIFF)
        flat_count = int(flat_valid.sum())
        use_flat = flat_count >= _PALETTE_FLAT_MIN_SAMPLES and flat_count >= int(_PALETTE_FLAT_MIN_RATIO * opaque_count)
        pts = sampled_rgb[flat_valid] if use_flat else sampled_rgb[opaque_mask]
        est_total = float(opaque_count * step * step)
        n_valid = int(pts.shape[0])
    else:
        sampled_rgb = rgb[::step, ::step]
        pts = sampled_rgb[alpha[::step, ::step] >= 128] if alpha is not None else sampled_rgb.reshape(-1, 3)
        n_valid = int(pts.shape[0])
        if n_valid == 0:
            return []
        est_total = float(n_valid * step * step)

    q = pts.astype(np.int32) >> 2
    keys = (q[:, 0] << 12) | (q[:, 1] << 6) | q[:, 2]
    _, inverse, counts = np.unique(keys, return_inverse=True, return_counts=True)
    n_buckets, counts_f = len(counts), counts.astype(np.float64)
    centroids = np.empty((n_buckets, 3), dtype=np.float64)
    for ch in range(3):
        centroids[:, ch] = np.bincount(inverse, weights=pts[:, ch].astype(np.float64), minlength=n_buckets) / counts_f

    clusters: List[List[float]] = []
    for b_idx in np.argsort(counts)[::-1][:_PALETTE_TOP_BUCKETS]:
        c, w_b = centroids[b_idx], float(counts[b_idx])
        best_i, best_dist = -1, _PALETTE_MERGE_DIST + 1e-9
        for ci, cl in enumerate(clusters):
            cw = cl[3]
            dist = math.sqrt((c[0] - cl[0] / cw) ** 2 + (c[1] - cl[1] / cw) ** 2 + (c[2] - cl[2] / cw) ** 2)
            if dist <= _PALETTE_MERGE_DIST and dist < best_dist:
                best_dist, best_i = dist, ci
        if best_i >= 0:
            t = clusters[best_i]
            t[0] += c[0] * w_b
            t[1] += c[1] * w_b
            t[2] += c[2] * w_b
            t[3] += w_b
        else:
            clusters.append([c[0] * w_b, c[1] * w_b, c[2] * w_b, w_b])

    clusters.sort(key=lambda item: item[3], reverse=True)
    chosen = clusters[:max(2, min(24, int(max_colors)))]
    centers = np.asarray([[v[0] / v[3], v[1] / v[3], v[2] / v[3]] for v in chosen], dtype=np.float32)
    pts_f, labels = pts.astype(np.float32), np.zeros(n_valid, dtype=np.int32)
    refine_sq = _PALETTE_REFINE_MAX_DIST * _PALETTE_REFINE_MAX_DIST

    for _ in range(2):
        for start in range(0, n_valid, 20_000):
            end = min(n_valid, start + 20_000)
            diff = pts_f[start:end, None, :] - centers[None, :, :]
            labels[start:end] = np.argmin(np.sum(diff * diff, axis=-1), axis=-1)
        new_centers = centers.copy()
        for ci in range(len(centers)):
            sel = pts_f[labels == ci]
            if sel.shape[0]:
                inlier = np.sum((sel - centers[ci]) ** 2, axis=-1) <= refine_sq
                if inlier.any():
                    new_centers[ci] = sel[inlier].mean(axis=0)
        centers = new_centers

    for start in range(0, n_valid, 20_000):
        end = min(n_valid, start + 20_000)
        diff = pts_f[start:end, None, :] - centers[None, :, :]
        labels[start:end] = np.argmin(np.sum(diff * diff, axis=-1), axis=-1)

    entries = []
    for ci, cnt in enumerate(np.bincount(labels, minlength=len(centers))):
        if cnt <= 0:
            continue
        ratio = float(cnt) / float(n_valid)
        rgb_vals = [max(0, min(255, int(round(float(v))))) for v in centers[ci]]
        entries.append({"hex": rgb_to_hex(rgb_vals), "rgb": rgb_vals, "ratio": round(ratio, 4), "pixel_count": int(round(ratio * est_total))})
    entries.sort(key=lambda item: item["ratio"], reverse=True)
    filtered = [item for item in entries if item["ratio"] >= _PALETTE_MIN_RATIO]
    return filtered if len(filtered) >= 2 else entries


def inspect_raster_for_vectorize(
    image_bytes: bytes, metadata: Optional[GeorefMetadata] = None, max_colors: int = 12
) -> Dict[str, Any]:
    """预检上传影像尺寸、坐标来源、透明通道、主色色卡与地块候选占比。"""
    loaded = _load_raster_source(image_bytes, metadata)
    return {
        "width": loaded.width, "height": loaded.height, "source_format": loaded.source_format,
        "has_georef": loaded.has_georef, "georef_source": loaded.georef_source,
        "crs": loaded.crs_label, "bbox_4326": loaded.bbox_4326, "pixel_size_m": loaded.pixel_size_m,
        "has_alpha": loaded.has_alpha, "transparent_ratio": loaded.transparent_ratio,
        "parcel_candidate_ratio": compute_parcel_candidate_ratio(loaded.rgb, loaded.alpha),
        "suggested_mode": "alpha" if loaded.has_alpha else "color_classes",
        "palette": _extract_palette(loaded.rgb, loaded.alpha, max_colors=max_colors),
    }


def _build_label_map(loaded: _LoadedRaster, config: VectorizeConfig) -> Tuple[np.ndarray, Dict[int, Dict[str, str]]]:
    if config.mode == "parcel_instances":
        return build_parcel_instances(
            loaded.rgb, loaded.alpha, loaded.pixel_size_m, config,
            max_features=MAX_VECTORIZE_FEATURES, chunk_rows=_CHUNK_ROWS,
        )

    class_meta: Dict[int, Dict[str, str]] = {}
    if config.mode == "alpha":
        if not loaded.has_alpha or loaded.alpha is None:
            raise ValueError("当前影像不含有效透明通道，请切换为多色板分类模式")
        fg = loaded.alpha >= int(config.alpha_threshold)
        if config.alpha_color:
            fg_color = config.alpha_color
        elif fg.any():
            sample_rgb = loaded.rgb[fg]
            fg_color = rgb_to_hex(np.median(sample_rgb[::max(1, sample_rgb.shape[0] // 20_000)], axis=0))
        else:
            fg_color = _DEFAULT_ALPHA_FALLBACK_HEX
        class_meta[1] = {"class": config.alpha_class_id, "class_cn": config.alpha_class_cn or config.alpha_class_id, "source_color": fg_color}
        return fg.astype(np.int32), class_meta

    if not config.classes:
        raise ValueError("请至少选择一个颜色类别进行矢量化")

    proto_rgbs: List[Tuple[int, int, int]] = []
    proto_cls: List[int] = []
    selected_hex_set = set()
    for cid, group in enumerate(config.classes, start=1):
        for hex_color in group.colors:
            selected_hex_set.add(hex_color)
            proto_rgbs.append(parse_hex_rgb(hex_color))
            proto_cls.append(cid)
        class_meta[cid] = {"class": group.class_id, "class_cn": group.class_cn or group.class_id, "source_color": group.display_color or group.colors[0]}
    # 未勾选主色作为 class_id=0 的竞争背景原型，与已选类别共同参加最近欧氏距离竞争
    for bg_hex in config.background_colors:
        if bg_hex not in selected_hex_set:
            proto_rgbs.append(parse_hex_rgb(bg_hex))
            proto_cls.append(0)

    return assign_class_labels_chunked(
        loaded.rgb, loaded.alpha, proto_rgbs, proto_cls,
        color_tolerance=float(config.color_tolerance), alpha_threshold=int(config.alpha_threshold),
        seamless=_is_seamless_partition_active(config), chunk_rows=_CHUNK_ROWS,
    ), class_meta


def _verify_roundtrip(crs_wkt: str, transform: Affine, width: int, height: int) -> None:
    forward, inverse = _cached_transformer(crs_wkt, "EPSG:4326"), _cached_transformer("EPSG:4326", crs_wkt)
    for px, py in ((0.0, 0.0), (float(width), 0.0), (0.0, float(height)), (float(width), float(height)), (width / 2.0, height / 2.0)):
        x_exp, y_exp = transform * (px, py)
        lon, lat = forward.transform(x_exp, y_exp)
        x_back, y_back = inverse.transform(lon, lat)
        tol = _roundtrip_tolerance(x_exp, y_exp)
        if not (math.isfinite(x_back) and math.isfinite(y_back)) or abs(x_back - x_exp) > tol or abs(y_back - y_exp) > tol:
            raise RuntimeError(f"矢量化坐标往返自检失败：偏差超过 {tol:g}")


def vectorize_raster(
    image_bytes: bytes, config: VectorizeConfig, metadata: Optional[GeorefMetadata] = None
) -> Tuple[bytes, Dict[str, Any]]:
    """执行影像矢量化并输出严格 RFC 7946 (WGS84) GeoJSON 与汇总统计。"""
    loaded = _load_raster_source(image_bytes, metadata)
    if not loaded.has_georef or loaded.transform is None or not loaded.crs_wkt:
        raise ValueError("影像缺少地理坐标信息，请上传自带坐标的 GeoTIFF 或附带 .georef.json")
    try:
        crs_obj = CRS.from_user_input(loaded.crs_wkt)
        is_4326 = bool(crs_obj.is_geographic and crs_obj.to_epsg() == 4326)
        transformer = _cached_transformer(loaded.crs_wkt, "EPSG:4326")
    except Exception as exc:
        logger.warning("矢量化初始化 CRS 转换器失败：%s", sanitize_log_text(exc))
        raise ValueError("影像坐标系无法转换为 WGS84") from exc

    label_map, class_meta = _build_label_map(loaded, config)
    is_parcel_mode = config.mode == "parcel_instances"
    is_direct_mode = config.mode == "rgb_direct"
    is_seamless = _is_seamless_partition_active(config)
    if is_seamless and bool((label_map > 0).any()):
        label_map = sieve_seamless_label_map(label_map, config.min_area_m2, loaded.pixel_size_m)
    elif config.morph_clean and not is_parcel_mode and bool((label_map > 0).any()):
        clean_fn = apply_light_sieve_clean if is_direct_mode else None
        if clean_fn is not None:
            label_map = clean_fn(label_map, config.connectivity, config.min_area_m2, loaded.pixel_size_m, config.keep_holes)
        else:
            label_map = apply_exclusive_morph_clean(label_map, class_meta, config.connectivity, config.min_area_m2, loaded.pixel_size_m, config.keep_holes)

    pixel_crs_area = abs(float(loaded.transform.determinant))
    if pixel_crs_area <= 0.0:
        raise ValueError("影像仿射变换行列式为零，无法提取矢量")
    ta, tb, tc, td, te, tf = (float(v) for v in loaded.transform[:6])
    geod = Geod(ellps="WGS84")

    def _pixel_to_4326(coords: np.ndarray) -> np.ndarray:
        pts = np.asarray(coords, dtype=np.float64)
        xs = ta * pts[:, 0] + tb * pts[:, 1] + tc
        ys = td * pts[:, 0] + te * pts[:, 1] + tf
        if is_4326:
            if not (np.all(np.isfinite(xs)) and np.all(np.isfinite(ys))):
                raise ValueError("矢量化坐标投影结果含非有限值")
            return np.column_stack((xs, ys))
        lon, lat = transformer.transform(xs, ys)
        lon_a, lat_a = np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64)
        if not (np.all(np.isfinite(lon_a)) and np.all(np.isfinite(lat_a))):
            raise ValueError("矢量化坐标投影结果含非有限值")
        return np.column_stack((lon_a, lat_a))

    px_area_m2 = float(loaded.pixel_size_m[0]) * float(loaded.pixel_size_m[1]) if len(loaded.pixel_size_m) == 2 else 0.0
    min_hole_px_area = (
        float(config.min_area_m2) / px_area_m2
        if (config.morph_clean and config.keep_holes and config.min_area_m2 > 0.0 and px_area_m2 > 0.0)
        else 0.0
    )
    features: List[Dict[str, Any]] = []
    repaired_count, filtered_small_count, filtered_ribbon_count, total_area_m2 = 0, 0, 0, 0.0
    class_stats: Dict[str, Dict[str, Any]] = {}
    fg_mask = label_map > 0
    shape_connectivity = 4 if is_parcel_mode else config.connectivity
    if bool(fg_mask.any()):
        if is_seamless:
            # 无缝分区中岛洞本身是独立类别多边形，强制保留内环以防母面覆盖岛面
            raw_items: List[Tuple[int, Any]] = extract_seamless_geometries(
                label_map,
                smooth_contour=config.smooth_contour,
                simplify_px=float(config.simplify_px),
                keep_holes=True,
            )
        else:
            raw_items = [
                (int(raw_val), shape(geom_dict))
                for geom_dict, raw_val in shapes(
                    label_map, mask=fg_mask, connectivity=shape_connectivity, transform=Affine.identity(),
                )
            ]
        for cid, geom_px in raw_items:
            meta = class_meta.get(cid)
            if meta is None or geom_px.is_empty:
                continue
            if not is_seamless:
                if not config.keep_holes:
                    geom_px = strip_holes(geom_px)
                elif min_hole_px_area > 0.0:
                    geom_px = filter_small_holes(geom_px, min_hole_px_area)
                geom_px, smooth_repaired = smooth_and_simplify_pixel_geometry(
                    geom_px, smooth_contour=config.smooth_contour, simplify_px=float(config.simplify_px),
                )
                repaired_count += smooth_repaired
                if geom_px is None or geom_px.is_empty:
                    continue
                # rgb_direct 与 parcel_instances 均跳过细长条带过滤，避免删除狭长梯田/路网/沟渠
                if (
                    config.morph_clean
                    and not is_parcel_mode
                    and not is_direct_mode
                    and not is_linear_class(meta["class"], meta["class_cn"])
                ):
                    geom_px, dropped = filter_thin_ribbons(geom_px)
                    filtered_ribbon_count += dropped
                    if geom_px is None or geom_px.is_empty:
                        continue
            pixel_area = max(1, int(round(geom_px.area)))
            geom_4326 = shapely_transform(geom_px, _pixel_to_4326, include_z=False)
            if not geom_4326.is_valid:
                geom_4326, repaired_count = extract_polygonal(make_valid(geom_4326)), repaired_count + 1
            if geom_4326 is None or geom_4326.is_empty:
                continue
            geom_4326 = _orient_rfc7946(geom_4326)
            signed_area, perim = geod.geometry_area_perimeter(geom_4326)
            area_m2, perimeter_m = round(abs(float(signed_area)), 2), round(abs(float(perim)), 2)
            if not (math.isfinite(area_m2) and math.isfinite(perimeter_m)):
                continue
            if not is_seamless and area_m2 < float(config.min_area_m2):
                filtered_small_count += 1
                continue
            if len(features) >= MAX_VECTORIZE_FEATURES:
                raise ValueError(f"提取要素超过 {MAX_VECTORIZE_FEATURES} 个上限，请提高最小面积阈值、启用去噪或收紧色彩容差")
            stat_key = meta["class"]
            seq = (class_stats[stat_key]["count"] + 1) if stat_key in class_stats else 1
            src_color = meta["source_color"]
            feat_id = f"parcel_{seq:03d}" if is_parcel_mode else f"{stat_key}_{seq:03d}"
            props: Dict[str, Any] = {
                "id": feat_id,
                **({"parcel_id": seq} if is_parcel_mode else {}),
                "class": meta["class"],
                "class_cn": meta["class_cn"],
                "source_color": src_color,
                "fill": src_color,
                "fill-opacity": 0.78 if is_parcel_mode else 1.0,
                "stroke": "#111827" if is_parcel_mode else _darken_hex(src_color),
                "stroke-opacity": 1.0,
                "stroke-width": 1.5,
                "area_m2": area_m2,
                "perimeter_m": perimeter_m,
                "pixel_area": pixel_area,
            }
            features.append({
                "type": "Feature",
                "id": feat_id,
                "geometry": mapping(geom_4326),
                "properties": props,
            })
            total_area_m2 += area_m2
            entry = class_stats.get(stat_key)
            if entry is None:
                class_stats[stat_key] = {"class": meta["class"], "class_cn": meta["class_cn"], "color": src_color, "count": 1, "area_m2": area_m2}
            else:
                entry["count"] += 1
                entry["area_m2"] = round(entry["area_m2"] + area_m2, 2)

    if not is_4326:
        _verify_roundtrip(loaded.crs_wkt, loaded.transform, loaded.width, loaded.height)

    geojson_bytes = json.dumps({"type": "FeatureCollection", "features": features}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return geojson_bytes, {
        "feature_count": len(features), "repaired_count": repaired_count,
        "filtered_small_count": filtered_small_count, "filtered_ribbon_count": filtered_ribbon_count,
        "mode": config.mode, "total_area_m2": round(total_area_m2, 2),
        "classes": sorted(class_stats.values(), key=lambda item: item["area_m2"], reverse=True),
    }
