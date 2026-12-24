# -*- coding: utf-8 -*-
"""局部坐标 GeoJSON → RFC 7946（EPSG:4326）GeoJSON 的无损回注引擎。

与 PNG↔GeoTIFF 同源：坐标元数据 v1 固定「幅面 + 左上角外角」，
矢量回注时把模型/AI 输出的局部像素（或归一化）坐标按同一幅面反算到
EPSG:3857，再经 pyproj 转到 WGS84；属性与第三维高程原样保留。
"""

from __future__ import annotations

from functools import lru_cache
import json
import math
from typing import Any, Dict, List, Tuple

import numpy as np
from pyproj import Transformer
from shapely import make_valid, transform as shapely_transform
from shapely.geometry import GeometryCollection, mapping, shape
from shapely.geometry.polygon import orient

from .metadata import GeorefMetadata

MAX_GEOJSON_BYTES = 16 * 1024 * 1024
COORD_SPACES = ("pixel", "normalized_1", "normalized_1000")
_OUT_OF_BOUNDS_TOL = 1e-6
_ROUNDTRIP_TOL = 1e-6
# 绝对 1e-6 只适合幅面适中的投影坐标；大坐标 CRS 的浮点往返误差会随坐标量级增长，
# 因此叠加一个相对项，避免把合法数据误判成 500（V3.7.38 审查修复）。
_ROUNDTRIP_REL = 1e-12


def _roundtrip_tolerance(x: float, y: float) -> float:
    """逆投影自检容差（CRS 单位）：绝对下限 + 按坐标量级的相对项。"""
    return max(_ROUNDTRIP_TOL, _ROUNDTRIP_REL * max(abs(float(x)), abs(float(y))))


def _reject_non_finite(token: str) -> Any:
    """拒绝 JSON 标准之外的 NaN / Infinity 常量，避免投影出非有限坐标。"""
    raise ValueError(f"GeoJSON 含非有限数值常量 {token}，不符合 RFC 8259")


def _normalize_features(payload: Any) -> List[Dict[str, Any]]:
    """把 FeatureCollection / Feature / 单几何对象统一为 Feature 列表。"""
    if not isinstance(payload, dict):
        raise ValueError("GeoJSON 必须是 JSON 对象")
    kind = payload.get("type")
    if kind == "FeatureCollection":
        features = payload.get("features")
        if not isinstance(features, list):
            raise ValueError("FeatureCollection.features 必须是数组")
        return [f for f in features if isinstance(f, dict)]
    if kind == "Feature":
        return [payload]
    if isinstance(kind, str) and ("Geometry" in kind or kind in ("Point", "LineString", "Polygon", "MultiPoint", "MultiLineString", "MultiPolygon")):
        return [{"type": "Feature", "geometry": payload, "properties": {}}]
    raise ValueError("GeoJSON 顶层必须是 FeatureCollection / Feature / 几何对象")


@lru_cache(maxsize=64)
def _cached_transformer(src_crs: str, dst_crs: str) -> Transformer:
    return Transformer.from_crs(src_crs, dst_crs, always_xy=True)


def _orient_rfc7946(geom: Any) -> Any:
    """RFC 7946 环序规范化：外环逆时针（sign=1.0），内环顺时针；递归处理 GeometryCollection。"""
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return orient(geom, sign=1.0)
    if geom.geom_type == "GeometryCollection":
        return GeometryCollection([_orient_rfc7946(g) for g in geom.geoms])
    return geom


def _make_transformer(meta: GeorefMetadata):
    try:
        return _cached_transformer(meta.crs or meta.crs_wkt, "EPSG:4326")
    except Exception as exc:
        raise ValueError(f"无法从 {meta.crs} 转换到 WGS84：{exc}") from exc


