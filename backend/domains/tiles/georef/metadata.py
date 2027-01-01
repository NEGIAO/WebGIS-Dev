# -*- coding: utf-8 -*-
"""GeoTIFF ↔ PNG 往返的坐标元数据契约（v1）。

功能：定义 sidecar `.georef.json` 与 PNG `tEXt` 块共用的 JSON 结构，并提供
      解析 / 序列化 / 范围合法性校验；还原端点以它作为唯一权威坐标来源。

核心逻辑：
    - `(x0, y0)` 是左上角像素外角（PixelIsArea），不是像素中心；
    - `width_m/height_m` 是不可变不变量，还原时按实际像素数现算分辨率；
    - CRS 用 WKT 原样保存，避免 EPSG 版本差异造成隐性偏移。
"""

from __future__ import annotations

import json
import math
from typing import Any, Dict, List, Literal, Optional, Tuple, Union

from pydantic import BaseModel, Field

# Web Mercator 半周长与通用投影/带号东偏坐标粗校验上限（不替代 CRS 校验）
_WEB_MERCATOR_EXTENT = 20037508.342789244
_NON_MERCATOR_EXTENT_LIMIT = 1e8

# 主流多模态生图标准整数画幅比例（与前端 georefAspectRatio.ts 保持一致）
STANDARD_ASPECT_RATIOS: Dict[str, Tuple[int, int]] = {
    "1:1": (1, 1),
    "4:3": (4, 3),
    "3:4": (3, 4),
    "16:9": (16, 9),
    "9:16": (9, 16),
}
_EXPLICIT_RATIO_MAX_DRIFT = 0.05
_AUTO_SNAP_RATIO_MAX_DRIFT = 0.005


def parse_aspect_ratio_spec(aspect_ratio: Optional[str]) -> Optional[str]:
    """校验并归一 `aspect_ratio` 参数；空值返回 None，`free` 或标准比原样返回小写串。"""
    clean = str(aspect_ratio or "").strip().lower()
    if not clean:
        return None
    if clean == "free" or clean in STANDARD_ASPECT_RATIOS:
        return clean
    allowed = ", ".join((*STANDARD_ASPECT_RATIOS.keys(), "free"))
    raise ValueError(f"不支持的 aspect_ratio：{clean}，可选：{allowed}")


def resolve_aspect_ratio_pair(
    width_m: float,
    height_m: float,
    aspect_ratio: Optional[str] = None,
) -> Optional[Tuple[int, int]]:
    """解析精确标准整数比 `(rw, rh)`；无匹配或 `free` 返回 None。

    - 显式标准比且与 `width_m/height_m` 偏差 ≤ 5%：返回该 `(rw, rh)`。
    - 未传 `aspect_ratio`：若偏差 ≤ 0.5%，自动吸附到最近标准比。
    - `free` 或偏差超限：返回 None（使用精确投影比例）。
    """
    if width_m <= 0 or height_m <= 0:
        raise ValueError("bbox 幅面无效")
    norm_ratio = parse_aspect_ratio_spec(aspect_ratio)
    bbox_ratio = width_m / height_m
    if norm_ratio in STANDARD_ASPECT_RATIOS:
        rw, rh = STANDARD_ASPECT_RATIOS[norm_ratio]
        return (rw, rh) if abs(bbox_ratio / (rw / rh) - 1.0) <= _EXPLICIT_RATIO_MAX_DRIFT else None
    if norm_ratio is None:
        best_pair: Optional[Tuple[int, int]] = None
        best_err = _AUTO_SNAP_RATIO_MAX_DRIFT
        for rw, rh in STANDARD_ASPECT_RATIOS.values():
            err = abs(bbox_ratio / (rw / rh) - 1.0)
            if err <= best_err:
                best_err = err
                best_pair = (rw, rh)
        return best_pair
    return None


