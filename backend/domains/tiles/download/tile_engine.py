from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
import inspect
import logging
import math
from typing import Awaitable, Callable, Iterable, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import Affine
from rasterio.windows import Window

from ..infra.http_headers import (
    BROWSER_USER_AGENT,
    build_browser_headers_no_br,
    referer_headers_for,
)

WEB_MERCATOR_EXTENT = 20037508.342789244
MAX_LATITUDE = 85.05112878
TILE_SIZE = 256
INITIAL_RESOLUTION = (2 * WEB_MERCATOR_EXTENT) / TILE_SIZE
MAX_ZOOM = 22
MAX_CONCURRENCY = 10
DEFAULT_RETRIES = 3
DEFAULT_TIMEOUT = 20.0
NON_RETRYABLE_STATUS_CODES = frozenset({401, 403, 418})
_SENSITIVE_QUERY_KEYS = frozenset(
    {"tk", "key", "token", "access_token", "apikey", "api_key", "sig", "signature"}
)

ProgressCallback = Callable[[int, int, str], Optional[Awaitable[None]]]

logger = logging.getLogger(__name__)


@dataclass
class TileFetchStats:
    """累计单次下载任务中的上游响应状态与失败信息。"""

    status_counts: Counter[int] = field(default_factory=Counter)
    network_errors: int = 0
    empty_tiles: int = 0
    last_upstream_message: str = ""

    @property
    def failed_tiles(self) -> int:
        return sum(self.status_counts.values()) + self.network_errors

    def record_status(self, status_code: int, message: str = "") -> None:
        self.status_counts[int(status_code)] += 1
        if message and not self.last_upstream_message:
            self.last_upstream_message = message[:120]

    def record_network_error(self) -> None:
        self.network_errors += 1

    def dominant_status(self) -> Optional[int]:
        if not self.status_counts:
            return None
        return self.status_counts.most_common(1)[0][0]


class TileDownloadUpstreamError(RuntimeError):
    """上游瓦片服务返回不可恢复错误或全部瓦片失败时抛出。"""

    def __init__(
        self,
        message: str,
        *,
        status_code: Optional[int] = None,
        status_counts: Optional[dict[int, int]] = None,
        network_errors: int = 0,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.status_counts = dict(status_counts or {})
        self.network_errors = network_errors


def _redact_url_for_log(url: str) -> str:
    """脱敏日志 URL 中的敏感查询参数，避免 tk/key/token 明文落盘。"""
    try:
        parts = urlsplit(str(url or ""))
        if not parts.query:
            return str(url or "")
        redacted = [
            (k, "***" if k.lower() in _SENSITIVE_QUERY_KEYS else v)
            for k, v in parse_qsl(parts.query, keep_blank_values=True)
        ]
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(redacted), parts.fragment))
    except Exception:
        return str(url or "").split("?", 1)[0]


def _extract_safe_upstream_message(response: httpx.Response) -> str:
    """从非 200 响应体提取简短、安全的错误说明（仅 JSON msg/message 字段）。"""
    content_type = str(response.headers.get("content-type", "")).lower()
    if "json" not in content_type:
        return ""
    try:
        data = response.json()
    except Exception:
        return ""
    if not isinstance(data, dict):
        return ""
    for field_name in ("msg", "message", "error"):
        value = data.get(field_name)
        if isinstance(value, str) and value.strip():
            return value.strip()[:80]
    return ""