def restore_vector_geojson(
    geojson_bytes: bytes,
    metadata: GeorefMetadata,
    coord_space: str = "pixel",
    source_w: int | None = None,
    source_h: int | None = None,
) -> Tuple[bytes, Dict[str, int]]:
    """把局部坐标 GeoJSON 还原为 RFC 7946 的 EPSG:4326 GeoJSON。

    Args:
        geojson_bytes: 合法 UTF-8 GeoJSON 字节（≤16MB）。
        metadata: 已校验的坐标元数据 v1（幅面不变量）。
        coord_space: pixel（默认）/ normalized_1 / normalized_1000。
        source_w/source_h: pixel 模式的源像素宽高，缺省取 metadata.out_w/out_h。

    Returns:
        `(geojson_bytes, stats)`；stats 含 feature_count / repaired_count / out_of_bounds_count。
    """
    if coord_space not in COORD_SPACES:
        raise ValueError(f"coord_space 必须是 {', '.join(COORD_SPACES)} 之一")
    if not geojson_bytes:
        raise ValueError("GeoJSON 文件为空")
    if len(geojson_bytes) > MAX_GEOJSON_BYTES:
        raise ValueError("GeoJSON 文件超过 16MB 上限")
    try:
        payload = json.loads(geojson_bytes.decode("utf-8"), parse_constant=_reject_non_finite)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"GeoJSON 不是合法 UTF-8 JSON：{exc}") from exc

    features = _normalize_features(payload)
    width = int(source_w or metadata.out_w)
    height = int(source_h or metadata.out_h)
    if width <= 0 or height <= 0:
        raise ValueError("源像素宽高必须为正数")

    transformer = _make_transformer(metadata)
    state = {"repaired": 0, "out_of_bounds": 0}

    def _project_coords(coords: np.ndarray) -> np.ndarray:
        """Shapely 2 的 transform 回调：批量坐标 (N,2|3) → (N,2|3)。

        必须按整个坐标序列处理（而非逐点回调），才能在使用非废弃 API 的同时
        保留越界统计与第三维高程原样透传的语义。
        """
        points = np.asarray(coords, dtype=np.float64)
        u, v = points[:, 0], points[:, 1]
        # 非有限输入（如超大数值溢出）直接拒绝，避免输出非法 GeoJSON
        if not (np.all(np.isfinite(u)) and np.all(np.isfinite(v))):
            raise ValueError("GeoJSON 坐标含非有限值")
        # 局部坐标 → [0,1] 归一化（左上角原点，v 向下）
        if coord_space == "pixel":
            nx, ny = u / float(width), v / float(height)
        elif coord_space == "normalized_1":
            nx, ny = u, v
        else:
            nx, ny = u / 1000.0, v / 1000.0
        out_of_bounds = (
            (nx < -_OUT_OF_BOUNDS_TOL) | (nx > 1.0 + _OUT_OF_BOUNDS_TOL)
            | (ny < -_OUT_OF_BOUNDS_TOL) | (ny > 1.0 + _OUT_OF_BOUNDS_TOL)
        )
        state["out_of_bounds"] += int(np.count_nonzero(out_of_bounds))
        # 超大数值的乘法溢出由下面的有限性检查拦截，不必让 numpy 污染测试输出
        with np.errstate(over="ignore", invalid="ignore"):
            x_proj = metadata.x0 + nx * metadata.width_m
            y_proj = metadata.y0 - ny * metadata.height_m
        if not (np.all(np.isfinite(x_proj)) and np.all(np.isfinite(y_proj))):
            raise ValueError("坐标投影结果非有限值")
        lon, lat = transformer.transform(x_proj, y_proj)
        lon, lat = np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64)
        if not (np.all(np.isfinite(lon)) and np.all(np.isfinite(lat))):
            raise ValueError("坐标投影结果非有限值")
        if points.shape[1] < 3:
            return np.column_stack((lon, lat))
        z = points[:, 2]
        if not np.all(np.isfinite(z)):
            raise ValueError("GeoJSON 坐标含非有限值")
        return np.column_stack((lon, lat, z))

    result_features: List[Dict[str, Any]] = []
    for feature in features:
        geom_in = feature.get("geometry")
        if not isinstance(geom_in, dict):
            continue
        props = feature.get("properties")
        if props is None:
            props = {}
        elif not isinstance(props, dict):
            raise ValueError("Feature.properties 必须是 JSON 对象或 null")
        try:
            geom = shape(geom_in)
        except Exception:
            raise ValueError("GeoJSON 含无法解析的几何对象")
        if geom.is_empty:
            continue
        if not geom.is_valid:
            fixed = make_valid(geom)
            if not fixed.is_empty:
                geom = fixed
                state["repaired"] += 1
        # 必须在投影变换（含 Y 轴翻转）之后再执行 RFC 7946 环序规范化，
        # 否则负行列式反射会把所有外环翻成顺时针（CW）。
        geom_out = shapely_transform(geom, _project_coords, include_z=None)
        geom_out = _orient_rfc7946(geom_out)
        result_features.append({
            "type": "Feature",
            "geometry": mapping(geom_out),
            "properties": props,
        })

    # 精度自检：中心与四角正投影后再反算，误差必须 < 容差（CRS 单位）
    inverse = _cached_transformer("EPSG:4326", metadata.crs or metadata.crs_wkt)
    for nx, ny in ((0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (0.5, 0.5)):
        x_expected = metadata.x0 + nx * metadata.width_m
        y_expected = metadata.y0 - ny * metadata.height_m
        lon, lat = transformer.transform(x_expected, y_expected)
        x_back, y_back = inverse.transform(lon, lat)
        if not (math.isfinite(x_back) and math.isfinite(y_back)):
            raise RuntimeError("坐标往返自检失败：投影结果非有限值")
        tolerance = _roundtrip_tolerance(x_expected, y_expected)
        if abs(x_back - x_expected) > tolerance or abs(y_back - y_expected) > tolerance:
            raise RuntimeError(f"坐标往返自检失败：投影偏差超过 {tolerance:g}")

    output = {"type": "FeatureCollection", "features": result_features}
    return json.dumps(output, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), {
        "feature_count": len(result_features),
        "repaired_count": state["repaired"],
        "out_of_bounds_count": state["out_of_bounds"],
    }
