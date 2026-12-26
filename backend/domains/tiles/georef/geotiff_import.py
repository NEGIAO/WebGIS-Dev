# -*- coding: utf-8 -*-
"""自有 GeoTIFF → `.georef.json` / 内嵌坐标 PNG 导出引擎。

功能：
    - 仅提取坐标元数据（`include_png=False`）：零像素读取快路径，直接校验头信息并输出 v1 `.georef.json`；
    - 完整转换导出（`include_png=True`）：支持 1 波段调色板/灰度/float/uint16、3+ 波段 RGB、
      Alpha 透明通道与 NoData 掩膜转换，自动对旋转/斜切 GeoTIFF 做正北重投影校正，
      写出内嵌 `georef` `tEXt` 块的 PNG 与配套 `.georef.json`。

安全防线：
    - 严格校验 TIFF 魔数并使用 `MemoryFile().open(driver="GTiff")` 打开（禁 Pillow/VRT/WMS 探测）；
    - 严格限制体积（64 MB）、输出像素长边（4096 px）、波段数（1~16）并拒绝复数波段。
"""

from __future__ import annotations

import base64
import io
import re
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, PngImagePlugin
from rasterio.enums import ColorInterp, Resampling
from rasterio.io import MemoryFile
from rasterio.transform import Affine, array_bounds
from rasterio.warp import calculate_default_transform, reproject

from .metadata import GeorefMetadata, metadata_to_json
from .vectorize_engine import (
    MAX_VECTORIZE_BANDS,
    _band_to_uint8,
    _compute_bbox_and_pixel_size,
    is_tiff_magic,
)

MAX_GEOTIFF_IMPORT_BYTES = 64 * 1024 * 1024
MAX_NATIVE_PNG_EDGE = 4096
ALLOWED_TIF_EXPORT_EDGES: Tuple[int, ...] = (0, 512, 1024, 1536, 2048, 4096)
_ROTATION_EPS = 1e-9
_MAX_WKT_LEN = 8192


def _safe_stem(filename: str) -> str:
    stem = re.sub(r"\.[^.]+$", "", str(filename or "").strip())
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "-", stem).strip("-")
    return cleaned[:40] or "geotiff"


def _resolve_crs_wkt(crs_obj: Any) -> str:
    """按 WKT2 → WKT1 → 默认 WKT → CRS 字符串提取不超过 8192 字符的空间参考定义。"""
    candidates: List[str] = []
    for version in ("WKT2_2019", "WKT1_GDAL", None):
        try:
            text = crs_obj.to_wkt(version=version) if version else crs_obj.to_wkt()
            if isinstance(text, str) and text:
                candidates.append(text)
        except Exception:
            continue
    try:
        label = crs_obj.to_string()
        if isinstance(label, str) and label:
            candidates.append(label)
    except Exception:
        pass
    for item in candidates:
        if len(item) <= _MAX_WKT_LEN:
            return item
    return ""


def _resolve_crs_label(crs_obj: Any) -> str:
    try:
        label = crs_obj.to_string()
        if isinstance(label, str) and label.strip():
            return label.strip()[:64]
    except Exception:
        pass
    return "Custom CRS"


def _compute_output_shape(width: int, height: int, max_edge: int) -> Tuple[int, int, bool]:
    target_cap = MAX_NATIVE_PNG_EDGE if max_edge == 0 else min(int(max_edge), MAX_NATIVE_PNG_EDGE)
    long_edge = max(width, height)
    if long_edge <= target_cap:
        return width, height, False
    scale = float(target_cap) / float(long_edge)
    out_w = max(1, int(round(width * scale)))
    out_h = max(1, int(round(height * scale)))
    return out_w, out_h, True


def _select_band_layout(ds: Any) -> Tuple[Optional[int], Optional[Tuple[int, ...]], bool]:
    """返回 `(alpha_idx, rgb_indexes, is_palette)`；波段下标均为 1-based。"""
    count = int(ds.count)
    interps = list(ds.colorinterp)
    alpha_idx = next((i for i, ci in enumerate(interps, 1) if ci == ColorInterp.alpha), None)
    if (
        alpha_idx is None
        and count in (2, 4)
        and len(interps) >= count
        and interps[count - 1] == ColorInterp.undefined
    ):
        alpha_idx = count

    has_cmap = False
    if count == 1:
        try:
            has_cmap = bool(ds.colormap(1))
        except ValueError:
            has_cmap = False
    is_palette = count == 1 and (interps[0] == ColorInterp.palette or has_cmap)
    if is_palette:
        return alpha_idx, (1,), True

    if count >= 3:
        rgb_hits = [
            next((i for i, ci in enumerate(interps, 1) if ci == target), None)
            for target in (ColorInterp.red, ColorInterp.green, ColorInterp.blue)
        ]
        if all(hit is not None for hit in rgb_hits):
            return alpha_idx, tuple(int(hit) for hit in rgb_hits if hit is not None), False
        return alpha_idx, tuple(i for i in range(1, count + 1) if i != alpha_idx)[:3], False

    return alpha_idx, (1,), False