def describe_tile_fetch_error(
    status_counts: dict[int, int],
    network_errors: int = 0,
    *,
    all_failed: bool = True,
    upstream_message: str = "",
) -> str:
    """将上游非 200 状态码/网络错误汇总为面向用户的中文错误文案。"""
    dominant_code: Optional[int] = None
    if status_counts:
        dominant_code = max(status_counts.items(), key=lambda item: item[1])[0]

    reason_map = {
        401: "上游瓦片服务鉴权失败（HTTP 401），请检查 Key/Token 是否有效",
        403: "上游瓦片服务拒绝访问（HTTP 403），可能是 Key 权限、域名白名单或防盗链限制",
        404: "所选范围或层级无可用瓦片（HTTP 404）",
        418: "上游瓦片服务拦截了本次请求（HTTP 418），可能触发了服务端 WAF/出口 IP 风控",
        429: "上游瓦片服务限流（HTTP 429），请稍后重试或缩小下载范围",
    }

    if dominant_code in reason_map:
        base = reason_map[dominant_code]
    elif dominant_code is not None and 500 <= dominant_code <= 599:
        base = f"上游瓦片服务异常（HTTP {dominant_code}），请稍后重试"
    elif dominant_code is not None:
        base = f"上游瓦片服务返回异常状态码（HTTP {dominant_code}）"
    elif network_errors > 0:
        base = "上游瓦片请求失败或超时，请稍后重试"
    else:
        base = "未能获取任何有效瓦片，上游可能返回了空响应（HTTP 204/空内容）"

    detail = f"：{upstream_message}" if upstream_message and dominant_code in {401, 403} else ""
    if all_failed:
        return f"下载失败：{base}{detail}（已退还预扣额度）"
    return f"{base}{detail}"


def resolution_to_zoom(resolution_m: float, lat_deg: float) -> int:
    if resolution_m <= 0:
        raise ValueError("resolution_m must be positive")
    lat = _clamp(lat_deg, -MAX_LATITUDE, MAX_LATITUDE)
    meters_per_pixel = INITIAL_RESOLUTION * math.cos(math.radians(lat))
    zoom = math.log2(meters_per_pixel / resolution_m)
    return _clamp_int(int(math.ceil(zoom)), 0, MAX_ZOOM)


def bbox4326_to_tile_range(
    bbox: Tuple[float, float, float, float],
    zoom: int,
) -> Tuple[int, int, int, int]:
    min_lon, min_lat, max_lon, max_lat = _normalize_bbox_4326(bbox)
    min_lon = _clamp(min_lon, -180.0, 180.0)
    max_lon = _clamp(max_lon, -180.0, 180.0)
    min_lat = _clamp(min_lat, -MAX_LATITUDE, MAX_LATITUDE)
    max_lat = _clamp(max_lat, -MAX_LATITUDE, MAX_LATITUDE)

    x1, y1 = _lonlat_to_tile_xy(min_lon, max_lat, zoom)
    x2, y2 = _lonlat_to_tile_xy(max_lon, min_lat, zoom)

    min_x = min(x1, x2)
    max_x = max(x1, x2)
    min_y = min(y1, y2)
    max_y = max(y1, y2)

    return min_x, max_x, min_y, max_y


def tile_range_to_raster_info(
    min_x: int,
    max_x: int,
    min_y: int,
    max_y: int,
    zoom: int,
    tile_size: int = TILE_SIZE,
) -> Tuple[Affine, int, int, float]:
    resolution = INITIAL_RESOLUTION / (2**zoom)
    left = -WEB_MERCATOR_EXTENT + (min_x * tile_size * resolution)
    top = WEB_MERCATOR_EXTENT - (min_y * tile_size * resolution)
    width = (max_x - min_x + 1) * tile_size
    height = (max_y - min_y + 1) * tile_size
    transform = Affine(resolution, 0.0, left, 0.0, -resolution, top)
    return transform, width, height, resolution