def compute_export_dimensions(
    width_m: float,
    height_m: float,
    max_edge: int,
    native_long_px: float,
    aspect_ratio: Optional[str] = None,
) -> Tuple[int, int]:
    """计算严格保比例的 PNG 输出像素宽高 `(out_w, out_h)`。

    - 显式标准比例（且与 `width_m/height_m` 偏差 ≤ 5%）：强制按 `k * rw, k * rh` 取整，
      确保 `out_w * rh == out_h * rw` 零误差（杜绝 768×767 等 1px 漂移）。
    - 未传 `aspect_ratio`：若 `width_m/height_m` 与标准比偏差 ≤ 0.5%，自动吸附到标准整数比，
      消除 `toFixed(6)` / 投影往返浮点舍入造成的 1px 误差。
    - `free` 或非标准比例：基于精确投影幅面计算，不受整像元裁剪影响。
    """
    pair = resolve_aspect_ratio_pair(width_m, height_m, aspect_ratio)
    out_long = max(1.0, min(float(max_edge), float(native_long_px)))

    if pair is not None:
        rw, rh = pair
        long_unit = max(rw, rh)
        max_k = max(1, int(max_edge) // long_unit)
        k = min(max_k, max(1, int(round(out_long / long_unit))))
        return k * rw, k * rh

    max_dim = max(width_m, height_m)
    out_w = max(1, min(int(max_edge), int(round(out_long * width_m / max_dim))))
    out_h = max(1, min(int(max_edge), int(round(out_long * height_m / max_dim))))
    return out_w, out_h


class GeorefMetadata(BaseModel):
    """坐标元数据 v1：六参数的等价表达（锚点 + 幅面 + CRS）。"""

    version: Literal[1] = Field(default=1, description="契约版本，恒为 1")
    crs: str = Field(default="EPSG:3857", max_length=64)
    crs_wkt: str = Field(default="", max_length=8192, description="完整 WKT，回注时整串写入")
    x0: float = Field(..., description="左上角像素外角 X（CRS 单位）")
    y0: float = Field(..., description="左上角像素外角 Y（CRS 单位）")
    width_m: float = Field(..., gt=0, description="栅格覆盖宽度（CRS 单位）")
    height_m: float = Field(..., gt=0, description="栅格覆盖高度（CRS 单位）")
    out_w: int = Field(..., gt=0, description="导出时像素宽，仅作提示，不约束还原尺寸")
    out_h: int = Field(..., gt=0, description="导出时像素高，仅作提示，不约束还原尺寸")
    bbox_4326: List[float] = Field(default_factory=list, description="WGS84 参考范围，仅作展示")
    basemap_name: str = Field(default="", max_length=100)
    exported_at: str = Field(default="", max_length=64)

    def extent(self) -> tuple[float, float, float, float]:
        """返回 (left, bottom, right, top)，与 GDAL 四角语义一致。"""

        return (self.x0, self.y0 - self.height_m,
                self.x0 + self.width_m, self.y0)

    def validate_bounds(self) -> None:
        """校验坐标是否落在对应 CRS 可表达范围内。

        EPSG:3857/900913 保持严格的 2×WebMercator 半周长上限；
        其他投影/地理坐标系（如 CGCS2000 3°/6° 带号东偏 42,500,000、UTM、EPSG:4326）
        放宽至 1e8，仍校验有限性、幅面方向与合理尺寸上限。

        Raises:
            ValueError: 非有限数、超出覆盖范围或幅面异常。
        """

        numbers = [self.x0, self.y0, self.width_m, self.height_m]
        if not all(math.isfinite(float(value)) for value in numbers):
            raise ValueError("坐标元数据含非有限数值")
        norm_crs = str(self.crs or "").strip().upper()
        is_mercator = norm_crs in ("", "EPSG:3857", "EPSG:900913")
        limit = (2 * _WEB_MERCATOR_EXTENT) if is_mercator else _NON_MERCATOR_EXTENT_LIMIT
        left, bottom, right, top = self.extent()
        if not (-limit <= left <= limit and -limit <= right <= limit
                and -limit <= bottom <= limit and -limit <= top <= limit):
            label = "Web Mercator" if is_mercator else (self.crs or "目标坐标系")
            raise ValueError(f"坐标元数据超出 {label} 覆盖范围")
        if right <= left or top <= bottom:
            raise ValueError("坐标元数据幅面无效")
        if self.width_m > limit or self.height_m > limit:
            raise ValueError("坐标元数据幅面过大")


def metadata_to_json(meta: GeorefMetadata) -> str:
    """序列化为 sidecar / PNG tEXt 共用的紧凑 JSON 字符串。"""
    return meta.model_dump_json()


def parse_metadata(raw: Union[str, bytes, bytearray, Dict[str, Any]]) -> GeorefMetadata:
    """从 JSON 文本 / bytes / dict 解析元数据并做范围校验。

    Args:
        raw: sidecar 文本、PNG tEXt 字符串或已解析字典。

    Returns:
        通过校验的 GeorefMetadata。

    Raises:
        ValueError: JSON 非法、字段缺失或范围越界。
    """

    if isinstance(raw, (bytes, bytearray)):
        raw = bytes(raw).decode("utf-8")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f"坐标元数据不是合法 JSON：{exc.msg}") from exc
    if not isinstance(raw, dict):
        raise ValueError("坐标元数据必须是 JSON 对象")

    meta = GeorefMetadata.model_validate(raw)
    meta.validate_bounds()
    return meta
