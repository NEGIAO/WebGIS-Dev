# -*- coding: utf-8 -*-
"""
本地离线 CRS 解析与栅格重投影服务（基于 pyproj + rasterio）。

职责：
1. 利用本地 pyproj PROJ SQLite 数据库解析任意 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / +proj= 定义，
   无需依赖外网 epsg.io，支持离线与内网部署。
2. 对西安 80（4610）/ 北京 54（4214）及其分带投影等缺乏显式基准转换参数的老坐标系生成
   datumWarning 提示。
3. 使用 rasterio.warp.reproject 将任意投影 GeoTIFF 重投影为规范的 EPSG:4326 或 EPSG:3857。
"""

from __future__ import annotations

import logging
import math
import re
from typing import Any, Dict, Optional, Tuple

import numpy as np
import rasterio
from pyproj import CRS
from pyproj.exceptions import CRSError
from rasterio.io import MemoryFile
from rasterio.warp import Resampling, calculate_default_transform, reproject

logger = logging.getLogger(__name__)

MAX_CRS_QUERY_LENGTH = 16 * 1024
MAX_RASTER_OUTPUT_DIM = 16384
MAX_RASTER_OUTPUT_PIXELS = 64 * 1024 * 1024

ALLOWED_TARGET_CRS = {"EPSG:4326", "EPSG:3857"}

# 西安 80 / 北京 54 编码范围（无本地七参数时相对 WGS84 可能存在数十米至百米级系统偏差）
_LEGACY_CHINA_DATUM_KEYWORDS = ("xian 1980", "xi'an 1980", "xian_1980", "beijing 1954", "beijing_1954", "krasovsky")


def _extract_epsg_code(query: str) -> Optional[int]:
    """尝试从裸数字、EPSG:xxxx 或非复合 OGC URN 中提取单一 EPSG 编码。"""
    raw = str(query or "").strip()
    if not raw or "+" in raw:
        return None
    m = re.fullmatch(r"(\d{3,6})", raw)
    if m:
        return int(m.group(1))
    m = re.fullmatch(r"(?:EPSG|epsg)\s*[:/_ ]\s*(\d{3,6})", raw)
    if m:
        return int(m.group(1))
    m = re.fullmatch(r"urn:ogc:def:crs:EPSG:[^:]*:(\d{3,6})", raw, re.IGNORECASE)
    if m:
        return int(m.group(1))
    return None


def _build_datum_warning(crs: CRS) -> str:
    """检查是否为缺少显式七参数转换的老坐标系（如西安 80 / 北京 54）。"""
    try:
        name_lower = (crs.name or "").lower()
        datum_name = (crs.datum.name if crs.datum else "").lower()
        proj4_text = (crs.to_proj4() or "").lower()
    except Exception:
        return ""

    if "+towgs84=" in proj4_text:
        return ""

    combined = f"{name_lower} {datum_name}"
    if any(keyword in combined for keyword in _LEGACY_CHINA_DATUM_KEYWORDS):
        return (
            "检测到西安 80 / 北京 54 坐标系且未提供七参数（+towgs84），"
            "转换到 WGS84/Web Mercator 可能存在数十至上百米级基准偏差。"
        )
    return ""


def parse_crs(query: str) -> CRS:
    """解析用户输入的任意坐标系定义（EPSG / URN / WKT1 / WKT2 / ESRI PRJ / +proj=）。"""
    raw = str(query or "").strip()
    if not raw:
        raise ValueError("坐标系定义不能为空")
    if len(raw) > MAX_CRS_QUERY_LENGTH:
        raise ValueError(f"坐标系定义长度超出上限（{MAX_CRS_QUERY_LENGTH} 字符）")

    epsg_code = _extract_epsg_code(raw)
    if epsg_code is not None:
        return CRS.from_epsg(epsg_code)

    # 将复合 URN（如 urn:ogc:def:crs:EPSG::4326+5773）归一化为 EPSG:4326+5773 供 pyproj 解析
    urn_compound = re.fullmatch(
        r"urn:ogc:def:crs:(EPSG|ESRI):[^:]*:(\d{3,6}\+\d{3,6})",
        raw,
        re.IGNORECASE,
    )
    if urn_compound:
        raw = f"{urn_compound.group(1).upper()}:{urn_compound.group(2)}"

    # 先直接解析（支持 WKT1、WKT2、PROJ 字符串、ESRI:xxxx、EPSG:a+b 等）
    try:
        return CRS.from_user_input(raw)
    except CRSError:
        # 兼容部分 ESRI .prj 文件无换行或含多余空白/BOM 的情况
        cleaned = raw.lstrip("\ufeff").replace("\r\n", " ").replace("\n", " ").strip()
        if cleaned != raw:
            return CRS.from_user_input(cleaned)
        raise


