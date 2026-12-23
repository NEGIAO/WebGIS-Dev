"""
空间分析公共工具函数
坐标重投影、几何格式转换、顶点统计等基础能力
所有空间分析操作统一在 EPSG:3857 下进行，本模块负责 4326↔3857 转换
"""

import logging
from functools import lru_cache

import numpy as np
from shapely import transform as shapely_vec_transform
from shapely.geometry import shape, mapping
from pyproj import Transformer

logger = logging.getLogger(__name__)

# 空间分析网格/要素数量安全上限（防 OOM）
MAX_GRID_CELLS = 100000


# ==================== 坐标重投影 ====================


@lru_cache(maxsize=2)
def _get_transformer(from_crs: str, to_crs: str) -> Transformer:
    """获取缓存的 pyproj Transformer 实例"""
    return Transformer.from_crs(from_crs, to_crs, always_xy=True)


def reproject_geoms_to_3857(geoms: list) -> list:
    """将 Shapely 几何列表从 EPSG:4326 转换到 EPSG:3857（Shapely 2 向量化批量转换）"""
    valid = [g for g in geoms if g is not None and not g.is_empty]
    if not valid:
        return []
    transformer = _get_transformer("EPSG:4326", "EPSG:3857")

    def _fn(coords: np.ndarray) -> np.ndarray:
        x, y = transformer.transform(coords[:, 0], coords[:, 1])
        if coords.shape[1] == 2:
            return np.column_stack((x, y))
        return np.column_stack((x, y, coords[:, 2]))

    return list(shapely_vec_transform(valid, _fn, include_z=None))


def reproject_result_to_4326(result: dict) -> dict:
    """将结果 FeatureCollection 中的所有几何从 EPSG:3857 转换到 EPSG:4326
    处理标准 features 数组和可选的 center_points 子结构
    """
    result["features"] = _reproject_features(result.get("features", []))
    if "center_points" in result and result["center_points"]:
        result["center_points"]["features"] = _reproject_features(
            result["center_points"].get("features", [])
        )
    return result


_FLAT_GEOM_DEPTH = {
    "Point": 0,
    "MultiPoint": 1,
    "LineString": 1,
    "MultiLineString": 2,
    "Polygon": 2,
    "MultiPolygon": 3,
}


def _is_real_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _collect_xy_recursive(coords, depth: int, xs: list, ys: list) -> bool:
    """递归收集二维 (x, y) 坐标；遇非二维、非数值或非法结构返回 False 以回退通用路径。"""
    if depth == 0:
        if not isinstance(coords, (list, tuple)) or len(coords) != 2:
            return False
        x, y = coords[0], coords[1]
        if not (_is_real_number(x) and _is_real_number(y)):
            return False
        xs.append(x)
        ys.append(y)
        return True
    if not isinstance(coords, (list, tuple)):
        return False
    next_depth = depth - 1
    for item in coords:
        if not _collect_xy_recursive(item, next_depth, xs, ys):
            return False
    return True


def _rebuild_xy_tuples(coords, depth: int, out_x, out_y, cursor: list):
    """按原几何层级重建嵌套 tuple 坐标（与 shapely.geometry.mapping 输出格式一致）。"""
    if depth == 0:
        idx = cursor[0]
        cursor[0] = idx + 1
        return (float(out_x[idx]), float(out_y[idx]))
    next_depth = depth - 1
    return tuple(_rebuild_xy_tuples(item, next_depth, out_x, out_y, cursor) for item in coords)


