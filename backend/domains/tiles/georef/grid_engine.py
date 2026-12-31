# -*- coding: utf-8 -*-
"""大范围 AI 影像分幅切割、ZIP 打包与无缝融合拼接引擎。

核心能力：
- `plan_tiled_export()`：按 `grid_cols × grid_rows`（上限 4×4=16 幅）与内边对称重叠 `overlap_ratio`
  规划精细瓦片层级，外边界严格钳制在父范围（零误差守恒）。
- `export_tiled_pngs()`：在线底图分幅导出（单次 zoom 探测 + 跨子图并发裁剪 + 总览缩略图）。
- `slice_geotiff_to_grid()`：自有 GeoTIFF 分幅切图（正北校正一次解码后按网格切分并内嵌 `georef` tEXt）。
- `build_grid_export_zip()`：生成标准第三方处理 ZIP 包（`manifest.georef-grid.json`、`README.txt`、
  `tiles/<stem>_rXX_cYY.{png,georef.json}`）。
- `match_uploaded_grid_tiles()`：智能匹配多图/整包 ZIP（防 zip-slip，支持文件名 `rXX_cYY`、stem、
  内嵌 PNG tEXt、sidecar 以及无 manifest 自动推断）。
- `stitch_grid_to_geotiff()`：双融合策略无损拼接回注 GeoTIFF：
  - `center_crop`（分类 / Chroma-Key / 地块提取）：NEAREST 缩放 + 重叠带中线 Voronoi 精确裁剪，杜绝混色；
  - `feather`（超分 / 风格化 / 地形晕渲）：LANCZOS 缩放 + 重叠带 Jacobi 柔和色彩均衡（钳制 ±12）
    + 二维可分离余弦羽化（外边界权重 1.0）。
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import os
import re
import tempfile
import zipfile
from typing import Any, Dict, List, Literal, Optional, Sequence, Tuple

import numpy as np
import rasterio
from PIL import Image, ImageOps, PngImagePlugin
from pydantic import BaseModel, Field
from rasterio.enums import Resampling
from rasterio.io import MemoryFile
from rasterio.transform import Affine
from rasterio.warp import reproject, transform_bounds

from core.log_sanitizer import sanitize_log_text
from ..download.tile_engine import (
    INITIAL_RESOLUTION,
    TileDownloadUpstreamError,
    bbox4326_to_tile_range,
    build_geotiff_from_tiles,
    resolution_to_zoom,
)
from ..download.tile_postprocess import clip_geotiff_to_bbox
from .georef_engine import (
    ALLOWED_PIL_FORMATS,
    DEFAULT_MAX_EDGE,
    MAX_EXPORT_TILES,
    MAX_IMAGE_EDGE,
    MIN_EXPORT_EDGE,
    _inspect_png_truncation,
    _resolve_valid_zoom,
    _transparency_state,
    _validate_png_pixel_stream,
    normalize_bbox_4326,
)
from .geotiff_import import (
    MAX_NATIVE_PNG_EDGE,
    _compute_output_shape,
    _read_north_up_pixels,
    _reproject_to_north_up,
    _resolve_crs_label,
    _resolve_crs_wkt,
    _select_band_layout,
)
from .metadata import (
    GeorefMetadata,
    metadata_to_json,
    parse_aspect_ratio_spec,
    parse_metadata,
    resolve_aspect_ratio_pair,
)
from .upstream_errors import classify_upstream_failure as _classify_upstream_failure
from .vectorize_engine import MAX_VECTORIZE_BANDS, _compute_bbox_and_pixel_size, is_tiff_magic

logger = logging.getLogger(__name__)

MAX_GRID_DIM = 4
MAX_GRID_TILES = 16
DEFAULT_OVERLAP_RATIO = 0.06
MAX_OVERLAP_RATIO = 0.20
MAX_MOSAIC_EDGE = 8192
MAX_TILED_EXPORT_TILES = 10000
MAX_GRID_ZIP_ENTRIES = 64
MAX_GRID_UPLOAD_TOTAL_BYTES = 128 * 1024 * 1024
MAX_GRID_MANIFEST_BYTES = 2 * 1024 * 1024
GRID_PREVIEW_MAX_EDGE = 768

CATEGORICAL_TASK_PRESETS = frozenset({
    "croplandParcel",
    "landCoverClassify",
    "roadExtract",
    "buildingExtract",
    "waterExtract",
    "vegetationExtract",
})

_TILE_RC_RE = re.compile(r"(?:^|[_\-\s/])r(\d{1,2})[_\-]?c(\d{1,2})(?:[_\-\s./]|$)", re.IGNORECASE)
_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")
_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9_-]+")
_ROTATION_EPS = 1e-9


def _safe_grid_stem(value: str, fallback: str = "georef_grid") -> str:
    cleaned = _SAFE_STEM_RE.sub("-", str(value or "").strip()).strip("-")
    return (cleaned[:40] or fallback)


def _format_tile_id(row: int, col: int) -> str:
    return f"r{row:02d}_c{col:02d}"


def resolve_blend_mode(blend_mode: str, task_preset: str = "") -> Literal["feather", "center_crop"]:
    """解析最终融合策略：`auto` 下分类/提取预设走精确中线裁剪，其余走色彩均衡余弦羽化。"""
    mode = str(blend_mode or "auto").strip().lower()
    if mode == "center_crop":
        return "center_crop"
    if mode == "feather":
        return "feather"
    if mode != "auto":
        raise ValueError("blend_mode 必须是 auto / feather / center_crop")
    return "center_crop" if str(task_preset or "").strip() in CATEGORICAL_TASK_PRESETS else "feather"


class GridTileSpec(BaseModel):
    """单个标准图幅子图的几何与命名契约。"""

    tile_id: str
    row: int = Field(..., ge=1, le=MAX_GRID_DIM)
    col: int = Field(..., ge=1, le=MAX_GRID_DIM)
    stem: str
    image_filename: str
    metadata_filename: str
    core_extent: List[float] = Field(..., min_length=4, max_length=4)  # [left, bottom, right, top]
    metadata: GeorefMetadata


class GridManifest(BaseModel):
    """分幅总索引清单（`manifest.georef-grid.json` v1）。"""

    version: Literal[1] = 1
    grid_cols: int = Field(..., ge=1, le=MAX_GRID_DIM)
    grid_rows: int = Field(..., ge=1, le=MAX_GRID_DIM)
    overlap_ratio: float = Field(default=DEFAULT_OVERLAP_RATIO, ge=0.0, le=MAX_OVERLAP_RATIO)
    aspect_ratio: Optional[str] = Field(default=None, max_length=16)
    parent_metadata: GeorefMetadata
    mosaic_w: int = Field(..., gt=0)
    mosaic_h: int = Field(..., gt=0)
    tiles: List[GridTileSpec] = Field(default_factory=list)


def validate_grid_params(grid_cols: int, grid_rows: int, overlap_ratio: float) -> Tuple[int, int, float]:
    """统一校验分幅网格参数。"""
    cols = int(grid_cols)
    rows = int(grid_rows)
    ov = float(overlap_ratio)
    if not (1 <= cols <= MAX_GRID_DIM and 1 <= rows <= MAX_GRID_DIM):
        raise ValueError(f"分幅行列数必须在 1~{MAX_GRID_DIM} 之间")
    if cols * rows > MAX_GRID_TILES:
        raise ValueError(f"分幅总数不能超过 {MAX_GRID_TILES} 幅")
    if not math.isfinite(ov) or ov < 0.0 or ov > MAX_OVERLAP_RATIO:
        raise ValueError(f"重叠比例 overlap_ratio 必须在 0~{MAX_OVERLAP_RATIO} 之间")
    return cols, rows, ov


def _lattice_core_and_pad(
    mosaic_w: int,
    mosaic_h: int,
    cols: int,
    rows: int,
    overlap_ratio: float,
    pad_override: Optional[Tuple[int, int]] = None,
) -> Tuple[List[int], List[int], int, int, int, int]:
    """在整数画布 `(mosaic_w, mosaic_h)` 上生成零丢行/零丢列的共享核心格网边界与四边对称 Halo 重叠。"""
    x_core = [int(round(c * mosaic_w / float(cols))) for c in range(cols + 1)]
    y_core = [int(round(r * mosaic_h / float(rows))) for r in range(rows + 1)]
    x_core[0], x_core[-1] = 0, mosaic_w
    y_core[0], y_core[-1] = 0, mosaic_h
    if pad_override is not None:
        pad_x, pad_y = int(pad_override[0]), int(pad_override[1])
    else:
        pad_x = int(round((mosaic_w / float(cols)) * overlap_ratio)) if cols > 1 else 0
        pad_y = int(round((mosaic_h / float(rows)) * overlap_ratio)) if rows > 1 else 0
    # 四边对称外扩：确保边角/边缘/中心所有子图画幅与宽高比 100% 一致（AI 生图零畸变）
    max_tw = max(x_core[c] - x_core[c - 1] for c in range(1, cols + 1)) + 2 * pad_x
    max_th = max(y_core[r] - y_core[r - 1] for r in range(1, rows + 1)) + 2 * pad_y
    return x_core, y_core, pad_x, pad_y, max_tw, max_th


def _compute_tiled_lattice(
    width_m: float,
    height_m: float,
    cols: int,
    rows: int,
    overlap_ratio: float,
    max_edge: int,
    native_long_px: float,
    aspect_ratio: Optional[str] = None,
) -> Tuple[int, int, List[int], List[int], int, int]:
    """规划唯一精确整数总画布 `(mosaic_w, mosaic_h)` 与四边对称子图格网（单次取整、全幅同比例同尺寸）。"""
    pair = resolve_aspect_ratio_pair(width_m, height_m, aspect_ratio)
    frac_x = (1.0 + (2.0 * overlap_ratio if cols > 1 else 0.0)) / float(cols)
    frac_y = (1.0 + (2.0 * overlap_ratio if rows > 1 else 0.0)) / float(rows)
    max_long = min(float(MAX_MOSAIC_EDGE), max(float(MIN_EXPORT_EDGE), float(native_long_px)))
    pad_override: Optional[Tuple[int, int]] = None

    if pair is not None and cols == rows:
        # 核心格 (c*rw, c*rh) 与对称 Halo (m*rw, m*rh) 同为 (rw, rh) 整数倍：
        # 每一张子图 ((c+2m)*rw, (c+2m)*rh) 与总画布 (cols*c*rw, rows*c*rh) 均严格零误差保比例
        rw, rh = pair
        long_unit = max(rw, rh)
        max_by_edge = max(1, int(max_edge) // long_unit)
        max_by_mosaic = max(1, min(MAX_MOSAIC_EDGE // (cols * rw), MAX_MOSAIC_EDGE // (rows * rh)))
        max_by_native = max(1, int(round(max_long / float(cols * long_unit))))
        c_hi = max(1, min(max_by_edge, max_by_mosaic, max_by_native))
        best_c, best_m = 1, 0
        for c in range(c_hi, 0, -1):
            m = 0 if overlap_ratio <= 0.0 else max(1, int(round(c * overlap_ratio)))
            if (c + 2 * m) * long_unit <= max_edge:
                best_c, best_m = c, m
                break
        mosaic_w, mosaic_h = cols * best_c * rw, rows * best_c * rh
        pad_override = (best_m * rw, best_m * rh)
    elif pair is not None:
        rw, rh = pair
        long_unit = max(rw, rh)
        k_edge_x = int(math.floor(float(max_edge) / (frac_x * rw))) + 2
        k_edge_y = int(math.floor(float(max_edge) / (frac_y * rh))) + 2
        k_native = max(1, int(round(max_long / float(long_unit))))
        k_hi = max(1, min(k_edge_x, k_edge_y, k_native, MAX_MOSAIC_EDGE // long_unit))
        best_k = 1
        for k in range(k_hi, 0, -1):
            _, _, _, _, mtw, mth = _lattice_core_and_pad(k * rw, k * rh, cols, rows, overlap_ratio)
            if mtw <= max_edge and mth <= max_edge:
                best_k = k
                break
        step_k = math.lcm(cols // math.gcd(cols, rw), rows // math.gcd(rows, rh))
        snapped_k = (best_k // step_k) * step_k
        if snapped_k >= 1 and snapped_k >= best_k * 0.98:
            best_k = snapped_k
        mosaic_w, mosaic_h = best_k * rw, best_k * rh
    elif width_m >= height_m:
        long_by_edge = min(float(max_edge) / frac_x, float(max_edge) / (frac_y * height_m / width_m))
        lw_hi = max(cols, min(MAX_MOSAIC_EDGE, int(math.floor(min(long_by_edge, max_long))) + 2))
        mosaic_w, mosaic_h = cols, max(rows, int(round(cols * height_m / width_m)))
        for lw in range(lw_hi, max(1, cols) - 1, -1):
            lh = max(1, int(round(lw * height_m / width_m)))
            if lh > MAX_MOSAIC_EDGE:
                continue
            _, _, _, _, mtw, mth = _lattice_core_and_pad(lw, lh, cols, rows, overlap_ratio)
            if mtw <= max_edge and mth <= max_edge:
                mosaic_w, mosaic_h = lw, lh
                break
        snapped_w = (mosaic_w // cols) * cols
        if snapped_w >= cols and snapped_w >= mosaic_w * 0.99:
            snapped_h = max(rows, int(round((snapped_w * height_m / width_m) / rows)) * rows)
            _, _, _, _, mtw, mth = _lattice_core_and_pad(snapped_w, snapped_h, cols, rows, overlap_ratio)
            if mtw <= max_edge and mth <= max_edge:
                mosaic_w, mosaic_h = snapped_w, snapped_h
    else:
        long_by_edge = min(float(max_edge) / frac_y, float(max_edge) / (frac_x * width_m / height_m))
        lh_hi = max(rows, min(MAX_MOSAIC_EDGE, int(math.floor(min(long_by_edge, max_long))) + 2))
        mosaic_w, mosaic_h = max(cols, int(round(rows * width_m / height_m))), rows
        for lh in range(lh_hi, max(1, rows) - 1, -1):
            lw = max(1, int(round(lh * width_m / height_m)))
            if lw > MAX_MOSAIC_EDGE:
                continue
            _, _, _, _, mtw, mth = _lattice_core_and_pad(lw, lh, cols, rows, overlap_ratio)
            if mtw <= max_edge and mth <= max_edge:
                mosaic_w, mosaic_h = lw, lh
                break
        snapped_h = (mosaic_h // rows) * rows
        if snapped_h >= rows and snapped_h >= mosaic_h * 0.99:
            snapped_w = max(cols, int(round((snapped_h * width_m / height_m) / cols)) * cols)
            _, _, _, _, mtw, mth = _lattice_core_and_pad(snapped_w, snapped_h, cols, rows, overlap_ratio)
            if mtw <= max_edge and mth <= max_edge:
                mosaic_w, mosaic_h = snapped_w, snapped_h

    x_core, y_core, pad_x, pad_y, _, _ = _lattice_core_and_pad(
        mosaic_w, mosaic_h, cols, rows, overlap_ratio, pad_override=pad_override
    )
    return mosaic_w, mosaic_h, x_core, y_core, pad_x, pad_y


def _build_lattice_cells(
    left: float,
    bottom: float,
    right: float,
    top: float,
    mosaic_w: int,
    mosaic_h: int,
    x_core: List[int],
    y_core: List[int],
    pad_x: int,
    pad_y: int,
) -> List[Dict[str, Any]]:
    """从唯一整数像素格网导出所有子图的精确核心四至与四边对称 Halo 外扩四至（允许外边超出父画布）。"""
    cols = len(x_core) - 1
    rows = len(y_core) - 1
    width_m = right - left
    height_m = top - bottom
    cells: List[Dict[str, Any]] = []
    for r in range(1, rows + 1):
        cy0, cy1 = y_core[r - 1], y_core[r]
        py0 = cy0 - pad_y
        py1 = cy1 + pad_y
        core_top = top - (cy0 / float(mosaic_h)) * height_m
        core_bottom = top - (cy1 / float(mosaic_h)) * height_m
        ext_top = top - (py0 / float(mosaic_h)) * height_m
        ext_bottom = top - (py1 / float(mosaic_h)) * height_m
        for c in range(1, cols + 1):
            cx0, cx1 = x_core[c - 1], x_core[c]
            px0 = cx0 - pad_x
            px1 = cx1 + pad_x
            core_left = left + (cx0 / float(mosaic_w)) * width_m
            core_right = left + (cx1 / float(mosaic_w)) * width_m
            ext_left = left + (px0 / float(mosaic_w)) * width_m
            ext_right = left + (px1 / float(mosaic_w)) * width_m
            cells.append({
                "tile_id": _format_tile_id(r, c),
                "row": r,
                "col": c,
                "px_rect": [px0, py0, px1, py1],
                "core_px_rect": [cx0, cy0, cx1, cy1],
                "out_w": px1 - px0,
                "out_h": py1 - py0,
                "core_extent": [core_left, core_bottom, core_right, core_top],
                "extent": [ext_left, ext_bottom, ext_right, ext_top],
            })
    return cells


def _crop_with_reflect_halo(full_pixels: np.ndarray, px0: int, py0: int, px1: int, py1: int) -> np.ndarray:
    """按整数像素矩形切片；外侧超出源 GeoTIFF 的对称 Halo 区域使用反射填充补齐（零尺寸差异）。"""
    h, w = full_pixels.shape[:2]
    sx0, sy0 = max(0, px0), max(0, py0)
    sx1, sy1 = min(w, px1), min(h, py1)
    crop = full_pixels[sy0:sy1, sx0:sx1]
    pl, pr = max(0, -px0), max(0, px1 - w)
    pt, pb = max(0, -py0), max(0, py1 - h)
    if pl == 0 and pr == 0 and pt == 0 and pb == 0:
        return crop
    ch, cw = crop.shape[:2]
    pad_mode = "reflect" if (pl < cw and pr < cw and pt < ch and pb < ch) else "edge"
    return np.pad(crop, ((pt, pb), (pl, pr), (0, 0)), mode=pad_mode)


def _populate_tiled_plan_for_zoom(
    bbox4326: Tuple[float, float, float, float],
    left: float,
    bottom: float,
    right: float,
    top: float,
    cols: int,
    rows: int,
    ov: float,
    max_edge: int,
    zoom: int,
    norm_aspect: Optional[str],
    *,
    enforce_tile_limits: bool,
) -> Dict[str, Any]:
    center_lat = (bbox4326[1] + bbox4326[3]) / 2.0
    cos_lat = max(0.01, math.cos(math.radians(center_lat)))
    width_m = right - left
    height_m = top - bottom
    planar_res = INITIAL_RESOLUTION / (2 ** zoom)
    native_long = max(width_m, height_m) / planar_res
    mosaic_w, mosaic_h, x_core, y_core, pad_x, pad_y = _compute_tiled_lattice(
        width_m, height_m, cols, rows, ov, max_edge, native_long, norm_aspect
    )
    cells = _build_lattice_cells(left, bottom, right, top, mosaic_w, mosaic_h, x_core, y_core, pad_x, pad_y)
    unique_tile_coords: set[Tuple[int, int]] = set()
    sub_plans: List[Dict[str, Any]] = []
    for cell in cells:
        sl, sb, sr, st = cell["extent"]
        sub_bbox = tuple(transform_bounds("EPSG:3857", "EPSG:4326", sl, sb, sr, st, densify_pts=11))
        min_x, max_x, min_y, max_y = bbox4326_to_tile_range(sub_bbox, zoom)
        sub_tile_count = (max_x - min_x + 1) * (max_y - min_y + 1)
        if enforce_tile_limits and sub_tile_count > MAX_EXPORT_TILES:
            raise ValueError(
                f"子图 {cell['tile_id']} 在 {max_edge}px 档需要 {sub_tile_count} 片瓦片，超过单幅上限 "
                f"{MAX_EXPORT_TILES} 片；请缩小框选范围、增加分幅数或降低像素档位"
            )
        for tx in range(min_x, max_x + 1):
            for ty in range(min_y, max_y + 1):
                unique_tile_coords.add((tx, ty))
        out_w, out_h = int(cell["out_w"]), int(cell["out_h"])
        if max(out_w, out_h) < MIN_EXPORT_EDGE:
            raise ValueError("框选范围过大，单幅导出分辨率过低；请缩小范围或调整分幅参数")
        sw, sh = sr - sl, st - sb
        sub_plans.append({
            **cell,
            "bbox_4326": list(sub_bbox),
            "zoom": zoom,
            "tile_count": sub_tile_count,
            "x0": sl,
            "y0": st,
            "width_m": sw,
            "height_m": sh,
            "max_edge": max_edge,
            "resolution_m": (sw / out_w) * cos_lat,
        })

    total_unique_tiles = len(unique_tile_coords)
    if enforce_tile_limits and total_unique_tiles > MAX_TILED_EXPORT_TILES:
        raise ValueError(
            f"{cols}×{rows} 分幅全区去重瓦片数为 {total_unique_tiles} 片，超过 {MAX_TILED_EXPORT_TILES} 片上限；"
            "请缩小框选范围或降低单幅像素档位"
        )
    rep = sub_plans[0]
    return {
        "bbox_4326": list(bbox4326),
        "parent_bounds_3857": [left, bottom, right, top],
        "zoom": zoom,
        "tile_count": total_unique_tiles,
        "grid_cols": cols,
        "grid_rows": rows,
        "sub_count": cols * rows,
        "overlap_ratio": ov,
        "aspect_ratio": norm_aspect,
        "width_m": width_m,
        "height_m": height_m,
        "out_w": max(sp["out_w"] for sp in sub_plans),
        "out_h": max(sp["out_h"] for sp in sub_plans),
        "mosaic_w": mosaic_w,
        "mosaic_h": mosaic_h,
        "resolution_m": (width_m / mosaic_w) * cos_lat,
        "max_edge": max_edge,
        "sub_plans": sub_plans,
    }


def plan_tiled_export(
    bbox: Sequence[float],
    max_edge: int = DEFAULT_MAX_EDGE,
    grid_cols: int = 2,
    grid_rows: int = 2,
    overlap_ratio: float = DEFAULT_OVERLAP_RATIO,
    max_zoom: Optional[int] = None,
    aspect_ratio: Optional[str] = None,
) -> Dict[str, Any]:
    """规划在线底图分幅导出参数（estimate、export-grid 与 pipeline 共用单一精确格网口径）。"""
    if max_edge not in (512, 1024, 1536, 2048):
        raise ValueError("max_edge 只能是 512 / 1024 / 1536 / 2048")
    if max_zoom is not None and not (1 <= int(max_zoom) <= 22):
        raise ValueError("max_zoom 必须在 1~22 之间")
    norm_aspect = parse_aspect_ratio_spec(aspect_ratio)
    cols, rows, ov = validate_grid_params(grid_cols, grid_rows, overlap_ratio)
    if cols * rows <= 1:
        raise ValueError("分幅规划要求 grid_cols * grid_rows > 1")

    bbox4326 = normalize_bbox_4326(bbox)
    center_lat = (bbox4326[1] + bbox4326[3]) / 2.0
    cos_lat = max(0.01, math.cos(math.radians(center_lat)))
    left, bottom, right, top = transform_bounds("EPSG:4326", "EPSG:3857", *bbox4326, densify_pts=21)
    width_m = right - left
    height_m = top - bottom
    if width_m <= 0 or height_m <= 0:
        raise ValueError("bbox 在 EPSG:3857 下幅面无效")

    frac_x = (1.0 + (2.0 * ov if cols > 1 else 0.0)) / float(cols)
    frac_y = (1.0 + (2.0 * ov if rows > 1 else 0.0)) / float(rows)
    target_res = max(width_m * frac_x, height_m * frac_y) * cos_lat / float(max_edge)
    zoom = resolution_to_zoom(target_res, center_lat)
    if max_zoom is not None:
        zoom = min(zoom, int(max_zoom))
    return _populate_tiled_plan_for_zoom(
        bbox4326, left, bottom, right, top, cols, rows, ov, max_edge, zoom, norm_aspect,
        enforce_tile_limits=True,
    )


def _encode_png_with_meta(array: np.ndarray, metadata: GeorefMetadata, *, optimize: bool = False) -> bytes:
    """将 HxWx3/HxWx4 uint8 数组编码为内嵌 `georef` tEXt 的 PNG 字节。"""
    mode = "RGBA" if array.ndim == 3 and array.shape[2] == 4 else "RGB"
    png_info = PngImagePlugin.PngInfo()
    png_info.add_text("georef", metadata_to_json(metadata))
    img = Image.fromarray(array.astype(np.uint8), mode=mode)
    buf = io.BytesIO()
    img.save(buf, format="PNG", pnginfo=png_info, optimize=optimize)
    return buf.getvalue()


def build_preview_data_url(array: np.ndarray, max_edge: int = GRID_PREVIEW_MAX_EDGE) -> Tuple[str, bytes]:
    """将 RGB/RGBA uint8 数组缩放为轻量 PNG 预览图，返回 `(data_url, png_bytes)`。"""
    mode = "RGBA" if array.ndim == 3 and array.shape[2] == 4 else "RGB"
    img = Image.fromarray(array.astype(np.uint8), mode=mode)
    if max(img.width, img.height) > max_edge:
        img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    raw = buf.getvalue()
    return f"data:image/png;base64,{base64.b64encode(raw).decode('ascii')}", raw


def _compose_sub_png_sync(
    tif_path: str,
    sub_plan: Dict[str, Any],
    basemap_name: str,
    exported_at: str,
    stem: str,
) -> Dict[str, Any]:
    # clip 仅作读窗加速（保留 0~1px 源像元外扩），绝不用其吸附后 bounds 覆盖精确格网边界与像素尺寸
    sub_bbox = tuple(sub_plan["bbox_4326"])
    clip_geotiff_to_bbox(tif_path, sub_bbox)
    with rasterio.open(tif_path) as src:
        native_w, native_h = src.width, src.height
        transform = src.transform
        crs_wkt = src.crs.wkt if src.crs else "EPSG:3857"
        src_l, src_b, src_r, src_t = src.bounds.left, src.bounds.bottom, src.bounds.right, src.bounds.top
        indexes = (1, 2, 3) if src.count >= 3 else (1, 1, 1)
        data = src.read(indexes=indexes)

    left, bottom, right, top = (float(v) for v in sub_plan["extent"])
    width_m = right - left
    height_m = top - bottom
    out_w = int(sub_plan["out_w"])
    out_h = int(sub_plan["out_h"])
    bounds_drift = max(abs(src_l - left), abs(src_b - bottom), abs(src_r - right), abs(src_t - top))
    if (out_w, out_h) != (native_w, native_h) or bounds_drift > 1e-6:
        dst_tf = Affine(width_m / out_w, 0.0, left, 0.0, -height_m / out_h, top)
        resized = np.empty((3, out_h, out_w), dtype=np.uint8)
        reproject(
            source=data, destination=resized,
            src_transform=transform, src_crs=crs_wkt,
            dst_transform=dst_tf, dst_crs=crs_wkt,
            resampling=Resampling.lanczos,
        )
        data = resized

    arr = np.transpose(data, (1, 2, 0)).astype(np.uint8)
    meta = GeorefMetadata(
        version=1, crs="EPSG:3857", crs_wkt=crs_wkt,
        x0=left, y0=top, width_m=width_m, height_m=height_m,
        out_w=out_w, out_h=out_h, bbox_4326=list(sub_bbox),
        basemap_name=str(basemap_name or "")[:100],
        exported_at=str(exported_at or "")[:64],
    )
    meta.validate_bounds()
    png_bytes = _encode_png_with_meta(arr, meta, optimize=True)
    return {
        "tile_id": sub_plan["tile_id"], "row": sub_plan["row"], "col": sub_plan["col"],
        "stem": stem, "image_filename": f"{stem}.png", "metadata_filename": f"{stem}.georef.json",
        "core_extent": sub_plan["core_extent"], "png_bytes": png_bytes, "metadata": meta, "array": arr,
    }


def _build_quick_overview(tiles_out: List[Dict[str, Any]], manifest: GridManifest) -> Tuple[str, bytes]:
    """根据子图核心区域拼出轻量总览缩略图（仅用于前端预览，不用于回注）。"""
    max_edge = GRID_PREVIEW_MAX_EDGE
    p = manifest.parent_metadata
    scale = min(1.0, float(max_edge) / float(max(manifest.mosaic_w, manifest.mosaic_h)))
    cw = max(16, int(round(manifest.mosaic_w * scale)))
    ch = max(16, int(round(manifest.mosaic_h * scale)))
    canvas = np.zeros((ch, cw, 3), dtype=np.uint8)
    for item in tiles_out:
        arr = item["array"]
        if arr.ndim == 3 and arr.shape[2] == 4:
            arr = arr[..., :3]
        cl, cb, cr, ct = item["core_extent"]
        meta: GeorefMetadata = item["metadata"]
        ml, mb, mr, mt = meta.extent()
        px0 = max(0, min(cw - 1, int(round((cl - p.x0) / p.width_m * cw))))
        px1 = max(px0 + 1, min(cw, int(round((cr - p.x0) / p.width_m * cw))))
        py0 = max(0, min(ch - 1, int(round((p.y0 - ct) / p.height_m * ch))))
        py1 = max(py0 + 1, min(ch, int(round((p.y0 - cb) / p.height_m * ch))))
        sh, sw = arr.shape[:2]
        sx0 = max(0, min(sw - 1, int(round((cl - ml) / (mr - ml) * sw))))
        sx1 = max(sx0 + 1, min(sw, int(round((cr - ml) / (mr - ml) * sw))))
        sy0 = max(0, min(sh - 1, int(round((mt - ct) / (mt - mb) * sh))))
        sy1 = max(sy0 + 1, min(sh, int(round((mt - cb) / (mt - mb) * sh))))
        cropped = Image.fromarray(arr[sy0:sy1, sx0:sx1], mode="RGB").resize(
            (px1 - px0, py1 - py0), Image.Resampling.BILINEAR
        )
        canvas[py0:py1, px0:px1] = np.asarray(cropped, dtype=np.uint8)
    return build_preview_data_url(canvas, max_edge=max_edge)


async def export_tiled_pngs(
    tile_url_template: str,
    tiled_plan: Dict[str, Any],
    basemap_name: str = "",
    exported_at: str = "",
    stem_seed: str = "",
) -> Dict[str, Any]:
    """在线底图分幅并发导出：整区单次 zoom 探测 + 按子图受控并发抓取裁剪。"""
    bbox4326 = tuple(tiled_plan["bbox_4326"])
    planned_zoom = int(tiled_plan["zoom"])
    actual_zoom = await _resolve_valid_zoom(
        tile_url_template, bbox4326, planned_zoom,
        float(tiled_plan["width_m"]), float(tiled_plan["height_m"]),
    )
    if actual_zoom != planned_zoom:
        pl, pb, pr, pt = tiled_plan["parent_bounds_3857"]
        tiled_plan = _populate_tiled_plan_for_zoom(
            bbox4326, pl, pb, pr, pt,
            int(tiled_plan["grid_cols"]), int(tiled_plan["grid_rows"]),
            float(tiled_plan["overlap_ratio"]), int(tiled_plan["max_edge"]),
            actual_zoom, tiled_plan.get("aspect_ratio"), enforce_tile_limits=False,
        )
    stem_base = _safe_grid_stem(stem_seed or f"georef_{basemap_name or 'basemap'}_{tiled_plan['grid_cols']}x{tiled_plan['grid_rows']}")
    sem = asyncio.Semaphore(4)

    async def _fetch_one(sub_plan: Dict[str, Any]) -> Dict[str, Any]:
        sub_stem = f"{stem_base}_{sub_plan['tile_id']}"
        async with sem:
            with tempfile.TemporaryDirectory(prefix="webgis-georef-sub-") as tmp_dir:
                tif_path = os.path.join(tmp_dir, f"{sub_plan['tile_id']}.tif")
                try:
                    result = await build_geotiff_from_tiles(
                        tile_url_template, tuple(sub_plan["bbox_4326"]),
                        float(sub_plan["resolution_m"]), tif_path,
                        zoom=actual_zoom, timeout=40.0, resample_to_target=False,
                    )
                except TileDownloadUpstreamError as exc:
                    raise _classify_upstream_failure(tile_url_template, exc.status_counts, exc.network_errors) from exc
                if int(result.get("downloaded_tiles", 0)) <= 0:
                    raise _classify_upstream_failure(tile_url_template, {}, 0)
                return await asyncio.to_thread(
                    _compose_sub_png_sync, tif_path, sub_plan, basemap_name, exported_at, sub_stem
                )

    tiles_out = await asyncio.gather(*(_fetch_one(sp) for sp in tiled_plan["sub_plans"]))
    tiles_out.sort(key=lambda item: (item["row"], item["col"]))
    pl, pb, pr, pt = tiled_plan["parent_bounds_3857"]
    parent_crs_wkt = tiles_out[0]["metadata"].crs_wkt if tiles_out else "EPSG:3857"
    parent_meta = GeorefMetadata(
        version=1, crs="EPSG:3857", crs_wkt=parent_crs_wkt,
        x0=pl, y0=pt, width_m=pr - pl, height_m=pt - pb,
        out_w=int(tiled_plan["mosaic_w"]), out_h=int(tiled_plan["mosaic_h"]),
        bbox_4326=list(bbox4326), basemap_name=str(basemap_name or "")[:100],
        exported_at=str(exported_at or "")[:64],
    )
    parent_meta.validate_bounds()
    manifest = GridManifest(
        grid_cols=int(tiled_plan["grid_cols"]), grid_rows=int(tiled_plan["grid_rows"]),
        overlap_ratio=float(tiled_plan["overlap_ratio"]), aspect_ratio=tiled_plan.get("aspect_ratio"),
        parent_metadata=parent_meta,
        mosaic_w=int(tiled_plan["mosaic_w"]), mosaic_h=int(tiled_plan["mosaic_h"]),
        tiles=[
            GridTileSpec(
                tile_id=item["tile_id"], row=item["row"], col=item["col"],
                stem=item["stem"], image_filename=item["image_filename"],
                metadata_filename=item["metadata_filename"],
                core_extent=item["core_extent"], metadata=item["metadata"],
            )
            for item in tiles_out
        ],
    )
    preview_url, _ = await asyncio.to_thread(_build_quick_overview, tiles_out, manifest)
    for item in tiles_out:
        item.pop("array", None)
    return {
        "tiles": tiles_out, "manifest": manifest, "stem": stem_base,
        "ref_preview_data_url": preview_url,
        "info": {
            "zoom": actual_zoom, "planned_zoom": planned_zoom,
            "tile_count": int(tiled_plan["tile_count"]),
            "grid_cols": manifest.grid_cols, "grid_rows": manifest.grid_rows,
            "sub_count": len(tiles_out), "mosaic_w": manifest.mosaic_w, "mosaic_h": manifest.mosaic_h,
            "out_w": int(tiled_plan["out_w"]), "out_h": int(tiled_plan["out_h"]),
        },
    }


def slice_geotiff_to_grid(
    tif_bytes: bytes,
    *,
    filename: str = "geotiff.tif",
    grid_cols: int = 2,
    grid_rows: int = 2,
    max_edge: int = 2048,
    overlap_ratio: float = DEFAULT_OVERLAP_RATIO,
    exported_at: str = "",
    aspect_ratio: Optional[str] = None,
) -> Dict[str, Any]:
    """将自有 GeoTIFF 一次解码为正北像素网格后按唯一整数格网切分为多张带坐标 PNG + manifest。"""
    if not tif_bytes or not is_tiff_magic(tif_bytes):
        raise ValueError("仅支持标准 GeoTIFF（.tif/.tiff）文件")
    cols, rows, ov = validate_grid_params(grid_cols, grid_rows, overlap_ratio)
    norm_aspect = parse_aspect_ratio_spec(aspect_ratio)
    edge_val = int(max_edge)
    if edge_val == 0:
        edge_val = 2048
    if edge_val not in (512, 1024, 1536, 2048, 4096):
        raise ValueError("单幅 max_edge 仅支持 512 / 1024 / 1536 / 2048 / 4096")

    with MemoryFile(tif_bytes) as mem, mem.open(driver="GTiff") as ds:
        width, height, count = int(ds.width), int(ds.height), int(ds.count)
        if width <= 0 or height <= 0:
            raise ValueError("GeoTIFF 尺寸无效")
        if count <= 0 or count > MAX_VECTORIZE_BANDS:
            raise ValueError(f"GeoTIFF 波段数 {count} 超出支持范围（1~{MAX_VECTORIZE_BANDS}）")
        tf = ds.transform
        if ds.crs is None or tf == Affine.identity() or abs(float(tf.determinant)) == 0.0:
            raise ValueError("该 GeoTIFF 缺少有效坐标系或仿射变换信息")
        is_north_up = abs(float(tf.b)) <= _ROTATION_EPS and abs(float(tf.d)) <= _ROTATION_EPS and float(tf.a) > 0 and float(tf.e) < 0
        crs_label = _resolve_crs_label(ds.crs)
        crs_wkt = _resolve_crs_wkt(ds.crs)
        calc_wkt = ds.crs.to_wkt() or crs_wkt or crs_label
        alpha_idx, indexes, is_palette = _select_band_layout(ds)
        assert indexes is not None
        if not is_north_up:
            full_pixels, has_alpha, final_tf, full_w, full_h, _ = _reproject_to_north_up(
                ds, MAX_NATIVE_PNG_EDGE, alpha_idx, indexes, is_palette
            )
        else:
            full_w, full_h, resampled = _compute_output_shape(width, height, MAX_NATIVE_PNG_EDGE)
            full_pixels, has_alpha = _read_north_up_pixels(
                ds, full_w, full_h, alpha_idx, indexes, is_palette, resampled
            )
            dl, db, dr, dt = ds.bounds.left, ds.bounds.bottom, ds.bounds.right, ds.bounds.top
            final_tf = Affine((dr - dl) / full_w, 0.0, dl, 0.0, -(dt - db) / full_h, dt)

    left = float(final_tf.c)
    top = float(final_tf.f)
    right = left + float(final_tf.a) * full_w
    bottom = top + float(final_tf.e) * full_h
    parent_bbox4326, _ = _compute_bbox_and_pixel_size(calc_wkt, final_tf, full_w, full_h)
    stem_base = _safe_grid_stem(re.sub(r"\.[^.]+$", "", filename), "geotiff_grid")
    mode = "RGBA" if has_alpha else "RGB"

    # 若原生切片已满足 edge_val，直接零重采样切分；否则全图统一缩放至唯一精确整数格网
    x_core, y_core, pad_x, pad_y, max_tw, max_th = _lattice_core_and_pad(full_w, full_h, cols, rows, ov)
    if max(max_tw, max_th) > edge_val:
        mosaic_w, mosaic_h, x_core, y_core, pad_x, pad_y = _compute_tiled_lattice(
            right - left, top - bottom, cols, rows, ov, edge_val, float(max(full_w, full_h)), norm_aspect
        )
        full_pixels = np.asarray(
            Image.fromarray(full_pixels, mode=mode).resize((mosaic_w, mosaic_h), Image.Resampling.LANCZOS),
            dtype=np.uint8,
        )
    else:
        mosaic_w, mosaic_h = full_w, full_h

    cells = _build_lattice_cells(left, bottom, right, top, mosaic_w, mosaic_h, x_core, y_core, pad_x, pad_y)
    tiles_out: List[Dict[str, Any]] = []
    specs: List[GridTileSpec] = []
    for cell in cells:
        px0, py0, px1, py1 = cell["px_rect"]
        exact_l, exact_b, exact_r, exact_t = cell["extent"]
        crop = _crop_with_reflect_halo(full_pixels, px0, py0, px1, py1)
        out_h, out_w = crop.shape[:2]
        sub_tf = Affine((exact_r - exact_l) / out_w, 0.0, exact_l, 0.0, -(exact_t - exact_b) / out_h, exact_t)
        sub_bbox4326, _ = _compute_bbox_and_pixel_size(calc_wkt, sub_tf, out_w, out_h)
        meta = GeorefMetadata(
            version=1, crs=crs_label, crs_wkt=crs_wkt,
            x0=exact_l, y0=exact_t, width_m=exact_r - exact_l, height_m=exact_t - exact_b,
            out_w=out_w, out_h=out_h, bbox_4326=sub_bbox4326,
            basemap_name=stem_base[:100], exported_at=exported_at,
        )
        meta.validate_bounds()
        sub_stem = f"{stem_base}_{cell['tile_id']}"
        png_bytes = _encode_png_with_meta(crop, meta)
        specs.append(GridTileSpec(
            tile_id=cell["tile_id"], row=cell["row"], col=cell["col"],
            stem=sub_stem, image_filename=f"{sub_stem}.png", metadata_filename=f"{sub_stem}.georef.json",
            core_extent=cell["core_extent"], metadata=meta,
        ))
        tiles_out.append({
            "tile_id": cell["tile_id"], "row": cell["row"], "col": cell["col"],
            "stem": sub_stem, "image_filename": f"{sub_stem}.png", "metadata_filename": f"{sub_stem}.georef.json",
            "core_extent": cell["core_extent"], "png_bytes": png_bytes, "metadata": meta,
        })

    parent_meta = GeorefMetadata(
        version=1, crs=crs_label, crs_wkt=crs_wkt,
        x0=left, y0=top, width_m=right - left, height_m=top - bottom,
        out_w=mosaic_w, out_h=mosaic_h, bbox_4326=parent_bbox4326,
        basemap_name=stem_base[:100], exported_at=exported_at,
    )
    parent_meta.validate_bounds()
    manifest = GridManifest(
        grid_cols=cols, grid_rows=rows, overlap_ratio=ov, aspect_ratio=norm_aspect,
        parent_metadata=parent_meta, mosaic_w=mosaic_w, mosaic_h=mosaic_h, tiles=specs,
    )
    preview_url, _ = build_preview_data_url(full_pixels)
    return {
        "tiles": tiles_out, "manifest": manifest, "stem": stem_base,
        "ref_preview_data_url": preview_url,
        "info": {
            "native_w": width, "native_h": height, "grid_cols": cols, "grid_rows": rows,
            "sub_count": len(tiles_out), "mosaic_w": mosaic_w, "mosaic_h": mosaic_h,
            "out_w": max(s.metadata.out_w for s in specs), "out_h": max(s.metadata.out_h for s in specs),
        },
    }


def build_grid_export_zip(tiles_data: Sequence[Dict[str, Any]], manifest: GridManifest, stem: str) -> bytes:
    """打包标准分幅 ZIP：`manifest.georef-grid.json`、`README.txt`、`tiles/<stem>_rXX_cYY.{png,georef.json}`。"""
    buf = io.BytesIO()
    readme = (
        f"WebGIS AI Imagery Grid Package ({manifest.grid_cols}x{manifest.grid_rows}, {len(manifest.tiles)} tiles)\n"
        f"Overlap Ratio: {manifest.overlap_ratio * 100:.1f}%\n"
        f"Target Mosaic Size: {manifest.mosaic_w} x {manifest.mosaic_h} px\n\n"
        "Usage / 使用说明:\n"
        "1. Use the same prompt to process every PNG under tiles/ with your AI image platform.\n"
        "   使用相同提示词在第三方平台逐张处理 tiles/ 下的 PNG 子图。\n"
        "2. Keep the rXX_cYY suffix (e.g. r01_c02) in output filenames.\n"
        "   请保留输出文件名中的 rXX_cYY 编号（如 r01_c02），以便自动对齐。\n"
        "3. Return to Step 3 -> Grid Merge, keep this ZIP as manifest, and upload all edited images (or a ZIP).\n"
        "   回到第 3 步「分幅合并」，保留本 ZIP 作为清单并批量上传处理后的子图（或打包 ZIP）。\n"
    )
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("manifest.georef-grid.json", manifest.model_dump_json(indent=2).encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("README.txt", readme.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
        for item in tiles_data:
            zf.writestr(f"tiles/{item['image_filename']}", item["png_bytes"], compress_type=zipfile.ZIP_STORED)
            zf.writestr(f"tiles/{item['metadata_filename']}", metadata_to_json(item["metadata"]).encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
    return buf.getvalue()
