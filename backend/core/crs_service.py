# -*- coding: utf-8 -*-
"""
本地离线 CRS 解析与栅格重投影服务（基于 pyproj + rasterio）。

职责：
1. 利用本地 pyproj PROJ SQLite 数据库解析任意 EPSG / URN / WKT1 / WKT2 / ESRI PRJ / +proj= 定义，
   无需依赖外网 epsg.io，支持离线与内网部署。
2. 对西安 80（4610）/ 北京 54（4214）及其分带投影等缺乏显式基准转换参数的老坐标系生成
   datumWarning 提示；可用三/七参数（Helmert）表达的基准转换折算为 +towgs84 随 proj4 下发。
3. 使用 rasterio.warp.reproject 将任意投影 GeoTIFF 重投影为规范的 EPSG:4326 或 EPSG:3857。

安全约束（V3.7.43 评审 P0 修复）：上传字节只允许按 **GeoTIFF** 驱动打开。GDAL 默认按内容
自动识别驱动，VRT（VRTRawRasterBand 可指向服务器本地文件）与 WMS / WCS 等驱动会让
「重投影」变成任意文件读取或服务器端请求中转，必须双重拦截（文件头嗅探 + 驱动固定）。
"""

from __future__ import annotations

import logging
import math
import re
import warnings
from functools import lru_cache
from typing import Any, Dict, Optional, Tuple

import numpy as np
import rasterio
from pyproj import CRS
from pyproj.transformer import TransformerGroup
from pyproj.exceptions import CRSError
from rasterio.enums import ColorInterp
from rasterio.io import MemoryFile
from rasterio.warp import Resampling, calculate_default_transform, reproject

logger = logging.getLogger(__name__)

MAX_CRS_QUERY_LENGTH = 16 * 1024
MAX_RASTER_OUTPUT_DIM = 16384
# 单次重投影的输出像元上限：每波段按输出尺寸整块分配内存（4 波段即 4 倍），
# 上限同时约束「小体积、大尺寸」畸形输入造成的内存放大。
MAX_RASTER_OUTPUT_PIXELS = 16 * 1024 * 1024

ALLOWED_TARGET_CRS = {"EPSG:4326", "EPSG:3857"}

# 西安 80 / 北京 54 编码范围（无本地七参数时相对 WGS84 可能存在数十米至百米级系统偏差）
_LEGACY_CHINA_DATUM_KEYWORDS = ("xian 1980", "xi'an 1980", "xian_1980", "beijing 1954", "beijing_1954", "krasovsky")