def get_epsg_proj4(epsg_code: str | int) -> Optional[str]:
    """从本地 pyproj 数据库查询 EPSG 对应的 proj4 字符串。"""
    code = str(epsg_code or "").strip()
    if not re.fullmatch(r"\d{3,6}", code):
        return None
    try:
        crs = CRS.from_epsg(int(code))
        proj4_str = crs.to_proj4()
        if proj4_str and proj4_str.strip():
            return proj4_str.strip()
    except Exception as exc:
        logger.debug("本地 pyproj 未找到 EPSG:%s: %s", code, exc)
    return None


def resolve_crs_definition(query: str) -> Dict[str, Any]:
    """解析并返回规范化 CRS 元数据（供前端 proj4 + OL 注册与 UI 提示）。"""
    crs = parse_crs(query)
    auth = crs.to_authority(min_confidence=70)
    authority = auth[0] if auth else ""
    code_num = auth[1] if auth else ""
    canonical_code = f"{authority}:{code_num}" if authority and code_num else ""

    try:
        proj4_str = (crs.to_proj4() or "").strip()
    except Exception:
        proj4_str = ""

    try:
        wkt2_str = crs.to_wkt(version="WKT2_2019")
    except Exception:
        try:
            wkt2_str = crs.to_wkt()
        except Exception:
            wkt2_str = ""

    units = ""
    try:
        if crs.axis_info:
            units = str(crs.axis_info[0].unit_name or "")
    except Exception:
        units = ""

    area_of_use = None
    try:
        if crs.area_of_use:
            area_of_use = {
                "name": crs.area_of_use.name,
                "west": crs.area_of_use.west,
                "south": crs.area_of_use.south,
                "east": crs.area_of_use.east,
                "north": crs.area_of_use.north,
            }
    except Exception:
        area_of_use = None

    return {
        "authority": authority,
        "code": canonical_code,
        "name": str(crs.name or canonical_code or "Unknown CRS"),
        "proj4": proj4_str,
        "wkt2": wkt2_str,
        "isProjected": bool(crs.is_projected),
        "isGeographic": bool(crs.is_geographic),
        "units": units,
        "areaOfUse": area_of_use,
        "datumWarning": _build_datum_warning(crs),
    }


def _select_resampling(dtype: str, band_count: int) -> Resampling:
    """整型/调色板/单波段分类数据选近邻，连续浮点/影像选双线性。"""
    if band_count >= 3:
        return Resampling.bilinear
    if dtype.startswith("float"):
        return Resampling.bilinear
    return Resampling.nearest


