"""GeoTIFF 后处理模块：精确裁剪与目标分辨率重采样（从 tile_engine.py 拆分）。"""

from __future__ import annotations

import logging
import math
import os
from typing import Tuple

import rasterio
from rasterio.transform import Affine
from rasterio.windows import Window, from_bounds as window_from_bounds, transform as window_transform

logger = logging.getLogger(__name__)

WEB_MERCATOR_EXTENT = 20037508.342789244
MAX_LATITUDE = 85.05112878


def normalize_bbox_4326(
    bbox: Tuple[float, float, float, float]
) -> Tuple[float, float, float, float]:
    """确保 (min_lon, min_lat, max_lon, max_lat) 四元顺序合法。"""
    if len(bbox) != 4:
        raise ValueError("bbox must be (min_lon, min_lat, max_lon, max_lat)")
    min_lon, min_lat, max_lon, max_lat = bbox
    if min_lon > max_lon:
        min_lon, max_lon = max_lon, min_lon
    if min_lat > max_lat:
        min_lat, max_lat = max_lat, min_lat
    return min_lon, min_lat, max_lon, max_lat


def clip_geotiff_to_bbox(
    input_path: str,
    bbox_4326: Tuple[float, float, float, float],
    output_path: str | None = None,
) -> str:
    """将 GeoTIFF 裁剪到精确的 WGS84 范围（按行条带流式写出）。"""
    min_lon, min_lat, max_lon, max_lat = normalize_bbox_4326(bbox_4326)

    min_lat = max(-MAX_LATITUDE, min(MAX_LATITUDE, min_lat))
    max_lat = max(-MAX_LATITUDE, min(MAX_LATITUDE, max_lat))
    min_x_3857 = min_lon * WEB_MERCATOR_EXTENT / 180.0
    max_x_3857 = max_lon * WEB_MERCATOR_EXTENT / 180.0
    min_y_3857 = (
        WEB_MERCATOR_EXTENT
        / math.pi
        * math.log(math.tan(math.pi / 4 + math.radians(min_lat) / 2))
    )
    max_y_3857 = (
        WEB_MERCATOR_EXTENT
        / math.pi
        * math.log(math.tan(math.pi / 4 + math.radians(max_lat) / 2))
    )

    clip_left = min(min_x_3857, max_x_3857)
    clip_right = max(min_x_3857, max_x_3857)
    clip_bottom = min(min_y_3857, max_y_3857)
    clip_top = max(min_y_3857, max_y_3857)

    should_replace = output_path is None
    if output_path is None:
        output_path = input_path + ".clip.tif"

    with rasterio.open(input_path) as src:
        window = window_from_bounds(
            clip_left,
            clip_bottom,
            clip_right,
            clip_top,
            transform=src.transform,
        )
        col_off = max(0, int(math.floor(window.col_off)))
        row_off = max(0, int(math.floor(window.row_off)))
        col_end = min(src.width, int(math.ceil(window.col_off + window.width)))
        row_end = min(src.height, int(math.ceil(window.row_off + window.height)))

        win_width = col_end - col_off
        win_height = row_end - row_off
        if win_width <= 0 or win_height <= 0:
            logger.warning("裁剪窗口为空，跳过裁剪")
            return input_path

        clipped_window = Window(col_off, row_off, win_width, win_height)
        new_transform = window_transform(clipped_window, src.transform)

        profile = src.profile.copy()
        profile.update(
            width=win_width,
            height=win_height,
            transform=new_transform,
            BIGTIFF="IF_SAFER",
        )

        strip_height = 512
        try:
            with rasterio.open(output_path, "w", **profile) as dst:
                for local_row in range(0, win_height, strip_height):
                    chunk_h = min(strip_height, win_height - local_row)
                    src_win = Window(col_off, row_off + local_row, win_width, chunk_h)
                    dst_win = Window(0, local_row, win_width, chunk_h)
                    dst.write(src.read(window=src_win), window=dst_win)
        except Exception:
            if should_replace and os.path.exists(output_path):
                try:
                    os.remove(output_path)
                except OSError:
                    pass
            raise

    logger.info(
        "GeoTIFF 已裁剪到精确范围：[%s, %s, %s, %s] → %s",
        min_lon,
        min_lat,
        max_lon,
        max_lat,
        output_path,
    )

    if should_replace:
        try:
            os.replace(output_path, input_path)
        except Exception:
            if os.path.exists(output_path):
                try:
                    os.remove(output_path)
                except OSError:
                    pass
            raise
        return input_path

    return output_path


def resample_geotiff_to_resolution(
    input_path: str,
    target_resolution: float,
    keep_bounds: bool = True,
) -> bool:
    """将 GeoTIFF 按目标像元分辨率重采样（目标更精细或相等时跳过）。"""
    from rasterio.warp import Resampling, reproject

    if target_resolution <= 0:
        raise ValueError("target_resolution must be positive")

    with rasterio.open(input_path) as src:
        src_res = abs(src.transform.a)
        old_width, old_height = src.width, src.height
        if target_resolution <= src_res:
            logger.info(
                "目标分辨率 %.4f 不粗于源分辨率 %.4f，跳过重采样",
                target_resolution,
                src_res,
            )
            return False

        bounds = src.bounds
        if keep_bounds:
            new_width = max(1, int(math.ceil((bounds.right - bounds.left) / target_resolution)))
            new_height = max(1, int(math.ceil((bounds.top - bounds.bottom) / target_resolution)))
        else:
            new_width = max(1, int(round(old_width * src_res / target_resolution)))
            new_height = max(1, int(round(old_height * src_res / target_resolution)))
        new_transform = Affine(
            target_resolution,
            0.0,
            bounds.left,
            0.0,
            -target_resolution,
            bounds.top,
        )

        profile = src.profile.copy()
        profile.update(
            width=new_width,
            height=new_height,
            transform=new_transform,
        )
        temp_path = input_path + ".resample.tif"
        try:
            with rasterio.open(temp_path, "w", **profile) as dst:
                for band in range(1, src.count + 1):
                    reproject(
                        source=rasterio.band(src, band),
                        destination=rasterio.band(dst, band),
                        src_transform=src.transform,
                        src_crs=src.crs,
                        dst_transform=new_transform,
                        dst_crs=src.crs,
                        resampling=Resampling.bilinear,
                    )
        except Exception:
            if os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except OSError:
                    pass
            raise

    try:
        os.replace(temp_path, input_path)
    except Exception:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass
        raise
    logger.info(
        "GeoTIFF 重采样完成：%.4f → %.4f，尺寸 %dx%d → %dx%d",
        src_res,
        target_resolution,
        old_width,
        old_height,
        new_width,
        new_height,
    )
    return True
