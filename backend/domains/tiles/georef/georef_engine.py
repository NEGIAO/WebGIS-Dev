# -*- coding: utf-8 -*-
"""GeoTIFF ↔ PNG 坐标往返的核心算法（不扣配额、不碰任务库）。

功能：
    - `plan_export()`：按框选范围自动选瓦片层级与导出像素尺寸；
    - `export_png()`：复用下载域的瓦片拼装 → 精确裁剪 → 降采样到 API 友好尺寸，
      写出内嵌 georef tEXt 的 PNG，并生成 sidecar 元数据；
    - `restore_geotiff()`：把编辑后的 PNG/JPEG 按同一地理范围无损写回 GeoTIFF。

核心数学（与文章一致）：
    范围守衡是回注成立的充要条件。还原时分辨率必须由「范围 ÷ 实际像素数」现算：
        sx = width_m / W_actual,  sy = height_m / H_actual
    绝不照抄源分辨率；回注过程不做任何重采样，只写 IFD 元数据。
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import logging
import math
import os
import tempfile
import zlib
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence, Tuple

import httpx
import numpy as np
import rasterio
from PIL import Image, ImageOps, PngImagePlugin
from rasterio.enums import Resampling
from rasterio.io import MemoryFile
from rasterio.warp import reproject, transform_bounds
from rasterio.transform import Affine

from core.log_sanitizer import sanitize_log_text
from ..download.tile_engine import (
    _DOWNLOAD_ALLOW_PRIVATE_HOSTS,
    INITIAL_RESOLUTION,
    MAX_LATITUDE,
    MAX_ZOOM,
    TileDownloadUpstreamError,
    TileFetchStats,
    _fetch_tile_bytes,
    bbox4326_to_tile_range,
    build_geotiff_from_tiles,
    resolution_to_zoom,
)
from ..download.tile_postprocess import clip_geotiff_to_bbox
from ..infra.http_headers import BROWSER_USER_AGENT
from ..infra.net_guard import build_ssrf_safe_transport
from .metadata import GeorefMetadata, metadata_to_json
from .upstream_errors import (
    GeorefTileUpstreamError,
    HARD_BLOCK_STATUS_CODES as _HARD_BLOCK_STATUS_CODES,
    classify_upstream_failure as _classify_upstream_failure,
    sample_probe_coords as _sample_probe_coords,
)

logger = logging.getLogger(__name__)

# 导出上限：既不让瓦片请求失控，也保证 PNG 适合作为多模态模型输入
DEFAULT_MAX_EDGE = 1024
MAX_EXPORT_TILES = 256
MIN_EXPORT_EDGE = 256
# 当高缩放层级返回 404 或「无影像」占位瓦片时，最多向下回退探测的层级数
MAX_ZOOM_FALLBACK_STEPS = 5
# 还原端可接受的编辑图上限（防止恶意超大图耗尽内存）
MAX_IMAGE_EDGE = 8192
# 显式锁定 Pillow 解压炸弹像素上限与业务上限对齐（8192×8192 = 67,108,864），收紧默认 89.5M 阈值
MAX_IMAGE_PIXELS = MAX_IMAGE_EDGE * MAX_IMAGE_EDGE
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
# 上游瓦片探测单瓦片边长上限（常规瓦片 256/512px，阻断解码前内存放大）
MAX_PROBE_TILE_EDGE = 4096
# 显式限定 Pillow 解码器白名单：上传回注仅允许 PNG/JPEG/WEBP，瓦片探测额外兼容 GIF 底图
ALLOWED_PIL_FORMATS: Tuple[str, ...] = ("PNG", "JPEG", "WEBP")
PROBE_TILE_PIL_FORMATS: Tuple[str, ...] = ("PNG", "JPEG", "WEBP", "GIF")
# 宽高比偏差超过该阈值时，提示用户模型可能加了边框或裁切
ASPECT_WARN_RATIO = 0.02
# 已知「一定不带透明信息」的 PIL 模式；不在此集合内一律按「有透明」保守处理
_KNOWN_OPAQUE_MODES = frozenset({
    "1", "L", "I", "I;16", "I;16B", "I;16L", "F",
    "RGB", "CMYK", "YCbCr", "LAB", "HSV", "P",
})
# 与 router._ALLOWED_IMAGE_TYPES 保持一致的上传格式提示（router 允许 webp）
_UNSUPPORTED_IMAGE_MSG = "无法解析上传图片（仅支持 PNG / JPEG / WebP）"
# 图片结构完整但数据流被截断时的提示：与「格式不支持」严格区分，避免误导用户换格式重试。
# 只给结论与动作，块级细节（哪个块缺多少字节）走服务端日志，不随响应回显。
_TRUNCATED_IMAGE_MSG = "上传的图片不完整，请检查后重新上传"

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_IEND = b"\x00\x00\x00\x00IEND\xaeB`\x82"


def _inspect_png_truncation(image_bytes: bytes) -> Tuple[bool, Optional[bytes], str]:
    """检查 PNG 的块流是否被截断，并在「仅缺 IEND」时给出无损修复后的字节。

    背景：AI 生图平台与浏览器下载都可能留下「块流写到一半就断」的 PNG。浏览器解码器
    容错，用户看到的是正常图片；PIL 严格校验，会在 `ImageFile.load()` 抛
    `OSError: image file is truncated`，进而被上层笼统地报成「无法解析上传图片
    （仅支持 PNG / JPEG / WebP）」——用户换格式重试也不会好。

    两类截断必须区别对待：
        1. 所有块完整、仅缺结尾 IEND 标记 —— 像素数据齐全，补一个 IEND 即可无损解码；
        2. 某个块声明的长度超过文件剩余字节 —— 真实数据缺失，不能靠补齐掩盖，
           必须明确拒绝，否则会写出一张「上半部正常、下半部填零」的错位 GeoTIFF。

    Args:
        image_bytes: 上传的原始字节。

    Returns:
        (是否被截断, 修复后的字节或 None, 人读的细节描述)。
    """
    if not image_bytes.startswith(_PNG_SIGNATURE):
        # 非 PNG 交给 PIL 判定格式，这里不表态
        return False, None, ""

    total = len(image_bytes)
    pos = len(_PNG_SIGNATURE)
    index = 0
    has_header = False
    has_image_data = False
    while pos < total:
        index += 1
        if pos + 8 > total:
            # 连块头都不完整：尾部残留 <8 字节，说明写到一半断了
            return True, None, f"第 {index} 个数据块头部不完整（剩余 {total - pos} 字节）"
        length = int.from_bytes(image_bytes[pos:pos + 4], "big")
        chunk_type = image_bytes[pos + 4:pos + 8]
        data_start = pos + 8
        data_end = data_start + length
        if data_end + 4 > total:
            # 声明长度超出剩余字节：真实数据缺失，不可修复
            declared = length
            available = max(0, total - data_start)
            readable = chunk_type.decode("latin-1", "replace")
            return (
                True,
                None,
                f"数据块 {readable} 声明 {declared} 字节，实际仅 {available} 字节",
            )
        pos = data_end + 4  # 跳过 CRC
        if chunk_type == b"IHDR":
            has_header = True
        elif chunk_type == b"IDAT":
            has_image_data = has_image_data or length > 0
        if chunk_type == b"IEND":
            return False, None, ""

    # 头部后直接结束也恰好位于块边界，但没有像素数据，不能当作仅缺结束标记。
    if not has_header or not has_image_data:
        return True, None, "PNG 在图像头部或像素数据完整写入前结束"
    # 已有头部和像素块，仅补结束标记；像素流完整性由后续有界解压校验。
    return True, image_bytes + _PNG_IEND, "块流完整但缺少 IEND 结束标记"


def _validate_png_pixel_stream(image_bytes: bytes) -> None:
    """在尺寸门禁之后有界校验 PNG 像素流，拒绝 Pillow 会静默补零的不完整扫描行。

    按 IHDR 颜色类型/位深及 Adam7 七轮计算包含滤波字节的精确长度；每次最多解压
    64 KiB，不保留完整像素副本。必须读到 zlib EOF 且总长度匹配，才允许后续回注。
    非 PNG 不参与此校验；调用方必须先执行 MAX_IMAGE_EDGE 检查。
    """
    if not image_bytes.startswith(_PNG_SIGNATURE):
        return
    if image_bytes[8:16] != b"\x00\x00\x00\rIHDR":
        raise ValueError(_UNSUPPORTED_IMAGE_MSG)
    header = image_bytes[16:29]
    width = int.from_bytes(header[:4], "big")
    height = int.from_bytes(header[4:8], "big")
    depth, color_type, compression, filtering, interlace = header[8:13]
    color_modes = {
        0: (1, (1, 2, 4, 8, 16)),
        2: (3, (8, 16)),
        3: (1, (1, 2, 4, 8)),
        4: (2, (8, 16)),
        6: (4, (8, 16)),
    }
    mode = color_modes.get(color_type)
    if (
        mode is None or depth not in mode[1] or compression != 0
        or filtering != 0 or interlace not in (0, 1)
    ):
        raise ValueError(_UNSUPPORTED_IMAGE_MSG)
    bits_per_pixel = mode[0] * depth
    passes = (
        ((0, 0, 1, 1),) if interlace == 0 else (
            (0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
            (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2),
        )
    )
    expected = 0
    for start_x, start_y, step_x, step_y in passes:
        pass_width = max(0, (width - start_x + step_x - 1) // step_x)
        pass_height = max(0, (height - start_y + step_y - 1) // step_y)
        if pass_width and pass_height:
            expected += pass_height * (1 + (pass_width * bits_per_pixel + 7) // 8)

    decoder = zlib.decompressobj()
    produced = 0
    source = memoryview(image_bytes)
    pos = len(_PNG_SIGNATURE)
    try:
        while pos + 12 <= len(source):
            length = int.from_bytes(source[pos:pos + 4], "big")
            chunk_type = source[pos + 4:pos + 8]
            start, end = pos + 8, pos + 8 + length
            if chunk_type == b"IDAT" and not decoder.eof:
                for offset in range(start, end, 65536):
                    pending = source[offset:min(end, offset + 65536)]
                    while pending and not decoder.eof:
                        block = decoder.decompress(pending, min(65536, expected - produced + 1))
                        produced += len(block)
                        if produced > expected:
                            raise ValueError(_TRUNCATED_IMAGE_MSG)
                        pending = decoder.unconsumed_tail
            pos = end + 4
            if chunk_type == b"IEND":
                break
    except zlib.error as exc:
        logger.warning("回注 PNG 像素压缩流校验失败：%s", sanitize_log_text(exc))
        raise ValueError(_TRUNCATED_IMAGE_MSG) from exc
    if not decoder.eof or produced != expected:
        logger.warning(
            "回注 PNG 像素流长度不完整（预期=%d，实际=%d，结束=%s）",
            expected, produced, decoder.eof,
        )
        raise ValueError(_TRUNCATED_IMAGE_MSG)


ProgressCallback = Callable[[int, int, str], Optional[Awaitable[None]]]


def normalize_bbox_4326(bbox: Sequence[float]) -> Tuple[float, float, float, float]:
    """把 WGS84 bbox 规范成 (minLon, minLat, maxLon, maxLat) 并裁剪到合法纬度。

    Args:
        bbox: 4 个数值，顺序任意。

    Returns:
        排序裁剪后的四元组。

    核心逻辑：先排序再按 Web Mercator 可表达范围截断，避免反面范围导致瓦片数为 0。
    """

    if len(bbox) != 4:
        raise ValueError("bbox 必须包含 4 个数值")
    values = [float(value) for value in bbox]
    if not all(math.isfinite(value) for value in values):
        raise ValueError("bbox 含非有限数值")
    min_lon, max_lon = sorted((values[0], values[2]))
    min_lat, max_lat = sorted((values[1], values[3]))
    min_lon = max(-180.0, min(180.0, min_lon))
    max_lon = max(-180.0, min(180.0, max_lon))
    min_lat = max(-MAX_LATITUDE, min(MAX_LATITUDE, min_lat))
    max_lat = max(-MAX_LATITUDE, min(MAX_LATITUDE, max_lat))
    if max_lon - min_lon <= 0 or max_lat - min_lat <= 0:
        raise ValueError("bbox 面积为零")
    return min_lon, min_lat, max_lon, max_lat


def plan_export(
    bbox: Sequence[float],
    max_edge: int = DEFAULT_MAX_EDGE,
    max_zoom: Optional[int] = None,
) -> Dict[str, Any]:
    """规划导出层级与输出尺寸（estimate 与 export 共用，避免预览漂移）。

    Args:
        bbox: WGS84 范围。
        max_edge: PNG 长边上限像素。UI 三档为 1024（标准）/ 1536（高清）/ 2048（超清）；
            512 仅保留 API 兼容，不再在 UI 暴露。
        max_zoom: 可选底图最大有效缩放层级（1..22），避免对仅支持 z18 的底图请求 z20/z21。

    Returns:
        含 zoom / tile_count / out_w / out_h / 3857 幅面等字段的字典。

    核心逻辑：
        1. 目标分辨率 = 地面长边 / max_edge；
        2. `resolution_to_zoom` 用 ceil 选「不劣于目标」的层级——**高档位必须真正请求更精细的瓦片**；
        3. 若提供 `max_zoom`，将层级封顶至 `min(zoom, max_zoom)`；
        4. 若该层级瓦片数超过 256，直接报错要求缩小框选范围，**不静默降级到低清层级**；
        5. 输出长边取 min(max_edge, 裁剪后原生长边)，因 z 由 ceil 选出，原生长边已 ≥ max_edge；
        6. 幅面过小（< MIN_EXPORT_EDGE）直接报错。
    """

    if max_edge not in (512, 1024, 1536, 2048):
        raise ValueError("max_edge 只能是 512 / 1024 / 1536 / 2048")
    if max_zoom is not None and not (1 <= int(max_zoom) <= MAX_ZOOM):
        raise ValueError(f"max_zoom 必须在 1~{MAX_ZOOM} 之间")

    bbox4326 = normalize_bbox_4326(bbox)
    center_lat = (bbox4326[1] + bbox4326[3]) / 2.0
    left, bottom, right, top = transform_bounds(
        "EPSG:4326", "EPSG:3857", *bbox4326, densify_pts=21,
    )
    width_m = right - left
    height_m = top - bottom
    if width_m <= 0 or height_m <= 0:
        raise ValueError("bbox 在 EPSG:3857 下幅面无效")

    # resolution_to_zoom 的入参是「地面分辨率」（3857 米 × cos(lat) ÷ 像素），
    # 不能直接用 3857 平面幅面——否则高档位会少请求一层瓦片，实际输出达不到所选档位。
    target_res = max(width_m, height_m) * math.cos(math.radians(center_lat)) / float(max_edge)
    zoom = resolution_to_zoom(target_res, center_lat)
    if max_zoom is not None:
        zoom = min(zoom, int(max_zoom))

    min_x, max_x, min_y, max_y = bbox4326_to_tile_range(bbox4326, zoom)
    tile_count = (max_x - min_x + 1) * (max_y - min_y + 1)
    if tile_count > MAX_EXPORT_TILES:
        raise ValueError(
            f"该范围在 {max_edge}px 档需要 {tile_count} 片瓦片，超过 {MAX_EXPORT_TILES} 片上限；"
            "请缩小框选范围后重试（不会自动降级为低清瓦片）"
        )

    planar_res = INITIAL_RESOLUTION / (2 ** zoom)
    native_long_px = max(width_m, height_m) / planar_res
    out_long = min(max_edge, native_long_px)
    out_w = max(1, int(round(out_long * width_m / max(width_m, height_m))))
    out_h = max(1, int(round(out_long * height_m / max(width_m, height_m))))
    if max(out_w, out_h) < MIN_EXPORT_EDGE:
        raise ValueError("框选范围过大，导出分辨率过低；请缩小范围后重试")

    return {
        "bbox_4326": list(bbox4326),
        "zoom": zoom,
        "tile_count": tile_count,
        "x0": left,
        "y0": top,
        "width_m": width_m,
        "height_m": height_m,
        "planar_resolution": planar_res,
        # 展示口径 = 最终 PNG 的地面分辨率（幅面 ÷ 输出像元数 × cos(lat)），
        # 与 export 返回的 info.resolution_m 保持一致；瓦片原生平面分辨率另存 planar_resolution。
        "resolution_m": (max(width_m, height_m) / out_long)
        * math.cos(math.radians(center_lat)),
        "native_long_px": native_long_px,
        "out_w": out_w,
        "out_h": out_h,
        "max_edge": max_edge,
    }


async def _probe_zoom_valid(
    client: httpx.AsyncClient,
    tile_url_template: str,
    bbox4326: Tuple[float, float, float, float],
    zoom: int,
    semaphore: asyncio.Semaphore,
    stats: Optional[TileFetchStats] = None,
) -> bool:
    """探测指定 zoom 是否存在有效影像（通过可选 stats 回传上游状态以区分封禁/超时/空瓦片）。"""

    min_x, max_x, min_y, max_y = bbox4326_to_tile_range(bbox4326, zoom)
    coords = _sample_probe_coords(min_x, max_x, min_y, max_y, zoom)
    step_stats = stats if stats is not None else TileFetchStats()
    results = await asyncio.gather(*(
        _fetch_tile_bytes(
            client,
            tile_url_template.replace("{z}", str(zoom)).replace("{x}", str(x)).replace("{y}", str(y)),
            semaphore,
            retries=2,
            timeout=20.0,
            stats=step_stats,
        )
        for x, y in coords
    ))
    valid_bytes = [content for content in results if content]
    if not valid_bytes:
        return False
    # 多片不同坐标的瓦片字节完全一致（SHA-256 相同）时，区分「静态占位图」与「合法纯色海面/雪地/沙漠瓦片」
    if len(valid_bytes) >= 2 and len({hashlib.sha256(b).digest() for b in valid_bytes}) == 1:
        try:
            with Image.open(io.BytesIO(valid_bytes[0]), formats=PROBE_TILE_PIL_FORMATS) as probe_img:
                if (
                    probe_img.width <= 0
                    or probe_img.height <= 0
                    or probe_img.width > MAX_PROBE_TILE_EDGE
                    or probe_img.height > MAX_PROBE_TILE_EDGE
                ):
                    return False
                mode = probe_img.mode
                if mode in ("RGBA", "LA"):
                    alpha_extrema = probe_img.getchannel("A").getextrema()
                    if isinstance(alpha_extrema, tuple) and len(alpha_extrema) == 2 and alpha_extrema[1] == 0:
                        return False
                elif mode == "P" and "transparency" in probe_img.info:
                    rgba_img = probe_img.convert("RGBA")
                    alpha_extrema = rgba_img.getchannel("A").getextrema()
                    if isinstance(alpha_extrema, tuple) and len(alpha_extrema) == 2 and alpha_extrema[1] == 0:
                        return False
                extrema = probe_img.getextrema()
                bands = extrema if isinstance(extrema, tuple) and extrema and isinstance(extrema[0], tuple) else (extrema,)
                is_solid_color = all(
                    isinstance(b, tuple) and len(b) == 2 and b[0] == b[1]
                    for b in bands
                )
                if is_solid_color:
                    return True
        except Exception:
            pass
        return False
    return True


async def _resolve_valid_zoom(
    tile_url_template: str,
    bbox4326: Tuple[float, float, float, float],
    planned_zoom: int,
    width_m: float,
    height_m: float,
    max_steps: int = MAX_ZOOM_FALLBACK_STEPS,
) -> int:
    """从计划层级向下探测首个有效瓦片层级；遇到拦截/网络失败立即短路返回结构化错误。"""

    total_stats = TileFetchStats()
    semaphore = asyncio.Semaphore(4)
    transport = build_ssrf_safe_transport(allow_private_hosts=_DOWNLOAD_ALLOW_PRIVATE_HOSTS)
    async with httpx.AsyncClient(
        headers={"User-Agent": BROWSER_USER_AGENT},
        timeout=httpx.Timeout(20.0, connect=10.0),
        follow_redirects=False,
        trust_env=_DOWNLOAD_ALLOW_PRIVATE_HOSTS,
        transport=transport,
    ) as client:
        for step in range(max_steps + 1):
            candidate_z = planned_zoom - step
            if candidate_z < 1:
                break
            if step > 0:
                planar_res = INITIAL_RESOLUTION / (2 ** candidate_z)
                if max(width_m, height_m) / planar_res < 64:
                    break
            step_stats = TileFetchStats()
            is_valid = await _probe_zoom_valid(
                client, tile_url_template, bbox4326, candidate_z, semaphore, step_stats,
            )
            if is_valid:
                if step > 0:
                    logger.warning(
                        "Georef 瓦片层级 z=%d 无有效影像（空响应或占位图），已自动回退至 z=%d",
                        planned_zoom,
                        candidate_z,
                    )
                return candidate_z
            total_stats.status_counts.update(step_stats.status_counts)
            total_stats.network_errors += step_stats.network_errors
            total_stats.empty_tiles += step_stats.empty_tiles
            if step_stats.last_upstream_message and not total_stats.last_upstream_message:
                total_stats.last_upstream_message = step_stats.last_upstream_message

            # 鉴权/风控硬拦截或整层网络不可达：回退更低层级也不会成功，直接短路报错
            has_hard_block = any(code in _HARD_BLOCK_STATUS_CODES for code in step_stats.status_counts)
            pure_network_failure = (
                step_stats.network_errors > 0
                and step_stats.empty_tiles == 0
                and not any(code == 404 for code in step_stats.status_counts)
            )
            if has_hard_block or pure_network_failure:
                raise _classify_upstream_failure(
                    tile_url_template,
                    step_stats.status_counts,
                    step_stats.network_errors,
                )
    raise _classify_upstream_failure(
        tile_url_template,
        total_stats.status_counts,
        total_stats.network_errors,
    )


def _compose_exported_png_sync(
    tif_path: str,
    bbox4326: Tuple[float, float, float, float],
    plan: Dict[str, Any],
    result: Dict[str, Any],
    planned_zoom: int,
    actual_zoom: int,
    basemap_name: str,
    exported_at: str,
) -> Dict[str, Any]:
    clip_geotiff_to_bbox(tif_path, bbox4326)

    with rasterio.open(tif_path) as src:
        native_w, native_h = src.width, src.height
        transform = src.transform
        crs_wkt = src.crs.wkt if src.crs else "EPSG:3857"
        left, bottom, right, top = (
            src.bounds.left, src.bounds.bottom, src.bounds.right, src.bounds.top,
        )
        # tile_engine 统一输出 3 波段；防御性处理 1/4 波段的异常瓦片源
        indexes = (1, 2, 3) if src.count >= 3 else (1, 1, 1)
        data = src.read(indexes=indexes)

    width_m = right - left
    height_m = top - bottom
    max_edge = int(plan["max_edge"])
    out_long = min(max_edge, max(native_w, native_h))
    out_w = max(1, int(round(out_long * width_m / max(width_m, height_m))))
    out_h = max(1, int(round(out_long * height_m / max(width_m, height_m))))

    if (out_w, out_h) != (native_w, native_h):
        # 降采样保持 bounds 不变：目标 transform 由实际幅面 / 目标像素数反推
        dst_transform = Affine(
            width_m / out_w, 0.0, left,
            0.0, -height_m / out_h, top,
        )
        resized = np.empty((3, out_h, out_w), dtype=np.uint8)
        reproject(
            source=data,
            destination=resized,
            src_transform=transform,
            src_crs=crs_wkt,
            dst_transform=dst_transform,
            dst_crs=crs_wkt,
            resampling=Resampling.lanczos,
        )
        data = resized

    metadata = GeorefMetadata(
        version=1,
        crs="EPSG:3857",
        crs_wkt=crs_wkt,
        x0=left,
        y0=top,
        width_m=width_m,
        height_m=height_m,
        out_w=out_w,
        out_h=out_h,
        bbox_4326=list(bbox4326),
        basemap_name=str(basemap_name or "")[:100],
        exported_at=str(exported_at or "")[:64],
    )
    metadata.validate_bounds()

    png_info = PngImagePlugin.PngInfo()
    png_info.add_text("georef", metadata_to_json(metadata))
    image = Image.fromarray(np.transpose(data, (1, 2, 0)).astype(np.uint8), "RGB")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True, pnginfo=png_info)

    info = {
        "zoom": int(result.get("zoom", actual_zoom)),
        "planned_zoom": planned_zoom,
        "tile_count": int(result.get("tile_count", plan["tile_count"])),
        "downloaded_tiles": int(result.get("downloaded_tiles", 0)),
        "out_w": out_w,
        "out_h": out_h,
        "native_w": native_w,
        "native_h": native_h,
        # 最终地面分辨率按实际幅面 / 实际像素数现算
        "resolution_m": (width_m / out_w)
        * math.cos(math.radians((bbox4326[1] + bbox4326[3]) / 2.0)),
        "resampled": (out_w, out_h) != (native_w, native_h),
    }
    logger.info(
        "坐标 PNG 导出完成：z=%d | 瓦片=%d | %dx%d → %dx%d | 范围=%.4f x %.4f",
        info["zoom"], info["tile_count"], native_w, native_h, out_w, out_h,
        width_m, height_m,
    )
    return {"png_bytes": buffer.getvalue(), "metadata": metadata, "info": info}


async def export_png(
    tile_url_template: str,
    plan: Dict[str, Any],
    basemap_name: str = "",
    exported_at: str = "",
    progress_callback: Optional[ProgressCallback] = None,
) -> Dict[str, Any]:
    """按规划拼装瓦片并导出带内嵌坐标元数据的 RGB PNG。

    Args:
        tile_url_template: 含 {z}/{x}/{y} 的瓦片模板（路由层已做 SSRF 校验）。
        plan: `plan_export()` 的输出。
        basemap_name: 写入 sidecar 的底图显示名（不写 URL，避免泄露 token）。
        exported_at: ISO 时间字符串。
        progress_callback: 可选 (done, total, phase) 进度回调。

    Returns:
        `{png_bytes, metadata, info}`；png_bytes 为可直接下载的 PNG 字节。

    核心逻辑：
        zoom 模式拼装 → 精确裁剪到 bbox → 仅在需要时 lanczos 降采样 → Pillow 写 PNG；
        坐标从**裁剪后**栅格的 transform 现算，sidecar 与 tEXt 完全一致。
    """

    bbox4326 = tuple(plan["bbox_4326"])
    planned_zoom = int(plan["zoom"])
    actual_zoom = await _resolve_valid_zoom(
        tile_url_template,
        bbox4326,
        planned_zoom,
        float(plan["width_m"]),
        float(plan["height_m"]),
    )
    with tempfile.TemporaryDirectory(prefix="webgis-georef-") as tmp_dir:
        tif_path = os.path.join(tmp_dir, "mosaic.tif")
        try:
            result = await build_geotiff_from_tiles(
                tile_url_template,
                bbox4326,
                float(plan["resolution_m"]),
                tif_path,
                zoom=actual_zoom,
                timeout=40.0,
                resample_to_target=False,
                progress_callback=progress_callback,
                progress_step=5,
            )
        except TileDownloadUpstreamError as exc:
            raise _classify_upstream_failure(
                tile_url_template,
                exc.status_counts,
                exc.network_errors,
            ) from exc
        if int(result.get("downloaded_tiles", 0)) <= 0:
            raise _classify_upstream_failure(tile_url_template, {}, 0)

        return await asyncio.to_thread(
            _compose_exported_png_sync,
            tif_path,
            bbox4326,
            plan,
            result,
            planned_zoom,
            actual_zoom,
            basemap_name,
            exported_at,
        )


def _transparency_state(*images: Image.Image) -> Tuple[bool, bool]:
    """保守判定图片是否带透明信息。

    Args:
        images: 待检查的 PIL 图像（原图与 EXIF 归一化后的副本）。

    Returns:
        `(has_alpha, unverified)`：`has_alpha` 表示必须走 RGBA 分支；
        `unverified` 表示透明信息无法通过解码后的 alpha 确认（未知模式）。

    判定口径（任一命中即按「有透明」处理，宁可多写一个 alpha 波段也不静默丢透明）：
        - 波段名含 A/a：RGBA / LA / PA / RGBa / La（预乘模式的 alpha 波段是小写 a）；
        - `info["transparency"]`：PNG tRNS 透明色与调色板透明（P / L / RGB 都会出现），
          Pillow 在 `convert("RGBA")` 时会应用它，因此 alpha 数组可信；
        - 模式不在 `_KNOWN_OPAQUE_MODES` 内：无法确认，按「有透明」处理并保留 4 波段。
    """

    has_alpha = False
    unverified = False
    for image in images:
        if any(str(band).upper() == "A" for band in image.getbands()):
            has_alpha = True
        elif image.info.get("transparency") is not None:
            has_alpha = True
        elif image.mode not in _KNOWN_OPAQUE_MODES:
            has_alpha = True
            unverified = True
    return has_alpha, unverified


def restore_geotiff(image_bytes: bytes, metadata: GeorefMetadata) -> Dict[str, Any]:
    """把任意编辑后的 PNG/JPEG/WebP 按元数据范围无损写回 GeoTIFF。

    Args:
        image_bytes: 用户上传的 PNG/JPEG/WebP 原始字节。
        metadata: 已通过校验的坐标元数据。

    Returns:
        `{tif_bytes, width, height, aspect_warning, alpha_preserved, ...}`；
        tif_bytes 可直接下载。

    核心逻辑：
        PIL 解码为 RGB/RGBA（EXIF 方向已归一化）→ 分辨率由范围 ÷ 实际像素数现算 →
        rasterio 只写 GeoTIFF 标签不做重采样 → 回读断言四角偏差为 0。

    透明背景：
        AI 生图平台常输出「透明底 PNG」。旧实现把 alpha 直接合成到白底，
        回注后透明背景变成白色实心块，再导入系统就是一块白斑。
        现在改为：只要 alpha 通道存在且**确有**非不透明像元，就写 4 波段 RGBA
        （`ALPHA=YES` → 第 4 波段登记为 ColorInterp.alpha，`ExtraSamples` 非预乘）。
        不额外写 GDAL 内部 mask：GTiff 的内部 mask 会被压成 1 bit，
        半透明边缘会二值化成 0/255，而 alpha 波段能保住 0~255 的真实不透明度；
        OpenLayers 的 GeoTIFFSource 在「4 波段 + 无 mask」时把第 4 波段当 RGBA 的 A
        直接上传纹理，`WebGLTileLayer` 默认 style 就会按它合成 ——
        于是「处理完毕后透明值仍然是透明值」，且软边缘不被削平。
        alpha 全为 255（即不透明）时不写第 4 波段，避免给普通照片白付 25% 体积。
    """

    alpha_preserved = False
    transparent_ratio = 0.0

    # 结构预检：PNG 块流被截断时 PIL 只会抛「image file is truncated」，
    # 上层若不识别就会笼统报成「格式不支持」。这里先判死因——
    # 仅缺 IEND 可无损补齐；真实数据缺失必须明确拒绝，不能写半张图。
    truncated, repaired_bytes, truncation_detail = _inspect_png_truncation(image_bytes)
    if truncated and repaired_bytes is None:
        # 块级细节只进日志：响应里只给「不完整 + 重新上传」，避免把内部解析细节回显给用户
        logger.warning(
            "回注图片被截断（%d 字节）：%s", len(image_bytes), sanitize_log_text(truncation_detail),
        )
        raise ValueError(_TRUNCATED_IMAGE_MSG)
    if repaired_bytes is not None:
        logger.warning(
            "回注图片缺少 IEND 结束标记（%d 字节），已无损补齐后解码", len(image_bytes),
        )
        image_bytes = repaired_bytes

    try:
        opened = Image.open(io.BytesIO(image_bytes), formats=ALLOWED_PIL_FORMATS)
    except (MemoryError, KeyboardInterrupt):
        raise
    except Image.DecompressionBombError as exc:
        raise ValueError(
            f"上传图片超过 {MAX_IMAGE_EDGE}px 上限（像素量过大），请先缩小后再回注"
        ) from exc
    except Exception as exc:
        logger.exception("回注图片解析失败（%d 字节）", len(image_bytes))
        raise ValueError(_UNSUPPORTED_IMAGE_MSG) from exc

    with opened:
        # 尺寸校验必须发生在解码之前：Image.open 只读文件头，此时像素尚未进内存，
        # 若等解码成 ndarray 再判上限，超大图会先把内存打爆再报错。
        src_width, src_height = opened.size
        if src_width <= 0 or src_height <= 0:
            raise ValueError("上传图片尺寸无效")
        if src_width > MAX_IMAGE_EDGE or src_height > MAX_IMAGE_EDGE:
            raise ValueError(
                f"上传图片 {src_width}x{src_height} 超过 {MAX_IMAGE_EDGE}px 上限，"
                "请先缩小后再回注"
            )
        _validate_png_pixel_stream(image_bytes)
        try:
            image = ImageOps.exif_transpose(opened)
            has_alpha, unverified = _transparency_state(opened, image)
            if has_alpha:
                rgba = image.convert("RGBA")
                width, height = rgba.size
                array = np.asarray(rgba, dtype=np.uint8)
                alpha = array[..., 3]
                # 「确有透明」才值得保留：全 255 的 alpha 等价于不透明，
                # 写成 RGBA 只是白白多出一个波段；unverified 时无法确认，保守保留。
                alpha_preserved = unverified or bool((alpha < 255).any())
                if alpha_preserved:
                    transparent_ratio = float((alpha == 0).sum()) / float(alpha.size)
                else:
                    # 全不透明：丢掉 alpha 通道，按普通 RGB 写，避免多出一个全 255 波段
                    array = array[..., :3].copy()
            else:
                image = image.convert("RGB")
                width, height = image.size
                array = np.asarray(image, dtype=np.uint8)
        except (MemoryError, KeyboardInterrupt):
            # 内存耗尽/中断不能被降级成「图片无法解析」这种业务错误
            raise
        except Exception as exc:
            # 结构预检通过但像素流仍不完整（zlib 提前结束等）：同属「文件被截断」，
            # 不能报成格式不支持，否则用户会一直换格式重试。
            if "truncated" in str(exc).lower():
                logger.warning(
                    "回注图片像素流不完整（%d 字节，模式=%s）：%s",
                    len(image_bytes), sanitize_log_text(opened.mode), sanitize_log_text(exc),
                )
                raise ValueError(_TRUNCATED_IMAGE_MSG) from exc
            logger.exception(
                "回注图片解码失败（%d 字节，模式=%s）", len(image_bytes), opened.mode,
            )
            raise ValueError(_UNSUPPORTED_IMAGE_MSG) from exc

    sx = metadata.width_m / width
    sy = metadata.height_m / height
    transform = Affine(
        sx, 0.0, metadata.x0,
        0.0, -sy, metadata.y0,
    )
    band_count = 4 if alpha_preserved else 3
    profile: Dict[str, Any] = {
        "driver": "GTiff",
        "width": width,
        "height": height,
        "count": band_count,
        "dtype": "uint8",
        "crs": metadata.crs_wkt or metadata.crs,
        "transform": transform,
        "compress": "LZW",
        "photometric": "RGB",
    }
    if alpha_preserved:
        # ALPHA=YES 让 GDAL 把第 4 波段登记为 alpha（ColorInterp.alpha），
        # 外部工具据此按不透明度合成，而不是把它当成第四条数据波段。
        profile["alpha"] = "yes"
    # 小图用条带存储；tiled 要求 16 的倍数且大图才有随机访问收益
    if width >= 256 and height >= 256:
        profile.update(tiled=True, blockxsize=256, blockysize=256)
    if width * height > 20_000_000:
        profile["BIGTIFF"] = "IF_SAFER"

    with MemoryFile() as mem:
        with mem.open(**profile) as dst:
            dst.write(np.transpose(array, (2, 0, 1)))
        tif_bytes = mem.read()

    # 几何自检：六参数是纯算术推导，任何非零偏差都意味着逻辑写错
    with MemoryFile(tif_bytes) as check_mem:
        with check_mem.open() as check_ds:
            actual = (
                check_ds.bounds.left, check_ds.bounds.bottom,
                check_ds.bounds.right, check_ds.bounds.top,
            )
            actual_band_count = check_ds.count
            actual_alpha_band = actual_band_count == 4 and check_ds.colorinterp[3].name == "alpha"
    expected = metadata.extent()
    drift = max(abs(a - b) for a, b in zip(actual, expected))
    if drift > 1e-6:
        raise RuntimeError(f"回注后范围校验失败，最大偏差 {drift:.9f}")
    if actual_band_count != band_count:
        raise RuntimeError(f"回注后波段数校验失败：期望 {band_count}，实际 {actual_band_count}")
    if alpha_preserved and not actual_alpha_band:
        raise RuntimeError("回注后第 4 波段未被登记为 alpha，透明背景会退化为实心块")

    expected_ratio = metadata.out_w / float(metadata.out_h)
    actual_ratio = width / float(height)
    aspect_warning = abs(actual_ratio / expected_ratio - 1.0) > ASPECT_WARN_RATIO
    # 分辨率只允许提高不允许降低：低于导出像素数意味着 AI 做了降采样，范围仍正确但细节丢失
    downscaled = width < metadata.out_w or height < metadata.out_h

    logger.info(
        "坐标回注完成：%dx%d | 波段=%d | 透明背景=%s（全透明像元 %.1f%%）| "
        "新分辨率=%.6f/%.6f | 范围偏差=%.9f | 宽高比警告=%s | 降采样警告=%s",
        width, height, band_count, alpha_preserved, transparent_ratio * 100.0,
        sx, sy, drift, aspect_warning, downscaled,
    )
    return {
        "tif_bytes": tif_bytes,
        "width": width,
        "height": height,
        "band_count": band_count,
        "alpha_preserved": alpha_preserved,
        "transparent_ratio": transparent_ratio,
        "resolution": (sx, sy),
        "extent_drift": drift,
        "aspect_warning": aspect_warning,
        "downscaled": downscaled,
    }