def reproject_geotiff_bytes(
    data: bytes,
    target_crs: str = "EPSG:4326",
    source_crs: Optional[str] = None,
) -> Tuple[bytes, Dict[str, str]]:
    """使用 rasterio.warp 将 GeoTIFF 重投影为 EPSG:4326 或 EPSG:3857。

    Returns:
        `(reprojected_bytes, info_headers)`
    """
    if not data:
        raise ValueError("GeoTIFF 文件为空")

    normalized_target = str(target_crs or "EPSG:4326").strip().upper()
    if normalized_target not in ALLOWED_TARGET_CRS:
        raise ValueError(f"不支持的目标坐标系：{normalized_target}（仅支持 EPSG:4326 / EPSG:3857）")

    dst_crs_obj = CRS.from_user_input(normalized_target)
    dst_crs_ri = rasterio.crs.CRS.from_wkt(dst_crs_obj.to_wkt())

    with MemoryFile(data) as src_mem:
        with src_mem.open() as src:
            # 源坐标系：人工指定 > 文件内嵌 CRS
            src_crs_input = str(source_crs or "").strip()
            if src_crs_input:
                py_src_crs = parse_crs(src_crs_input)
                src_crs_ri = rasterio.crs.CRS.from_wkt(py_src_crs.to_wkt())
            elif src.crs is not None:
                src_crs_ri = src.crs
                try:
                    py_src_crs = CRS.from_user_input(src.crs.to_wkt())
                except Exception:
                    py_src_crs = None
            else:
                raise ValueError("GeoTIFF 缺少坐标系信息，请指定源坐标系（source_crs）后重试")

            # 提取源 CRS 名称与编码
            src_name = ""
            src_code = ""
            datum_warning = ""
            if py_src_crs is not None:
                src_name = str(py_src_crs.name or "")
                auth = py_src_crs.to_authority(min_confidence=70)
                src_code = f"{auth[0]}:{auth[1]}" if auth else src_name
                datum_warning = _build_datum_warning(py_src_crs)
            else:
                src_code = str(src_crs_ri)

            transform, width, height = calculate_default_transform(
                src_crs_ri,
                dst_crs_ri,
                src.width,
                src.height,
                *src.bounds,
            )

            if not (width > 0 and height > 0):
                raise ValueError("重投影后的栅格尺寸无效")
            if width > MAX_RASTER_OUTPUT_DIM or height > MAX_RASTER_OUTPUT_DIM or (width * height) > MAX_RASTER_OUTPUT_PIXELS:
                # 若投影畸变导致默认输出尺寸过大，按等比例上限收敛，避免 OOM
                scale = min(
                    MAX_RASTER_OUTPUT_DIM / max(width, 1),
                    MAX_RASTER_OUTPUT_DIM / max(height, 1),
                    math.sqrt(MAX_RASTER_OUTPUT_PIXELS / max(width * height, 1)),
                )
                new_width = max(1, int(math.floor(width * scale)))
                new_height = max(1, int(math.floor(height * scale)))
                transform = transform * transform.scale(width / new_width, height / new_height)
                width, height = new_width, new_height
                logger.warning(
                    "GeoTIFF 重投影输出尺寸已收敛: target=%s size=%dx%d",
                    normalized_target,
                    width,
                    height,
                )

            profile = src.profile.copy()
            # 移除可能导致写入冲突的源切片/旧驱动参数
            for drop_key in ("blockxsize", "blockysize", "tiled", "compress", "interleave"):
                profile.pop(drop_key, None)

            profile.update(
                driver="GTiff",
                crs=dst_crs_ri,
                transform=transform,
                width=width,
                height=height,
                compress="deflate",
                tiled=width >= 256 and height >= 256,
            )
            if profile.get("tiled"):
                profile["blockxsize"] = 256
                profile["blockysize"] = 256

            src_nodata = src.nodata
            dst_dtype = src.dtypes[0]
            resampling = _select_resampling(dst_dtype, src.count)
            # 若源无 nodata 且是常见 8-bit 影像且无 alpha，保持原值；有 nodata 则透传
            dst_nodata = src_nodata
            if dst_nodata is not None:
                profile["nodata"] = dst_nodata

            # 保留光度解释 / ExtraSamples 标签（RGBA 等）
            colorinterp = src.colorinterp

            with MemoryFile() as dst_mem:
                with dst_mem.open(**profile) as dst:
                    if colorinterp:
                        try:
                            dst.colorinterp = colorinterp
                        except Exception:
                            pass

                    # 保留 GDAL 元数据标签
                    tags = src.tags()
                    if tags:
                        dst.update_tags(**tags)

                    for band_idx in range(1, src.count + 1):
                        dst_band = np.empty((height, width), dtype=src.dtypes[band_idx - 1])
                        reproject(
                            source=rasterio.band(src, band_idx),
                            destination=dst_band,
                            src_transform=src.transform,
                            src_crs=src_crs_ri,
                            src_nodata=src_nodata,
                            dst_transform=transform,
                            dst_crs=dst_crs_ri,
                            dst_nodata=dst_nodata,
                            resampling=resampling,
                        )
                        dst.write(dst_band, band_idx)

                out_bytes = dst_mem.read()

    return out_bytes, {
        "sourceCrs": src_code,
        "sourceName": src_name,
        "targetCrs": normalized_target,
        "datumWarning": datum_warning,
        "width": str(width),
        "height": str(height),
    }
