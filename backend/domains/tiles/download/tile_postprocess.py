"""GeoTIFF 后处理模块：精确裁剪与目标分辨率重采样（从 tile_engine.py 拆分）。"""

from __future__ import annotations

import logging
import math
import os
from typing import Any, Tuple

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

    import rasterio
    from rasterio.windows import Window, from_bounds as window_from_bounds, transform as window_transform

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
    import rasterio
    from rasterio.transform import Affine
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


def decode_tile(tile_bytes: bytes) -> Tuple[Any, int, str]:
    """Decode tile bytes and apply colormap for indexed color images.

    Args:
        tile_bytes: Raw tile image bytes

    Returns:
        Tuple of (data array, band_count, dtype_string)
        - For indexed color PNG: converts to RGB (3 bands)
        - For grayscale: returns as-is (1 band)
        - For RGB/RGBA: returns as-is

    核心逻辑：单波段瓦片先尝试读取调色板，有则展开为 RGB；没有调色板按灰度保留，
    由 `write_tile_array` 复制成 3 波段写出。

    ⚠️ `dataset.colormap(1)` 在无调色板时**抛 ValueError（NULL color table）**，
    不是返回 None——未捕获会让任何单波段（灰度）瓦片直接终止整个下载任务
    （种子瓦片在 try 之外，批量瓦片只捕获 CancelledError）。故此处必须显式兜住。
    """
    import numpy as np
    from rasterio.io import MemoryFile

    with MemoryFile(tile_bytes) as mem:
        with mem.open() as dataset:
            data = dataset.read()
            band_count = dataset.count
            dtype = dataset.dtypes[0]

            # 检测并处理索引颜色PNG (Indexed Color Palette)
            if band_count == 1 and hasattr(dataset, 'colorinterp'):
                # 检查是否存在颜色表(Colormap)：无调色板时 rasterio 抛 ValueError
                try:
                    colormap = dataset.colormap(1)
                except ValueError:
                    colormap = None
                if colormap is not None:
                    logger.debug("Detected indexed color PNG, applying colormap")
                    max_idx = int(np.max(data)) + 1 if data.size else 256
                    lut_size = min(max(256, max_idx), 65536)
                    lut = np.zeros((lut_size, 3), dtype=dtype)
                    for idx, rgb in colormap.items():
                        if 0 <= idx < lut_size:
                            lut[idx, :] = rgb[:3]

                    indexed_data = np.clip(data[0], 0, lut_size - 1)
                    rgb_data = lut[indexed_data]
                    data = np.transpose(rgb_data, (2, 0, 1))
                    band_count = 3
                    logger.debug("Colormap applied: %d bytes -> RGB", len(tile_bytes))

            return data, band_count, dtype


def write_tile_array(
    dst: Any,
    data: Any,
    tile_x: int,
    tile_y: int,
    min_x: int,
    min_y: int,
    tile_size: int,
) -> None:
    """Write tile array to GeoTIFF with intelligent band conversion.

    Handles:
    - 2D grayscale (H, W) → 3D RGB by replicating
    - 1-band indexed/grayscale → RGB by replicating
    - 4-band RGBA → 3-band RGB (remove alpha)
    - Band count mismatch → pad or truncate
    """
    import numpy as np
    from rasterio.windows import Window

    # 处理2D灰度图 → 3D RGB (复制灰度到三个波段)
    if data.ndim == 2:
        # Grayscale (H, W) → RGB (3, H, W) by replicating
        gray = data
        data = np.stack([gray, gray, gray], axis=0)
        logger.debug("Converted 2D grayscale to 3D RGB")

    # 处理1波段数据(真正的灰度或已处理的索引颜色)
    # 注意: 索引颜色PNG应该在 decode_tile() 中已转换为3波段
    if data.shape[0] == 1:
        logger.debug("Converting single grayscale band to RGB")
        data = np.repeat(data, 3, axis=0)

    # 处理4波段RGBA → 3波段RGB (去掉Alpha通道)
    if data.shape[0] == 4:
        logger.debug("Converting RGBA to RGB by removing alpha channel")
        data = data[:3, :, :]
    # 如果波段数超过目标，截断
    elif data.shape[0] > dst.count:
        logger.debug("Truncating tile from %d to %d bands", data.shape[0], dst.count)
        data = data[: dst.count]

    # 如果波段数不足目标波段数，用最后一个波段的值填充
    if data.shape[0] < dst.count:
        logger.debug(
            "Padding tile from %d to %d bands", data.shape[0], dst.count
        )
        pad = np.full(
            (dst.count, data.shape[1], data.shape[2]),
            data[-1],
            dtype=data.dtype,
        )
        pad[: data.shape[0]] = data
        data = pad

    # dtype转换
    if data.dtype != dst.dtypes[0]:
        data = data.astype(dst.dtypes[0], copy=False)

    # 尺寸保护：若上游返回 512×512 Retina 瓦片与目标 256×256 不一致，先缩放避免覆盖邻瓦片
    tile_height = data.shape[1]
    tile_width = data.shape[2]
    if tile_width != tile_size or tile_height != tile_size:
        from PIL import Image

        if data.dtype == np.uint8:
            hwc = np.transpose(data, (1, 2, 0))
            resized = Image.fromarray(hwc).resize((tile_size, tile_size), Image.Resampling.BILINEAR)
            data = np.transpose(np.asarray(resized, dtype=data.dtype), (2, 0, 1))
        else:
            resized_bands = [
                np.asarray(
                    Image.fromarray(data[i]).resize((tile_size, tile_size), Image.Resampling.BILINEAR),
                    dtype=data.dtype,
                )
                for i in range(data.shape[0])
            ]
            data = np.stack(resized_bands, axis=0)
        tile_height = tile_size
        tile_width = tile_size

    # 计算写入窗口
    col_off = (tile_x - min_x) * tile_size
    row_off = (tile_y - min_y) * tile_size
    if col_off < 0 or row_off < 0 or col_off + tile_width > dst.width or row_off + tile_height > dst.height:
        return
    window = Window(col_off, row_off, tile_width, tile_height)
    dst.write(data, window=window)