async def build_geotiff_from_tiles(
    tile_url_template: str,
    bbox_4326: Tuple[float, float, float, float],
    resolution_m: float,
    output_path: str,
    *,
    zoom: Optional[int] = None,
    resample_to_target: bool = False,
    tile_size: int = TILE_SIZE,
    retries: int = DEFAULT_RETRIES,
    timeout: float = DEFAULT_TIMEOUT,
    progress_callback: ProgressCallback | None = None,
    progress_step: int = 1,
) -> dict:
    """请求 bbox 范围内全部瓦片并拼装为 EPSG:3857 GeoTIFF。

    Args:
        tile_url_template: 含 {z}/{x}/{y} 占位符的瓦片 URL 模板。
        bbox_4326: 范围 (min_lon, min_lat, max_lon, max_lat)。
        resolution_m: 期望地面分辨率（m/px）；层级模式下仅用于回显，不参与层级推导。
        output_path: 输出 GeoTIFF 路径。
        zoom: 指定瓦片层级（层级模式）；提供时忽略 resolution_m 的层级推导。
        resample_to_target: 分辨率模式下为 True 时，拼装完成后降采样到 resolution_m。
        tile_size: 瓦片像素边长。
        retries: 单瓦片重试次数。
        timeout: 单瓦片超时秒数。
        progress_callback: 进度回调 (done, total, phase)。
        progress_step: 进度回调最小百分比步长。

    Returns:
        含 zoom / 瓦片数 / 输出路径等信息的字典。

    核心逻辑：层级模式直接用 zoom；分辨率模式用 ceil 选优于目标分辨率的层级。
    重采样只影响写出环节，不改变请求的瓦片层级与数量。
    """
    min_lon, min_lat, max_lon, max_lat = _normalize_bbox_4326(bbox_4326)
    center_lat = (min_lat + max_lat) / 2.0
    is_zoom_mode = zoom is not None
    if is_zoom_mode:
        zoom = _clamp_int(int(zoom), 0, MAX_ZOOM)
    else:
        zoom = resolution_to_zoom(resolution_m, center_lat)

    min_x, max_x, min_y, max_y = bbox4326_to_tile_range(bbox_4326, zoom)
    transform, width, height, _ = tile_range_to_raster_info(
        min_x,
        max_x,
        min_y,
        max_y,
        zoom,
        tile_size,
    )
    tile_count = (max_x - min_x + 1) * (max_y - min_y + 1)

    semaphore = asyncio.Semaphore(MAX_CONCURRENCY)
    stats = TileFetchStats()
    processed_tiles = 0
    downloaded_tiles = 0
    last_reported = -1

    async def maybe_report(phase: str) -> None:
        nonlocal last_reported
        if not progress_callback or tile_count <= 0:
            return
        percent = int((processed_tiles / tile_count) * 100)
        if percent == last_reported:
            return
        if percent < 100 and (percent - last_reported) < max(1, progress_step):
            return
        last_reported = percent
        result = progress_callback(processed_tiles, tile_count, phase)
        if inspect.isawaitable(result):
            await result

    async with httpx.AsyncClient(headers={"User-Agent": BROWSER_USER_AGENT}) as client:
        seed_url = render_tile_url(tile_url_template, zoom, min_x, min_y)
        seed_bytes = await _fetch_tile_bytes(
            client,
            seed_url,
            semaphore,
            retries,
            timeout,
            stats=stats,
        )

        # 种子瓦片若命中鉴权/权限/WAF 不可重试状态码（401/403/418），立即快速失败，
        # 避免继续请求其余瓦片浪费资源或加重风控，也不产出空白 GeoTIFF。
        seed_dominant = stats.dominant_status()
        if seed_bytes is None and seed_dominant in NON_RETRYABLE_STATUS_CODES:
            raise TileDownloadUpstreamError(
                describe_tile_fetch_error(
                    dict(stats.status_counts),
                    stats.network_errors,
                    all_failed=True,
                    upstream_message=stats.last_upstream_message,
                ),
                status_code=seed_dominant,
                status_counts=dict(stats.status_counts),
                network_errors=stats.network_errors,
            )

        if seed_bytes:
            try:
                seed_data, seed_band_count, dtype = await asyncio.to_thread(_decode_tile, seed_bytes)
            except Exception as dec_exc:
                logger.warning("种子瓦片解码失败，回退默认格式：%s", dec_exc)
                seed_data = None
                seed_band_count = 3
                dtype = "uint8"
        else:
            seed_data = None
            seed_band_count = 3
            dtype = "uint8"

        # 标准化波段数: PNG和JPG都统一为3波段RGB
        # 避免PNG灰色化和JPG膨胀问题
        band_count = 3

        profile = {
            "driver": "GTiff",
            "width": width,
            "height": height,
            "count": band_count,
            "dtype": dtype,
            "crs": "EPSG:3857",
            "transform": transform,
            "compress": "deflate",
            "tiled": True,
            "blockxsize": tile_size,
            "blockysize": tile_size,
            "interleave": "band",
            "BIGTIFF": "IF_SAFER",
        }

        with rasterio.open(output_path, "w", **profile) as dst:
            processed_tiles += 1
            if seed_data is not None:
                _write_tile_array(dst, seed_data, min_x, min_y, min_x, min_y, tile_size)
                downloaded_tiles += 1
            await maybe_report("downloading")

            # 种子坐标 (min_x, min_y) 已在上方抓取并计入 processed_tiles，无论成功与否都不要重复抓取
            coords = [
                (x, y)
                for y in range(min_y, max_y + 1)
                for x in range(min_x, max_x + 1)
                if not (x == min_x and y == min_y)
            ]

            batch_size = max(1, MAX_CONCURRENCY * 4)
            for batch in _iter_batches(coords, batch_size):
                tasks = [
                    asyncio.create_task(
                        _fetch_tile_for_coords(
                            client,
                            tile_url_template,
                            zoom,
                            x,
                            y,
                            semaphore,
                            retries,
                            timeout,
                            stats=stats,
                        )
                    )
                    for x, y in batch
                ]

                try:
                    for task in asyncio.as_completed(tasks):
                        x, y, tile_bytes = await task
                        processed_tiles += 1
                        if tile_bytes:
                            try:
                                data, _, _ = await asyncio.to_thread(_decode_tile, tile_bytes)
                                _write_tile_array(dst, data, x, y, min_x, min_y, tile_size)
                                downloaded_tiles += 1
                            except Exception as tile_exc:
                                logger.debug("单瓦片解码/写入跳过 (%s,%s): %s", x, y, tile_exc)
                                stats.network_errors += 1
                        await maybe_report("downloading")
                except BaseException:
                    # 取消或异常时：取消所有未完成的子任务并等待退出，避免泄漏协程或触碰已关闭 client
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise

    # 可选重采样：仅分辨率模式且开启开关。合并已完成，此处只改写写出文件，
    # 不改变已请求的瓦片数与配额（配额按原始瓦片数结算）。
    resampled = False
    if resample_to_target and not is_zoom_mode and downloaded_tiles > 0:
        target_planar_res = resolution_m / math.cos(math.radians(center_lat))
        resampled = await asyncio.to_thread(
            resample_geotiff_to_resolution,
            output_path,
            target_resolution=target_planar_res,
            keep_bounds=True,
        )
        if resampled:
            # 重采样后像元尺寸变化，回读最终栅格尺寸供上层状态展示；
            # tile_count / downloaded_tiles 保持原始值，配额不受影响。
            try:
                with rasterio.open(output_path) as final_ds:
                    width, height = final_ds.width, final_ds.height
            except Exception:
                pass  # 回读失败不影响已写出的文件

    return {
        "zoom": zoom,
        "min_x": min_x,
        "max_x": max_x,
        "min_y": min_y,
        "max_y": max_y,
        "width": width,
        "height": height,
        "tile_count": tile_count,
        "processed_tiles": processed_tiles,
        "downloaded_tiles": downloaded_tiles,
        "failed_tiles": stats.failed_tiles,
        "http_error_counts": dict(stats.status_counts),
        "network_errors": stats.network_errors,
        "upstream_message": stats.last_upstream_message,
        "resampled": resampled,
        "output_path": output_path,
    }