def _reproject_features(features: list) -> list:
    """将 GeoJSON Feature 列表中的几何从 3857 转换到 4326（批量单次 PROJ 转换快路径）"""
    if not features:
        return []
    transformer = _get_transformer("EPSG:3857", "EPSG:4326")

    def _fn(coords: np.ndarray) -> np.ndarray:
        x, y = transformer.transform(coords[:, 0], coords[:, 1])
        if coords.shape[1] == 2:
            return np.column_stack((x, y))
        return np.column_stack((x, y, coords[:, 2]))

    xs: list = []
    ys: list = []
    batch_entries: list = []
    out: list = list(features)
    fallback_indices: list = []

    for i, feat in enumerate(features):
        geom_data = feat.get("geometry")
        if not geom_data:
            continue
        geom_type = geom_data.get("type") if isinstance(geom_data, dict) else None
        depth = _FLAT_GEOM_DEPTH.get(geom_type) if geom_type else None
        coords = geom_data.get("coordinates") if depth is not None else None
        if depth is not None and coords is not None:
            start = len(xs)
            if _collect_xy_recursive(coords, depth, xs, ys):
                batch_entries.append((i, geom_type, depth, coords, start))
                continue
            del xs[start:]
            del ys[start:]
        fallback_indices.append(i)

    if batch_entries and xs:
        x_arr = np.asarray(xs, dtype=np.float64)
        y_arr = np.asarray(ys, dtype=np.float64)
        if np.all(np.isfinite(x_arr)) and np.all(np.isfinite(y_arr)):
            out_x, out_y = transformer.transform(x_arr, y_arr)
            out_x_list = out_x.tolist() if hasattr(out_x, "tolist") else list(out_x)
            out_y_list = out_y.tolist() if hasattr(out_y, "tolist") else list(out_y)
            for i, geom_type, depth, coords, start in batch_entries:
                cursor = [start]
                reprojected_coords = _rebuild_xy_tuples(coords, depth, out_x_list, out_y_list, cursor)
                feat = features[i]
                out[i] = {**feat, "geometry": {"type": geom_type, "coordinates": reprojected_coords}}
        else:
            fallback_indices.extend(entry[0] for entry in batch_entries)
    elif batch_entries:
        for i, geom_type, depth, coords, start in batch_entries:
            cursor = [start]
            reprojected_coords = _rebuild_xy_tuples(coords, depth, [], [], cursor)
            feat = features[i]
            out[i] = {**feat, "geometry": {"type": geom_type, "coordinates": reprojected_coords}}

    for i in fallback_indices:
        feat = features[i]
        geom_data = feat.get("geometry")
        try:
            geom = shape(geom_data)
            reprojected = shapely_vec_transform(geom, _fn, include_z=None)
            out[i] = {**feat, "geometry": mapping(reprojected)}
        except Exception as e:
            logger.warning(f"几何重投影失败: {e}")

    return out


# ==================== 几何格式转换 ====================


def geojson_features_to_shapely(features: list) -> list:
    """将 GeoJSON Feature 列表转换为 Shapely 几何对象列表"""
    geoms = []
    for feat in features:
        geom = feat.get("geometry")
        if geom:
            try:
                geoms.append(shape(geom))
            except Exception as e:
                logger.warning(f"跳过无效几何: {e}")
    return geoms


def shapely_geom_to_geojson_feature(geom, analysis_type: str) -> dict:
    """将单个 Shapely 几何对象转换为 GeoJSON Feature"""
    return {
        "type": "Feature",
        "properties": {"_analysisType": analysis_type},
        "geometry": mapping(geom),
    }


def shapely_geoms_to_geojson_featurecollection(
    geoms: list, analysis_type: str
) -> dict:
    """将 Shapely 几何对象列表转换为 GeoJSON FeatureCollection"""
    features = [shapely_geom_to_geojson_feature(g, analysis_type) for g in geoms]
    return {
        "type": "FeatureCollection",
        "features": features,
        "analysis_type": analysis_type,
        "feature_count": len(features),
    }


# ==================== 几何工具 ====================


def _count_vertices(geom) -> int:
    """统计几何对象的节点数"""
    if geom.geom_type == "Polygon":
        return len(geom.exterior.coords) + sum(len(i.coords) for i in geom.interiors)
    elif geom.geom_type == "LineString":
        return len(geom.coords)
    elif geom.geom_type == "MultiPolygon":
        return sum(_count_vertices(p) for p in geom.geoms)
    elif geom.geom_type == "MultiLineString":
        return sum(len(ls.coords) for ls in geom.geoms)
    return 0