def _build_palette_lut(ds: Any) -> Optional[np.ndarray]:
    try:
        cmap = ds.colormap(1) or None
    except ValueError:
        return None
    if not cmap:
        return None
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
    return lut


def _finalize_rgba(
    rgb: np.ndarray, alpha: Optional[np.ndarray]
) -> Tuple[np.ndarray, bool]:
    """仅当 alpha 确有 <255 像元时保留 4 波段 RGBA，避免无谓增大 PNG 体积。"""
    if alpha is not None and bool((alpha < 255).any()):
        return np.dstack((rgb, alpha)), True
    return rgb, False


def _read_north_up_pixels(
    ds: Any,
    out_w: int,
    out_h: int,
    alpha_idx: Optional[int],
    indexes: Tuple[int, ...],
    is_palette: bool,
    resampled: bool,
) -> Tuple[np.ndarray, bool]:
    has_nodata = ds.nodata is not None or any(v is not None for v in ds.nodatavals)
    mask_u8: Optional[np.ndarray] = None
    valid_mask: Optional[np.ndarray] = None
    if has_nodata:
        mask_u8 = ds.dataset_mask(out_shape=(out_h, out_w), resampling=Resampling.nearest)
        valid_mask = mask_u8 > 0

    cont_resamp = Resampling.lanczos if resampled else Resampling.nearest
    alpha: Optional[np.ndarray] = None
    if is_palette:
        lut = _build_palette_lut(ds)
        raw_idx = ds.read(1, out_shape=(out_h, out_w), resampling=Resampling.nearest)
        if not np.issubdtype(raw_idx.dtype, np.integer):
            raise ValueError("调色板 GeoTIFF 波段必须为整数索引类型")
        if lut is not None:
            idx_u8 = raw_idx if raw_idx.dtype == np.uint8 else np.clip(raw_idx, 0, 255).astype(np.uint8)
            rgb = lut[idx_u8, :3]
            if bool((lut[:, 3] < 255).any()):
                alpha = lut[idx_u8, 3]
        else:
            gray = _band_to_uint8(raw_idx, valid_mask=valid_mask)
            rgb = np.stack((gray, gray, gray), axis=-1)
    elif len(indexes) >= 3:
        rgb = np.empty((out_h, out_w, 3), dtype=np.uint8)
        for ch, b_idx in enumerate(indexes[:3]):
            band = ds.read(b_idx, out_shape=(out_h, out_w), resampling=cont_resamp)
            rgb[..., ch] = _band_to_uint8(band, valid_mask=valid_mask)
    else:
        gray = _band_to_uint8(
            ds.read(indexes[0], out_shape=(out_h, out_w), resampling=cont_resamp),
            valid_mask=valid_mask,
        )
        rgb = np.stack((gray, gray, gray), axis=-1)

    if alpha_idx is not None:
        alpha = _band_to_uint8(
            ds.read(alpha_idx, out_shape=(out_h, out_w), resampling=cont_resamp),
            valid_mask=valid_mask,
            is_alpha=True,
        )
    if mask_u8 is not None:
        if alpha is None and bool((mask_u8 == 0).any()):
            alpha = mask_u8.astype(np.uint8)
        elif alpha is not None:
            alpha = np.where(mask_u8 == 0, np.uint8(0), alpha)

    return _finalize_rgba(rgb, alpha)