def _normalize_bbox_4326(
    bbox: Tuple[float, float, float, float]
) -> Tuple[float, float, float, float]:
    if len(bbox) != 4:
        raise ValueError("bbox must be (min_lon, min_lat, max_lon, max_lat)")
    min_lon, min_lat, max_lon, max_lat = bbox
    if min_lon > max_lon:
        min_lon, max_lon = max_lon, min_lon
    if min_lat > max_lat:
        min_lat, max_lat = max_lat, min_lat
    return min_lon, min_lat, max_lon, max_lat


def _lonlat_to_tile_xy(lon: float, lat: float, zoom: int) -> Tuple[int, int]:
    lat = _clamp(lat, -MAX_LATITUDE, MAX_LATITUDE)
    n = 2**zoom
    x = (lon + 180.0) / 360.0 * n
    lat_rad = math.radians(lat)
    y = (1.0 - math.log(math.tan(lat_rad) + (1 / math.cos(lat_rad))) / math.pi) / 2.0 * n
    tile_x = _clamp_int(int(math.floor(x)), 0, n - 1)
    tile_y = _clamp_int(int(math.floor(y)), 0, n - 1)
    return tile_x, tile_y


def _decode_tile(tile_bytes: bytes) -> Tuple[np.ndarray, int, str]:
    """Decode tile bytes and apply colormap for indexed color images.

    Args:
        tile_bytes: Raw tile image bytes

    Returns:
        Tuple of (data array, band_count, dtype_string)
        - For indexed color PNG: converts to RGB (3 bands)
        - For grayscale: returns as-is (1 band)
        - For RGB/RGBA: returns as-is

    核心逻辑：单波段瓦片先尝试读取调色板，有则展开为 RGB；没有调色板按灰度保留，
    由 `_write_tile_array` 复制成 3 波段写出。

    ⚠️ `dataset.colormap(1)` 在无调色板时**抛 ValueError（NULL color table）**，
    不是返回 None——未捕获会让任何单波段（灰度）瓦片直接终止整个下载任务
    （种子瓦片在 try 之外，批量瓦片只捕获 CancelledError）。故此处必须显式兜住。
    """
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