# GeoTIFF 文件头：小端/大端 × 经典 TIFF / BigTIFF。上传内容必须以其中之一开头。
_TIFF_MAGIC_PREFIXES = (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+")

# PROJ 流水线中的 Helmert 步骤（基准转换）：proj=helmert 前后或参数内均可能带 +inv / inv。
# 兼容两种写法：`+step +proj=helmert +x=… +s=…` 与无加号的 `step proj=helmert x=… s=…`
#（pyproj 的 Transformer.definition 在新版 PROJ 中返回后者）；参数遇下一个 step 即止。
_HELMERT_STEP_RE = re.compile(
    r"(?:(?:^|\s)(?P<inv_pre>\+?inv)\s+)?\+?\s*proj=helmert"
    r"(?P<body>(?:\s+(?!\+?step\b)(?:\+?inv(?=\s|$)|\+?[A-Za-z_0-9]+=[^+\s]+))*)"
)
_HELMERT_INV_FLAG_RE = re.compile(r"(?:^|\s)\+?inv(?=\s|$)")
_HELMERT_PARAM_RE = re.compile(r"\+?([A-Za-z_0-9]+)=([^+\s]+)")

MAX_RASTER_INPUT_PIXELS = 100_000_000
MAX_RASTER_BANDS = 32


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


def _crs_for_datum_check(crs: CRS) -> CRS:
    """名称未知（裸 PROJ 串解析出的 CRS）时按权威编码重建，使基准名称可用于判定。"""
    if str(crs.name or "").strip().lower() not in ("", "unknown", "unnamed"):
        return crs
    try:
        auth = crs.to_authority(min_confidence=70)
        if auth and str(auth[0]).upper() == "EPSG":
            rebuilt = CRS.from_epsg(int(auth[1]))
            return rebuilt
    except Exception:
        pass
    return crs


def _has_effective_towgs84(proj4_text: str) -> bool:
    """+towgs84 存在且非全零占位（TOWGS84[0,0,0,0,0,0,0] 等价于未提供参数）。"""
    match = re.search(r"\+towgs84=([-\d.,eE]+)", proj4_text or "")
    if not match:
        return False
    try:
        values = [float(v) for v in match.group(1).split(",")]
    except ValueError:
        return False
    return len(values) in (3, 7) and any(abs(v) > 1e-9 for v in values)


def _resolve_datum_shift(crs: CRS) -> str:
    """求 crs → WGS84 的最佳可用基准转换。

    Returns:
        ``+towgs84=...`` 片段（无可用单步 Helmert 或多步流水线则返回空串）。
        兼容 ``inv proj=helmert`` 逆变换（对 7 参数整体取反）与 coordinate_frame 旋转符号约定。
    """
    try:
        if not (crs.is_projected or crs.is_geographic):
            return ""
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            group = TransformerGroup(crs, "EPSG:4326", always_xy=True)
    except Exception:
        return ""

    transformers = list(getattr(group, "transformers", None) or [])
    if not transformers:
        return ""
    best = transformers[0]
    definition = str(getattr(best, "definition", "") or "")

    matches = list(_HELMERT_STEP_RE.finditer(definition))
    # 多步 Helmert 流水线无法无损折叠为单个 +towgs84，跳过避免引入数十至百米级系统偏差
    if len(matches) != 1:
        return ""
    match = matches[0]

    params: Dict[str, str] = dict(_HELMERT_PARAM_RE.findall(match.group("body")))

    def _num(key: str) -> float:
        try:
            return float(params.get(key, "0"))
        except (TypeError, ValueError):
            return 0.0

    tx, ty, tz = _num("x"), _num("y"), _num("z")
    rx, ry, rz = _num("rx"), _num("ry"), _num("rz")
    scale = _num("s")
    if str(params.get("convention", "position_vector")).lower() == "coordinate_frame":
        # EPSG 9606/9607（坐标框架旋转）与 EPSG 1033（位置矢量）旋转符号相反
        rx, ry, rz = -rx, -ry, -rz
    if match.group("inv_pre") or _HELMERT_INV_FLAG_RE.search(match.group("body")):
        tx, ty, tz = -tx, -ty, -tz
        rx, ry, rz = -rx, -ry, -rz
        scale = -scale
    values = (tx, ty, tz, rx, ry, rz, scale)
    if not any(abs(v) > 1e-12 for v in values):
        return ""
    return "+towgs84=" + ",".join(f"{v:.10g}" for v in values)


def _build_datum_warning(crs: CRS) -> str:
    """检查是否为缺少显式七参数转换的老坐标系（如西安 80 / 北京 54）。"""
    try:
        checked = _crs_for_datum_check(crs)
        name_lower = (checked.name or "").lower()
        datum_name = (checked.datum.name if checked.datum else "").lower()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            proj4_text = (checked.to_proj4() or "").lower()
    except Exception:
        return ""

    if _has_effective_towgs84(proj4_text):
        return ""

    combined = f"{name_lower} {datum_name}"
    if any(keyword in combined for keyword in _LEGACY_CHINA_DATUM_KEYWORDS):
        return (
            "检测到西安 80 / 北京 54 坐标系且未提供七参数（+towgs84），"
            "转换到 WGS84/Web Mercator 可能存在数十至上百米级基准偏差。"
        )
    return ""


def _crs_proj4(crs: CRS) -> str:
    """CRS 的 proj4 串：在 PROJ 导出结果上补齐本地数据库可用的 Helmert 基准转换参数。

    PROJ ≥ 6 的 ``CRS.to_proj4()`` 只回写定义自带的 TOWGS84，不带 EPSG 数据库里的
    基准转换（如 HK80 → WGS84 约 300 米），客户端按 proj4 自行变换时会整体偏移；
    而本服务的栅格重投影走 GDAL 会应用该转换，两侧结果不一致。
    """
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            proj4_text = (crs.to_proj4() or "").strip()
    except Exception:
        proj4_text = ""
    if not proj4_text or _has_effective_towgs84(proj4_text):
        return proj4_text
    towgs84 = _resolve_datum_shift(crs)
    if not towgs84:
        return proj4_text
    # +type=crs 之后的参数在部分 proj4 实现里会被忽略，插到它前面
    marker = " +type=crs"
    if proj4_text.endswith(marker):
        return f"{proj4_text[: -len(marker)]} {towgs84}{marker}"
    return f"{proj4_text} {towgs84}"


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
        proj4_str = _crs_proj4(crs)
        if proj4_str and proj4_str.strip():
            return proj4_str.strip()
    except Exception as exc:
        logger.debug("本地 pyproj 未找到 EPSG:%s: %s", code, exc)
    return None


@lru_cache(maxsize=256)
def _resolve_crs_definition_cached(raw_query: str) -> Dict[str, Any]:
    """带 bounded LRU 缓存的规范化 CRS 解析实现（返回只读模板字典）。"""
    crs = parse_crs(raw_query)
    auth = crs.to_authority(min_confidence=70)
    authority = auth[0] if auth else ""
    code_num = auth[1] if auth else ""
    canonical_code = f"{authority}:{code_num}" if authority and code_num else ""

    try:
        proj4_str = _crs_proj4(crs)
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


def resolve_crs_definition(query: str) -> Dict[str, Any]:
    """解析并返回规范化 CRS 元数据（供前端 proj4 + OL 注册与 UI 提示）。"""
    raw = str(query or "").strip()
    cached = _resolve_crs_definition_cached(raw)
    result = dict(cached)
    if cached["areaOfUse"] is not None:
        result["areaOfUse"] = dict(cached["areaOfUse"])
    return result


class UnsupportedRasterError(ValueError):
    """上传内容不是可重投影的 GeoTIFF（文件头、驱动或地理参考不满足要求）。"""


def _select_resampling(dtype: str, band_count: int, palette: bool = False) -> Resampling:
    """调色板 / 单波段分类 / 非 8 位多波段整型选近邻，连续浮点与 8 位多波段影像选双线性。"""
    if palette:
        return Resampling.nearest
    if dtype.startswith("float"):
        return Resampling.bilinear
    # 3+ 波段仅 8 位影像（RGB/RGBA）按连续影像平滑；int16/uint16/int32 等多波段
    # 分类/专题栅格若双线性插值会凭空造出不存在的类别值，必须保持近邻。
    if band_count >= 3 and dtype == "uint8":
        return Resampling.bilinear
    return Resampling.nearest


def _nodata_for_masked_raster(src: Any) -> Optional[float]:
    """内部掩膜栅格的输出 nodata：浮点用 NaN；整型仅当 0 未被任何有效像元占用时才用 0。

    用 0 以外的值会把合法像元误判为透明，用已被占用的 0 则会抹掉真实数据，两者都不如保持原样。
    """
    dtype = str(src.dtypes[0])
    if dtype.startswith("float"):
        return float("nan")
    if dtype.startswith("complex") or not dtype.startswith(("uint", "int")):
        return None
    for band_idx in range(1, src.count + 1):
        band = src.read(band_idx, masked=True)
        if band.count() == 0:
            continue
        if float(band.min()) <= 0:
            return None
    return 0


def reproject_geotiff_bytes(
    data: bytes,
    target_crs: str = "EPSG:4326",
    source_crs: Optional[str] = None,
    max_pixels: Optional[int] = None,
    include_overviews: bool = True,
) -> Tuple[bytes, Dict[str, str]]:
    """使用 rasterio.warp 将 GeoTIFF 重投影为 EPSG:4326 或 EPSG:3857。

    仅接受 GeoTIFF：文件头必须是 TIFF 魔数，且固定用 GTiff 驱动打开。VRT / WMS 等驱动
    会引用服务器本地文件或外部 URL，绝不能让 GDAL 按上传内容自动选中。

    Raises:
        UnsupportedRasterError: 非 GeoTIFF、缺少地理参考或源坐标系不是投影/地理坐标系
        ValueError: 目标坐标系不支持、文件为空等入参问题
        rasterio.errors.RasterioError: 文件损坏 / 重投影计算失败（由路由层映射为 400）

    Returns:
        `(reprojected_bytes, info_headers)`
    """
    if not data:
        raise ValueError("GeoTIFF 文件为空")
    if not data.startswith(_TIFF_MAGIC_PREFIXES):
        raise UnsupportedRasterError("仅支持 GeoTIFF（.tif / .tiff）文件，不支持 VRT / WMS 等引用外部数据的格式")

    normalized_target = str(target_crs or "EPSG:4326").strip().upper()
    if normalized_target not in ALLOWED_TARGET_CRS:
        raise ValueError(f"不支持的目标坐标系：{normalized_target}（仅支持 EPSG:4326 / EPSG:3857）")

    dst_crs_obj = CRS.from_user_input(normalized_target)
    dst_crs_ri = rasterio.crs.CRS.from_wkt(dst_crs_obj.to_wkt())

    effective_max_pixels = (
        max(65_536, min(int(max_pixels), MAX_RASTER_OUTPUT_PIXELS))
        if max_pixels is not None
        else MAX_RASTER_OUTPUT_PIXELS
    )

    with MemoryFile(data) as src_mem:
        # 驱动固定：禁止 GDAL 按内容识别（与上方文件头嗅探共同构成双重防护）
        with src_mem.open(driver="GTiff") as src:
            if src.transform is None or src.transform.is_identity:
                raise UnsupportedRasterError("GeoTIFF 缺少地理参考信息（仿射变换为空），无法重投影")
            if src.width <= 0 or src.height <= 0:
                raise UnsupportedRasterError("GeoTIFF 尺寸无效")
            if (src.width * src.height) > MAX_RASTER_INPUT_PIXELS:
                raise UnsupportedRasterError(
                    f"GeoTIFF 输入像元总数超过上限（{MAX_RASTER_INPUT_PIXELS:,}），请先裁剪或降采样"
                )
            if src.count <= 0 or src.count > MAX_RASTER_BANDS:
                raise UnsupportedRasterError(f"GeoTIFF 波段数超过上限（最多 {MAX_RASTER_BANDS} 波段）")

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
                raise UnsupportedRasterError("GeoTIFF 缺少坐标系信息，请指定源坐标系（source_crs）后重试")

            if py_src_crs is not None and not (py_src_crs.is_projected or py_src_crs.is_geographic):
                # 垂直 / 复合等坐标系没有平面地理参考，重投影无意义
                raise UnsupportedRasterError("源坐标系必须是投影坐标系或地理坐标系（不支持垂直坐标系）")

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

            bounds_left, bounds_bottom, bounds_right, bounds_top = src.bounds
            # 地理坐标系重投影至 EPSG:3857 时钳制极区纬度，防止 ±90° 投影畸变导致纵横比塌缩
            if (
                normalized_target == "EPSG:3857"
                and py_src_crs is not None
                and py_src_crs.is_geographic
            ):
                bounds_bottom = max(-85.05112878, bounds_bottom)
                bounds_top = min(85.05112878, bounds_top)
                if bounds_bottom >= bounds_top:
                    raise ValueError("GeoTIFF 纬度范围超出 Web Mercator 有效区间（±85.05°）")

            transform, width, height = calculate_default_transform(
                src_crs_ri,
                dst_crs_ri,
                src.width,
                src.height,
                bounds_left,
                bounds_bottom,
                bounds_right,
                bounds_top,
            )

            if not (width > 0 and height > 0):
                raise ValueError("重投影后的栅格尺寸无效")
            if width > MAX_RASTER_OUTPUT_DIM or height > MAX_RASTER_OUTPUT_DIM or (width * height) > effective_max_pixels:
                # 若投影畸变导致默认输出尺寸过大，按等比例上限收敛，避免 OOM
                scale = min(
                    MAX_RASTER_OUTPUT_DIM / max(width, 1),
                    MAX_RASTER_OUTPUT_DIM / max(height, 1),
                    math.sqrt(effective_max_pixels / max(width * height, 1)),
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
                zlevel=1,
                tiled=width >= 256 and height >= 256,
            )
            if profile.get("tiled"):
                profile["blockxsize"] = 256
                profile["blockysize"] = 256

            src_nodata = src.nodata
            dst_dtype = src.dtypes[0]

            # 调色板栅格：色表随写出同步（只拷 colorinterp 会得到"调色板解释但色表为空"），且必须近邻重采样
            colormap = None
            if src.count == 1 and src.colorinterp and src.colorinterp[0] == ColorInterp.palette:
                try:
                    colormap = src.colormap(1)
                except Exception:
                    colormap = None
            resampling = _select_resampling(dst_dtype, src.count, palette=colormap is not None)

            # 保留光度解释 / ExtraSamples 标签（RGBA 等）
            colorinterp = src.colorinterp
            has_native_alpha = bool(colorinterp and ColorInterp.alpha in colorinterp)

            # nodata 透传；源无 nodata 且无原生 alpha 波段但带内部掩膜时，才提取并重投影掩膜
            # （RGBA 若写 1-bit 内部 per_dataset 掩膜会把半透明边缘二值化）。
            dst_nodata = src_nodata
            warped_validity = None
            if dst_nodata is None and not has_native_alpha:
                try:
                    validity = src.dataset_mask()
                except Exception:
                    validity = None
                if validity is not None and validity.size and int(validity.min()) == 0:
                    candidate = _nodata_for_masked_raster(src)
                    if candidate is not None:
                        dst_nodata = candidate
                    # 目标范围外初始化为 0（无效）：np.empty 的未初始化像素会被误当作有效数据
                    warped_validity = np.zeros((height, width), dtype=np.uint8)
                    reproject(
                        source=validity,
                        destination=warped_validity,
                        src_transform=src.transform,
                        src_crs=src_crs_ri,
                        dst_transform=transform,
                        dst_crs=dst_crs_ri,
                        resampling=Resampling.nearest,
                    )
            if dst_nodata is not None:
                profile["nodata"] = dst_nodata

            with MemoryFile() as dst_mem:
                with dst_mem.open(**profile) as dst:
                    if colorinterp:
                        try:
                            dst.colorinterp = colorinterp
                        except Exception:
                            pass
                    if colormap is not None:
                        try:
                            dst.write_colormap(1, colormap)
                        except Exception as exc:
                            logger.debug("色表写回失败，按普通单波段输出: %s", exc)
                    if warped_validity is not None and dst_nodata is None:
                        try:
                            dst.write_mask(np.where(warped_validity > 0, 255, 0).astype(np.uint8))
                        except Exception as exc:
                            logger.debug("内部掩膜写回失败: %s", exc)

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
                        if warped_validity is not None and dst_nodata is not None:
                            dst_band[warped_validity == 0] = dst_nodata
                        dst.write(dst_band, band_idx)

                    if include_overviews and max(width, height) >= 512:
                        factors = [f for f in (2, 4, 8, 16, 32) if max(width, height) // f >= 256]
                        if factors:
                            dtype_str = str(dst_dtype)
                            overview_resampling = (
                                Resampling.nearest
                                if colormap is not None or (not dtype_str.startswith("float") and dtype_str != "uint8")
                                else Resampling.average
                            )
                            try:
                                dst.build_overviews(factors, overview_resampling)
                                dst.update_tags(ns="rio_overview", resampling=overview_resampling.name)
                            except Exception as exc:
                                logger.debug("GeoTIFF 金字塔构建失败，按无金字塔输出: %s", exc)

                out_bytes = dst_mem.read()

    return out_bytes, {
        "sourceCrs": src_code,
        "sourceName": src_name,
        "targetCrs": normalized_target,
        "datumWarning": datum_warning,
        "width": str(width),
        "height": str(height),
    }