def _reproject_to_north_up(
    ds: Any,
    max_edge: int,
    alpha_idx: Optional[int],
    indexes: Tuple[int, ...],
    is_palette: bool,
) -> Tuple[np.ndarray, bool, Affine, int, int, bool]:
    """将含旋转/斜切或负向仿射参数的 GeoTIFF 在源 CRS 内校正为正北像素网格。"""
    src_transform = ds.transform
    base_tf, base_w, base_h = calculate_default_transform(
        ds.crs, ds.crs, int(ds.width), int(ds.height), *ds.bounds,
    )
    out_w, out_h, resampled = _compute_output_shape(int(base_w), int(base_h), max_edge)
    if out_w != int(base_w) or out_h != int(base_h):
        dst_tf = base_tf * Affine.scale(float(base_w) / float(out_w), float(base_h) / float(out_h))
    else:
        dst_tf = base_tf

    # 源影像边界外像元统一用 mask 重投影标记为透明（alpha=0）
    src_mask = ds.dataset_mask()
    dst_mask = np.zeros((out_h, out_w), dtype=np.uint8)
    reproject(
        source=src_mask,
        destination=dst_mask,
        src_transform=src_transform,
        src_crs=ds.crs,
        dst_transform=dst_tf,
        dst_crs=ds.crs,
        resampling=Resampling.nearest,
    )
    valid_mask = dst_mask > 0
    cont_resamp = Resampling.lanczos if resampled else Resampling.bilinear

    def _warp_band(b_idx: int, resamp: Resampling) -> np.ndarray:
        src_arr = ds.read(b_idx)
        dst_arr = np.zeros((out_h, out_w), dtype=src_arr.dtype)
        reproject(
            source=src_arr,
            destination=dst_arr,
            src_transform=src_transform,
            src_crs=ds.crs,
            dst_transform=dst_tf,
            dst_crs=ds.crs,
            resampling=resamp,
        )
        return dst_arr

    alpha: Optional[np.ndarray] = None
    if is_palette:
        lut = _build_palette_lut(ds)
        raw_idx = _warp_band(1, Resampling.nearest)
        if not np.issubdtype(raw_idx.dtype, np.integer):
            raise ValueError("调色板 GeoTIFF 波段必须为整数索引类型")
        if lut is not None:
            idx_u8 = raw_idx if raw_idx.dtype == np.uint8 else np.clip(raw_idx, 0, 255).astype(np.uint8)
            rgb = lut[idx_u8, :3]
            if bool((lut[:, 3] < 255).any()):
                alpha = lut[idx_u8, 3]
        else:
            gray = _band_to_uint8(raw_idx, valid_mask=valid_mask)
            rgb = np.stack((gray, gray, gray), axis=-1)
    elif len(indexes) >= 3:
        rgb = np.empty((out_h, out_w, 3), dtype=np.uint8)
        for ch, b_idx in enumerate(indexes[:3]):
            rgb[..., ch] = _band_to_uint8(_warp_band(b_idx, cont_resamp), valid_mask=valid_mask)
    else:
        gray = _band_to_uint8(_warp_band(indexes[0], cont_resamp), valid_mask=valid_mask)
        rgb = np.stack((gray, gray, gray), axis=-1)

    if alpha_idx is not None:
        alpha = _band_to_uint8(_warp_band(alpha_idx, cont_resamp), valid_mask=valid_mask, is_alpha=True)
    if bool((dst_mask == 0).any()):
        alpha = dst_mask.copy() if alpha is None else np.where(dst_mask == 0, np.uint8(0), alpha)

    pixels, has_alpha = _finalize_rgba(rgb, alpha)
    return pixels, has_alpha, dst_tf, out_w, out_h, resampled