def _write_tile_array(
    dst: rasterio.DatasetWriter,
    data: np.ndarray,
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
    # 处理2D灰度图 → 3D RGB (复制灰度到三个波段)
    if data.ndim == 2:
        # Grayscale (H, W) → RGB (3, H, W) by replicating
        gray = data
        data = np.stack([gray, gray, gray], axis=0)
        logger.debug("Converted 2D grayscale to 3D RGB")

    # 处理1波段数据(真正的灰度或已处理的索引颜色)
    # 注意: 索引颜色PNG应该在_decode_tile()中已转换为3波段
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


def _iter_batches(items: List[Tuple[int, int]], batch_size: int) -> Iterable[List[Tuple[int, int]]]:
    for start in range(0, len(items), batch_size):
        yield items[start : start + batch_size]


async def _fetch_tile_for_coords(
    client: httpx.AsyncClient,
    tile_url_template: str,
    zoom: int,
    x: int,
    y: int,
    semaphore: asyncio.Semaphore,
    retries: int,
    timeout: float,
    stats: TileFetchStats | None = None,
) -> Tuple[int, int, bytes | None]:
    url = render_tile_url(tile_url_template, zoom, x, y)
    content = await _fetch_tile_bytes(client, url, semaphore, retries, timeout, stats=stats)
    return x, y, content


async def _fetch_tile_bytes(
    client: httpx.AsyncClient,
    url: str,
    semaphore: asyncio.Semaphore,
    retries: int,
    timeout: float,
    stats: TileFetchStats | None = None,
) -> bytes | None:
    safe_url = _redact_url_for_log(url)
    last_status: Optional[int] = None
    last_msg = ""
    saw_network_error = False

    for attempt in range(retries):
        try:
            async with semaphore:
                # 完整浏览器特征头（本面需 httpx 解压响应体 → 不广告 br/zstd，
                # 见 core/http_headers.build_browser_headers_no_br 注释）
                # + 白名单防盗链 Referer（非白名单源不附加）
                headers = build_browser_headers_no_br()
                referer_headers = referer_headers_for(url)
                if referer_headers:
                    headers.update(referer_headers)
                MAX_TILE_BYTES = 8 * 1024 * 1024
                if hasattr(client, "stream"):
                    async with client.stream(
                        "GET",
                        url,
                        timeout=timeout,
                        headers=headers,
                    ) as response:
                        if response.status_code == 200:
                            buf = bytearray()
                            too_large = False
                            async for chunk in response.aiter_bytes():
                                buf.extend(chunk)
                                if len(buf) > MAX_TILE_BYTES:
                                    too_large = True
                                    break
                            if too_large:
                                if stats is not None:
                                    stats.network_errors += 1
                                return None
                            if buf:
                                return bytes(buf)
                            if stats is not None:
                                stats.empty_tiles += 1
                            return None
                        if response.status_code == 204:
                            if stats is not None:
                                stats.empty_tiles += 1
                            return None
                        if response.status_code == 404:
                            if stats is not None:
                                stats.record_status(404)
                            return None
                        err_body = bytearray()
                        async for chunk in response.aiter_bytes():
                            rem = 4096 - len(err_body)
                            if rem <= 0:
                                break
                            err_body.extend(chunk[:rem])
                        last_status = response.status_code
                        last_msg = _extract_safe_upstream_message(
                            httpx.Response(response.status_code, content=bytes(err_body), headers=response.headers)
                        )
                        if response.status_code in NON_RETRYABLE_STATUS_CODES:
                            # 401/403/418 为鉴权/权限/WAF 策略拦截，重试无意义，直接放弃
                            logger.warning(
                                "Tile download rejected (%s) attempt %s/%s: %s",
                                response.status_code,
                                attempt + 1,
                                retries,
                                safe_url,
                            )
                            if stats is not None:
                                stats.record_status(response.status_code, last_msg)
                            return None
                        logger.warning(
                            "Tile download failed (%s) attempt %s/%s: %s",
                            response.status_code,
                            attempt + 1,
                            retries,
                            safe_url,
                        )
                else:
                    response = await client.get(url, timeout=timeout, headers=headers)
                    if response.status_code == 200:
                        content = response.content
                        if len(content) > MAX_TILE_BYTES:
                            if stats is not None:
                                stats.network_errors += 1
                            return None
                        if content:
                            return content
                        if stats is not None:
                            stats.empty_tiles += 1
                        return None
                    if response.status_code == 204:
                        if stats is not None:
                            stats.empty_tiles += 1
                        return None
                    if response.status_code == 404:
                        if stats is not None:
                            stats.record_status(404)
                        return None
                    last_status = response.status_code
                    last_msg = _extract_safe_upstream_message(response)
                    if response.status_code in NON_RETRYABLE_STATUS_CODES:
                        logger.warning(
                            "Tile download rejected (%s) attempt %s/%s: %s",
                            response.status_code,
                            attempt + 1,
                            retries,
                            safe_url,
                        )
                        if stats is not None:
                            stats.record_status(response.status_code, last_msg)
                        return None
                    logger.warning(
                        "Tile download failed (%s) attempt %s/%s: %s",
                        response.status_code,
                        attempt + 1,
                        retries,
                        safe_url,
                    )
        except httpx.RequestError:
            saw_network_error = True
            logger.warning("Tile download error attempt %s/%s: %s", attempt + 1, retries, safe_url)

        if attempt < retries - 1:
            await asyncio.sleep(0.25 * (2**attempt))

    if stats is not None:
        if last_status is not None:
            stats.record_status(last_status, last_msg)
        elif saw_network_error:
            stats.record_network_error()

    return None


def render_tile_url(template: str, zoom: int, x: int, y: int) -> str:
    """使用纯字面量替换瓦片坐标占位符，避免 str.format() 的 KeyError 或格式说明符注入。"""
    return (
        template.replace("{z}", str(zoom))
        .replace("{x}", str(x))
        .replace("{y}", str(y))
    )


def _clamp(value: float, min_value: float, max_value: float) -> float:
    return max(min_value, min(value, max_value))


def _clamp_int(value: int, min_value: int, max_value: int) -> int:
    return max(min_value, min(value, max_value))


def clip_geotiff_to_bbox(
    input_path: str,
    bbox_4326: Tuple[float, float, float, float],
    output_path: str | None = None,
) -> str:
    """将 GeoTIFF 裁剪到精确的 WGS84 范围。

    Args:
        input_path: 源 GeoTIFF 路径（EPSG:3857）
        bbox_4326: 精确裁剪范围 (min_lon, min_lat, max_lon, max_lat)
        output_path: 输出路径，None 则覆盖原文件

    Returns:
        裁剪后的文件路径
    """
    import os
    from rasterio.windows import from_bounds as window_from_bounds

    min_lon, min_lat, max_lon, max_lat = _normalize_bbox_4326(bbox_4326)

    # WGS84 → EPSG:3857（钳制纬度防止 ±90° math.log(0)）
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

    # 保证顺序正确
    clip_left = min(min_x_3857, max_x_3857)
    clip_right = max(min_x_3857, max_x_3857)
    clip_bottom = min(min_y_3857, max_y_3857)
    clip_top = max(min_y_3857, max_y_3857)

    should_replace = output_path is None
    if output_path is None:
        output_path = input_path + ".clip.tif"

    with rasterio.open(input_path) as src:
        # 计算精确裁剪窗口
        window = window_from_bounds(
            clip_left, clip_bottom, clip_right, clip_top,
            transform=src.transform,
        )

        # 取整并限制在源数据范围内
        col_off = max(0, int(math.floor(window.col_off)))
        row_off = max(0, int(math.floor(window.row_off)))
        col_end = min(src.width, int(math.ceil(window.col_off + window.width)))
        row_end = min(src.height, int(math.ceil(window.row_off + window.height)))

        win_width = col_end - col_off
        win_height = row_end - row_off

        if win_width <= 0 or win_height <= 0:
            logger.warning("裁剪窗口为空，跳过裁剪")
            return input_path

        clipped_window = rasterio.windows.Window(col_off, row_off, win_width, win_height)
        # 计算裁剪后的仿射变换
        new_transform = rasterio.windows.transform(clipped_window, src.transform)

        profile = src.profile.copy()
        profile.update(
            width=win_width,
            height=win_height,
            transform=new_transform,
            BIGTIFF="IF_SAFER",
        )

        # 按行条带分窗流式裁剪，避免大图整幅读入内存
        strip_height = 512
        try:
            with rasterio.open(output_path, "w", **profile) as dst:
                for local_row in range(0, win_height, strip_height):
                    chunk_h = min(strip_height, win_height - local_row)
                    src_win = rasterio.windows.Window(col_off, row_off + local_row, win_width, chunk_h)
                    dst_win = rasterio.windows.Window(0, local_row, win_width, chunk_h)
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
        min_lon, min_lat, max_lon, max_lat, output_path,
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
    """将 GeoTIFF 按目标像元分辨率重采样，地理范围保持不变。

    典型场景：请求的瓦片层级分辨率更精细（如 3.7m/px），用户目标较粗（如 5m/px），
    此时按目标分辨率降采样到 5m/px，像素变大、图像变小，地理范围不变。

    Args:
        input_path: 源 GeoTIFF 路径（原地覆盖）。
        target_resolution: 目标像元分辨率，单位与源 CRS 一致（EPSG:3857 为米/像素）。
        keep_bounds: 是否保持原始地理范围（True 时按原 bounds 反推输出宽高）。

    Returns:
        True 表示已重采样写出；False 表示目标更精细或等价（放大无意义），跳过。

    核心逻辑：
        目标分辨率数值 <= 源分辨率数值（目标更精细或相等）→ 跳过；
        否则按 bounds 与目标分辨率计算新宽高，用 reproject + bilinear 写出临时
        文件后原子替换。band 数、dtype、CRS、压缩方式全部沿用源 profile。
    """
    import os
    from rasterio.warp import reproject, Resampling

    if target_resolution <= 0:
        raise ValueError("target_resolution must be positive")

    with rasterio.open(input_path) as src:
        src_res = abs(src.transform.a)
        old_width, old_height = src.width, src.height
        # 目标更精细（数值更小）或相等 → 上采样/等价，无意义，跳过
        if target_resolution <= src_res:
            logger.info(
                "目标分辨率 %.4f 不粗于源分辨率 %.4f，跳过重采样",
                target_resolution, src_res,
            )
            return False

        bounds = src.bounds
        if keep_bounds:
            new_width = max(1, int(math.ceil((bounds.right - bounds.left) / target_resolution)))
            new_height = max(1, int(math.ceil((bounds.top - bounds.bottom) / target_resolution)))
            new_transform = Affine(
                target_resolution, 0.0, bounds.left,
                0.0, -target_resolution, bounds.top,
            )
        else:
            new_width = max(1, int(round(old_width * src_res / target_resolution)))
            new_height = max(1, int(round(old_height * src_res / target_resolution)))
            new_transform = Affine(
                target_resolution, 0.0, bounds.left,
                0.0, -target_resolution, bounds.top,
            )

        profile = src.profile.copy()
        profile.update(
            width=new_width,
            height=new_height,
            transform=new_transform,
        )
        # reproject 需要显式的 dtype/count/crs，profile 已包含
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
        src_res, target_resolution, old_width, old_height, new_width, new_height,
    )
    return True