def extract_from_geotiff(
    tif_bytes: bytes,
    *,
    filename: str = "geotiff",
    include_png: bool = True,
    max_edge: int = 2048,
    exported_at: str = "",
) -> Dict[str, Any]:
    """从自有 GeoTIFF 提取 `.georef.json`（及可选内嵌坐标 PNG）。"""
    if not tif_bytes or not is_tiff_magic(tif_bytes):
        raise ValueError("仅支持标准 GeoTIFF（.tif/.tiff）文件")
    edge_val = int(max_edge)
    if edge_val not in ALLOWED_TIF_EXPORT_EDGES:
        raise ValueError(f"max_edge 仅支持 {ALLOWED_TIF_EXPORT_EDGES}")

    with MemoryFile(tif_bytes) as mem, mem.open(driver="GTiff") as ds:
        width, height, count = int(ds.width), int(ds.height), int(ds.count)
        if width <= 0 or height <= 0:
            raise ValueError("GeoTIFF 尺寸无效")
        if count <= 0 or count > MAX_VECTORIZE_BANDS:
            raise ValueError(f"GeoTIFF 波段数 {count} 超出支持范围（1~{MAX_VECTORIZE_BANDS}）")
        if any(
            "complex" in str(dt).lower() or np.issubdtype(np.dtype(dt), np.complexfloating)
            for dt in ds.dtypes
        ):
            raise ValueError("不支持复数波段 GeoTIFF")

        tf = ds.transform
        has_georef = (
            ds.crs is not None
            and tf != Affine.identity()
            and abs(float(tf.determinant)) > 0.0
        )
        if not has_georef:
            raise ValueError("该 GeoTIFF 缺少有效坐标系或仿射变换信息，无法生成 .georef.json")

        is_north_up = (
            abs(float(tf.b)) <= _ROTATION_EPS
            and abs(float(tf.d)) <= _ROTATION_EPS
            and float(tf.a) > 0.0
            and float(tf.e) < 0.0
        )
        if not is_north_up and not include_png:
            raise ValueError(
                "该 GeoTIFF 含旋转/斜切或非正北仿射参数，当前 .georef.json 契约仅支持正北影像；"
                "请改用「导出 PNG + 坐标 JSON」自动校正为正北影像"
            )

        crs_label = _resolve_crs_label(ds.crs)
        crs_wkt = _resolve_crs_wkt(ds.crs)
        calc_wkt = ds.crs.to_wkt() or crs_wkt or crs_label
        alpha_idx, indexes, is_palette = _select_band_layout(ds)
        assert indexes is not None

        north_up_warped = False
        resampled = False
        pixels: Optional[np.ndarray] = None
        if not include_png:
            # 纯元数据快路径：零像素解码
            out_w, out_h = width, height
            final_tf = tf
            has_alpha = alpha_idx is not None or ds.nodata is not None or any(v is not None for v in ds.nodatavals)
        elif not is_north_up:
            pixels, has_alpha, final_tf, out_w, out_h, resampled = _reproject_to_north_up(
                ds, edge_val, alpha_idx, indexes, is_palette,
            )
            north_up_warped = True
        else:
            out_w, out_h, resampled = _compute_output_shape(width, height, edge_val)
            pixels, has_alpha = _read_north_up_pixels(
                ds, out_w, out_h, alpha_idx, indexes, is_palette, resampled,
            )
            left_n, bottom_n, right_n, top_n = array_bounds(height, width, tf)
            final_tf = Affine(
                (right_n - left_n) / float(out_w), 0.0, left_n,
                0.0, -(top_n - bottom_n) / float(out_h), top_n,
            )

    left, bottom, right, top = array_bounds(out_h, out_w, final_tf)
    bbox_4326, pixel_size_m = _compute_bbox_and_pixel_size(calc_wkt, final_tf, out_w, out_h)
    ground_width_m = round(pixel_size_m[0] * out_w, 2)
    ground_height_m = round(pixel_size_m[1] * out_h, 2)
    resolution_m = round(max(pixel_size_m), 4)

    stem = _safe_stem(filename)
    meta = GeorefMetadata(
        crs=crs_label,
        crs_wkt=crs_wkt,
        x0=float(left),
        y0=float(top),
        width_m=float(right - left),
        height_m=float(top - bottom),
        out_w=out_w,
        out_h=out_h,
        bbox_4326=bbox_4326,
        basemap_name=stem[:100],
        exported_at=exported_at,
    )
    meta.validate_bounds()

    image_base64 = ""
    if include_png and pixels is not None:
        png_info = PngImagePlugin.PngInfo()
        png_info.add_text("georef", metadata_to_json(meta))
        mode = "RGBA" if has_alpha else "RGB"
        img = Image.fromarray(pixels, mode=mode)
        buf = io.BytesIO()
        img.save(buf, format="PNG", pnginfo=png_info, optimize=False)
        image_base64 = base64.b64encode(buf.getvalue()).decode("ascii")

    return {
        "image_base64": image_base64,
        "image_filename": f"{stem}.png",
        "metadata_filename": f"{stem}.georef.json",
        "metadata": meta.model_dump(),
        "info": {
            "native_w": width,
            "native_h": height,
            "out_w": out_w,
            "out_h": out_h,
            "band_count": count,
            "has_alpha": has_alpha,
            "crs": crs_label,
            "bbox_4326": bbox_4326,
            "resolution_m": resolution_m,
            "ground_width_m": ground_width_m,
            "ground_height_m": ground_height_m,
            "resampled": resampled,
            "north_up_warped": north_up_warped,
        },
    }
